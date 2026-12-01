import { signal } from '@preact/signals';
import {
  indexCellsByDoc,
  type ReviewExportFormat,
  type ReviewExtractMode
} from '../../shared/review-types.js';
import type { DocMeta, DocumentInfo } from '../../shared/types.js';
import { message, readerLabel as t, toast } from '../ui.js';
import { researchText as rt } from './labels.js';
import { reviewCellDraftKey, ReviewCellDraftStore } from './review-cell-drafts.js';
import type { ReviewColumnPicker } from './review-column-picker.js';
import type { ReviewDesignUndoController } from './review-design-undo.js';
import { ReviewStepMemory } from './review-step.js';
import * as H from './review-table-helpers.js';
import * as O from './review-table-ops.js';
import type { ReviewTriageBar, ReviewTriageStep } from './review-triage-bar.js';
import { asSavedState, type ResearchOpenContext, type ResearchShellContext } from './state.js';

export type { InspectorTarget, ReviewPaperAction } from './review-table-helpers.js';
export { cellKey } from './review-table-helpers.js';

export class ReviewTableStore implements O.OpsCtx {
  readonly ui = signal<H.ReviewUiState>(H.emptyReviewUi());
  readonly view = signal<H.ReviewViewSnapshot | null>(null);
  readonly isMobile = signal(false);
  readonly focusScreen = signal<{ docId: string; seq: number } | null>(null);
  readonly drafts = new ReviewCellDraftStore();
  shell?: ResearchShellContext;
  triage?: ReviewTriageBar;
  designUndo?: ReviewDesignUndoController;
  colPicker?: ReviewColumnPicker;
  bodyEl?: HTMLElement;
  topEl?: HTMLElement;
  contentEl?: HTMLElement;
  pendingScroll: { top: number; left: number } | null = null;
  private readonly stepMem = new ReviewStepMemory();
  private lastOpenCtx?: ResearchOpenContext;
  private mounted = false;
  private mountSeq = 0;
  private abortCtrl: AbortController | null = null;
  private events: AbortController | null = null;

  alive = (seq = this.mountSeq) => this.mounted && seq === this.mountSeq;
  seq = () => this.mountSeq;
  patch = (p: Partial<H.ReviewUiState>) => void (this.ui.value = { ...this.ui.value, ...p });
  isBusy = () => this.ui.value.running || this.ui.value.bulkBusy || this.ui.value.designSaving;
  bumpDraft = () => this.patch({ draftTick: this.ui.value.draftTick + 1 });
  isDirtyCell = (d: string, c: string) =>
    Boolean(
      this.ui.value.table && this.drafts.isDirty(reviewCellDraftKey(this.ui.value.table.id, d, c))
    );
  visibleDocs = () => {
    const { docs } = this.ui.value;
    const tag = this.triage?.hasBatch() ? '' : this.shell?.activeTopic();
    const f = tag ? docs.filter(d => d.meta?.tags?.includes(tag)) : docs;
    return f.length ? f : docs;
  };
  activeIds = () =>
    this.ui.value.step === 'screening'
      ? (this.view.value?.scope.screeningIds ?? [])
      : (this.view.value?.scope.authorizedIds ?? []);
  pilotIds = () => this.view.value?.scope.pilotIds ?? [];
  emptyScopeMsg = () =>
    this.ui.value.docs.length
      ? (this.triage?.emptyMessage(this.visibleDocs().length) ?? rt.triageNoMatches())
      : t('No papers in library to process.', '文献库中暂无可处理的文献。');
  inspectorTarget = () => H.resolveInspectorTarget(this.ui.value);
  inspectedPaper = () => {
    const { inspectorOpen, selectedPaperId, docs } = this.ui.value;
    return inspectorOpen && selectedPaperId
      ? (docs.find(d => d.id === selectedPaperId) ?? null)
      : null;
  };
  syncBusy = () => {
    this.triage?.setBusy(this.isBusy());
    if (this.ui.value.exportMenuOpen && (this.isBusy() || !this.activeIds().length)) {
      this.patch({ exportMenuOpen: false });
    }
  };
  startBatch = (ctrl: AbortController) => {
    const seq = this.mountSeq;
    this.abortCtrl = ctrl;
    this.designUndo?.clear(false);
    this.colPicker?.close();
    return () => this.alive(seq) && this.abortCtrl === ctrl;
  };
  endBatch = (ctrl: AbortController) => {
    if (this.abortCtrl === ctrl) {
      this.abortCtrl = null;
      this.patch({ running: false });
      if (this.mounted) {
        this.syncBusy();
      }
    }
  };
  entryStep = (id: string, ctx?: ResearchOpenContext) => this.stepMem.resolveEntry(id, ctx);
  refreshView = () => {
    const s = this.ui.value;
    if (!s.table || !this.triage) {
      this.view.value = null;
      return;
    }
    const allDocs = this.visibleDocs();
    const cellsByDoc = indexCellsByDoc([...s.cells.values()]);
    const res = this.triage.computeView(allDocs, s.step, s.table, cellsByDoc, s.snippets);
    const sections =
      s.step === 'screening'
        ? H.buildScreeningSections(res.scope, res.pageItems, res.screenFilter)
        : [];
    const np = H.validateInspectorOpen(s);
    if (s.step === 'screening') {
      const ord = sections.flatMap(sec => sec.items);
      this.triage.setVisibleOrder(ord.map(x => x.doc.id));
      if (!s.activeScreenDocId || !ord.some(x => x.doc.id === s.activeScreenDocId)) {
        np.activeScreenDocId = (ord.find(x => !x.status.manualOverride) ?? ord[0])?.doc.id ?? '';
      }
    }
    if (Object.keys(np).length) {
      this.patch(np);
    }
    this.view.value = { allDocs, pageItems: res.pageItems, scope: res.scope, sections };
    this.syncBusy();
  };
  private hasDoc = (id: string) => this.ui.value.docs.some(d => d.id === id);
  openCell = (docId: string, colId: string) =>
    this.ui.value.table &&
    this.hasDoc(docId) &&
    this.patch({ selectedPaperId: null, selected: { docId, colId }, inspectorOpen: true });
  moveCellFocus = (docId: string, colId: string) => {
    const clear = this.ui.value.inspectorOpen ? { selectedPaperId: null } : {};
    this.patch({ selected: { docId, colId }, ...clear });
  };
  openPaper = (docId: string) =>
    this.hasDoc(docId) &&
    this.patch({ selected: null, selectedPaperId: docId, inspectorOpen: true });
  closeInspector = () => this.patch({ inspectorOpen: false, selectedPaperId: null });
  openColPicker = () => {
    const tbl = this.ui.value.table;
    if (tbl) {
      this.designUndo?.clear(false);
      this.colPicker?.open(
        tbl.columns.map(c => c.id),
        tbl.preset
      );
    }
  };
  switchStep = (next: ReviewTriageStep) => {
    const s = this.ui.value;
    if (s.step === next) {
      return;
    }
    if (s.table) {
      this.stepMem.save(s.table.id, next);
    }
    this.designUndo?.clear(false);
    this.triage?.clearSelection();
    this.patch({ step: next, selected: null, selectedPaperId: null, inspectorOpen: false });
    this.refreshView();
  };
  setThresholdPreview = (threshold: number) => {
    if (this.ui.value.table) {
      this.patch({ table: { ...this.ui.value.table, threshold } });
      this.refreshView();
    }
  };
  doExport = (fmt: ReviewExportFormat, customIds?: string[]) => {
    this.patch({ exportMenuOpen: false });
    const [tbl, ids] = [this.ui.value.table, customIds ?? this.activeIds()];
    if (tbl && ids.length) {
      H.opExport(tbl.id, fmt, ids);
    } else if (tbl) {
      toast(this.emptyScopeMsg());
    }
  };
  stopRunning = () => this.abortCtrl?.abort();
  saveTablePatch = (p: H.TablePatch, reload = false) => O.opSavePatch(this, p, reload);
  setManualCell = (d: string, c: string, v?: string, r?: string, sync = true, hv?: boolean) =>
    O.opSetCell(this, d, c, v, r, sync, hv);
  runBatch = (k: 'screen' | 'extract', m: ReviewExtractMode = 'all', ex: H.BatchExtra = {}) =>
    O.opBatch(this, k, m, ex);
  saveAndNext = () => O.opSaveAndNext(this);
  jumpToPaper = (docId: string, page: number, quote?: string) =>
    void this.shell?.inspectInReader({ docId, page, quote }).catch(e => toast(message(e)));
  runPaperAction = (action: H.ReviewPaperAction, doc: DocumentInfo) =>
    H.opPaperAction(this.shell, action, doc);
  attachFloatBar = (el: HTMLElement | null, doc: DocumentInfo) =>
    void (el && this.shell?.paperFloatBar?.attach(el, { doc, inLibrary: true }));
  onTagsUpdated = (docId: string, meta: DocMeta) => {
    const docs = this.ui.value.docs.map(d => (d.id === docId ? { ...d, meta } : d));
    this.patch({ docs });
    this.shell?.syncActiveDocMeta?.(docId, meta);
    this.triage?.syncTags(docs, this.ui.value.topics);
    this.refreshView();
  };
  mount(ctx: ResearchShellContext, initialState?: unknown): Promise<void> {
    this.mounted = true;
    const seq = ++this.mountSeq;
    this.shell = ctx;
    this.events = new AbortController();
    const sig = this.events.signal;
    const mql = window.matchMedia('(max-width: 700px)');
    this.isMobile.value = mql.matches;
    mql.addEventListener('change', e => (this.isMobile.value = e.matches), { signal: sig });
    document.addEventListener(
      'pointerdown',
      e => {
        const w = this.topEl?.querySelector('.rt-export-wrap');
        if (this.ui.value.exportMenuOpen && !(e.target instanceof Node && w?.contains(e.target))) {
          this.patch({ exportMenuOpen: false });
        }
      },
      { signal: sig }
    );
    O.attachControllers(this);
    const saved = asSavedState<H.SavedReviewState>(initialState);
    const openCtx = ctx.openContext();
    const fresh = !saved && openCtx && openCtx !== this.lastOpenCtx ? openCtx : undefined;
    if (fresh) {
      this.lastOpenCtx = fresh;
      if (fresh.docIds?.length) {
        this.triage?.setBatchDocIds(fresh.docIds);
      }
    }
    return this.finishMount(seq, saved, fresh);
  }
  private async finishMount(seq: number, saved?: H.SavedReviewState, fresh?: ResearchOpenContext) {
    try {
      await O.opLoad(this, false, fresh, !saved);
    } catch (e) {
      if (this.alive(seq)) {
        this.patch({ statusMsg: message(e) });
        toast(message(e));
      }
    }
    if (!this.alive(seq)) {
      return;
    }
    if (saved) {
      this.designUndo?.clear(false);
      this.triage?.restoreState(saved.triage);
      this.pendingScroll = { top: saved.scrollTop ?? 0, left: saved.scrollLeft ?? 0 };
      const step = this.stepMem.resolveRestored(saved.step, this.ui.value.table?.id);
      this.patch(H.restoreSavedPatch(this.ui.value, saved, step));
      this.refreshView();
    } else if (fresh?.docId) {
      void this.runBatch('extract', 'reextract', { docId: fresh.docId, docIds: [fresh.docId] });
    }
  }
  unmount() {
    this.mounted = false;
    ++this.mountSeq;
    this.events?.abort();
    this.abortCtrl?.abort();
    this.designUndo?.clear(false);
    this.triage?.abort();
    this.colPicker?.close(false);
    this.events = this.abortCtrl = this.pendingScroll = null;
    this.designUndo = this.triage = this.colPicker = undefined;
    this.bodyEl = this.topEl = this.contentEl = undefined;
    this.view.value = null;
    this.patch({ running: false, bulkBusy: false, designSaving: false, exportMenuOpen: false });
  }
  saveState(): H.SavedReviewState {
    const s = this.ui.value;
    const tw = this.bodyEl?.querySelector('.rt-table-wrap');
    return {
      step: s.step,
      selected: s.selected ? { ...s.selected } : null,
      selectedPaperId: s.selectedPaperId,
      inspectorOpen: s.inspectorOpen,
      activeScreenDocId: s.activeScreenDocId,
      scrollTop: this.bodyEl?.scrollTop ?? 0,
      scrollLeft: tw?.scrollLeft ?? 0,
      triage: this.triage?.saveState()
    };
  }
  handleEscape(): boolean {
    if (this.designUndo?.isOpen()) {
      this.designUndo.clear(true);
      return true;
    }
    if (this.ui.value.exportMenuOpen) {
      this.patch({ exportMenuOpen: false });
      const btn = this.topEl?.querySelector<HTMLButtonElement>('.rt-export-toggle');
      btn?.focus({ preventScroll: true });
      return true;
    }
    if (this.colPicker?.isOpen()) {
      this.colPicker.close();
      return true;
    }
    if (this.ui.value.inspectorOpen) {
      this.closeInspector();
      return true;
    }
    return false;
  }
  onDocumentMutated(docId: string, deleted?: boolean) {
    if (!this.mounted) {
      return;
    }
    if (deleted) {
      this.drafts.discardDoc(docId);
      const s = this.ui.value;
      if (s.selected?.docId === docId || s.selectedPaperId === docId) {
        this.patch({ inspectorOpen: false, selected: null, selectedPaperId: null });
      }
    }
    void O.opLoad(this, true).catch(() => undefined);
  }
}
