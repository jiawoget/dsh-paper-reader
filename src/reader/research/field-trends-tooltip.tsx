import { useLayoutEffect, useRef } from 'preact/hooks';
import { trendCellStatus } from '../../shared/research-types.js';
import { readerLabel as t } from '../ui.js';
import {
  cellMetricVal,
  formatChartValue,
  hasMissingPriorYoy,
  yn,
  type TrendChartModel
} from './field-trends-model.js';
import type { FieldTrendsStore } from './field-trends-state.js';
import { researchText } from './labels.js';

export interface HoverCol {
  yearIndex: number;
  clientX: number;
  clientY: number;
}

export function ChartTooltip(p: {
  model: TrendChartModel;
  hover: HoverCol | null;
  focusedId: string;
}) {
  const { model, hover, focusedId } = p;
  const tipRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el || !hover) {
      return;
    }
    const vw = typeof innerWidth === 'number' && innerWidth > 0 ? innerWidth : 1024;
    const vh = typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 768;
    const [tw, th] = [el.offsetWidth || 200, el.offsetHeight || 120];
    const x =
      hover.clientX + 16 + tw <= vw - 8 ? hover.clientX + 16 : Math.max(8, hover.clientX - tw - 16);
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(Math.max(8, Math.min(hover.clientY - 12, vh - th - 8)))}px`;
  }, [hover]);

  if (!hover || hover.yearIndex < 0 || hover.yearIndex >= model.years.length) {
    return (
      <div ref={tipRef} class="ft-tooltip fixed z-32 pointer-events-none" role="status" hidden />
    );
  }
  const year = model.years[hover.yearIndex];
  const isYtd = year === model.ytdYear;
  const entries = model.series
    .filter(s => !s.hidden)
    .map(s => {
      const cell = s.row.cells.find(c => c.year === year);
      const isMissing = Boolean(cell && trendCellStatus(cell) === 'missing');
      const priorMissing = Boolean(
        cell && !isMissing && hasMissingPriorYoy(s.row, cell, model.metric)
      );
      return {
        s,
        cell,
        isMissing,
        priorMissing,
        val: cell ? cellMetricVal(cell, model.metric) : null
      };
    })
    .sort((a, b) => (b.val ?? -Infinity) - (a.val ?? -Infinity));
  const miss = entries.find(e => e.isMissing);
  let note = '';
  if (miss) {
    note = researchText.missingCellTip(miss.cell?.error);
  } else if (entries.some(e => e.priorMissing)) {
    note = researchText.missingPriorYoy();
  }

  return (
    <div
      ref={tipRef}
      class="ft-tooltip fixed z-32 min-w-[200px] max-w-[min(300px,calc(100vw-16px))] p-3 box-border border border-line rounded-md bg-surface-popover shadow-popover grid grid-cols-[minmax(0,1fr)] gap-2 pointer-events-none"
      role="status"
    >
      <div class="ft-tip-head text-xs font-semibold text-desk-ink tabular-nums">
        {isYtd ? `${year}* YTD` : String(year)}
      </div>
      {model.metric === 'growth' && isYtd && (
        <div class="ft-tip-note text-xs text-muted">{researchText.ytdGrowthNote()}</div>
      )}
      {note && <div class="ft-tip-note text-xs text-muted">{note}</div>}
      {entries.map(({ s, cell, isMissing, priorMissing, val }) => {
        let lbl = formatChartValue(
          val,
          model.metric,
          Boolean(cell?.isYtd || isYtd),
          Boolean(cell?.lowBase)
        );
        if (isMissing) {
          lbl = researchText.missingValue();
        } else if (priorMissing) {
          lbl = t('N/A', '不可算');
        }
        return (
          <div
            key={s.row.topicId}
            class={`ft-tip-row flex items-center gap-2 min-w-0 text-xs ${s.row.topicId === focusedId ? 'is-focused text-desk-ink font-semibold' : 'text-muted'}`}
            data-series={String(s.styleIndex)}
          >
            <span class="ft-legend-dot flex-none size-2 rounded-pill" />
            <span class="ft-tip-name flex-1 min-w-0 truncate">{s.row.topicName}</span>
            <span class="ft-tip-val shrink-0 tabular-nums whitespace-nowrap">{lbl}</span>
          </div>
        );
      })}
    </div>
  );
}

function onPointKey(e: KeyboardEvent, run: () => void, arrows: boolean): void {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    run();
    return;
  }
  const cur = e.currentTarget;
  if (!arrows || !(cur instanceof SVGGElement) || !cur.parentElement) {
    return;
  }
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') {
    return;
  }
  const sibs = [...cur.parentElement.querySelectorAll<SVGGElement>('.ft-point')];
  const next = sibs[sibs.indexOf(cur) + (e.key === 'ArrowRight' ? 1 : -1)];
  if (next) {
    e.preventDefault();
    next.focus();
  }
}

export function SeriesGroup(p: {
  ser: TrendChartModel['series'][number];
  metric: TrendChartModel['metric'];
  focused: boolean;
  selectedKey: string;
  hoverIdx: number;
  hitRadius: number;
  store: FieldTrendsStore;
  onHover: (h: HoverCol | null) => void;
}) {
  const { ser, metric, focused, selectedKey, hoverIdx, hitRadius, store, onHover } = p;
  const focusPt = (e: FocusEvent, yearIndex: number) => {
    const r = (e.currentTarget as SVGGElement).getBoundingClientRect();
    onHover({ yearIndex, clientX: r.right, clientY: r.top });
  };
  const dots = [
    ...ser.points.map(pt => ({
      d: pt,
      missing: false,
      selected: `${ser.row.topicId}:${pt.year}` === selectedKey,
      aria: `${ser.row.topicName}, ${pt.isYtd ? `${pt.year}* YTD` : pt.year}: ${formatChartValue(pt.value, metric, pt.isYtd, pt.lowBase)}`,
      run: () => store.openDrilldown(ser.row, pt.cell, 'representative')
    })),
    ...ser.missingPoints.map(mp => ({
      d: mp,
      missing: true,
      selected: false,
      aria: `${ser.row.topicName}, ${mp.year}: ${researchText.missingCellTip(mp.cell.error)}`,
      run: () => void store.retryMissingYears([mp.year])
    }))
  ];

  return (
    <g
      class={`ft-series ${focused ? 'is-focused' : ''}`}
      data-topic-id={ser.row.topicId}
      data-series={String(ser.styleIndex)}
    >
      {focused && ser.areaPath && (
        <path
          class="ft-series-area fill-purple opacity-[0.08] pointer-events-none"
          d={ser.areaPath}
        />
      )}
      {ser.solidPath && <path class="ft-series-line" d={ser.solidPath} />}
      {ser.ytdPath && <path class="ft-series-ytd" d={ser.ytdPath} stroke-dasharray="4 4" />}
      {dots.map(({ d, missing, selected, aria, run }) => {
        const fire = () => {
          onHover(null);
          run();
        };
        const cls = [
          'ft-point cursor-pointer outline-none',
          missing && 'is-missing',
          focused && 'is-focused',
          selected && 'is-selected',
          hoverIdx === d.yearIndex && 'is-hover-col'
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <g
            key={missing ? `m-${d.year}` : d.year}
            class={cls}
            role="button"
            tabIndex={0}
            aria-pressed={missing ? undefined : yn(selected)}
            aria-label={aria}
            data-topic-id={ser.row.topicId}
            data-year={String(d.year)}
            data-year-index={String(d.yearIndex)}
            data-series={String(ser.styleIndex)}
            data-status={missing ? 'missing' : undefined}
            onClick={e => {
              e.stopPropagation();
              fire();
            }}
            onKeyDown={e => onPointKey(e, fire, !missing)}
            onFocus={e => focusPt(e, d.yearIndex)}
          >
            <circle class="ft-point-hit fill-transparent" cx={d.x} cy={d.y} r={hitRadius} />
            <circle
              class={missing ? 'ft-point-missing' : 'ft-point-dot'}
              cx={d.x}
              cy={d.y}
              r={Number(focused) + (missing ? 4 : 3)}
            />
          </g>
        );
      })}
    </g>
  );
}
