import { useMemo } from 'preact/hooks';
import type { ReviewColumn } from '../../shared/review-types.js';
import type { DocumentInfo } from '../../shared/types.js';
import { readerLabel as t } from '../ui.js';
import { researchText as rt } from './labels.js';
import { cellDisplayInfo, reviewColLabel } from './review-cell-status.js';
import { cellKey, type ReviewTableStore } from './review-table-state.js';
import {
  ab,
  Btn,
  CellText,
  DomSlot,
  MiniCellBadge,
  PaperBadges,
  PaperBtn,
  RT,
  usePaperRow
} from './review-ui.js';

const GRID_DIRS: Record<string, readonly [number, number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1]
};
const TH =
  'sticky top-0 px-2.5 py-2 bg-surface-sunken text-muted text-xs font-[650] text-start whitespace-nowrap border-b border-line';
const G = {
  addM: 'btn rt-add-col-m hidden max-[700px]:inline-flex max-[700px]:flex-none max-[700px]:px-2',
  pCell:
    'rt-paper-cell sticky start-0 z-2 px-2.5 py-[9px] text-start align-top w-[240px] min-w-[190px] max-w-[260px] bg-paper border-b border-e border-line',
  td: 'rt-cell-td p-1 align-top bg-paper border-b border-e border-line',
  cell: `rt-cell flex items-start justify-between gap-1.5 w-full min-h-11 px-2 py-1.5 border rounded-sm text-desk-ink text-start text-[12.5px] leading-[1.45] focus-visible:-outline-offset-2 motion-safe:transition-colors motion-safe:duration-150 ${RT.dirtyDot} data-[dirty=true]:before:mt-1.5`,
  sel: 'is-selected bg-lavender border-focus-ring shadow-[inset_0_0_0_1px_var(--focus-ring)]',
  idle: 'border-transparent bg-transparent hover:bg-surface-tint hover:border-[var(--quote-border)]',
  mcard: 'rt-mcard border border-line rounded-md bg-paper overflow-hidden',
  mHead: 'rt-mcard-head grid gap-1 px-3 py-2.5 bg-surface-sunken border-b border-line',
  mRow: `rt-mcard-row flex items-center gap-2 w-full px-3 py-2 bg-paper text-desk-ink text-start text-[13px] motion-safe:transition-colors motion-safe:duration-150 ${RT.dirtyDot}`,
  colDel:
    'rt-col-del min-w-6 min-h-6 px-1 py-0 rounded-sm text-muted text-sm leading-none hover:bg-danger-bg hover:text-danger',
  addBtn: 'btn rt-add-col-btn min-h-7 px-2.5 py-0.5 text-xs whitespace-nowrap',
  thPaper: `rt-col-paper ${TH} start-0 z-4 w-[240px] min-w-[190px] max-w-[260px] border-e`,
  thDyn: `rt-col-dyn ${TH} z-3 min-w-[165px] max-w-[260px] border-e data-[pending-remove=true]:bg-danger-bg data-[pending-remove=true]:border-danger-border`,
  thAdd: `rt-col-add ${TH} z-3 min-w-[128px]`,
  retry: 'btn rt-cell-retry mt-1 min-h-6 px-2 py-px text-[11.5px]'
};

function moveGridFocus(e: KeyboardEvent, store: ReviewTableStore) {
  const d = GRID_DIRS[e.key];
  const tg = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.rt-cell');
  if (!d || !tg) {
    return;
  }
  const sel = `.rt-cell[data-row="${Number(tg.dataset.row) + d[0]}"][data-col="${Number(tg.dataset.col) + d[1]}"]`;
  const next = (e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(sel);
  if (!next) {
    return;
  }
  e.preventDefault();
  next.focus({ preventScroll: true });
  store.moveCellFocus(next.dataset.docId!, next.dataset.colId!);
}

export function ReviewExtractSubBar({ store }: { store: ReviewTableStore }) {
  const s = store.ui.value;
  if (!s.table) {
    return null;
  }
  const busy = store.isBusy();
  const [pIds, curIds] = [store.pilotIds(), store.activeIds()];
  const [pTip, tip] = [
    pIds.length ? '' : store.emptyScopeMsg(),
    curIds.length ? '' : store.emptyScopeMsg()
  ];
  const run = (m: 'pilot' | 'all') => () => void store.runBatch('extract', m);
  return (
    <div class={`rt-extract-bar ${RT.ctrlBar}`}>
      <Btn
        class="btn primary rt-pilot-btn"
        disabled={busy || !pIds.length}
        title={pTip}
        onClick={run('pilot')}
      >
        {rt.triagePilotN(pIds.length)}
      </Btn>
      <Btn
        class="btn rt-run-all-btn"
        disabled={busy || !curIds.length}
        title={tip}
        onClick={run('all')}
      >
        {rt.triageRunAllN(curIds.length)}
      </Btn>
      <Btn class={RT.stopBtn} hidden={!s.running} onClick={store.stopRunning}>
        {rt.stop()}
      </Btn>
      <Btn class={G.addM} disabled={busy} onClick={store.openColPicker}>
        {t('+ Add Column', '+ 添加列')}
      </Btn>
    </div>
  );
}

function DesktopRow(p: {
  doc: DocumentInfo;
  ri: number;
  cols: readonly ReviewColumn[];
  hasSel: boolean;
  store: ReviewTableStore;
}) {
  const { doc, ri, cols, hasSel, store } = p;
  const s = store.ui.value;
  const busy = store.isBusy();
  const { ref, checkbox, relPill } = usePaperRow<HTMLTableRowElement>(store, doc);
  return (
    <tr ref={ref} role="row" data-doc-id={doc.id}>
      <th scope="row" role="rowheader" class={G.pCell}>
        <div class="rt-paper-row flex items-start gap-2 min-w-0">
          <DomSlot node={checkbox} />
          <div class="rt-paper-main flex-1 min-w-0 grid gap-1">
            <PaperBtn doc={doc} selected={s.selectedPaperId === doc.id} onOpen={store.openPaper} />
            <PaperBadges kind={doc.kind} pill={relPill} />
          </div>
        </div>
      </th>
      {cols.map((col, ci) => {
        const cell = s.cells.get(cellKey(doc.id, col.id));
        const info = cellDisplayInfo(cell, doc.kind);
        const active = s.selected?.docId === doc.id && s.selected?.colId === col.id;
        const retry = () =>
          void store.runBatch('extract', 'cell', { docId: doc.id, colId: col.id, force: true });
        return (
          <td key={col.id} role="gridcell" class={G.td}>
            <Btn
              class={`${G.cell} ${active ? G.sel : G.idle}`}
              data-row={ri}
              data-col={ci}
              data-doc-id={doc.id}
              data-col-id={col.id}
              data-cell-state={info.state}
              data-dirty={store.isDirtyCell(doc.id, col.id) ? 'true' : undefined}
              aria-selected={ab(active)}
              tabIndex={active || (!hasSel && ri === 0 && ci === 0) ? 0 : -1}
              onClick={() => store.openCell(doc.id, col.id)}
            >
              <span class="rt-cell-val flex-1 min-w-0 line-clamp-3 [overflow-wrap:anywhere]">
                <CellText info={info} />
              </span>
              {info.badge.short && <MiniCellBadge badge={info.badge} />}
            </Btn>
            {cell?.status === 'error' && (
              <Btn class={G.retry} disabled={busy} onClick={retry}>
                {t('Retry', '重试')}
              </Btn>
            )}
          </td>
        );
      })}
      <td class="rt-cell-filler border-b border-line bg-paper" />
    </tr>
  );
}

function MobileCard(p: {
  doc: DocumentInfo;
  cols: readonly ReviewColumn[];
  store: ReviewTableStore;
}) {
  const { doc, cols, store } = p;
  const s = store.ui.value;
  const { ref, checkbox, relPill } = usePaperRow<HTMLElement>(store, doc);
  return (
    <article ref={ref} class={G.mcard} data-doc-id={doc.id}>
      <div class={G.mHead}>
        <div class="rt-mcard-top flex items-start gap-2 min-w-0">
          <DomSlot node={checkbox} />
          <PaperBtn doc={doc} selected={s.selectedPaperId === doc.id} onOpen={store.openPaper} />
        </div>
        <PaperBadges kind={doc.kind} pill={relPill} />
      </div>
      {cols.map((col, idx) => {
        const info = cellDisplayInfo(s.cells.get(cellKey(doc.id, col.id)), doc.kind);
        return (
          <Btn
            key={col.id}
            class={idx > 0 ? `${G.mRow} border-t border-line` : G.mRow}
            data-doc-id={doc.id}
            data-col-id={col.id}
            data-cell-state={info.state}
            data-dirty={store.isDirtyCell(doc.id, col.id) ? 'true' : undefined}
            onClick={() => store.openCell(doc.id, col.id)}
          >
            <span class="rt-mcard-k flex-[0_0_34%] text-muted text-xs font-semibold">
              {reviewColLabel(col)}
            </span>
            <span class="rt-mcard-v flex-1 min-w-0 [overflow-wrap:anywhere]">
              <CellText info={info} />
            </span>
            {info.badge.short && <MiniCellBadge badge={info.badge} />}
          </Btn>
        );
      })}
    </article>
  );
}

export function ReviewMatrixGrid({ store }: { store: ReviewTableStore }) {
  const [s, view, isMobile] = [store.ui.value, store.view.value, store.isMobile.value];
  const headCheck = useMemo(
    () => store.triage?.makeHeaderCheckbox() ?? null,
    [store.triage, isMobile]
  );
  if (!s.table || !view) {
    return null;
  }
  if (!view.allDocs.length) {
    return (
      <p class={RT.empty}>
        {t(
          'Import papers into your library to extract structured columns.',
          '请先向文献库导入论文以提取结构化表格。'
        )}
      </p>
    );
  }
  if (!view.pageItems.length) {
    return <DomSlot node={store.triage?.makeEmptyNode(view.allDocs.length) ?? null} />;
  }
  const [cols, list] = [s.table.columns, view.pageItems];
  if (isMobile) {
    return (
      <div class="rt-mobile-cards flex-none flex flex-col gap-2.5 p-2.5">
        {list.map(doc => (
          <MobileCard key={doc.id} doc={doc} cols={cols} store={store} />
        ))}
      </div>
    );
  }
  const busy = store.isBusy();
  const sel = s.selected;
  const hasSel = Boolean(
    sel && list.some(d => d.id === sel.docId) && cols.some(c => c.id === sel.colId)
  );
  return (
    <div class="rt-table-wrap w-full flex-1 min-h-0 overflow-auto overscroll-contain">
      <table
        class="rt-grid w-full border-separate border-spacing-0"
        role="grid"
        aria-label={t('Extraction Matrix', '文献提取矩阵')}
        onKeyDown={e => moveGridFocus(e, store)}
      >
        <thead>
          <tr role="row">
            <th role="columnheader" class={G.thPaper}>
              <div class="rt-paper-head flex items-center gap-2">
                <DomSlot node={headCheck} />
                <span>{t('Paper', '文献')}</span>
              </div>
            </th>
            {cols.map(col => {
              const lbl = reviewColLabel(col);
              return (
                <th key={col.id} role="columnheader" class={G.thDyn}>
                  <div class="rt-col-head flex items-center justify-between gap-1.5">
                    <span class="rt-col-label">{lbl}</span>
                    {cols.length > 1 && (
                      <Btn
                        class={G.colDel}
                        data-col-del-id={col.id}
                        aria-label={t(`Remove column ${lbl}`, `移除列 ${lbl}`)}
                        disabled={busy}
                        onClick={e => store.designUndo?.requestRemoveColumn(col, e.currentTarget)}
                      >
                        ×
                      </Btn>
                    )}
                  </div>
                </th>
              );
            })}
            <th role="columnheader" class={G.thAdd}>
              <Btn class={G.addBtn} disabled={busy} onClick={store.openColPicker}>
                {t('+ Add Column', '+ 添加列')}
              </Btn>
            </th>
          </tr>
        </thead>
        <tbody>
          {list.map((doc, ri) => (
            <DesktopRow key={doc.id} doc={doc} ri={ri} cols={cols} hasSel={hasSel} store={store} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
