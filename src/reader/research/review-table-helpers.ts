import type { ResolvedReviewScope } from '../../shared/review-scope.js';
import type {
  ExtractionCell,
  ReviewBatchResult,
  ReviewExportFormat,
  ReviewExtractMode,
  ReviewScreeningStatus,
  ReviewTable
} from '../../shared/review-types.js';
import type { DocumentInfo, TopicRecord } from '../../shared/types.js';
import { api, apiStream, downloadFile, message, readerLabel as t, toast } from '../ui.js';
import { researchText as rt } from './labels.js';
import { reviewColLabel } from './review-cell-status.js';
import type { ReviewTriageStep, SavedTriageState } from './review-triage-bar.js';
import type { ResearchShellContext } from './state.js';

export type ReviewPaperAction = 'read' | 'ask-ai' | 'citations' | 'citation-map';
export type TablePatch = Partial<
  Pick<ReviewTable, 'preset' | 'columns' | 'criteria' | 'strictCriterion' | 'threshold'>
>;
export type BatchExtra = { docId?: string; colId?: string; docIds?: string[]; force?: boolean };
export type SavedReviewState = {
  step: ReviewTriageStep;
  selected: { docId: string; colId: string } | null;
  selectedPaperId: string | null;
  inspectorOpen: boolean;
  activeScreenDocId: string;
  scrollTop: number;
  scrollLeft: number;
  triage?: SavedTriageState;
};

export const emptyReviewUi = () => ({
  step: 'screening' as ReviewTriageStep,
  table: null as ReviewTable | null,
  docs: [] as DocumentInfo[],
  topics: [] as TopicRecord[],
  cells: new Map<string, ExtractionCell>(),
  snippets: new Map<string, string>(),
  selected: null as { docId: string; colId: string } | null,
  selectedPaperId: null as string | null,
  inspectorOpen: false,
  activeScreenDocId: '',
  statusMsg: '',
  running: false,
  bulkBusy: false,
  designSaving: false,
  toolsOpen: false,
  exportMenuOpen: false,
  draftTick: 0
});
export type ReviewUiState = ReturnType<typeof emptyReviewUi>;
export type InspectorTarget = NonNullable<ReturnType<typeof resolveInspectorTarget>>;
export type ReviewViewSnapshot = {
  allDocs: DocumentInfo[];
  pageItems: DocumentInfo[];
  scope: ResolvedReviewScope;
  sections: ReturnType<typeof buildScreeningSections>;
};

const PARTS: readonly [ReviewScreeningStatus, string, () => string][] = [
  ['yes', 'included', () => t('Included', '已纳入')],
  ['maybe', 'maybe', () => t('Maybe', '待定')],
  ['unscreened', 'unscreened', () => rt.triageUnscreened()],
  ['no', 'excluded', () => t('Excluded', '已排除')]
];
export const cellKey = (d: string, c: string) => `${d}\0${c}`;
export const toCellMap = (xs: readonly ExtractionCell[]) =>
  new Map(xs.map(c => [cellKey(c.docId, c.colId), c]));
export const mergeCells = (
  base: ReadonlyMap<string, ExtractionCell>,
  xs: readonly ExtractionCell[]
) => new Map([...base, ...xs.map(c => [cellKey(c.docId, c.colId), c] as const)]);

function hasCol(tbl: ReviewTable | null, cid: string) {
  if (cid === '__screen__') {
    return true;
  }
  if (!tbl) {
    return false;
  }
  return cid.startsWith('screen:')
    ? tbl.criteria.some(c => `screen:${c.id}` === cid)
    : tbl.columns.some(c => c.id === cid);
}

function colLabelFor(tbl: ReviewTable, cid: string) {
  if (cid === '__screen__') {
    return t('Overall Screening', '综合筛选结论');
  }
  if (cid.startsWith('screen:')) {
    return tbl.criteria.find(c => `screen:${c.id}` === cid)?.label ?? cid.slice(7);
  }
  const col = tbl.columns.find(c => c.id === cid);
  return col ? reviewColLabel(col) : cid;
}

export function resolveInspectorTarget(s: ReviewUiState) {
  const { selected: sel, table: tbl } = s;
  if (!s.inspectorOpen || !sel || !tbl || !hasCol(tbl, sel.colId)) {
    return null;
  }
  const doc = s.docs.find(d => d.id === sel.docId);
  if (!doc) {
    return null;
  }
  const { colId } = sel;
  const isScreening = colId === '__screen__' || colId.startsWith('screen:');
  return {
    tableId: tbl.id,
    doc,
    colId,
    colLabel: colLabelFor(tbl, colId),
    isScreening,
    cell: s.cells.get(cellKey(doc.id, colId))
  };
}

export const buildScreeningSections = (
  scope: ResolvedReviewScope,
  pageItems: readonly DocumentInfo[],
  filter: string
) => {
  const set = new Set(pageItems.map(d => d.id));
  return PARTS.map(([key, part, label]) => ({
    key,
    part,
    title: label(),
    items: scope.byStatus[key].filter(x => set.has(x.doc.id))
  })).filter(sec => (filter === 'all' ? sec.items.length > 0 : filter === sec.key));
};

export function validateInspectorOpen(s: ReviewUiState): Partial<ReviewUiState> {
  if (!s.inspectorOpen) {
    return {};
  }
  const hasDoc = (id: string) => s.docs.some(d => d.id === id);
  if (s.selectedPaperId && !hasDoc(s.selectedPaperId)) {
    return { inspectorOpen: false, selectedPaperId: null };
  }
  if (s.selected && (!hasDoc(s.selected.docId) || !hasCol(s.table, s.selected.colId))) {
    return { inspectorOpen: false, selected: null };
  }
  return {};
}

export function restoreSavedPatch(
  s: ReviewUiState,
  sv: SavedReviewState,
  step: ReviewTriageStep
): Partial<ReviewUiState> {
  const [sel, pid] = [sv.selected ? { ...sv.selected } : null, sv.selectedPaperId ?? null];
  const openP = Boolean(sv.inspectorOpen && pid && s.docs.some(d => d.id === pid));
  const openC = Boolean(!openP && sv.inspectorOpen && sel && hasCol(s.table, sel.colId));
  return {
    step,
    selected: openP ? null : sel,
    selectedPaperId: openP ? pid : null,
    inspectorOpen: openP || openC,
    activeScreenDocId: sv.activeScreenDocId ?? ''
  };
}

export function batchDoneText(r: ReviewBatchResult) {
  if (r.processedDocs === 0 && r.skippedDocs > 0) {
    return t('All target cells already extracted.', '目标单元格已全部完成。');
  }
  const [ok, fail] = [r.processedDocs, r.failedDocs];
  return fail
    ? t(`Done: ${ok} ok, ${fail} failed.`, `完成：${ok} 篇成功，${fail} 篇失败。`)
    : t(`Completed ${ok} paper(s).`, `已完成 ${ok} 篇文献处理。`);
}

export function parseDelta(kind: 'screen' | 'extract', raw: string) {
  try {
    const d = JSON.parse(raw) as {
      processedDocs?: number;
      totalDocs?: number;
      cells?: ExtractionCell[];
    };
    const [p, tot] = [d.processedDocs, d.totalDocs];
    const lbl =
      kind === 'screen'
        ? t(`Screened ${p} / ${tot} papers…`, `已筛选 ${p} / ${tot} 篇…`)
        : t(`Extracted ${p} / ${tot} papers…`, `已提取 ${p} / ${tot} 篇…`);
    return {
      cells: Array.isArray(d.cells) ? d.cells : undefined,
      statusMsg: typeof p === 'number' && typeof tot === 'number' ? lbl : undefined
    };
  } catch {
    return null;
  }
}

export function streamReviewBatch(
  kind: 'screen' | 'extract',
  tableId: string,
  mode: ReviewExtractMode,
  list: string[],
  ex: BatchExtra,
  onDelta: (raw: string) => void,
  sig: AbortSignal
) {
  const force = ex.force || undefined;
  if (kind === 'screen') {
    return apiStream('review.screen', { tableId, docIds: list, force }, onDelta, sig);
  }
  const docIds = ex.docId ? undefined : list;
  return apiStream(
    'review.extract',
    { tableId, mode, docId: ex.docId, docIds, colId: ex.colId, force },
    onDelta,
    sig
  );
}

export function opExport(tableId: string, format: ReviewExportFormat, docIds: string[]) {
  void api('review.export', { tableId, format, docIds })
    .then(r => {
      downloadFile(r.filename, r.content, r.mime);
      toast(t(`Exported ${r.filename}`, `已导出 ${r.filename}`));
    })
    .catch(e => toast(message(e)));
}

export function opPaperAction(
  shell: ResearchShellContext | undefined,
  action: ReviewPaperAction,
  doc: DocumentInfo
) {
  if (action === 'read' || action === 'ask-ai') {
    const openChat = action === 'ask-ai' || undefined;
    void shell?.inspectInReader({ docId: doc.id, page: 1, openChat }).catch(e => toast(message(e)));
    return;
  }
  const view = action === 'citations' ? 'citations' : 'citation-map';
  shell?.openView(view, action === 'citations' ? { docId: doc.id } : { seedDocId: doc.id });
}
