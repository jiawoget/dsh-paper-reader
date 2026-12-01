import { signal } from '@preact/signals';
import { buildWatchlistScope } from '../../shared/deep-search-filters.js';
import type { DeepSearchCandidate } from '../../shared/deep-search-types.js';
import type { ArxivFormat } from '../../shared/types.js';
import { api, apiStream, isZhLocale, message, readerLabel as t, toast } from '../ui.js';
import {
  activeHardFilters,
  buildPartial,
  buildSearchPayload,
  editIds,
  emptyTel,
  emptyUi,
  parseProgress,
  restoreSavedUi,
  reviewFailureToast,
  seedOf,
  serializeState,
  type DsUiState,
  type SavedDeepSearchState,
  type TelemetryState
} from './deep-search-model.js';
import {
  createRequestGuard,
  dismissDegradedPopover,
  isAbortError,
  saveGraphPaper
} from './paper-intake.js';
import { asSavedState, type ResearchOpenContext, type ResearchShellContext } from './state.js';
import { WatchlistDrawer } from './watchlist-drawer.js';

export class DeepSearchStore {
  readonly ui = signal<DsUiState>(emptyUi());
  readonly tel = signal<TelemetryState>(emptyTel());
  readonly jump = signal<{ rank: number; seq: number } | null>(null);
  shell?: ResearchShellContext;
  watchlist?: WatchlistDrawer;
  bodyEl?: HTMLElement;
  private readonly req = createRequestGuard();
  private mounted = false;
  private lastOpenCtx?: ResearchOpenContext;
  private pendingTop: number | null = null;

  patch = (p: Partial<DsUiState>) => {
    this.ui.value = { ...this.ui.value, ...p };
  };
  setBodyEl = (el: HTMLElement | null) => {
    this.bodyEl = el ?? undefined;
    if (this.bodyEl && this.pendingTop !== null) {
      this.bodyEl.scrollTop = this.pendingTop;
      this.pendingTop = null;
    }
  };
  toggle = (key: 'selected' | 'expanded', ids: readonly string[], on?: boolean) =>
    this.patch({ [key]: editIds(this.ui.value[key], ids, on) });

  private watchScope() {
    const s = this.ui.value;
    const res = s.mode === 'results' ? s.result : null;
    return buildWatchlistScope(
      res?.query || s.query,
      s.answers,
      res?.appliedFilters || activeHardFilters(s.hardFilters)
    );
  }
  private requireQuery(): string | undefined {
    const q = this.ui.value.query.trim();
    if (!q) {
      toast(t('Enter a research question first.', '请先输入研究问题。'));
    }
    return q || undefined;
  }
  syncInLib(paperId: string, inLib: boolean, docId?: string) {
    const res = this.ui.value.result;
    const hit = (c: DeepSearchCandidate) =>
      Boolean((paperId && c.id === paperId) || (docId && c.docId === docId));
    if (!res?.candidates.some(hit)) {
      return;
    }
    const candidates = res.candidates.map(c =>
      hit(c) ? { ...c, inLibrary: inLib, docId: inLib ? docId : undefined } : c
    );
    this.patch({ result: { ...res, candidates } });
  }
  onFloatSaved = (paperId: string, docId: string) => {
    this.syncInLib(paperId, true, docId);
    this.watchlist?.syncPaperInLibrary(paperId, true, docId);
  };
  async saveCandidate(cand: DeepSearchCandidate, fmt?: ArxivFormat): Promise<string | undefined> {
    if (this.ui.value.saving.includes(cand.id)) {
      return cand.docId;
    }
    const [prevIn, prevDoc] = [Boolean(cand.inLibrary), cand.docId];
    this.patch({ saving: editIds(this.ui.value.saving, [cand.id], true) });
    this.syncInLib(cand.id, true, prevDoc);
    try {
      const doc = await saveGraphPaper(cand, { mode: 'auto', arxivFormat: fmt }, this.shell);
      this.patch({ saving: editIds(this.ui.value.saving, [cand.id], false) });
      this.onFloatSaved(cand.id, doc.id);
      return doc.id;
    } catch (err) {
      this.patch({ saving: editIds(this.ui.value.saving, [cand.id], false) });
      this.syncInLib(cand.id, prevIn, prevDoc);
      toast(message(err));
      return undefined;
    }
  }
  async runClarify() {
    const query = this.requireQuery();
    if (!query) {
      return;
    }
    const { seq, signal: sig } = this.req.begin();
    this.patch({ clarifying: true });
    try {
      const res = await api(
        'deepSearch.clarify',
        { query, locale: isZhLocale() ? 'zh' : 'en' },
        false,
        sig
      );
      if (this.mounted && this.req.isCurrent(seq)) {
        this.patch({ questions: res.questions, answers: {}, clarifying: false });
      }
    } catch (err) {
      if (this.mounted && this.req.isCurrent(seq) && !isAbortError(err)) {
        this.patch({ clarifying: false });
        toast(message(err));
      }
    }
  }
  private onProgress(seq: number, raw: string) {
    const next =
      this.mounted && this.req.isCurrent(seq) ? parseProgress(this.tel.value, raw) : undefined;
    if (next) {
      this.tel.value = next;
    }
  }
  async startSearch(skipAnswers = false) {
    const query = this.requireQuery();
    if (!query) {
      return;
    }
    const s = this.ui.value;
    const { seq, signal: sig } = this.req.begin();
    this.tel.value = emptyTel(s.rounds, t('Decomposing research question…', '正在拆解研究问题…'));
    this.jump.value = null;
    this.patch({ mode: 'telemetry', clarifying: false, activeCat: '', selected: [], expanded: [] });
    const payload = buildSearchPayload(s, query, isZhLocale() ? 'zh' : 'en', skipAnswers);
    try {
      const res = await apiStream('deepSearch.run', payload, raw => this.onProgress(seq, raw), sig);
      if (this.mounted && this.req.isCurrent(seq)) {
        this.patch({ result: res, mode: 'results' });
      }
    } catch (err) {
      if (!this.mounted || !this.req.isCurrent(seq)) {
        return;
      }
      if (isAbortError(err)) {
        if (this.ui.value.mode !== 'results') {
          this.patch({
            result: buildPartial(this.ui.value.query, this.tel.value),
            mode: 'results'
          });
        }
        return;
      }
      this.patch({ mode: 'scoping' });
      toast(message(err));
    }
  }
  stopAndKeepPartial = () => {
    if (this.ui.value.mode !== 'telemetry') {
      return;
    }
    const result = buildPartial(this.ui.value.query, this.tel.value);
    this.req.abort();
    this.patch({ result, mode: 'results', clarifying: false });
  };
  async batchSaveSelected() {
    const s = this.ui.value;
    const list = s.result?.candidates.filter(c => s.selected.includes(c.id) && !c.inLibrary) ?? [];
    if (s.batchSaving || !list.length) {
      return;
    }
    this.patch({ batchSaving: true });
    try {
      for (const c of list) {
        const cur = this.ui.value.result?.candidates.find(x => x.id === c.id);
        if (cur && !cur.inLibrary) {
          await this.saveCandidate(cur);
        }
      }
    } finally {
      this.patch({ batchSaving: false });
    }
  }
  async sendToReviewTable() {
    const s = this.ui.value;
    const chosen = s.result?.candidates.filter(c => s.selected.includes(c.id)) ?? [];
    if (!this.shell || s.sendingReview || !chosen.length) {
      return;
    }
    this.patch({ sendingReview: true });
    try {
      const topic = this.shell.activeTopic();
      const docs = topic ? (await api('library.list', {}).catch(() => ({ docs: [] }))).docs : [];
      const byId = new Map(docs.map(d => [d.id, d]));
      const [savedIds, failedIds] = [[] as string[], [] as string[]];
      for (const c of chosen) {
        const wasIn = Boolean(c.inLibrary && c.docId);
        const docId = wasIn ? c.docId : await this.saveCandidate(c);
        if (!docId) {
          failedIds.push(c.id);
          continue;
        }
        savedIds.push(docId);
        const tags = byId.get(docId)?.meta?.tags ?? [];
        if (wasIn && topic && !tags.includes(topic)) {
          await api('library.triage', { docId, tags: [...tags, topic] }).catch(() => undefined);
        }
      }
      this.afterReview(savedIds, failedIds);
    } finally {
      this.patch({ sendingReview: false });
    }
  }
  private afterReview(savedIds: string[], failedIds: string[]) {
    if (!failedIds.length) {
      if (this.mounted && savedIds.length) {
        this.shell?.openView('review-table', { docIds: savedIds });
      }
      return;
    }
    this.patch({ selected: failedIds });
    toast(reviewFailureToast(savedIds.length, failedIds.length));
  }
  openInCitationMap = (target?: DeepSearchCandidate) => {
    const s = this.ui.value;
    const def = s.selected.length
      ? s.result?.candidates.find(c => s.selected.includes(c.id))
      : s.result?.candidates[0];
    const pick = target ?? def;
    if (pick && this.shell) {
      const ctx =
        pick.inLibrary && pick.docId ? { seedDocId: pick.docId } : { query: seedOf(pick) };
      this.shell.openView('citation-map', ctx);
    }
  };
  jumpToRank = (rank: number) => {
    const cand = this.ui.value.result?.candidates[rank - 1];
    if (!cand) {
      return;
    }
    if (this.ui.value.activeCat && cand.category !== this.ui.value.activeCat) {
      this.patch({ activeCat: '' });
    }
    this.jump.value = { rank, seq: (this.jump.value?.seq ?? 0) + 1 };
  };
  toggleWatchlist = () => {
    if (this.watchlist?.isOpen()) {
      this.watchlist.close();
      return;
    }
    this.watchlist?.open();
    this.patch({ wlOpen: true });
  };
  watchCurrent = () => {
    const q = this.ui.value.result?.query;
    if (q) {
      void this.watchlist?.watchQuery(q, false, this.watchScope());
    }
  };
  newSearch = () => {
    this.jump.value = null;
    this.patch({ ...emptyUi(), unread: this.ui.value.unread, wlOpen: this.ui.value.wlOpen });
  };
  mount(ctx: ResearchShellContext, initialState?: unknown) {
    this.mounted = true;
    this.shell = ctx;
    const sv = asSavedState<SavedDeepSearchState>(initialState);
    if (sv) {
      this.req.abort();
      this.pendingTop = sv.scrollTop ?? 0;
      this.patch(restoreSavedUi(sv, this.ui.value.unread));
    } else {
      this.pendingTop = null;
      const openCtx = ctx.openContext();
      const startQ = openCtx?.query?.trim();
      const fresh = Boolean(startQ && openCtx !== this.lastOpenCtx);
      if (fresh) {
        this.lastOpenCtx = openCtx;
      }
      this.patch(
        fresh
          ? { wlOpen: false, query: startQ, questions: [], answers: {}, mode: 'scoping' }
          : { wlOpen: false }
      );
    }
    this.watchlist = new WatchlistDrawer({
      shell: () => this.shell,
      currentQuery: () =>
        (this.ui.value.mode === 'results' ? this.ui.value.result?.query : '') ||
        this.ui.value.query,
      currentScope: () => this.watchScope(),
      onClose: () => this.patch({ wlOpen: false }),
      onUnreadChange: unread => this.patch({ unread }),
      onPaperSaved: (p, docId) => this.syncInLib(p.id, true, docId)
    });
    void this.watchlist.refresh();
  }
  unmount() {
    this.mounted = false;
    this.req.abort();
    dismissDegradedPopover(false);
    if (this.ui.value.mode === 'telemetry') {
      const res = this.tel.value.candidates.length
        ? buildPartial(this.ui.value.query, this.tel.value)
        : null;
      this.patch(
        res
          ? { result: res, mode: 'results', clarifying: false }
          : { mode: 'scoping', clarifying: false }
      );
    } else if (this.ui.value.clarifying) {
      this.patch({ clarifying: false });
    }
    this.watchlist?.unmount();
    this.watchlist = this.bodyEl = undefined;
  }
  saveState(): SavedDeepSearchState {
    return serializeState(this.ui.value, this.tel.value, this.bodyEl?.scrollTop ?? 0);
  }
  handleEscape(): boolean {
    if (dismissDegradedPopover()) {
      return true;
    }
    if (!this.watchlist?.isOpen()) {
      return false;
    }
    this.watchlist.close();
    return true;
  }
  onDocumentMutated(docId: string, deleted?: boolean) {
    if (deleted) {
      this.syncInLib('', false, docId);
      this.watchlist?.syncPaperInLibrary('', false, docId);
    }
  }
}
