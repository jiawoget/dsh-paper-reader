import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { TrendTopicRow } from '../../shared/research-types.js';
import { readerLabel as t } from '../ui.js';
import { FieldTrendsRankStrip } from './field-trends-matrix.js';
import {
  buildTrendChartModel,
  computeYScale,
  DEFAULT_MAX_SERIES,
  formatChartValue,
  yn
} from './field-trends-model.js';
import type { FieldTrendsStore } from './field-trends-state.js';
import { ChartTooltip, SeriesGroup, type HoverCol } from './field-trends-tooltip.js';
import { researchText } from './labels.js';

export { buildTrendChartModel, computeYScale, formatChartValue };

const LEGEND_BASE =
  'ft-legend-item inline-flex items-center gap-2 max-w-[240px] max-[700px]:max-w-full min-h-8 mobile:min-h-11 px-3 py-1 border rounded-pill text-xs hover:bg-surface-sunken hover:text-desk-ink motion-safe:transition-colors motion-safe:duration-150';
const LEGEND_IDLE = 'border-line bg-transparent text-muted font-medium';
const LEGEND_FOCUSED =
  'is-focused bg-lavender border-[var(--quote-border)] text-purple font-semibold';

export function FieldTrendsChartStage(p: {
  store: FieldTrendsStore;
  rows: readonly TrendTopicRow[];
}) {
  const { store, rows } = p;
  const s = store.ui.value;
  const raw = s.rawResult;
  const canvasRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(760);
  const [hover, setHover] = useState<HoverCol | null>(null);

  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) {
      return;
    }
    const measure = () => {
      if (el.clientWidth > 0) {
        const next = Math.max(320, Math.min(820, Math.round(el.clientWidth)));
        setWidth(prev => (Math.abs(next - prev) >= 16 ? next : prev));
      }
    };
    measure();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    const hide = () => setHover(null);
    const sig = { signal: ac.signal };
    window.addEventListener('resize', hide, { ...sig, passive: true });
    window.addEventListener('scroll', hide, { ...sig, capture: true, passive: true });
    document.addEventListener('keydown', e => e.key === 'Escape' && hide(), sig);
    return () => ac.abort();
  }, []);

  const plottedIds = rows.slice(0, DEFAULT_MAX_SERIES).map(r => r.topicId);
  const hiddenSet = useMemo(() => {
    const valid = new Set(plottedIds);
    const kept = s.hiddenTopicIds.filter(id => valid.has(id));
    return kept.length < plottedIds.length ? new Set(kept) : new Set<string>();
  }, [plottedIds.join(','), s.hiddenTopicIds.join(',')]);
  const visIds = plottedIds.filter(id => !hiddenSet.has(id));
  const pool = visIds.length ? visIds : plottedIds;
  const focusedId = pool.includes(s.focusedTopicId) ? s.focusedTopicId : (pool[0] ?? '');
  const toggleLegend = (topicId: string) => {
    const next = new Set(hiddenSet);
    if (next.has(topicId)) {
      next.delete(topicId);
      store.patch({ hiddenTopicIds: [...next], focusedTopicId: topicId });
    } else if (focusedId !== topicId) {
      store.patch({ focusedTopicId: topicId });
    } else if (visIds.length > 1) {
      next.add(topicId);
      store.patch({
        hiddenTopicIds: [...next],
        focusedTopicId: plottedIds.find(id => !next.has(id)) ?? ''
      });
    }
  };
  const model = useMemo(
    () =>
      buildTrendChartModel(rows, raw?.years ?? [], raw?.ytdYear ?? null, s.metric, {
        width,
        height: width < 480 ? 240 : 300,
        hiddenIds: hiddenSet
      }),
    [rows, raw?.years, raw?.ytdYear, s.metric, width, hiddenSet]
  );
  useEffect(() => setHover(null), [model]);
  if (!raw) {
    return null;
  }

  const ordered = [...model.series]
    .filter(ser => !ser.hidden)
    .sort((a, b) => Number(a.row.topicId === focusedId) - Number(b.row.topicId === focusedId));
  const hitRadius = model.width < 480 ? 22 : 16;
  const selectedKey = store.activeCellKey();
  const hoverX = hover ? (model.yearXs[hover.yearIndex] ?? model.pad.left) : model.pad.left;

  const onPointerMove = (e: PointerEvent) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (e.pointerType === 'touch' || !rect?.width || !model.yearXs.length) {
      return;
    }
    const svgX = ((e.clientX - rect.left) / rect.width) * model.width;
    const best = model.yearXs.reduce(
      (b, x, i) => (Math.abs(x - svgX) < Math.abs(model.yearXs[b] - svgX) ? i : b),
      0
    );
    setHover({ yearIndex: best, clientX: e.clientX, clientY: e.clientY });
  };

  return (
    <div class="ft-chart-stage grid gap-6 pt-6 px-[clamp(16px,3vw,32px)] pb-8 max-w-[960px] w-full box-border mx-auto max-[700px]:px-3 max-[700px]:pt-4 max-[700px]:pb-6 max-[700px]:gap-4">
      <div class="ft-chart-wrap grid gap-4 min-w-0">
        <div class="ft-legend flex items-center flex-wrap gap-2">
          {model.series.map(ser => {
            const name = ser.row.topicName;
            const focused = !ser.hidden && ser.row.topicId === focusedId;
            let aria = t(`Focus ${name}`, `聚焦「${name}」`);
            if (ser.hidden) {
              aria = t(`Show ${name}`, `显示「${name}」`);
            } else if (focused) {
              aria = t(`${name} (focused; click to hide)`, `「${name}」（当前聚焦，再次点击隐藏）`);
            }
            return (
              <button
                key={ser.row.topicId}
                type="button"
                class={`${LEGEND_BASE} ${focused ? LEGEND_FOCUSED : LEGEND_IDLE} ${ser.hidden ? 'is-hidden opacity-48 line-through' : ''}`}
                data-topic-id={ser.row.topicId}
                data-series={String(ser.styleIndex)}
                aria-pressed={yn(focused)}
                title={name}
                aria-label={aria}
                onClick={() => toggleLegend(ser.row.topicId)}
              >
                <span class="ft-legend-dot flex-none size-2 rounded-pill" />
                <span class="ft-legend-name min-w-0 truncate">{name}</span>
              </button>
            );
          })}
          {hiddenSet.size > 0 && (
            <button
              type="button"
              class="btn ft-legend-reset min-h-8 mobile:min-h-11 px-3 py-1 rounded-pill text-xs"
              onClick={() => store.patch({ hiddenTopicIds: [] })}
            >
              {researchText.resetSeries()}
            </button>
          )}
        </div>
        <div ref={canvasRef} class="ft-chart-canvas w-full min-w-0">
          <svg
            ref={svgRef}
            class="ft-chart-svg w-full h-auto block overflow-visible"
            viewBox={`0 0 ${model.width} ${model.height}`}
            role="img"
            aria-label={t('Field trends chart', '研究趋势折线图')}
            onPointerMove={onPointerMove}
            onPointerLeave={() => setHover(null)}
            onFocusOut={e => {
              if (!(e.relatedTarget instanceof Node && svgRef.current?.contains(e.relatedTarget))) {
                setHover(null);
              }
            }}
          >
            {model.yScale.ticks.map(tk => {
              const zero = model.yScale.zeroLine && tk.value === 0;
              return (
                <g key={tk.value}>
                  <line
                    class={`ft-grid-line stroke-1 ${zero ? 'is-zero stroke-border-strong opacity-90' : 'stroke-line opacity-72'}`}
                    stroke-dasharray={zero ? '4 4' : undefined}
                    x1={model.pad.left}
                    y1={tk.y}
                    x2={model.width - model.pad.right}
                    y2={tk.y}
                  />
                  <text
                    class="ft-axis-y fill-muted text-xs tabular-nums"
                    x={model.pad.left - 8}
                    y={tk.y + 4}
                    text-anchor="end"
                  >
                    {tk.label}
                  </text>
                </g>
              );
            })}
            {model.years.map((y, i) => {
              const isYtd = y === model.ytdYear;
              return (
                <text
                  key={y}
                  class={`ft-axis-x text-xs tabular-nums ${isYtd ? 'is-ytd fill-purple font-semibold' : 'fill-muted'}`}
                  x={model.yearXs[i]}
                  y={model.height - 12}
                  text-anchor="middle"
                >
                  {isYtd ? `${y}*${model.width < 480 ? '' : ' YTD'}` : String(y)}
                </text>
              );
            })}
            <line
              class="ft-crosshair stroke-border-strong stroke-1 pointer-events-none"
              stroke-dasharray="4 4"
              x1={hoverX}
              y1={model.pad.top}
              x2={hoverX}
              y2={model.height - model.pad.bottom}
              style={{ visibility: hover ? 'visible' : 'hidden' }}
            />
            {ordered.map(ser => (
              <SeriesGroup
                key={ser.row.topicId}
                ser={ser}
                metric={model.metric}
                focused={ser.row.topicId === focusedId}
                selectedKey={selectedKey}
                hoverIdx={hover?.yearIndex ?? -1}
                hitRadius={hitRadius}
                store={store}
                onHover={setHover}
              />
            ))}
          </svg>
        </div>
        <ChartTooltip model={model} hover={hover} focusedId={focusedId} />
      </div>
      <FieldTrendsRankStrip store={store} rows={rows} focusedId={focusedId} />
    </div>
  );
}
