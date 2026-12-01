import { signal } from '@preact/signals';
import {
  filterTrendTopics,
  sortTrendTopics,
  type TrendCell,
  type TrendMetric,
  type TrendPaperSort,
  type TrendQueryResult,
  type TrendSort,
  type TrendSource,
  type TrendTopicRow,
  type TrendWindow
} from '../../shared/research-types.js';
import type { DocumentInfo } from '../../shared/types.js';
import { api, message, toast } from '../ui.js';
import {
  dropMissingDrillPapers,
  dropMissingTopicDocs,
  loadDrilldownPapers,
  patchRowCoverage,
  restoreDrill,
  type DrilldownState
} from './field-trends-drilldown-ops.js';
import { type TrendViewMode } from './field-trends-model.js';
import { createRequestGuard, isAbortError } from './paper-intake.js';
import { asSavedState, type ResearchShellContext } from './state.js';

const TRANSIENT = {
  loading: false,
  retryingMissing: false,
  errorText: '',
  savingIds: [] as string[]
};
const emptyUi = () => ({
  query: '',
  source: 'openalex' as TrendSource,
  windowYears: 5 as TrendWindow,
  metric: 'volume' as TrendMetric,
  sort: 'fastest_growing' as TrendSort,
  blindSpotsOnly: false,
  viewMode: 'chart' as TrendViewMode,
  rawResult: null as TrendQueryResult | null,
  filtersOpen: false,
  focusedTopicId: '',
  hiddenTopicIds: [] as string[],
  drill: null as DrilldownState | null,
  ...TRANSIENT
});
export type FtUiState = ReturnType<typeof emptyUi>;
type SavedTrends = Partial<FtUiState> & {
  scrollTop?: number;
  scrollLeft?: number;
  drillScrollTop?: number;
};

export class FieldTrendsStore {
  readonly ui = signal<FtUiState>(emptyUi());
  readonly drillReq = createRequestGuard();
  shell?: ResearchShellContext;
  private matrixEl?: HTMLElement;
  private drillEl?: HTMLElement;
  private readonly mainReq = createRequestGuard();
  private mounted = false;
  private saveVer = 0;
  private scroll = { top: 0, left: 0, drillTop: 0 };

  isMounted = (): boolean => this.mounted;
  patch = (p: Partial<FtUiState>): void => {
    this.ui.value = { ...this.ui.value, ...p };
  };
  patchDrill = (p: Partial<DrilldownState>): void => {
    const cur = this.ui.value.drill;
    if (cur) {
      this.patch({ drill: { ...cur, ...p } });
    }
  };
  setMatrixScrollEl = (el: HTMLElement | null): void => {
    this.matrixEl = el ?? undefined;
    if (el && (this.scroll.top || this.scroll.left)) {
      el.scrollTop = this.scroll.top;
      el.scrollLeft = this.scroll.left;
      this.scroll.top = this.scroll.left = 0;
    }
  };
  setDrillListEl = (el: HTMLElement | null): void => {
    this.drillEl = el ?? undefined;
    if (el && this.scroll.drillTop) {
      el.scrollTop = this.scroll.drillTop;
      this.scroll.drillTop = 0;
    }
  };
  visibleRows(): TrendTopicRow[] {
    const s = this.ui.value;
    return s.rawResult
      ? filterTrendTopics(sortTrendTopics(s.rawResult.topics, s.sort, s.metric), s.blindSpotsOnly)
      : [];
  }
  activeCellKey = (): string => {
    const t = this.ui.value.drill?.target;
    return t ? `${t.topicId}:${t.year}` : '';
  };
  focusTopic = (topicId: string): void =>
    this.patch({
      focusedTopicId: topicId,
      hiddenTopicIds: this.ui.value.hiddenTopicIds.filter(id => id !== topicId)
    });

  mount(ctx: ResearchShellContext, initialState?: unknown): void {
    this.mounted = true;
    this.shell = ctx;
    const saved = asSavedState<SavedTrends>(initialState);
    if (saved) {
      this.mainReq.abort();
      this.drillReq.abort();
      this.scroll = {
        top: saved.scrollTop ?? 0,
        left: saved.scrollLeft ?? 0,
        drillTop: saved.drillScrollTop ?? 0
      };
      this.patch({
        ...emptyUi(),
        ...saved,
        ...TRANSIENT,
        viewMode: saved.viewMode === 'matrix' ? 'matrix' : 'chart',
        drill: restoreDrill(saved.drill)
      });
    } else if (ctx.openContext()?.query?.trim()) {
      const q = ctx.openContext()!.query!.trim();
      this.patch({ query: q });
      void this.runQuery(q);
      return;
    }
    if (this.ui.value.rawResult) {
      this.reconcileLibrary();
    }
  }
  unmount(): void {
    this.mounted = false;
    this.mainReq.abort();
    this.drillReq.abort();
    this.matrixEl = this.drillEl = undefined;
    this.patch({ loading: false, retryingMissing: false });
    this.patchDrill({ loading: false });
  }
  saveState(): SavedTrends {
    return {
      ...this.ui.value,
      scrollTop: this.matrixEl?.scrollTop ?? 0,
      scrollLeft: this.matrixEl?.scrollLeft ?? 0,
      drillScrollTop: this.drillEl?.scrollTop ?? 0
    };
  }
  handleEscape(): boolean {
    const prev = this.ui.value.drill?.target;
    if (!prev) {
      return false;
    }
    const cls = this.ui.value.viewMode === 'chart' ? '.ft-point' : '.ft-cell';
    this.closeDrilldown();
    const sel = `${cls}[data-topic-id="${CSS.escape(prev.topicId)}"][data-year="${prev.year}"]`;
    this.matrixEl
      ?.querySelector<Element & { focus(o?: FocusOptions): void }>(sel)
      ?.focus({ preventScroll: true });
    return true;
  }
  onDocumentMutated(docId: string, deleted?: boolean): void {
    if (deleted && this.ui.value.rawResult) {
      this.reconcileWith(
        id => id === docId,
        id => id === docId
      );
    }
  }
  async runQuery(nextQuery: string): Promise<void> {
    const q = nextQuery.trim();
    this.mainReq.abort();
    this.closeDrilldown();
    if (!q) {
      this.patch({
        query: '',
        rawResult: null,
        loading: false,
        retryingMissing: false,
        errorText: ''
      });
      return;
    }
    await this.fetchTrends(q, this.ui.value.source);
  }
  async retryMissingYears(yearsToRetry?: number[]): Promise<void> {
    const { rawResult: cur, retryingMissing } = this.ui.value;
    if (cur && !retryingMissing) {
      await this.fetchTrends(cur.query, cur.source, yearsToRetry, true);
    }
  }
  private async fetchTrends(
    query: string,
    source: TrendSource,
    retryYears?: number[],
    retry = false
  ) {
    const { windowYears, metric, sort } = this.ui.value;
    const { seq, signal: sig } = this.mainReq.begin();
    this.patch(
      retry
        ? { retryingMissing: true }
        : { query, loading: true, retryingMissing: false, errorText: '', filtersOpen: false }
    );
    try {
      const extra = retry
        ? { retryMissing: true, ...(retryYears?.length ? { retryYears } : {}) }
        : {};
      const res = await api(
        'trends.query',
        { query, source, windowYears, metric, sort, blindSpotsOnly: false, ...extra },
        false,
        sig
      );
      if (this.mounted && this.mainReq.isCurrent(seq)) {
        this.patch(
          retry
            ? { rawResult: res, retryingMissing: false }
            : { rawResult: res, loading: false, hiddenTopicIds: [], focusedTopicId: '' }
        );
      }
    } catch (err) {
      if (this.mounted && this.mainReq.isCurrent(seq) && !isAbortError(err)) {
        const msg = message(err);
        this.patch(retry ? { retryingMissing: false } : { loading: false, errorText: msg });
        toast(msg);
      }
    }
  }

  openDrilldown = (row: TrendTopicRow, cell: TrendCell, sort: TrendPaperSort): void => {
    const raw = this.ui.value.rawResult;
    if (!raw) {
      return;
    }
    const target = {
      query: raw.query,
      topicId: row.topicId,
      topicName: row.topicName,
      year: cell.year,
      isYtd: cell.isYtd,
      source: raw.source,
      localCount: row.localCount,
      localDocIds: [...row.localDocIds]
    };
    this.patch({
      drill: { target, sort, papers: [], degraded: [], fromCache: false, loading: true, error: '' }
    });
    void loadDrilldownPapers(this);
  };
  closeDrilldown = (): void => {
    if (this.ui.value.drill) {
      this.drillReq.abort();
      this.patch({ drill: null });
    }
  };
  reloadDrilldown = (): void => {
    void loadDrilldownPapers(this);
  };
  setDrillSort = (sort: TrendPaperSort): void => {
    if (this.ui.value.drill && this.ui.value.drill.sort !== sort) {
      this.patchDrill({ sort });
      void loadDrilldownPapers(this);
    }
  };
  onFloatBarSaved = (topicId: string | undefined, paperId: string, doc: DocumentInfo): void => {
    this.syncDrillPaper(paperId, true, doc.id);
    if (topicId) {
      this.updateRowCoverage(topicId, 0, doc.id, true);
    }
  };
  syncDrillPaper(paperId: string, inLib: boolean, docId?: string): void {
    const d = this.ui.value.drill;
    if (d) {
      const next = inLib ? docId : undefined;
      this.patchDrill({
        papers: d.papers.map(p =>
          p.id === paperId ? { ...p, inLibrary: inLib, docId: next, localDocId: next } : p
        )
      });
    }
  }
  updateRowCoverage(topicId: string, delta: number, confirmedDocId?: string, linkedOnly = false) {
    ++this.saveVer;
    const raw = this.ui.value.rawResult;
    const res = raw
      ? patchRowCoverage(raw.topics, topicId, delta, confirmedDocId, linkedOnly)
      : null;
    if (!raw || !res?.updated) {
      return;
    }
    const { localDocIds, localCount } = res.updated;
    const d = this.ui.value.drill;
    const drill =
      d?.target.topicId === topicId
        ? { ...d, target: { ...d.target, localDocIds: [...localDocIds], localCount } }
        : d;
    this.patch({ rawResult: { ...raw, topics: res.topics }, drill });
  }
  private reconcileWith(
    missingDoc: (docId: string) => boolean,
    missingPaper: (docId: string, paperId: string) => boolean
  ) {
    const { rawResult: raw, drill: d } = this.ui.value;
    const topics = raw ? dropMissingTopicDocs(raw.topics, missingDoc) : null;
    const papers = d ? dropMissingDrillPapers(d.papers, missingPaper) : null;
    if (raw && topics) {
      this.patch({ rawResult: { ...raw, topics } });
    }
    if (papers) {
      this.patchDrill({ papers });
    }
  }
  private reconcileLibrary() {
    const [cur, ver] = [this.ui.value.rawResult, this.saveVer];
    if (!cur) {
      return;
    }
    void api('library.list', {})
      .then(({ docs }) => {
        if (this.mounted && this.ui.value.rawResult === cur && ver === this.saveVer) {
          const [live, saving] = [new Set(docs.map(d => d.id)), new Set(this.ui.value.savingIds)];
          this.reconcileWith(
            id => !live.has(id),
            (did, pid) => !live.has(did) && !saving.has(pid)
          );
        }
      })
      .catch(() => undefined);
  }
}
