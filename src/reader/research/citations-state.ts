import { signal } from '@preact/signals';
import { computeCitationCoverage } from '../../shared/citation-coverage.js';
import type {
  CitationDirection,
  CitationReport,
  CitationStance,
  CitationStatement
} from '../../shared/citation-stance-types.js';
import type { ArxivFormat, DocumentInfo } from '../../shared/types.js';
import { api, message, readerLabel as t, toast } from '../ui.js';
import * as M from './citations-model.js';
import { researchText } from './labels.js';
import { createRequestGuard, isAbortError, saveGraphPaper } from './paper-intake.js';
import { stanceText } from './reference-citations.js';
import { asSavedState, type ResearchOpenContext, type ResearchShellContext } from './state.js';

type FocusHint = { seq: number; key: string; removed: boolean; scrollTop: number };
type RefKey = 'list' | 'trigger' | 'mobFilters' | 'clear' | 'search';
type BusyField = 'savingKeys' | 'reclassifyingKeys';
type OverlayKey = 'pickerOpen' | 'mobileFiltersOpen';

const EMPTY_REPORT = {
  report: null as CitationReport | null,
  otherCount: null as number | null,
  targetTitleHint: '',
  expanded: [] as string[]
};
const CLOSED_UI = {
  mobileFiltersOpen: false,
  pickerOpen: false,
  loading: false,
  statusMsg: '',
  focusHint: null as FocusHint | null
};
const emptyUi = () => ({
  ...EMPTY_REPORT,
  ...CLOSED_UI,
  docs: [] as DocumentInfo[],
  direction: 'cited_by' as CitationDirection,
  target: M.emptyCitationTarget(),
  recent: M.loadRecentCitations(),
  filters: M.defaultFilters(),
  stances: [] as CitationStance[],
  savedMap: {} as Record<string, string>,
  savingKeys: [] as string[],
  reclassifyingKeys: [] as string[]
});
type UiState = ReturnType<typeof emptyUi>;
type SavedState = Pick<
  UiState,
  'report' | 'otherCount' | 'direction' | 'target' | 'filters' | 'stances' | 'expanded'
> & { listScrollTop: number };

const flip = <T extends string>(list: readonly T[], k: T) =>
  list.includes(k) ? list.filter(x => x !== k) : [...list, k];
const asDir = (d?: string): CitationDirection => (d === 'references' ? 'references' : 'cited_by');

function mountInit(
  saved: SavedState | undefined,
  open: ResearchOpenContext | undefined,
  cur: UiState,
  activeDocId: string
): { pre: CitationStance | null; top: number | null; patch: UiState } {
  const base: UiState = { ...emptyUi(), docs: cur.docs, savedMap: cur.savedMap };
  if (saved) {
    const { listScrollTop = 0, ...r } = saved;
    const restored: Partial<UiState> = {
      report: r.report ?? null,
      otherCount: r.otherCount ?? null,
      direction: asDir(r.direction),
      target: M.pickTarget(r.target),
      filters: { ...M.defaultFilters(), ...r.filters },
      stances: (r.stances ?? []).filter(M.isStance),
      expanded: [...(r.expanded ?? [])]
    };
    return { pre: null, top: listScrollTop, patch: { ...base, ...restored } };
  }
  if (!open) {
    const target = M.hasCitationTarget(cur.target)
      ? cur.target
      : M.emptyCitationTarget(activeDocId);
    return { pre: null, top: null, patch: { ...cur, ...CLOSED_UI, recent: base.recent, target } };
  }
  const st = open.stance ?? open.filter;
  const pre = M.isStance(st) ? st : null;
  const opened: Partial<UiState> = {
    target: M.pickTarget(open),
    direction: asDir(open.direction),
    filters: { ...M.defaultFilters(), sort: cur.filters.sort },
    stances: pre ? [pre] : []
  };
  return { pre, top: null, patch: { ...base, ...opened } };
}

export class CitationsStore {
  readonly ui = signal<UiState>(emptyUi());
  shell?: ResearchShellContext;
  refs: Partial<Record<RefKey, HTMLElement>> = {};
  private readonly req = createRequestGuard();
  private disposeIsland?: () => void;
  private mounted = false;
  private preStance: CitationStance | null = null;
  private pendingTop: number | null = null;
  private focusSeq = 0;
  private reportEpoch = 0;

  private get s() {
    return this.ui.value;
  }
  patch = (p: Partial<UiState>) => {
    this.ui.value = { ...this.s, ...p };
  };
  patchFilters = (p: Partial<M.CitFilters>) => this.patch({ filters: { ...this.s.filters, ...p } });
  setListEl = (el: HTMLElement | null) => {
    this.refs.list = el ?? undefined;
    if (el && this.pendingTop !== null) {
      el.scrollTop = this.pendingTop;
      this.pendingTop = null;
    }
  };
  toGraphPaper = (st: CitationStatement) =>
    M.statementToGraphPaper(st, this.s.docs, this.s.savedMap);

  private resetScope(extra: Partial<UiState>, reload = false) {
    this.preStance = null;
    if (extra.report === null) {
      this.reportEpoch++;
    }
    const filters = { ...M.defaultFilters(), sort: this.s.filters.sort };
    this.patch({ stances: [], filters, ...extra });
    if (reload) {
      void this.loadReport(false);
    }
  }
  private setBusy(field: BusyField, key: string, on: boolean) {
    const next = on ? [...this.s[field], key] : this.s[field].filter(k => k !== key);
    this.patch({ [field]: next });
  }
  setOverlay = (key: OverlayKey, open: boolean, refocus = false) => {
    if (this.s[key] === open) {
      return;
    }
    this.patch({ [key]: open });
    const el = this.refs[key === 'pickerOpen' ? 'trigger' : 'mobFilters'];
    if (!open && refocus && el?.isConnected) {
      el.focus({ preventScroll: true });
    }
  };
  toggle = (field: 'stances' | 'expanded', key: string) => {
    if (field === 'stances') {
      this.preStance = null;
      this.patch({ stances: flip(this.s.stances, key as CitationStance) });
    } else {
      this.patch({ expanded: flip(this.s.expanded, key) });
    }
  };
  resetFilters = () => this.resetScope({ statusMsg: '' });
  selectTarget = (target: M.CitationsTarget, hint?: { title?: string }) =>
    this.resetScope(
      { ...EMPTY_REPORT, pickerOpen: false, target, targetTitleHint: hint?.title ?? '' },
      true
    );
  switchDirection = (next: CitationDirection) => {
    if (this.s.direction !== next) {
      const otherCount = this.s.report?.tallies.citationStatements ?? null;
      this.resetScope({ ...EMPTY_REPORT, otherCount, direction: next }, true);
    }
  };
  onPaperSaved = (key: string, doc: DocumentInfo) => {
    const docs = this.s.docs.some(d => d.id === doc.id) ? this.s.docs : [doc, ...this.s.docs];
    this.patch({ docs, savedMap: { ...this.s.savedMap, [key]: doc.id } });
  };
  async saveStatementPaper(stmt: CitationStatement, arxivFormat?: ArxivFormat) {
    if (this.s.savingKeys.includes(stmt.citingKey)) {
      return;
    }
    this.setBusy('savingKeys', stmt.citingKey, true);
    try {
      const p = this.toGraphPaper(stmt);
      const doc = await saveGraphPaper(p, { mode: 'auto', arxivFormat }, this.shell);
      if (this.mounted) {
        this.onPaperSaved(stmt.citingKey, doc);
      }
    } catch (err) {
      toast(message(err));
    } finally {
      this.setBusy('savingKeys', stmt.citingKey, false);
    }
  }
  async reclassify(stmt: CitationStatement, next: CitationStance) {
    const epoch = this.reportEpoch;
    const { targetKey, direction, citingKey } = stmt;
    if (next === stmt.stance || !this.s.report) {
      return;
    }
    this.setBusy('reclassifyingKeys', citingKey, true);
    try {
      const payload = { targetKey, direction, citingKey, stance: next };
      const res = await api('citations.reclassify', payload);
      const cur = this.s.report;
      if (
        !this.mounted ||
        this.reportEpoch !== epoch ||
        cur?.target.targetKey !== targetKey ||
        cur.direction !== direction
      ) {
        return;
      }
      const statements = cur.statements.map(x => (x.citingKey === citingKey ? res.statement : x));
      const coverage = res.coverage
        ? { ...res.coverage, scope: cur.coverage?.scope ?? res.coverage.scope }
        : computeCitationCoverage(statements, cur);
      const removed = !M.matchesCitationFilters(res.statement, this.s.filters, this.s.stances);
      const focusHint = this.nextFocus(citingKey, removed);
      this.patch({ report: { ...cur, statements, tallies: res.tallies, coverage }, focusHint });
    } catch (err) {
      if (this.mounted && this.reportEpoch === epoch) {
        toast(message(err));
        this.patch({ focusHint: this.nextFocus(citingKey, false) });
      }
    } finally {
      this.setBusy('reclassifyingKeys', citingKey, false);
    }
  }
  private nextFocus(key: string, removed: boolean): FocusHint {
    return { seq: ++this.focusSeq, key, removed, scrollTop: this.refs.list?.scrollTop ?? 0 };
  }
  refreshDocs = () =>
    void api('library.list', {}).then(
      ({ docs }) => this.mounted && this.patch({ docs }),
      () => undefined
    );
  async loadReport(forceRefresh = false) {
    if (!M.hasCitationTarget(this.s.target)) {
      this.patch({ statusMsg: researchText.citationsPromptSelect() });
      return;
    }
    const { seq, signal: sig } = this.req.begin();
    this.patch({ loading: true, statusMsg: t('Analyzing citations…', '正在分析引用立场…') });
    try {
      const input = M.citationAnalyzePayload(this.s.target, this.s.direction, forceRefresh);
      const res = await api('citations.analyze', input, false, sig);
      if (!this.mounted || !this.req.isCurrent(seq)) {
        return;
      }
      const cur = this.s;
      const n = res.statements.length;
      const hit = res.statements.some(st => M.matchesCitationFilters(st, cur.filters, cur.stances));
      const emptyPre = Boolean(this.preStance && n && !hit);
      const lbl = emptyPre ? stanceText(this.preStance!) : '';
      const enMsg = `No ${lbl} citations found — showing all ${n}.`;
      const zhMsg = `未找到「${lbl}」类引用 — 已显示全部 ${n} 条。`;
      this.preStance = null;
      const info = res.target;
      const q = !info.docId && !info.doi && !info.arxivId && info.pmid ? `PMID:${info.pmid}` : '';
      const recent = M.upsertRecentCitations(cur.recent, { ...info, ...(q && { query: q }) });
      M.saveRecentCitations(recent);
      const target = M.resolveTargetAfterReport(cur.target, info);
      const stances = emptyPre ? [] : cur.stances;
      const statusMsg = emptyPre ? t(enMsg, zhMsg) : '';
      this.reportEpoch++;
      this.patch({ report: res, target, targetTitleHint: '', stances, statusMsg, recent });
    } catch (err) {
      if (this.mounted && this.req.isCurrent(seq) && !isAbortError(err)) {
        const msg = message(err);
        this.patch({ statusMsg: msg });
        toast(msg);
      }
    } finally {
      if (this.mounted && this.req.isCurrent(seq)) {
        this.patch({ loading: false });
      }
    }
  }
  mount(ctx: ResearchShellContext, initialState: unknown, mountView: () => () => void) {
    this.mounted = true;
    this.shell = ctx;
    const saved = asSavedState<SavedState>(initialState);
    if (saved) {
      this.req.abort();
    }
    const init = mountInit(saved, ctx.openContext(), this.s, ctx.activeDocId());
    this.preStance = init.pre;
    this.pendingTop = init.top;
    this.reportEpoch++;
    this.ui.value = init.patch;
    this.disposeIsland = mountView();
    this.refreshDocs();
    if (!saved && !this.s.report) {
      void this.loadReport(false);
    }
  }
  unmount() {
    this.mounted = false;
    this.req.abort();
    this.refs = {};
    if (this.s.loading) {
      this.patch({ loading: false, statusMsg: '' });
    }
    this.disposeIsland?.();
    this.disposeIsland = undefined;
  }
  saveState(): SavedState {
    const { report, otherCount, direction, target, filters, stances, expanded } = this.s;
    return {
      report,
      otherCount,
      direction,
      target: { ...target },
      filters: { ...filters },
      stances: [...stances],
      expanded: [...expanded],
      listScrollTop: this.refs.list?.scrollTop ?? 0
    };
  }
  handleEscape(): boolean {
    if (this.s.pickerOpen) {
      this.setOverlay('pickerOpen', false, true);
      return true;
    }
    if (this.s.mobileFiltersOpen && window.innerWidth <= 700) {
      this.setOverlay('mobileFiltersOpen', false, true);
      return true;
    }
    return false;
  }
  onDocumentMutated(docId: string, deleted?: boolean) {
    if (!deleted) {
      this.refreshDocs();
      return;
    }
    const docs = this.s.docs.filter(d => d.id !== docId);
    const savedMap = Object.fromEntries(
      Object.entries(this.s.savedMap).filter(([, id]) => id !== docId)
    );
    const pruned = M.pruneDeletedDocFromRecent(this.s.recent, docId);
    if (pruned) {
      M.saveRecentCitations(pruned);
    }
    const base = { docs, savedMap, recent: pruned ?? this.s.recent };
    if (this.s.target.docId === docId) {
      this.req.abort();
      const target = M.emptyCitationTarget(docs[0]?.id ?? '');
      this.resetScope({ ...EMPTY_REPORT, ...base, target, loading: false, statusMsg: '' });
    } else {
      this.patch(base);
    }
  }
}
