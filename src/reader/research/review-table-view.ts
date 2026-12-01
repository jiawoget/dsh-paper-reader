import { formatCompactAuthors } from '../../shared/citation-authors.js';
import type { ResolvedReviewScope } from '../../shared/review-scope.js';
import {
  indexCellsByDoc,
  type ExtractionCell,
  type ReviewBatchResult,
  type ReviewDecision,
  type ReviewExportFormat,
  type ReviewExtractMode,
  type ReviewScreeningStatus,
  type ReviewTable
} from '../../shared/review-types.js';
import type { DocumentInfo, TopicRecord } from '../../shared/types.js';
import { api, apiStream, downloadFile, el, icon, message, readerLabel as t, toast } from '../ui.js';
import { infoTip } from './icons.js';
import { researchText } from './labels.js';
import { isAbortError, mkBtn } from './paper-intake.js';
import { reviewCellDraftKey, ReviewCellDraftStore } from './review-cell-drafts.js';
import {
  cellDisplayInfo,
  decisionLabel,
  miniCellBadge,
  renderCellContent,
  reviewColLabel,
  sourceCoverageBadge as srcBadge
} from './review-cell-status.js';
import { ReviewColumnPicker } from './review-column-picker.js';
import { ReviewDesignUndoController } from './review-design-undo.js';
import { ReviewStepMemory } from './review-step.js';
import { ReviewTableInspector, type ReviewPaperAction } from './review-table-inspector.js';
import {
  ReviewTriageBar,
  type ReviewTriageStep,
  type SavedTriageState
} from './review-triage-bar.js';
import {
  asSavedState,
  type ResearchOpenContext,
  type ResearchShellContext,
  type ResearchViewModule
} from './state.js';

interface SavedReviewState {
  step: ReviewTriageStep;
  selected: { docId: string; colId: string } | null;
  selectedPaperId: string | null;
  inspectorOpen: boolean;
  activeScreenDocId: string;
  scrollTop: number;
  scrollLeft: number;
  triage?: SavedTriageState;
}
const cellKey = (docId: string, colId: string) => `${docId}\0${colId}`;
const SCREEN_PARTS: readonly [ReviewScreeningStatus, string, () => string][] = [
  ['yes', 'included', () => t('Included', '已纳入')],
  ['maybe', 'maybe', () => t('Maybe', '待定')],
  ['unscreened', 'unscreened', () => researchText.triageUnscreened()],
  ['no', 'excluded', () => t('Excluded', '已排除')]
];

export function createReviewTableView(): ResearchViewModule {
  let lastOpenCtx: ResearchOpenContext | undefined;
  let mounted = false;
  let mountSeq = 0;
  let running = false;
  let bulkBusy = false;
  let step: ReviewTriageStep = 'screening';
  let shell: ResearchShellContext | undefined;
  let table: ReviewTable | null = null;
  let docs: DocumentInfo[] = [];
  let topics: TopicRecord[] = [];
  let activeScope: ResolvedReviewScope | null = null;
  let cells = new Map<string, ExtractionCell>();
  let snippets = new Map<string, string>();
  let selected: { docId: string; colId: string } | null = null;
  let selectedPaperId: string | null = null;
  let activeScreenDocId = '';
  let statusMsg = '';
  let abortCtrl: AbortController | null = null;
  let events: AbortController | null = null;
  const drafts = new ReviewCellDraftStore();
  const stepMem = new ReviewStepMemory();
  const isDirtyCell = (docId: string, colId: string) =>
    Boolean(table && drafts.isDirty(reviewCellDraftKey(table.id, docId, colId)));
  let splitEl: HTMLElement | null = null;
  let topEl: HTMLElement | null = null;
  let subBarEl: HTMLElement | null = null;
  let bodyEl: HTMLElement | null = null;
  let contentEl: HTMLElement | null = null;
  let progressEl: HTMLElement | null = null;
  let exportMenuEl: HTMLElement | null = null;
  let stopBtn: HTMLButtonElement | null = null;
  let toolsToggleEl: HTMLButtonElement | null = null;
  let exportBtn: HTMLButtonElement | null = null;
  let exportToggleBtn: HTMLButtonElement | null = null;
  let pilotBtn: HTMLButtonElement | null = null;
  let allBtn: HTMLButtonElement | null = null;
  let screenRunBtn: HTMLButtonElement | null = null;
  let saveNextBtn: HTMLButtonElement | null = null;
  let stepBtns = new Map<ReviewTriageStep, HTMLButtonElement>();
  let inspector: ReviewTableInspector | null = null;
  let colPicker: ReviewColumnPicker | null = null;
  let triage: ReviewTriageBar | null = null;
  let designUndo: ReviewDesignUndoController | null = null;

  const visibleDocs = () => {
    if (triage?.hasBatch()) {
      return docs;
    }
    const tag = shell?.activeTopic();
    const f = tag ? docs.filter(d => d.meta?.tags?.includes(tag)) : docs;
    return f.length ? f : docs;
  };
  const activeIds = () =>
    step === 'screening' ? (activeScope?.screeningIds ?? []) : (activeScope?.authorizedIds ?? []);
  const pilotIds = () => activeScope?.pilotIds ?? [];
  const emptyScopeMsg = () =>
    docs.length
      ? (triage?.emptyMessage(visibleDocs().length) ?? researchText.triageNoMatches())
      : t('No papers in library to process.', '文献库中暂无可处理的文献。');
  const mergeCells = (list: readonly ExtractionCell[]) => {
    for (const c of list) {
      cells.set(cellKey(c.docId, c.colId), c);
    }
  };
  const setStatus = (text: string) => {
    statusMsg = text;
    if (progressEl) {
      progressEl.textContent = text;
    }
  };
  const setBody = (...nodes: Node[]) => {
    contentEl?.replaceChildren(...nodes);
  };
  const setExportMenu = (open: boolean) => {
    if (exportMenuEl) {
      exportMenuEl.hidden = !open;
    }
    exportToggleBtn?.setAttribute('aria-expanded', String(open));
  };
  const hasCol = (colId: string) =>
    colId === '__screen__' ||
    Boolean(
      table &&
      (colId.startsWith('screen:')
        ? table.criteria.some(c => `screen:${c.id}` === colId)
        : table.columns.some(c => c.id === colId))
    );
  const syncRunning = () => {
    const busy = running || bulkBusy || Boolean(designUndo?.isSaving());
    const curIds = activeIds();
    const pIds = pilotIds();
    const tip = curIds.length ? '' : emptyScopeMsg();
    if (stopBtn) {
      stopBtn.hidden = !running;
    }
    for (const [b, dis, lbl, ttl] of [
      [
        pilotBtn,
        !pIds.length,
        researchText.triagePilotN(pIds.length),
        pIds.length ? '' : emptyScopeMsg()
      ],
      [allBtn, !curIds.length, researchText.triageRunAllN(curIds.length), tip],
      [screenRunBtn, !curIds.length, undefined, tip],
      [saveNextBtn, !curIds.length],
      [exportBtn, !curIds.length, undefined, tip],
      [exportToggleBtn, !curIds.length]
    ] as const) {
      if (!b) {
        continue;
      }
      if (lbl !== undefined) {
        b.textContent = lbl;
      }
      b.disabled = busy || dis;
      if (ttl !== undefined) {
        b.title = ttl;
      }
    }
    if (exportToggleBtn?.disabled) {
      setExportMenu(false);
    }
    for (const host of [subBarEl, contentEl]) {
      for (const b of host?.querySelectorAll<HTMLButtonElement>(
        '.rt-add-col-btn, .rt-add-col-m, .rt-col-del, .rt-cell-retry, .rt-crit-req, .rt-crit-del, .rt-crit-add, .rt-strict-btn'
      ) ?? []) {
        b.disabled = busy;
      }
    }
    inspector?.setBusy(busy);
    triage?.setBusy(busy);
  };
  const syncSplitAttr = () => {
    if (splitEl) {
      splitEl.dataset.inspectorOpen = String(Boolean(inspector?.isOpen()));
    }
  };
  const colLabelFor = (colId: string) =>
    colId === '__screen__'
      ? { label: t('Overall Screening', '综合筛选结论'), isScreening: true }
      : colId.startsWith('screen:')
        ? {
            label: table?.criteria.find(c => `screen:${c.id}` === colId)?.label ?? colId.slice(7),
            isScreening: true
          }
        : {
            label: (col => (col ? reviewColLabel(col) : colId))(
              table?.columns.find(c => c.id === colId)
            ),
            isScreening: false
          };
  const syncGridSelection = () => {
    if (!bodyEl) {
      return;
    }
    let hasFocus = false;
    for (const btn of bodyEl.querySelectorAll<HTMLButtonElement>('.rt-cell')) {
      const active = Boolean(
        selected && btn.dataset.docId === selected.docId && btn.dataset.colId === selected.colId
      );
      btn.classList.toggle('is-selected', active);
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      if (active) {
        hasFocus = true;
      }
    }
    for (const btn of bodyEl.querySelectorAll<HTMLButtonElement>('.rt-paper-btn')) {
      const active = Boolean(selectedPaperId && btn.dataset.docId === selectedPaperId);
      btn.classList.toggle('is-selected', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (!hasFocus) {
      const first = bodyEl.querySelector<HTMLButtonElement>('.rt-cell');
      if (first) {
        first.tabIndex = 0;
      }
    }
  };
  const syncCellDirty = (docId: string, colId: string) => {
    const dirty = isDirtyCell(docId, colId);
    for (const node of bodyEl?.querySelectorAll<HTMLElement>(
      `[data-doc-id="${CSS.escape(docId)}"][data-col-id="${CSS.escape(colId)}"]`
    ) ?? []) {
      if (dirty) {
        node.dataset.dirty = 'true';
      } else {
        delete node.dataset.dirty;
      }
    }
  };
  const openInspector = (docId: string, colId: string) => {
    const doc = docs.find(d => d.id === docId);
    if (!doc || !inspector || !table) {
      return;
    }
    selectedPaperId = null;
    selected = { docId, colId };
    const meta = colLabelFor(colId);
    inspector.show({
      tableId: table.id,
      doc,
      colId,
      colLabel: meta.label,
      isScreening: meta.isScreening,
      cell: cells.get(cellKey(docId, colId))
    });
    syncSplitAttr();
    syncGridSelection();
  };
  const openPaperDrawer = (docId: string) => {
    const doc = docs.find(d => d.id === docId);
    if (!doc || !inspector) {
      return;
    }
    selected = null;
    selectedPaperId = docId;
    inspector.showPaper(doc, docs, topics);
    syncSplitAttr();
    syncGridSelection();
  };
  const paperBtn = (doc: DocumentInfo) => {
    const btn = el('button', 'rt-paper-btn');
    const m = [formatCompactAuthors(doc.authors, doc.authorList), doc.year]
      .filter(Boolean)
      .join(' · ');
    btn.type = 'button';
    btn.dataset.docId = doc.id;
    btn.title = researchText.paperSummary();
    btn.setAttribute('aria-pressed', String(selectedPaperId === doc.id));
    btn.append(
      el('span', 'rt-paper-title', doc.paperTitle || doc.title),
      ...(m ? [el('span', 'rt-paper-meta', m)] : [])
    );
    btn.addEventListener('click', () => openPaperDrawer(doc.id));
    return btn;
  };
  const syncInspector = () => {
    if (!inspector?.isOpen()) {
      return;
    }
    if (selectedPaperId) {
      if (!docs.some(d => d.id === selectedPaperId)) {
        inspector.close();
        selectedPaperId = null;
      } else {
        openPaperDrawer(selectedPaperId);
      }
    } else if (selected) {
      if (!docs.some(d => d.id === selected!.docId) || !hasCol(selected.colId)) {
        inspector.close();
        selected = null;
      } else {
        openInspector(selected.docId, selected.colId);
      }
    }
  };
  const openColPicker = () => {
    if (!table) {
      return;
    }
    designUndo?.clear(false);
    colPicker?.open(
      table.columns.map(c => c.id),
      table.preset
    );
  };
  const switchStep = (next: ReviewTriageStep) => {
    if (step !== next) {
      step = next;
      if (table) {
        stepMem.save(table.id, next);
      }
      selected = null;
      selectedPaperId = null;
      designUndo?.clear(false);
      triage?.clearSelection();
      inspector?.close();
      renderAll();
    }
  };
  const doExport = (fmt: ReviewExportFormat, customIds?: string[]) => {
    setExportMenu(false);
    if (!table) {
      return;
    }
    const ids = customIds ?? activeIds();
    if (!ids.length) {
      toast(emptyScopeMsg());
      return;
    }
    void api('review.export', { tableId: table.id, format: fmt, docIds: ids })
      .then(r => {
        downloadFile(r.filename, r.content, r.mime);
        toast(t(`Exported ${r.filename}`, `已导出 ${r.filename}`));
      })
      .catch(e => toast(message(e)));
  };
  const reloadCells = async () => {
    if (!table) {
      return;
    }
    const seq = mountSeq;
    const got = await api('review.get', { tableId: table.id });
    if (mounted && seq === mountSeq) {
      table = got.table;
      cells = new Map(got.cells.map(c => [cellKey(c.docId, c.colId), c]));
      if (got.snippets) {
        snippets = new Map(Object.entries(got.snippets));
      }
    }
  };

  async function loadData(
    keepStatus = false,
    freshCtx?: ResearchOpenContext,
    resolveStep = false
  ): Promise<void> {
    const seq = mountSeq;
    const reqId = freshCtx?.tableId ?? table?.id;
    const [libRes, revRes, topRes] = await Promise.all([
      api('library.list', {}),
      api('review.get', reqId ? { tableId: reqId } : {}),
      api('topics.list', {}).catch(() => ({ topics: [] }))
    ]);
    if (!mounted || seq !== mountSeq) {
      return;
    }
    docs = libRes.docs;
    table = revRes.table;
    topics = topRes.topics;
    cells = new Map(revRes.cells.map(c => [cellKey(c.docId, c.colId), c]));
    snippets = new Map(Object.entries(revRes.snippets ?? {}));
    if (resolveStep) {
      step = stepMem.resolveEntry(table.id, freshCtx);
    }
    triage?.syncTags(docs, topics);
    if (!keepStatus) {
      setStatus('');
    }
    renderAll();
    syncInspector();
  }
  async function bulkSetDecision(docIds: string[], decision: ReviewDecision): Promise<void> {
    if (!table || !docIds.length || running || bulkBusy) {
      return;
    }
    const seq = mountSeq;
    bulkBusy = true;
    syncRunning();
    try {
      const res = await api('review.bulkSetCell', {
        tableId: table.id,
        docIds,
        colId: '__screen__',
        value: decision
      });
      if (!mounted || seq !== mountSeq) {
        return;
      }
      mergeCells(res.cells);
      triage?.clearSelection();
      renderBody();
      syncInspector();
      toast(researchText.triageBulkUpdated(res.updatedCount));
    } catch (e) {
      if (mounted && seq === mountSeq) {
        toast(message(e));
      }
    } finally {
      bulkBusy = false;
      if (mounted && seq === mountSeq) {
        syncRunning();
      }
    }
  }
  async function saveTablePatch(
    patch: Partial<
      Pick<ReviewTable, 'preset' | 'columns' | 'criteria' | 'strictCriterion' | 'threshold'>
    >,
    reload = false
  ): Promise<boolean> {
    if (!mounted || !table || running || bulkBusy) {
      return false;
    }
    const seq = mountSeq;
    try {
      table = (await api('review.saveTable', { id: table.id, ...patch })).table;
      if (!mounted || seq !== mountSeq) {
        return false;
      }
      if (reload) {
        await reloadCells();
        if (!mounted || seq !== mountSeq) {
          return false;
        }
      }
      renderAll();
      syncInspector();
      return true;
    } catch (e) {
      if (mounted && seq === mountSeq) {
        toast(message(e));
      }
      return false;
    }
  }
  async function setManualCell(
    docId: string,
    colId: string,
    value?: string,
    reasoning?: string,
    sync = true,
    humanVerified?: boolean
  ): Promise<void> {
    if (!table) {
      return;
    }
    const seq = mountSeq;
    const res = await api('review.setCell', {
      tableId: table.id,
      docId,
      colId,
      ...(value !== undefined ? { value } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(humanVerified !== undefined ? { humanVerified } : {})
    });
    if (!mounted || seq !== mountSeq) {
      return;
    }
    cells.set(cellKey(docId, colId), res.cell);
    if (value !== undefined && colId.startsWith('screen:')) {
      await reloadCells();
    }
    if (sync && mounted && seq === mountSeq) {
      renderBody();
      syncInspector();
    }
  }
  async function runBatch(
    kind: 'screen' | 'extract',
    mode: ReviewExtractMode = 'all',
    extra: { docId?: string; colId?: string; docIds?: string[]; force?: boolean } = {}
  ): Promise<void> {
    if (!table || running || bulkBusy) {
      return;
    }
    const list =
      extra.docIds ??
      (extra.docId
        ? [extra.docId]
        : kind === 'extract' && mode === 'pilot'
          ? pilotIds()
          : activeIds());
    if (!list.length) {
      toast(emptyScopeMsg());
      return;
    }
    if (kind === 'screen' && !table.criteria.length) {
      if (topEl) {
        topEl.dataset.toolsOpen = 'true';
        toolsToggleEl?.setAttribute('aria-expanded', 'true');
      }
      toast(t('Add at least one screening criterion first.', '请先添加至少一条筛选条件。'));
      return;
    }
    const seq = mountSeq;
    const ctrl = new AbortController();
    running = true;
    abortCtrl = ctrl;
    designUndo?.clear(false);
    colPicker?.close();
    syncRunning();
    setStatus(
      kind === 'screen'
        ? t(`Screening 0 / ${list.length} papers…`, `正在筛选 0 / ${list.length} 篇…`)
        : t('Extracting…', '正在提取…')
    );
    const onDelta = (raw: string) => {
      if (!mounted || seq !== mountSeq || abortCtrl !== ctrl) {
        return;
      }
      try {
        const d = JSON.parse(raw) as {
          processedDocs?: number;
          totalDocs?: number;
          cells?: ExtractionCell[];
        };
        if (Array.isArray(d.cells)) {
          mergeCells(d.cells);
        }
        if (typeof d.processedDocs === 'number' && typeof d.totalDocs === 'number') {
          setStatus(
            kind === 'screen'
              ? t(
                  `Screened ${d.processedDocs} / ${d.totalDocs} papers…`,
                  `已筛选 ${d.processedDocs} / ${d.totalDocs} 篇…`
                )
              : t(
                  `Extracted ${d.processedDocs} / ${d.totalDocs} papers…`,
                  `已提取 ${d.processedDocs} / ${d.totalDocs} 篇…`
                )
          );
        }
        renderBody();
        syncInspector();
      } catch {}
    };
    try {
      const res: ReviewBatchResult =
        kind === 'screen'
          ? await apiStream(
              'review.screen',
              { tableId: table.id, docIds: list, ...(extra.force ? { force: true } : {}) },
              onDelta,
              ctrl.signal
            )
          : await apiStream(
              'review.extract',
              {
                tableId: table.id,
                mode,
                ...(extra.docId ? { docId: extra.docId } : { docIds: list }),
                ...(extra.colId ? { colId: extra.colId } : {}),
                ...(extra.force ? { force: true } : {})
              },
              onDelta,
              ctrl.signal
            );
      if (!mounted || seq !== mountSeq || abortCtrl !== ctrl) {
        return;
      }
      mergeCells(res.cells);
      setStatus(
        res.processedDocs === 0 && res.skippedDocs > 0
          ? t('All target cells already extracted.', '目标单元格已全部完成。')
          : res.failedDocs
            ? t(
                `Done: ${res.processedDocs} ok, ${res.failedDocs} failed.`,
                `完成：${res.processedDocs} 篇成功，${res.failedDocs} 篇失败。`
              )
            : t(
                `Completed ${res.processedDocs} paper(s).`,
                `已完成 ${res.processedDocs} 篇文献处理。`
              )
      );
      renderBody();
      syncInspector();
    } catch (err) {
      if (!mounted || seq !== mountSeq || abortCtrl !== ctrl) {
        return;
      }
      if (isAbortError(err)) {
        setStatus(t('Stopped — completed results kept.', '已停止，已保留已完成结果。'));
        void reloadCells()
          .then(() => {
            if (mounted && seq === mountSeq) {
              renderBody();
              syncInspector();
            }
          })
          .catch(() => undefined);
      } else {
        setStatus(message(err));
        toast(message(err));
      }
    } finally {
      if (abortCtrl === ctrl) {
        abortCtrl = null;
        running = false;
        if (mounted) {
          syncRunning();
        }
      }
    }
  }
  async function saveAndNext(): Promise<void> {
    if (!table || running || bulkBusy || !activeScope) {
      return;
    }
    const seq = mountSeq;
    const ordered = activeScope.screeningDocs;
    if (!ordered.length) {
      return;
    }
    const cur =
      ordered.find(x => x.doc.id === activeScreenDocId) ??
      ordered.find(x => !x.status.manualOverride) ??
      ordered[0];
    if (!cur.status.manualOverride && cur.status.decision) {
      await setManualCell(cur.doc.id, '__screen__', cur.status.decision);
    }
    if (!mounted || seq !== mountSeq) {
      return;
    }
    const all = activeScope?.screeningDocs ?? [];
    const idx = all.findIndex(x => x.doc.id === cur.doc.id);
    const next = [...all.slice(idx + 1), ...all.slice(0, Math.max(0, idx))].find(
      x => x.doc.id !== cur.doc.id && !x.status.manualOverride
    );
    if (!next) {
      activeScreenDocId = '';
      renderBody();
      toast(t('All papers reviewed.', '已审阅全部文献。'));
      return;
    }
    activeScreenDocId = next.doc.id;
    renderBody();
    const row = bodyEl?.querySelector<HTMLElement>(
      `.rt-srow[data-doc-id="${CSS.escape(next.doc.id)}"]`
    );
    row?.scrollIntoView({ block: 'nearest' });
    row?.querySelector<HTMLButtonElement>('.rt-dec-btn')?.focus({ preventScroll: true });
  }

  function renderSubBar(): void {
    if (!subBarEl || !table) {
      return;
    }
    subBarEl.replaceChildren();
    pilotBtn = allBtn = screenRunBtn = saveNextBtn = null;
    stopBtn = mkBtn('btn rt-stop-btn', researchText.stop(), () => abortCtrl?.abort());
    stopBtn.hidden = !running;
    if (step === 'screening') {
      const topRow = designUndo!.buildCriteriaRow(table);
      const ctrlRow = el('div', 'rt-screen-ctrls');
      const strictBtn = mkBtn('btn rt-strict-btn', t('Strict Criterion', '严格条件'), () => {
        void saveTablePatch({ strictCriterion: !table!.strictCriterion });
      });
      strictBtn.setAttribute('aria-pressed', String(table.strictCriterion));
      const thWrap = el('label', 'rt-th-wrap');
      const thSlider = el('input', 'rt-threshold');
      const thVal = el('span', 'rt-th-val', `${Math.round(table.threshold * 100)}%`);
      Object.assign(thSlider, {
        type: 'range',
        min: '10',
        max: '100',
        step: '5',
        value: String(Math.round(table.threshold * 100)),
        ariaLabel: t('Inclusion threshold', '纳入阈值')
      });
      thSlider.addEventListener('input', () => {
        if (!table) {
          return;
        }
        table.threshold = Number(thSlider.value) / 100;
        thVal.textContent = `${thSlider.value}%`;
        renderBody();
      });
      thSlider.addEventListener('change', () => {
        if (table) {
          void saveTablePatch({ threshold: table.threshold });
        }
      });
      thWrap.append(el('span', 'rt-th-lbl', t('Threshold', '阈值')), thSlider, thVal);
      screenRunBtn = mkBtn('btn primary rt-screen-run', t('Screen all', '开始筛选'), () => {
        void runBatch('screen');
      });
      saveNextBtn = mkBtn('btn rt-save-next', t('Save & next', '保存并下一篇'), () => {
        void saveAndNext().catch(e => toast(message(e)));
      });
      ctrlRow.append(strictBtn, thWrap, screenRunBtn, stopBtn, saveNextBtn);
      subBarEl.append(topRow, ctrlRow);
    } else {
      const row = el('div', 'rt-extract-bar');
      const addColM = mkBtn('btn rt-add-col-m', t('+ Add Column', '+ 添加列'), openColPicker);
      pilotBtn = mkBtn('btn primary rt-pilot-btn', researchText.triagePilotN(0), () => {
        void runBatch('extract', 'pilot');
      });
      allBtn = mkBtn('btn rt-run-all-btn', researchText.triageRunAllN(0), () => {
        void runBatch('extract', 'all');
      });
      row.append(pilotBtn, allBtn, stopBtn, addColM);
      subBarEl.append(row);
    }
    syncRunning();
  }

  function renderScreening(): void {
    if (!bodyEl || !table) {
      return;
    }
    const all = visibleDocs();
    const view = triage?.computeView(
      all,
      'screening',
      table,
      indexCellsByDoc([...cells.values()]),
      snippets
    );
    activeScope = view?.scope ?? null;
    if (!all.length) {
      setBody(
        el(
          'p',
          'rt-empty',
          t(
            'Import papers into your library to start screening.',
            '请先向文献库导入论文以开始筛选。'
          )
        )
      );
      return;
    }
    const list = view ? view.pageItems : all;
    if (!list.length || !view) {
      if (triage) {
        setBody(triage.makeEmptyNode(all.length));
      }
      return;
    }
    const pageSet = new Set(list.map(d => d.id));
    const wrap = el('div', 'rt-screen-wrap');
    const sections = SCREEN_PARTS.map(([key, part, label]) => ({
      key,
      part,
      title: label(),
      items: view.scope.byStatus[key].filter(x => pageSet.has(x.doc.id))
    })).filter(s =>
      view.screenFilter === 'all' ? s.items.length > 0 : view.screenFilter === s.key
    );
    const ordered = sections.flatMap(s => s.items);
    triage?.setVisibleOrder(ordered.map(x => x.doc.id));
    if (!activeScreenDocId || !ordered.some(x => x.doc.id === activeScreenDocId)) {
      activeScreenDocId =
        ordered.find(x => !x.status.manualOverride)?.doc.id ?? ordered[0]?.doc.id ?? '';
    }
    for (const { part, title, items } of sections) {
      const sec = el('section', 'rt-part');
      sec.dataset.part = part;
      sec.append(el('h3', 'rt-part-head', `${title} (${items.length})`));
      for (const { doc, status } of items) {
        const row = el('article', 'rt-srow');
        const head = el('div', 'rt-srow-head');
        const info = el('div', 'rt-srow-info');
        const badges = el('div', 'rt-srow-badges');
        const decs = el('div', 'rt-dec-group');
        const rel = triage?.makeRelevancePill(doc.id);
        const pillText = status.decision
          ? `${decisionLabel(status.decision)}${status.manualOverride ? ' ✎' : status.evaluatedCount ? ` · ${Math.round(status.score * 100)}%` : ''}`
          : researchText.triageUnscreenedPill();
        row.dataset.docId = doc.id;
        row.classList.toggle('is-active', doc.id === activeScreenDocId);
        badges.append(
          srcBadge(doc),
          ...(rel ? [rel] : []),
          el('span', `rt-dec-pill is-${status.status}`, pillText)
        );
        info.append(paperBtn(doc), badges);
        decs.setAttribute('role', 'group');
        decs.ariaLabel = t('Screening decision', '筛选结论');
        for (const d of ['yes', 'maybe', 'no'] as const) {
          const b = mkBtn(`btn rt-dec-btn is-${d}`, decisionLabel(d), () => {
            activeScreenDocId = doc.id;
            void setManualCell(doc.id, '__screen__', d).catch(e => toast(message(e)));
          });
          b.dataset.decision = d;
          b.setAttribute('aria-pressed', String(status.decision === d));
          decs.append(b);
        }
        head.append(...(triage ? [triage.makeCheckbox(doc.id)] : []), info, decs);
        row.append(head);
        if (table.criteria.length) {
          const crRow = el('div', 'rt-scrit-cells');
          for (const cr of table.criteria) {
            const colId = `screen:${cr.id}`;
            const c = cells.get(cellKey(doc.id, colId));
            const cInfo = cellDisplayInfo(c, doc.kind, true);
            const btn = mkBtn('btn rt-scrit-cell', '', () => {
              activeScreenDocId = doc.id;
              openInspector(doc.id, colId);
            });
            btn.dataset.docId = doc.id;
            btn.dataset.colId = colId;
            if (isDirtyCell(doc.id, colId)) {
              btn.dataset.dirty = 'true';
            }
            btn.append(
              el('span', 'rt-scrit-name', cr.label),
              el('span', 'rt-scrit-val', cInfo.text),
              ...(cInfo.badge.short ? [miniCellBadge(cInfo.badge)] : [])
            );
            crRow.append(btn);
          }
          row.append(crRow);
        }
        sec.append(row);
        shell?.paperFloatBar?.attach(row, { doc, inLibrary: true });
      }
      wrap.append(sec);
    }
    setBody(wrap);
  }

  function renderExtraction(): void {
    if (!bodyEl || !table) {
      return;
    }
    const all = visibleDocs();
    const cols = table.columns;
    const view = triage?.computeView(
      all,
      'extraction',
      table,
      indexCellsByDoc([...cells.values()]),
      snippets
    );
    activeScope = view?.scope ?? null;
    if (!all.length) {
      setBody(
        el(
          'p',
          'rt-empty',
          t(
            'Import papers into your library to extract structured columns.',
            '请先向文献库导入论文以提取结构化表格。'
          )
        )
      );
      return;
    }
    const list = view ? view.pageItems : all;
    if (!list.length) {
      if (triage) {
        setBody(triage.makeEmptyNode(all.length));
      }
      return;
    }
    const tableWrap = el('div', 'rt-table-wrap');
    const grid = el('table', 'rt-grid');
    const thead = el('thead');
    const hr = el('tr');
    const tbody = el('tbody');
    const cards = el('div', 'rt-mobile-cards');
    grid.setAttribute('role', 'grid');
    grid.setAttribute('aria-label', t('Extraction Matrix', '文献提取矩阵'));
    hr.setAttribute('role', 'row');
    const paperTh = el('th', 'rt-col-paper');
    const pHead = el('div', 'rt-paper-head');
    pHead.append(
      ...(triage ? [triage.makeHeaderCheckbox()] : []),
      el('span', '', t('Paper', '文献'))
    );
    paperTh.setAttribute('role', 'columnheader');
    paperTh.append(pHead);
    hr.append(paperTh);
    for (const col of cols) {
      const th = el('th', 'rt-col-dyn');
      const inner = el('div', 'rt-col-head');
      const colLbl = reviewColLabel(col);
      th.setAttribute('role', 'columnheader');
      inner.append(el('span', 'rt-col-label', colLbl));
      if (cols.length > 1) {
        const del = mkBtn('rt-col-del', '×', () => designUndo?.requestRemoveColumn(col, del));
        del.dataset.colDelId = col.id;
        del.ariaLabel = t(`Remove column ${colLbl}`, `移除列 ${colLbl}`);
        inner.append(del);
      }
      th.append(inner);
      hr.append(th);
    }
    const addTh = el('th', 'rt-col-add');
    addTh.setAttribute('role', 'columnheader');
    addTh.append(mkBtn('btn rt-add-col-btn', t('+ Add Column', '+ 添加列'), openColPicker));
    hr.append(addTh);
    thead.append(hr);
    for (let r = 0; r < list.length; r++) {
      const doc = list[r];
      const tr = el('tr');
      const pCell = el('th', 'rt-paper-cell');
      const card = el('article', 'rt-mcard');
      const cHead = el('div', 'rt-mcard-head');
      const rel = triage?.makeRelevancePill(doc.id);
      const pRow = el('div', 'rt-paper-row');
      const pMain = el('div', 'rt-paper-main');
      const pBadges = el('div', 'rt-paper-badges');
      const mTop = el('div', 'rt-mcard-top');
      const mBadges = el('div', 'rt-paper-badges');
      tr.setAttribute('role', 'row');
      tr.dataset.docId = card.dataset.docId = doc.id;
      pCell.scope = 'row';
      pCell.setAttribute('role', 'rowheader');
      pBadges.append(srcBadge(doc), ...(rel ? [rel] : []));
      pMain.append(paperBtn(doc), pBadges);
      pRow.append(...(triage ? [triage.makeCheckbox(doc.id)] : []), pMain);
      pCell.append(pRow);
      tr.append(pCell);
      mBadges.append(srcBadge(doc), ...(rel ? [rel.cloneNode(true)] : []));
      mTop.append(...(triage ? [triage.makeCheckbox(doc.id)] : []), paperBtn(doc));
      cHead.append(mTop, mBadges);
      card.append(cHead);
      for (let c = 0; c < cols.length; c++) {
        const col = cols[c];
        const cell = cells.get(cellKey(doc.id, col.id));
        const info = cellDisplayInfo(cell, doc.kind);
        const dirty = isDirtyCell(doc.id, col.id);
        const td = el('td', 'rt-cell-td');
        const btn = mkBtn('rt-cell', '', () => openInspector(doc.id, col.id));
        const mRow = mkBtn('rt-mcard-row', '', () => openInspector(doc.id, col.id));
        td.setAttribute('role', 'gridcell');
        btn.dataset.row = String(r);
        btn.dataset.col = String(c);
        btn.dataset.docId = mRow.dataset.docId = doc.id;
        btn.dataset.colId = mRow.dataset.colId = col.id;
        if (dirty) {
          btn.dataset.dirty = mRow.dataset.dirty = 'true';
        }
        renderCellContent(btn, 'rt-cell-val', info);
        renderCellContent(mRow, 'rt-mcard-v', info, el('span', 'rt-mcard-k', reviewColLabel(col)));
        td.append(btn);
        if (cell?.status === 'error') {
          td.append(
            mkBtn('btn rt-cell-retry', t('Retry', '重试'), () => {
              void runBatch('extract', 'cell', { docId: doc.id, colId: col.id, force: true });
            })
          );
        }
        tr.append(td);
        card.append(mRow);
      }
      tr.append(el('td', 'rt-cell-filler'));
      tbody.append(tr);
      cards.append(card);
      shell?.paperFloatBar?.attach(tr, { doc, inLibrary: true });
      shell?.paperFloatBar?.attach(card, { doc, inLibrary: true });
    }
    grid.addEventListener('keydown', e => {
      const dirs: Record<string, [number, number]> = {
        ArrowUp: [-1, 0],
        ArrowDown: [1, 0],
        ArrowLeft: [0, -1],
        ArrowRight: [0, 1]
      };
      const delta = dirs[e.key];
      const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.rt-cell');
      if (!delta || !target) {
        return;
      }
      const next = grid.querySelector<HTMLButtonElement>(
        `.rt-cell[data-row="${Number(target.dataset.row) + delta[0]}"][data-col="${Number(target.dataset.col) + delta[1]}"]`
      );
      if (!next) {
        return;
      }
      e.preventDefault();
      next.focus({ preventScroll: true });
      selected = { docId: next.dataset.docId!, colId: next.dataset.colId! };
      syncGridSelection();
      if (inspector?.isOpen()) {
        openInspector(selected.docId, selected.colId);
      }
    });
    grid.append(thead, tbody);
    tableWrap.append(grid);
    setBody(tableWrap, cards);
    syncGridSelection();
  }

  const renderBody = () => {
    if (step === 'screening') {
      renderScreening();
    } else {
      renderExtraction();
    }
    syncRunning();
  };
  const renderAll = () => {
    for (const [k, b] of stepBtns) {
      b.setAttribute('aria-pressed', String(k === step));
    }
    renderSubBar();
    renderBody();
    syncSplitAttr();
  };
  const runPaperAction = (action: ReviewPaperAction, doc: DocumentInfo) => {
    if (action === 'read' || action === 'ask-ai') {
      void shell
        ?.inspectInReader({
          docId: doc.id,
          page: 1,
          ...(action === 'ask-ai' ? { openChat: true } : {})
        })
        .catch(e => toast(message(e)));
    } else {
      shell?.openView(
        action === 'citations' ? 'citations' : 'citation-map',
        action === 'citations' ? { docId: doc.id } : { seedDocId: doc.id }
      );
    }
  };
  return {
    id: 'review-table',
    async mount(host, ctx, initialState) {
      mounted = true;
      const seq = ++mountSeq;
      shell = ctx;
      stepBtns = new Map();
      events = new AbortController();
      const root = el('section', 'rt-view');
      const top = el('header', 'rt-top');
      const head = el('div', 'rt-head');
      const steps = el('div', 'rt-steps');
      const tools = el('div', 'rt-head-tools');
      topEl = top;
      steps.setAttribute('role', 'group');
      steps.ariaLabel = t('Review steps', '筛选与提取步骤');
      for (const [id, lbl, tip] of [
        ['screening', researchText.screeningStep(), researchText.screeningTip()],
        ['extraction', researchText.extractionStep(), researchText.extractionTip()]
      ] as const) {
        const item = el('div', 'rt-step-item');
        const b = mkBtn('btn rt-step-btn', lbl, () => switchStep(id));
        b.dataset.step = id;
        stepBtns.set(id, b);
        item.append(b, infoTip(tip, lbl));
        steps.append(item);
      }
      const toolsToggle = mkBtn('btn rt-tools-toggle', t('Tools', '工具'), () => {
        const open = top.dataset.toolsOpen === 'true';
        top.dataset.toolsOpen = String(!open);
        toolsToggle.setAttribute('aria-expanded', String(!open));
        setExportMenu(false);
      });
      toolsToggleEl = toolsToggle;
      toolsToggle.setAttribute('aria-expanded', 'false');
      const exportWrap = el('div', 'rt-export-wrap');
      const expBtn = mkBtn('btn rt-export-btn', researchText.exportLabel(), () =>
        doExport('markdown')
      );
      const exportToggle = el('button', 'btn rt-export-toggle');
      const exportMenu = el('div', 'rt-export-menu');
      exportToggle.type = 'button';
      exportToggle.ariaLabel = exportToggle.title = researchText.exportMenu();
      exportToggle.setAttribute('aria-haspopup', 'menu');
      exportToggle.setAttribute('aria-expanded', 'false');
      exportToggle.append(icon('down', 14));
      exportMenu.setAttribute('role', 'menu');
      exportMenu.hidden = true;
      for (const [fmt, lbl] of [
        ['markdown', researchText.exportMd()],
        ['csv', researchText.exportCsv()]
      ] as const) {
        const it = mkBtn('rt-export-item', lbl, () => doExport(fmt));
        it.setAttribute('role', 'menuitem');
        it.dataset.format = fmt;
        exportMenu.append(it);
      }
      exportToggle.addEventListener('click', e => {
        e.stopPropagation();
        setExportMenu(Boolean(exportMenu.hidden));
      });
      document.addEventListener(
        'pointerdown',
        e => {
          if (!exportMenu.hidden && !(e.target instanceof Node && exportWrap.contains(e.target))) {
            setExportMenu(false);
          }
        },
        { signal: events.signal }
      );
      exportBtn = expBtn;
      exportMenuEl = exportMenu;
      exportToggleBtn = exportToggle;
      exportWrap.append(expBtn, exportToggle, exportMenu);
      tools.append(exportWrap);
      designUndo = new ReviewDesignUndoController({
        getTable: () => table,
        getCells: () => cells.values(),
        isBusy: () => running || bulkBusy,
        savePatch: (patch, reload) => saveTablePatch(patch, reload),
        syncBusy: () => syncRunning(),
        findTrigger: (kind, id) =>
          (kind === 'column' ? contentEl : subBarEl)?.querySelector<HTMLButtonElement>(
            `[data-${kind === 'column' ? 'col' : 'crit'}-del-id="${CSS.escape(id)}"]`
          ) ?? null
      });
      head.append(steps, toolsToggle, tools);
      subBarEl = el('div', 'rt-subbar');
      top.append(head, subBarEl, designUndo.stripEl);
      splitEl = el('div', 'rt-split');
      splitEl.dataset.inspectorOpen = 'false';
      const mainPane = el('div', 'rt-main-pane');
      bodyEl = el('div', 'rt-body-scroll');
      contentEl = el('div', 'rt-content');
      progressEl = el('div', 'rt-progress', statusMsg);
      progressEl.setAttribute('role', 'status');
      triage = new ReviewTriageBar({
        onChange: () => renderBody(),
        onBulkDecision: (ids, dec) => bulkSetDecision(ids, dec),
        onBulkScreen: ids => runBatch('screen', 'all', { docIds: ids }),
        onBulkExtract: ids => runBatch('extract', 'all', { docIds: ids }),
        onBulkExport: (ids, fmt) => doExport(fmt, ids),
        onRerank: (topic, ids, signal) =>
          api('review.rerank', { topic, docIds: ids }, false, signal),
        onGoScreening: () => switchStep('screening')
      });
      triage.bindHost(contentEl);
      bodyEl.append(progressEl, triage.barEl, triage.bulkEl, contentEl, triage.pagerEl);
      mainPane.append(bodyEl);
      inspector = new ReviewTableInspector({
        drafts,
        onClose: () => {
          selectedPaperId = null;
          syncSplitAttr();
          syncGridSelection();
        },
        onRetry: (docId, colId) => runBatch('extract', 'cell', { docId, colId, force: true }),
        onSaveOverride: async (docId, colId, val, reason) => {
          await setManualCell(docId, colId, val, reason, false);
          toast(t('Saved manual override.', '已保存人工覆写。'));
        },
        onToggleHumanVerify: (docId, colId, hv) =>
          setManualCell(docId, colId, undefined, undefined, true, hv).catch(e => {
            if (mounted) {
              toast(message(e));
            }
          }),
        onDraftChange: (docId, colId, saved) => {
          if (!mounted) {
            return;
          }
          if (saved) {
            renderBody();
            syncInspector();
          } else {
            syncCellDirty(docId, colId);
          }
        },
        onJump: (docId, page, quote) => {
          void shell
            ?.inspectInReader({ docId, page, ...(quote ? { quote } : {}) })
            .catch(e => toast(message(e)));
        },
        onPaperAction: runPaperAction,
        onAttachPaperHead: (elHead, doc) =>
          shell?.paperFloatBar?.attach(elHead, { doc, inLibrary: true }),
        aiConfigured: () => Boolean(shell?.aiConfigured?.()),
        onTagsUpdated: (docId, meta) => {
          const d = docs.find(x => x.id === docId);
          if (d) {
            d.meta = meta;
          }
          shell?.syncActiveDocMeta?.(docId, meta);
          triage?.syncTags(docs, topics);
          renderBody();
        }
      });
      colPicker = new ReviewColumnPicker(
        col =>
          table ? saveTablePatch({ columns: [...table.columns, col] }) : Promise.resolve(false),
        preset => saveTablePatch({ preset }, preset !== 'custom')
      );
      splitEl.append(mainPane, inspector.backdrop, inspector.root);
      root.append(top, splitEl, colPicker.root);
      host.replaceChildren(root);
      const saved = asSavedState<SavedReviewState>(initialState);
      const openCtx = ctx.openContext();
      const freshCtx = !saved && openCtx && openCtx !== lastOpenCtx ? openCtx : undefined;
      if (freshCtx) {
        lastOpenCtx = freshCtx;
        if (freshCtx.docIds?.length) {
          triage.setBatchDocIds(freshCtx.docIds);
        }
      }
      try {
        await loadData(false, freshCtx, !saved);
      } catch (e) {
        if (mounted && seq === mountSeq) {
          setStatus(message(e));
          toast(message(e));
        }
      }
      if (!mounted || seq !== mountSeq) {
        return;
      }
      if (saved) {
        designUndo?.clear(false);
        step = stepMem.resolveRestored(saved.step, table?.id);
        selected = saved.selected ? { ...saved.selected } : null;
        selectedPaperId = saved.selectedPaperId ?? null;
        activeScreenDocId = saved.activeScreenDocId ?? '';
        triage?.restoreState(saved.triage);
        renderAll();
        if (saved.inspectorOpen && selectedPaperId && docs.some(d => d.id === selectedPaperId)) {
          openPaperDrawer(selectedPaperId);
        } else if (saved.inspectorOpen && selected && hasCol(selected.colId)) {
          openInspector(selected.docId, selected.colId);
        }
        if (bodyEl) {
          bodyEl.scrollTop = saved.scrollTop ?? 0;
          const tw = bodyEl.querySelector('.rt-table-wrap');
          if (tw) {
            tw.scrollLeft = saved.scrollLeft ?? 0;
          }
        }
      } else if (freshCtx?.docId) {
        void runBatch('extract', 'reextract', { docId: freshCtx.docId, docIds: [freshCtx.docId] });
      }
    },
    unmount() {
      mounted = false;
      ++mountSeq;
      events?.abort();
      events = null;
      abortCtrl?.abort();
      abortCtrl = null;
      designUndo?.clear(false);
      designUndo = null;
      triage?.abort();
      triage = null;
      running = false;
      bulkBusy = false;
      activeScope = null;
      inspector = null;
      colPicker?.close(false);
      colPicker = null;
      splitEl =
        topEl =
        subBarEl =
        bodyEl =
        contentEl =
        progressEl =
        stopBtn =
        toolsToggleEl =
        exportMenuEl =
        exportBtn =
        exportToggleBtn =
        pilotBtn =
        allBtn =
        screenRunBtn =
        saveNextBtn =
          null;
    },
    saveState(): SavedReviewState {
      return {
        step,
        selected: selected ? { ...selected } : null,
        selectedPaperId,
        inspectorOpen: Boolean(inspector?.isOpen()),
        activeScreenDocId,
        scrollTop: bodyEl?.scrollTop ?? 0,
        scrollLeft: bodyEl?.querySelector('.rt-table-wrap')?.scrollLeft ?? 0,
        triage: triage?.saveState()
      };
    },
    handleEscape() {
      if (designUndo?.isOpen()) {
        designUndo.clear(true);
        return true;
      }
      if (exportMenuEl && !exportMenuEl.hidden) {
        setExportMenu(false);
        exportToggleBtn?.focus({ preventScroll: true });
        return true;
      }
      return colPicker?.isOpen()
        ? (colPicker.close(), true)
        : inspector?.isOpen()
          ? (inspector.close(), true)
          : false;
    },
    onDocumentMutated(docId, deleted) {
      if (!mounted) {
        return;
      }
      if (deleted) {
        drafts.discardDoc(docId);
        if (selected?.docId === docId || selectedPaperId === docId) {
          inspector?.close();
          selected = null;
          selectedPaperId = null;
        }
      }
      void loadData(true).catch(() => undefined);
    }
  };
}
