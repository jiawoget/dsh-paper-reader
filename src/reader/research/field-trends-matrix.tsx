import {
  trendCellStatus,
  type TrendCell,
  type TrendTopicRow
} from '../../shared/research-types.js';
import { readerLabel as t } from '../ui.js';
import {
  cellHeatLevel,
  DEFAULT_MAX_SERIES,
  fmtGrowthSub,
  formatCellValue,
  hasMissingPriorYoy,
  yn
} from './field-trends-model.js';
import type { FieldTrendsStore } from './field-trends-state.js';
import { researchText } from './labels.js';

const TR = 'motion-safe:transition-colors motion-safe:duration-150';
const TH =
  'sticky top-0 z-[3] px-1.5 py-2 border-0 border-b border-line bg-surface-sunken text-muted text-xs font-[650] text-center whitespace-nowrap';
const TW =
  'w-[196px] min-w-[184px] max-w-[220px] max-[1220px]:w-[184px] max-[1220px]:min-w-[180px] max-[1220px]:max-w-[188px] max-[700px]:w-[136px] max-[700px]:min-w-[136px] max-[700px]:max-w-[136px]';

function CoverageButton(p: {
  row: TrendTopicRow;
  withLabel: boolean;
  onOpen: (row: TrendTopicRow, cell: TrendCell) => void;
}) {
  const { row, withLabel, onOpen } = p;
  let cls = `ft-lib-empty inline-flex items-center justify-center min-w-7 min-h-7 mobile:min-w-11 mobile:min-h-11 px-2 py-1 rounded-pill bg-transparent text-muted text-[13px] hover:bg-lavender hover:text-purple focus-visible:bg-lavender focus-visible:text-purple ${TR}`;
  let text = '—';
  let aria = t(
    'Unmatched in library — click to inspect or link a local paper',
    '库内未匹配 — 点击查看或关联本地文献'
  );
  if (row.localCount > 0) {
    cls = `ft-lib-btn inline-flex items-center justify-center min-w-12 min-h-7 mobile:min-h-11 px-2 py-0.5 rounded-pill border border-[var(--cm-lib)] bg-[var(--cm-lib-bg)] text-[var(--cm-lib-ink)] text-xs font-[650] tabular-nums whitespace-nowrap hover:border-[var(--cm-lib-stroke)] ${TR}`;
    text = withLabel ? `${researchText.myLibrary()} ★${row.localCount}` : `★ ${row.localCount}`;
    aria = t(
      `Open ${row.localCount} library papers for ${row.topicName}`,
      `查看「${row.topicName}」在本地库中的 ${row.localCount} 篇文献`
    );
  } else if (withLabel) {
    cls = `ft-blind-tag inline-flex items-center min-h-7 mobile:min-h-11 px-3 py-1 rounded-pill bg-surface-sunken border border-line text-muted text-xs whitespace-nowrap hover:border-[var(--quote-border)] hover:bg-lavender hover:text-purple focus-visible:border-[var(--quote-border)] focus-visible:bg-lavender focus-visible:text-purple ${TR}`;
    text = researchText.blindSpot();
    aria = t(
      `Unmatched in library — inspect or link papers for ${row.topicName}`,
      `库内未匹配 — 查看或关联「${row.topicName}」的本地文献`
    );
  }
  return (
    <button
      type="button"
      class={cls}
      aria-label={aria}
      title={row.localCount === 0 && !withLabel ? aria : undefined}
      onClick={() => row.cells.length && onOpen(row, row.cells.at(-1)!)}
    >
      {text}
    </button>
  );
}

export function FieldTrendsRankStrip(p: {
  store: FieldTrendsStore;
  rows: readonly TrendTopicRow[];
  focusedId: string;
}) {
  const { store, rows, focusedId } = p;
  const openLib = (row: TrendTopicRow, cell: TrendCell) =>
    store.openDrilldown(row, cell, 'library');
  return (
    <div
      class="ft-rank-strip grid gap-0 border-0 border-t border-line"
      aria-label={t('Subtopic ranking', '子方向排行')}
    >
      {rows.map((row, idx) => {
        const focused = row.topicId === focusedId;
        return (
          <div
            key={row.topicId}
            class={`ft-rank-row flex items-center gap-3 px-2 py-3 border-0 border-b border-line rounded-sm hover:bg-surface-sunken ${TR} max-[700px]:flex-wrap max-[700px]:gap-2 max-[700px]:px-1 ${focused ? 'is-focused bg-lavender' : ''}`}
            data-topic-id={row.topicId}
          >
            <button
              type="button"
              class="ft-rank-topic flex-1 min-w-0 inline-flex items-center gap-3 min-h-7 mobile:min-h-11 p-0 text-start bg-transparent text-desk-ink max-[700px]:basis-full"
              onClick={() =>
                idx < DEFAULT_MAX_SERIES
                  ? store.focusTopic(row.topicId)
                  : row.cells.length &&
                    store.openDrilldown(row, row.cells.at(-1)!, 'representative')
              }
            >
              <span class="ft-rank-idx flex-none w-5 text-xs font-semibold text-muted tabular-nums">
                {idx + 1}
              </span>
              <span
                class={`ft-topic-name [overflow-wrap:anywhere] ${focused ? 'text-purple' : 'text-desk-ink'}`}
              >
                {row.topicName}
              </span>
            </button>
            <span
              class={`ft-rank-stat flex-none text-xs text-muted tabular-nums whitespace-nowrap ${row.lowBase ? 'is-low-base italic' : ''}`}
            >
              {fmtGrowthSub(row, store.ui.value.metric)}
            </span>
            <span class="ft-rank-cov flex-none inline-flex items-center">
              <CoverageButton row={row} withLabel onOpen={openLib} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

const GRID_DIRS: Record<string, readonly [number, number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1]
};

function handleGridKey(event: KeyboardEvent): void {
  const [tgt, tbody] = [event.target, event.currentTarget];
  if (
    !(tgt instanceof HTMLButtonElement) ||
    !tgt.classList.contains('ft-cell') ||
    !(tbody instanceof HTMLElement)
  ) {
    return;
  }
  const [r, c] = [Number(tgt.dataset.row), Number(tgt.dataset.col)];
  const cellAt = (row: number, col: number) =>
    tbody.querySelector<HTMLButtonElement>(`.ft-cell[data-row="${row}"][data-col="${col}"]`);
  let next: HTMLButtonElement | null = null;
  if (event.key === 'Home') {
    next = cellAt(r, 0);
  } else if (event.key === 'End') {
    next =
      [...tbody.querySelectorAll<HTMLButtonElement>(`.ft-cell[data-row="${r}"]`)].at(-1) ?? null;
  } else if (GRID_DIRS[event.key]) {
    const [dr, dc] = GRID_DIRS[event.key];
    next = cellAt(r + dr, c + dc);
  } else {
    return;
  }
  event.preventDefault();
  next?.focus();
}

const HEAT_CLS: Record<string, string> = {
  '0': 'bg-[var(--ft-h0-bg)] text-[var(--ft-h0-ink)]',
  '1': 'bg-[var(--ft-h1-bg)] text-[var(--ft-h1-ink)]',
  '2': 'bg-[var(--ft-h2-bg)] text-[var(--ft-h2-ink)]',
  '3': 'bg-[var(--ft-h3-bg)] text-[var(--ft-h3-ink)]',
  '4': 'bg-[var(--ft-h4-bg)] text-[var(--ft-h4-ink)]',
  neg: 'bg-[var(--ft-neg-bg)] text-[var(--ft-neg-ink)]'
};
const CELL_BASE =
  'ft-cell flex items-center justify-center w-full min-w-[58px] min-h-9 max-[700px]:min-w-[52px] max-[700px]:min-h-11 px-1.5 py-1 rounded-sm border text-xs tabular-nums whitespace-nowrap hover:border-purple aria-pressed:border-focus-ring aria-pressed:shadow-[0_0_0_2px_var(--focus-ring)] motion-safe:transition-colors motion-safe:duration-150';

function trendCellClass(heat: string, missing: boolean, lowBase: boolean, isYtd: boolean): string {
  if (missing) {
    return `${CELL_BASE} bg-surface-sunken text-muted border-warn-border border-dashed font-medium`;
  }
  if (lowBase) {
    return `${CELL_BASE} bg-[var(--ft-low-bg)] text-[var(--ft-low-ink)] border-border-strong border-dashed font-medium`;
  }
  const bd = isYtd ? 'border-border-strong border-dotted' : 'border-transparent';
  return `${CELL_BASE} ${HEAT_CLS[heat] ?? HEAT_CLS['0']} font-[650] ${bd}`;
}

export function FieldTrendsMatrix(p: { store: FieldTrendsStore; rows: readonly TrendTopicRow[] }) {
  const { store, rows } = p;
  const s = store.ui.value;
  const raw = s.rawResult;
  if (!raw) {
    return null;
  }
  const maxVal = Math.max(
    0,
    ...rows.flatMap(r =>
      r.cells
        .filter(c => trendCellStatus(c) !== 'missing')
        .map(c => (s.metric === 'volume' ? (c.volume ?? 0) : c.citationHeat))
    )
  );
  const selKey = store.activeCellKey();
  const openLib = (row: TrendTopicRow, cell: TrendCell) =>
    store.openDrilldown(row, cell, 'library');

  return (
    <table
      class="ft-table w-full border-separate border-spacing-0"
      role="grid"
      aria-label={t('Field trends heatmap', '研究趋势热力图')}
    >
      <thead>
        <tr>
          <th
            scope="col"
            class={`ft-col-topic ${TH} z-[4] start-0 text-start px-3 max-[700px]:px-2 border-e ${TW}`}
          >
            {t('Subtopic', '研究子方向')}
          </th>
          <th
            scope="col"
            class={`ft-col-lib ${TH} w-[78px] min-w-[72px] max-[700px]:w-16 max-[700px]:min-w-16 border-e`}
          >
            {researchText.myLibrary()}
          </th>
          {raw.years.map(y => {
            const isYtd = y === raw.ytdYear;
            return (
              <th
                key={y}
                scope="col"
                class={`ft-col-year ${TH} min-w-[66px] max-[700px]:min-w-[60px] tabular-nums ${isYtd ? 'is-ytd text-purple' : ''}`}
                title={
                  isYtd ? t('Partial year-to-date count', '当年截至目前的不完整统计') : undefined
                }
              >
                {isYtd ? `${y}* YTD` : String(y)}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody onKeyDown={handleGridKey}>
        {rows.map((row, rIdx) => (
          <tr key={row.topicId}>
            <th
              scope="row"
              class={`ft-row-topic sticky start-0 z-[2] px-3 py-2 max-[700px]:px-2 max-[700px]:py-1.5 text-start bg-paper border-0 border-b border-e border-line ${TW}`}
            >
              <div class="ft-topic-name text-desk-ink [overflow-wrap:anywhere]">
                {row.topicName}
              </div>
              <div
                class={`ft-topic-sub text-[11px] text-muted mt-0.5 tabular-nums ${row.lowBase ? 'is-low-base italic' : ''}`}
              >
                {fmtGrowthSub(row)}
              </div>
            </th>
            <td class="ft-row-lib px-1.5 py-1 text-center bg-paper border-0 border-b border-e border-line">
              <CoverageButton row={row} withLabel={false} onOpen={openLib} />
            </td>
            {row.cells.map((cell, cIdx) => {
              const status = trendCellStatus(cell);
              const text = formatCellValue(cell, s.metric);
              const missing = status === 'missing';
              let label = `${row.topicName}, ${cell.isYtd ? `${cell.year}* YTD` : cell.year}: ${text} (${cell.volume ?? 0}${cell.lowBase ? ', n < 10' : ''})`;
              if (missing) {
                label = `${row.topicName}, ${cell.year}: ${researchText.missingCellTip(cell.error)}`;
              } else if (hasMissingPriorYoy(row, cell, s.metric)) {
                label = `${row.topicName}, ${cell.year}: ${researchText.missingPriorYoy()}`;
              }
              const heat = cellHeatLevel(cell, s.metric, maxVal);
              const lowBase = s.metric === 'growth' && cell.lowBase;
              return (
                <td
                  key={cell.year}
                  class="ft-row-cell p-[3px] border-0 border-b border-line bg-paper"
                >
                  <button
                    type="button"
                    class={trendCellClass(heat, missing, lowBase, cell.isYtd)}
                    data-topic-id={row.topicId}
                    data-year={String(cell.year)}
                    data-row={String(rIdx)}
                    data-col={String(cIdx)}
                    data-status={status}
                    data-heat={heat}
                    data-low-base={String(lowBase)}
                    data-ytd={String(cell.isYtd)}
                    aria-pressed={yn(`${row.topicId}:${cell.year}` === selKey)}
                    aria-label={label}
                    title={label}
                    onClick={() =>
                      missing
                        ? void store.retryMissingYears([cell.year])
                        : store.openDrilldown(row, cell, 'representative')
                    }
                  >
                    {text}
                  </button>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
