import { signal } from '@preact/signals';
import type { CitationCluster } from '../../shared/graph-clusters.js';
import type { GraphEdgeRelationType } from '../../shared/research-types.js';
import type {
  ArxivFormat,
  DocumentInfo,
  GraphDirection,
  GraphNode,
  GraphPaper
} from '../../shared/types.js';
import { api, message, readerLabel as t, toast } from '../ui.js';
import {
  clipText,
  CM_CAP,
  CM_DIR_TEXT,
  patchTrail,
  type AuthorLabelMode,
  type GraphViewMode,
  type TrailStep
} from './citation-edge-list.js';
import { createRequestGuard, isAbortError, saveGraphPaper } from './paper-intake.js';
import { asSavedState, type ResearchShellContext } from './state.js';

const CLEAR = {
  hoveredId: null as string | null,
  clusterFilter: null as string | null,
  hoveredEdgeKey: null as string | null,
  selectedEdgeKey: null as string | null,
  edgeNodeFilterId: null as string | null,
  edgeRelFilter: 'all' as GraphEdgeRelationType | 'all'
};
const CLOSED = { seedPickerOpen: false, edgesOpen: false, mobileSearchOpen: false };
const isDir = (v?: string): v is GraphDirection =>
  v === 'earlier' || v === 'later' || v === 'similar';
const seedKey = (p: GraphPaper): string =>
  p.openAlexId || p.doi || (p.arxivId ? `arXiv:${p.arxivId}` : p.s2Id || p.id);

const emptyUi = () => ({
  ...CLEAR,
  ...CLOSED,
  trail: [] as TrailStep[],
  selectedId: null as string | null,
  mode: 'network' as GraphViewMode,
  authorMode: 'first' as AuthorLabelMode,
  graphCollapsed: false,
  mobilePane: 'list' as 'list' | 'graph',
  docs: [] as DocumentInfo[],
  seedDocId: '',
  seedQuery: '',
  statusText: '',
  unmatchedTitle: '',
  degraded: [] as string[],
  savingIds: [] as string[],
  graphVersion: 0,
  focusEdgeSeq: 0
});
export type CmUiState = ReturnType<typeof emptyUi>;
type SavedCm = Partial<CmUiState> & { listScrollTop?: number };

export class CitationMapStore {
  readonly ui = signal<CmUiState>(emptyUi());
  readonly clusters = signal<CitationCluster[]>([]);
  shell?: ResearchShellContext;
  rootEl?: HTMLElement;
  private readonly req = createRequestGuard();
  private mounted = false;
  private pendingTop: number | null = null;

  patch = (p: Partial<CmUiState>): void => {
    this.ui.value = { ...this.ui.value, ...p };
  };
  setRootEl = (el: HTMLElement | null): void => {
    this.rootEl = el ?? undefined;
    const list = el?.querySelector<HTMLElement>('.cm-list');
    if (list && this.pendingTop !== null) {
      list.scrollTop = this.pendingTop;
      this.pendingTop = null;
    }
  };
  focusEl(sel: string, select = false): void {
    const el = this.rootEl?.querySelector<HTMLElement>(sel);
    el?.focus({ preventScroll: true });
    if (select && el instanceof HTMLInputElement) {
      el.select();
    }
  }
  openDoc = (docId: string): void => {
    void this.shell?.inspectInReader({ docId, page: 1 }).catch(e => toast(message(e)));
  };
  setHover = (id: string | null, expect?: string): void => {
    if (!expect || this.ui.value.hoveredId === expect) {
      this.patch({ hoveredId: id });
    }
  };
  currentStep = (): TrailStep | undefined => this.ui.value.trail.at(-1);
  activeSeedTitle(): string {
    const s = this.ui.value;
    const d = s.docs.find(x => x.id === s.seedDocId);
    const title = this.currentStep()?.result.seeds[0]?.title || d?.paperTitle || d?.title;
    return title || s.seedQuery || t('Pick library paper', '选择本地文献');
  }

  mount(ctx: ResearchShellContext, initialState?: unknown): void {
    this.mounted = true;
    this.shell = ctx;
    const start = ctx.openContext();
    const saved = asSavedState<SavedCm>(initialState);
    const seedDocId = start?.seedDocId || ctx.activeDocId();
    if (saved) {
      this.restore(saved, seedDocId);
    } else {
      const seedQuery = start?.query || '';
      this.patch({ seedDocId, seedQuery, ...CLOSED });
      if (start?.seedDocId || seedQuery || (seedDocId && !this.ui.value.trail.length)) {
        const docId = start?.seedDocId || (!seedQuery ? seedDocId : undefined);
        void this.exploreSeed(isDir(start?.filter) ? start.filter : 'later', docId, start?.query);
      }
    }
    this.refreshDocs();
  }

  unmount(): void {
    this.mounted = false;
    this.req.abort();
    this.rootEl = undefined;
    this.patch({ ...CLOSED, hoveredId: null });
  }

  saveState() {
    const list = this.rootEl?.querySelector<HTMLElement>('.cm-list');
    return { ...this.ui.value, listScrollTop: list?.scrollTop ?? 0 };
  }

  handleEscape(): boolean {
    const s = this.ui.value;
    if (s.seedPickerOpen) {
      this.closeSeedPicker(true);
    } else if (s.edgesOpen) {
      this.setEdgesOpen(false, true);
    } else if (s.selectedId) {
      this.selectNode(null);
    } else {
      return false;
    }
    return true;
  }

  closeSeedPicker = (refocus = false): void => {
    if (this.ui.value.seedPickerOpen) {
      this.patch({ seedPickerOpen: false });
      if (refocus) {
        this.focusEl('.cm-seed-change');
      }
    }
  };
  setMode = (mode: GraphViewMode): void => {
    if (this.ui.value.mode !== mode) {
      this.patch({
        hoveredId: null,
        hoveredEdgeKey: null,
        mode,
        graphVersion: this.ui.value.graphVersion + 1
      });
    }
  };
  selectNode = (selectedId: string | null, extra?: Partial<CmUiState>): void => {
    const step = this.currentStep();
    if (step) {
      step.selectedId = selectedId;
    }
    this.patch({ selectedId, ...(selectedId ? { edgesOpen: false } : {}), ...extra });
  };
  setEdgesOpen = (edgesOpen: boolean, refocus = false): void => {
    const step = this.currentStep();
    if (edgesOpen && step) {
      step.selectedId = null;
    }
    this.patch({ edgesOpen, ...(edgesOpen ? { selectedId: null } : { hoveredEdgeKey: null }) });
    if (!edgesOpen && refocus) {
      const desk = this.ui.value.graphCollapsed ? '.cm-show-graph' : '.cm-edges-toggle';
      this.focusEl(matchMedia('(max-width: 700px)').matches ? '.cm-mobile-edges' : desk);
    }
  };
  jumpToStep = (idx: number): void => {
    const { trail } = this.ui.value;
    if (idx === trail.length - 1 || idx < 0 || idx >= trail.length) {
      return;
    }
    this.req.abort();
    const next = trail.slice(0, idx + 1);
    this.commitTrail(next, { selectedId: next.at(-1)?.selectedId ?? null });
  };
  markPaper(id: string, inLib: boolean, docId?: string, busy?: boolean, doc?: DocumentInfo): void {
    // INVARIANT: Keep graphVersion unchanged so in-place import never resets pan/zoom or scroll.
    const s = this.ui.value;
    const savingIds = busy ? [...s.savingIds, id] : s.savingIds.filter(x => x !== id);
    let docs = s.docs;
    if (doc) {
      docs = s.docs.some(d => d.id === doc.id)
        ? s.docs.map(d => (d.id === doc.id ? doc : d))
        : [doc, ...s.docs];
    }
    const trail = patchTrail(s.trail, p => p.id === id, inLib, docId);
    this.patch({ savingIds, trail, docs, seedDocId: s.seedDocId || doc?.id || '' });
  }
  refreshDocs(): void {
    void api('library.list', {})
      .then(({ docs }) => {
        if (!this.mounted) {
          return;
        }
        const live = new Set(docs.map(d => d.id));
        const saving = new Set(this.ui.value.savingIds);
        this.syncDocs(docs, p => Boolean(p.docId && !live.has(p.docId) && !saving.has(p.id)));
      })
      .catch(() => undefined);
  }
  onDocumentMutated(docId: string, deleted = false): void {
    if (!deleted) {
      this.refreshDocs();
    } else {
      const docs = this.ui.value.docs.filter(d => d.id !== docId);
      this.syncDocs(docs, p => p.docId === docId, true);
    }
  }

  async savePaperInPlace(node: GraphNode, arxivFormat?: ArxivFormat): Promise<void> {
    if (this.ui.value.savingIds.includes(node.id)) {
      return;
    }
    const [prevIn, prevDoc] = [Boolean(node.inLibrary), node.docId];
    this.markPaper(node.id, true, prevDoc, true);
    try {
      const doc = await saveGraphPaper(node, { mode: 'auto', arxivFormat }, this.shell);
      if (!this.mounted) {
        return;
      }
      this.markPaper(node.id, true, doc.id, false, doc);
    } catch (err) {
      if (!this.mounted) {
        return;
      }
      this.markPaper(node.id, prevIn, prevDoc, false);
      toast(message(err));
    }
  }

  async explorePaper(paper: GraphPaper, dir: GraphDirection, reset: boolean) {
    const { seq, signal: sig } = this.req.begin();
    const label = CM_DIR_TEXT[dir];
    this.patch({ statusText: t(`Loading ${label}…`, `正在加载 ${label}…`), unmatchedTitle: '' });
    try {
      const seed = seedKey(paper);
      const args = { seeds: [seed], direction: dir, limit: CM_CAP };
      const result = await api('graph.explore', args, false, sig);
      if (!this.mounted || !this.req.isCurrent(seq)) {
        return;
      }
      const step: TrailStep = {
        label: `${clipText(paper.title, 26)} · ${label}`,
        direction: dir,
        seedIds: [seed],
        result,
        selectedId: null
      };
      this.commitTrail(reset ? [step] : [...this.ui.value.trail, step], { selectedId: null });
    } catch (err) {
      this.fail(seq, err);
    }
  }

  async exploreSeed(dir: GraphDirection, explicitDocId?: string, explicitQuery?: string) {
    const s = this.ui.value;
    const query = (explicitQuery ?? s.seedQuery).trim();
    const docId = explicitDocId ?? (query ? '' : s.seedDocId || this.shell?.activeDocId() || '');
    if (!query && !docId) {
      const msg = t(
        'Pick a paper or enter a DOI / arXiv ID / title.',
        '请选择文献或输入 DOI / arXiv ID / 标题。'
      );
      toast(msg);
      return;
    }
    const { seq, signal: sig } = this.req.begin();
    const statusText = t('Resolving seed paper…', '正在解析种子文献…');
    this.patch({ mobileSearchOpen: false, statusText, unmatchedTitle: '' });
    try {
      const res = await api('graph.resolve', query ? { query } : { docId }, false, sig);
      if (!this.mounted || !this.req.isCurrent(seq)) {
        return;
      }
      if (res.degraded.length) {
        this.patch({ degraded: res.degraded });
      }
      if (!res.paper) {
        const d = this.ui.value.docs.find(x => x.id === docId);
        this.patch({ statusText: '', unmatchedTitle: query || d?.paperTitle || d?.title || '' });
        return;
      }
      await this.explorePaper(res.paper, dir, true);
    } catch (err) {
      this.fail(seq, err);
    }
  }

  private syncDocs(docs: DocumentInfo[], gone: (p: GraphPaper) => boolean, clearMissing = false) {
    const cur = this.ui.value.seedDocId;
    const fallback = clearMissing ? '' : cur;
    const seedDocId = docs.some(d => d.id === cur) ? cur : (docs[0]?.id ?? fallback);
    this.patch({ docs, seedDocId, trail: patchTrail(this.ui.value.trail, gone, false) });
  }
  private restore(saved: SavedCm, fallbackDoc: string): void {
    this.req.abort();
    this.pendingTop = saved.listScrollTop ?? 0;
    this.commitTrail(Array.isArray(saved.trail) ? saved.trail : [], {
      ...CLOSED,
      selectedId: saved.selectedId ?? null,
      mode: saved.mode === 'timeline' ? 'timeline' : 'network',
      authorMode: saved.authorMode === 'last' ? 'last' : 'first',
      graphCollapsed: Boolean(saved.graphCollapsed),
      mobilePane: saved.mobilePane === 'graph' ? 'graph' : 'list',
      seedDocId: saved.seedDocId ?? fallbackDoc,
      seedQuery: saved.seedQuery ?? '',
      savingIds: []
    });
  }
  private commitTrail(trail: TrailStep[], extra: Partial<CmUiState>): void {
    const last = trail.at(-1);
    const empty = t('No connected papers found for this direction.', '该方向暂未找到关联文献。');
    this.patch({
      ...CLEAR,
      trail,
      degraded: last?.result.degraded ?? [],
      statusText: last && !last.result.nodes.length ? empty : '',
      unmatchedTitle: '',
      graphVersion: this.ui.value.graphVersion + 1,
      ...extra
    });
  }
  private fail(seq: number, err: unknown): void {
    if (this.mounted && this.req.isCurrent(seq) && !isAbortError(err)) {
      const msg = message(err);
      this.patch({ statusText: msg, unmatchedTitle: '' });
      toast(msg);
    }
  }
}
