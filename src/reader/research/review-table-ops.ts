import type { Signal } from '@preact/signals';
import type {
  ExtractionCell,
  ReviewDecision,
  ReviewExportFormat,
  ReviewExtractMode
} from '../../shared/review-types.js';
import { api, message, readerLabel as t, toast } from '../ui.js';
import { researchText as rt } from './labels.js';
import { isAbortError } from './paper-intake.js';
import { ReviewColumnPicker } from './review-column-picker.js';
import { ReviewDesignUndoController } from './review-design-undo.js';
import * as H from './review-table-helpers.js';
import { ReviewTriageBar, type ReviewTriageStep } from './review-triage-bar.js';
import type { ResearchOpenContext } from './state.js';

export interface OpsCtx {
  readonly ui: Signal<H.ReviewUiState>;
  readonly view: Signal<H.ReviewViewSnapshot | null>;
  readonly focusScreen: Signal<{ docId: string; seq: number } | null>;
  triage?: ReviewTriageBar;
  designUndo?: ReviewDesignUndoController;
  colPicker?: ReviewColumnPicker;
  topEl?: HTMLElement;
  contentEl?: HTMLElement;
  patch: (p: Partial<H.ReviewUiState>) => void;
  alive: (seq?: number) => boolean;
  seq: () => number;
  refreshView: () => void;
  syncBusy: () => void;
  activeIds: () => string[];
  emptyScopeMsg: () => string;
  startBatch: (ctrl: AbortController) => () => boolean;
  endBatch: (ctrl: AbortController) => void;
  entryStep: (id: string, ctx?: ResearchOpenContext) => ReviewTriageStep;
  switchStep: (step: ReviewTriageStep) => void;
  doExport: (fmt: ReviewExportFormat, ids?: string[]) => void;
}

const applyCells = (
  h: OpsCtx,
  cells: readonly ExtractionCell[],
  extra?: Partial<H.ReviewUiState>
) => {
  h.patch({ cells: H.mergeCells(h.ui.value.cells, cells), ...extra });
  h.refreshView();
};
const errToast = (h: OpsCtx, seq: number, e: unknown) => {
  if (h.alive(seq)) {
    toast(message(e));
  }
};

export function attachControllers(h: OpsCtx) {
  h.designUndo = new ReviewDesignUndoController({
    getTable: () => h.ui.value.table,
    getCells: () => h.ui.value.cells.values(),
    isBusy: () => h.ui.value.running || h.ui.value.bulkBusy,
    savePatch: (p, r) => opSavePatch(h, p, r),
    syncBusy: () => {
      h.patch({ designSaving: Boolean(h.designUndo?.isSaving()) });
      h.syncBusy();
    },
    findTrigger: (k, id) =>
      (k === 'column' ? h.contentEl : h.topEl)?.querySelector<HTMLButtonElement>(
        `[data-${k === 'column' ? 'col' : 'crit'}-del-id="${CSS.escape(id)}"]`
      ) ?? null
  });
  h.triage = new ReviewTriageBar({
    onChange: h.refreshView,
    onBulkDecision: (ids, dec) => opBulkDecision(h, ids, dec),
    onBulkScreen: ids => opBatch(h, 'screen', 'all', { docIds: ids }),
    onBulkExtract: ids => opBatch(h, 'extract', 'all', { docIds: ids }),
    onBulkExport: (ids, fmt) => h.doExport(fmt, ids),
    onRerank: (topic, ids, s) => api('review.rerank', { topic, docIds: ids }, false, s),
    onGoScreening: () => h.switchStep('screening')
  });
  h.colPicker = new ReviewColumnPicker(
    col => {
      const tbl = h.ui.value.table;
      return tbl ? opSavePatch(h, { columns: [...tbl.columns, col] }) : Promise.resolve(false);
    },
    preset => opSavePatch(h, { preset }, preset !== 'custom')
  );
}

async function reloadCells(h: OpsCtx, seq: number) {
  const tbl = h.ui.value.table;
  if (!tbl) {
    return;
  }
  const got = await api('review.get', { tableId: tbl.id });
  if (h.alive(seq)) {
    const sn = got.snippets ? { snippets: new Map(Object.entries(got.snippets)) } : {};
    h.patch({ table: got.table, cells: H.toCellMap(got.cells), ...sn });
  }
}

export async function opLoad(h: OpsCtx, keep = false, ctx?: ResearchOpenContext, resolve = false) {
  const [seq, id] = [h.seq(), ctx?.tableId ?? h.ui.value.table?.id];
  const [lib, rev, top] = await Promise.all([
    api('library.list', {}),
    api('review.get', id ? { tableId: id } : {}),
    api('topics.list', {}).catch(() => ({ topics: [] }))
  ]);
  if (!h.alive(seq)) {
    return;
  }
  h.triage?.syncTags(lib.docs, top.topics);
  h.patch({
    docs: lib.docs,
    table: rev.table,
    topics: top.topics,
    cells: H.toCellMap(rev.cells),
    snippets: new Map(Object.entries(rev.snippets ?? {})),
    step: resolve ? h.entryStep(rev.table.id, ctx) : h.ui.value.step,
    ...(keep ? {} : { statusMsg: '' })
  });
  h.refreshView();
}

async function opBulkDecision(h: OpsCtx, docIds: string[], decision: ReviewDecision) {
  const s = h.ui.value;
  if (!s.table || !docIds.length || s.running || s.bulkBusy) {
    return;
  }
  const seq = h.seq();
  h.patch({ bulkBusy: true });
  h.syncBusy();
  try {
    const res = await api('review.bulkSetCell', {
      tableId: s.table.id,
      docIds,
      colId: '__screen__',
      value: decision
    });
    if (h.alive(seq)) {
      h.triage?.clearSelection();
      applyCells(h, res.cells);
      toast(rt.triageBulkUpdated(res.updatedCount));
    }
  } catch (e) {
    errToast(h, seq, e);
  } finally {
    h.patch({ bulkBusy: false });
    if (h.alive(seq)) {
      h.syncBusy();
    }
  }
}

export async function opSavePatch(h: OpsCtx, patch: H.TablePatch, reload = false) {
  const s = h.ui.value;
  if (!h.alive() || !s.table || s.running || s.bulkBusy) {
    return false;
  }
  const seq = h.seq();
  try {
    const { table } = await api('review.saveTable', { id: s.table.id, ...patch });
    if (!h.alive(seq)) {
      return false;
    }
    h.patch({ table });
    if (reload) {
      await reloadCells(h, seq);
    }
    if (h.alive(seq)) {
      h.refreshView();
      return true;
    }
    return false;
  } catch (e) {
    errToast(h, seq, e);
    return false;
  }
}

export async function opSetCell(
  h: OpsCtx,
  docId: string,
  colId: string,
  value?: string,
  reasoning?: string,
  sync = true,
  humanVerified?: boolean
) {
  const tbl = h.ui.value.table;
  if (!tbl) {
    return;
  }
  const seq = h.seq();
  const { cell } = await api('review.setCell', {
    tableId: tbl.id,
    docId,
    colId,
    value,
    reasoning,
    humanVerified
  });
  if (!h.alive(seq)) {
    return;
  }
  h.patch({ cells: H.mergeCells(h.ui.value.cells, [cell]) });
  if (value !== undefined && colId.startsWith('screen:')) {
    await reloadCells(h, seq);
  }
  if (sync && h.alive(seq)) {
    h.refreshView();
  }
}

export async function opBatch(
  h: OpsCtx,
  kind: 'screen' | 'extract',
  mode: ReviewExtractMode = 'all',
  ex: H.BatchExtra = {}
) {
  const s = h.ui.value;
  if (!s.table || s.running || s.bulkBusy) {
    return;
  }
  const fb =
    kind === 'extract' && mode === 'pilot' ? (h.view.value?.scope.pilotIds ?? []) : h.activeIds();
  const list = ex.docIds ?? (ex.docId ? [ex.docId] : fb);
  if (!list.length) {
    toast(h.emptyScopeMsg());
    return;
  }
  if (kind === 'screen' && !s.table.criteria.length) {
    h.patch({ toolsOpen: true });
    toast(t('Add at least one screening criterion first.', '请先添加至少一条筛选条件。'));
    return;
  }
  const [seq, ctrl] = [h.seq(), new AbortController()];
  const isCur = h.startBatch(ctrl);
  const start =
    kind === 'screen'
      ? t(`Screening 0 / ${list.length} papers…`, `正在筛选 0 / ${list.length} 篇…`)
      : t('Extracting…', '正在提取…');
  h.patch({ running: true, statusMsg: start });
  h.syncBusy();
  const onDelta = (raw: string) => {
    const d = isCur() ? H.parseDelta(kind, raw) : null;
    if (d) {
      const msg = d.statusMsg ? { statusMsg: d.statusMsg } : {};
      applyCells(h, d.cells ?? [], msg);
    }
  };
  try {
    const res = await H.streamReviewBatch(kind, s.table.id, mode, list, ex, onDelta, ctrl.signal);
    if (isCur()) {
      applyCells(h, res.cells, { statusMsg: H.batchDoneText(res) });
    }
  } catch (err) {
    if (!isCur()) {
      return;
    }
    if (isAbortError(err)) {
      h.patch({ statusMsg: t('Stopped — completed results kept.', '已停止，已保留已完成结果。') });
      void reloadCells(h, seq)
        .then(() => h.alive(seq) && h.refreshView())
        .catch(() => undefined);
    } else {
      h.patch({ statusMsg: message(err) });
      toast(message(err));
    }
  } finally {
    h.endBatch(ctrl);
  }
}

export async function opSaveAndNext(h: OpsCtx) {
  const [s, ordered] = [h.ui.value, h.view.value?.scope.screeningDocs ?? []];
  if (!s.table || s.running || s.bulkBusy || !ordered.length) {
    return;
  }
  const seq = h.seq();
  const cur =
    ordered.find(x => x.doc.id === s.activeScreenDocId) ??
    ordered.find(x => !x.status.manualOverride) ??
    ordered[0];
  if (!cur.status.manualOverride && cur.status.decision) {
    await opSetCell(h, cur.doc.id, '__screen__', cur.status.decision);
  }
  if (!h.alive(seq)) {
    return;
  }
  const list = h.view.value?.scope.screeningDocs ?? [];
  const i = list.findIndex(x => x.doc.id === cur.doc.id);
  const ring = [...list.slice(i + 1), ...list.slice(0, Math.max(0, i))];
  const nextId = ring.find(x => x.doc.id !== cur.doc.id && !x.status.manualOverride)?.doc.id;
  if (!nextId) {
    h.patch({ activeScreenDocId: '' });
    toast(t('All papers reviewed.', '已审阅全部文献。'));
    return;
  }
  h.patch({ activeScreenDocId: nextId });
  h.focusScreen.value = { docId: nextId, seq: (h.focusScreen.value?.seq ?? 0) + 1 };
}
