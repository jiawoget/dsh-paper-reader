import { scaleLinear } from 'd3-scale';
import {
  trendCellStatus,
  type TrendCell,
  type TrendMetric,
  type TrendTopicRow
} from '../../shared/research-types.js';
import { researchText } from './labels.js';

export type TrendViewMode = 'chart' | 'matrix';
export const DEFAULT_MAX_SERIES = 6;
export const yn = (v: boolean): 'true' | 'false' => (v ? 'true' : 'false');

const r1 = (n: number): number => Math.round(n * 10) / 10;
const fmtK = (n: number): string => `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
const pathFrom = (pts: ReadonlyArray<{ x: number; y: number }>): string =>
  pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

function formatGrowth(value: number, lowBase: boolean): string {
  const pct = Math.round(value * 100);
  const abs = Math.abs(pct);
  const mag = abs >= 1000 ? `${fmtK(abs)}%` : `${abs}%`;
  const body = pct === 0 ? '0%' : `${pct > 0 ? '+' : '-'}${mag}`;
  return lowBase ? `${body}°` : body;
}

export function formatChartValue(
  value: number | null,
  metric: TrendMetric,
  isYtd = false,
  lowBase = false
): string {
  if (metric === 'growth' && isYtd) {
    return 'YTD*';
  }
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  if (metric === 'growth') {
    return formatGrowth(value, lowBase);
  }
  if (value >= 1000) {
    return fmtK(value);
  }
  if (metric === 'volume') {
    return String(Math.round(value));
  }
  if (value <= 0) {
    return '0';
  }
  return value < 10 ? value.toFixed(1).replace(/\.0$/, '') : String(Math.round(value));
}

export function computeYScale(minVal: number, maxVal: number, metric: TrendMetric) {
  const safeMin = Number.isFinite(minVal) ? minVal : 0;
  const safeMax = Number.isFinite(maxVal) ? maxVal : 0;
  if (metric !== 'growth') {
    const hi = Math.max(0, safeMax);
    if (hi <= 0) {
      return { min: 0, max: 1, ticks: [0, 1], zeroLine: false };
    }
    if (metric === 'volume' && hi <= 4) {
      const max = Math.ceil(hi);
      return { min: 0, max, ticks: Array.from({ length: max + 1 }, (_, i) => i), zeroLine: false };
    }
    const lin = scaleLinear().domain([0, hi]).nice(4);
    const max = lin.domain()[1];
    const ticks = lin.ticks(4).filter(v => metric !== 'volume' || Number.isInteger(v));
    return { min: 0, max, ticks, zeroLine: false };
  }
  const [lo, hi] = [Math.min(0, safeMin), Math.max(0, safeMax)];
  if (lo === 0 && hi === 0) {
    return { min: 0, max: 1, ticks: [0, 0.5, 1], zeroLine: false };
  }
  const lin = scaleLinear().domain([lo, hi]).nice(4);
  const [min, max] = lin.domain();
  return { min, max, ticks: lin.ticks(4), zeroLine: min < 0 && max > 0 };
}

export function cellMetricVal(cell: TrendCell, metric: TrendMetric): number | null {
  if (trendCellStatus(cell) === 'missing' || cell.volume === null) {
    return null;
  }
  if (metric === 'volume') {
    return Number.isFinite(cell.volume) ? cell.volume : 0;
  }
  if (metric === 'citations') {
    return Number.isFinite(cell.citationHeat) ? cell.citationHeat : 0;
  }
  return cell.isYtd || cell.yoyGrowth === null || !Number.isFinite(cell.yoyGrowth)
    ? null
    : cell.yoyGrowth;
}

interface Pt {
  year: number;
  yearIndex: number;
  x: number;
  y: number;
  value: number;
  isYtd: boolean;
  lowBase: boolean;
  cell: TrendCell;
}

function buildPaths(points: readonly Pt[], metric: TrendMetric, zeroY: number) {
  const runs: Pt[][] = [];
  for (const pt of points) {
    const last = runs.at(-1);
    if (last && last.at(-1)!.yearIndex + 1 === pt.yearIndex) {
      last.push(pt);
    } else {
      runs.push([pt]);
    }
  }
  const solid: string[] = [];
  const ytd: string[] = [];
  const area: string[] = [];
  for (const run of runs) {
    if (run.length < 2) {
      continue;
    }
    const splitYtd = metric !== 'growth' && run.at(-1)!.isYtd;
    const solidPts = splitYtd ? run.slice(0, -1) : run;
    if (solidPts.length >= 2) {
      solid.push(pathFrom(solidPts));
    }
    if (splitYtd) {
      ytd.push(pathFrom(run.slice(-2)));
    }
    area.push(
      `M ${run[0].x} ${zeroY} ${run.map(p => `L ${p.x} ${p.y}`).join(' ')} L ${run.at(-1)!.x} ${zeroY} Z`
    );
  }
  return { solidPath: solid.join(' '), ytdPath: ytd.join(' '), areaPath: area.join(' ') };
}

function missingY(points: readonly Pt[], yearIndex: number, zeroY: number): number {
  const left = [...points].reverse().find(p => p.yearIndex < yearIndex);
  const right = points.find(p => p.yearIndex > yearIndex);
  return left && right ? r1((left.y + right.y) / 2) : (left?.y ?? right?.y ?? zeroY);
}

export function buildTrendChartModel(
  rows: ReadonlyArray<TrendTopicRow>,
  years: ReadonlyArray<number>,
  ytdYear: number | null,
  metric: TrendMetric,
  opts?: { width?: number; height?: number; maxSeries?: number; hiddenIds?: ReadonlySet<string> }
) {
  const width = Math.max(320, Math.round(opts?.width ?? 760));
  const height = Math.max(200, Math.round(opts?.height ?? 300));
  const pad = { top: 20, right: width < 480 ? 20 : 36, bottom: 36, left: width < 480 ? 48 : 56 };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);
  const yearList = [...years];
  const xLin = scaleLinear()
    .domain([0, Math.max(1, yearList.length - 1)])
    .range(
      yearList.length <= 1
        ? [pad.left + plotW / 2, pad.left + plotW / 2]
        : [pad.left, pad.left + plotW]
    );
  const yearXs = yearList.map((_, i) => r1(xLin(i)));

  const rawPerRow = rows.slice(0, opts?.maxSeries ?? DEFAULT_MAX_SERIES).map(row => {
    const byYear = new Map(row.cells.map(c => [c.year, c]));
    const missing: { year: number; yearIndex: number; cell: TrendCell }[] = [];
    const vals = yearList.map((year, yearIndex) => {
      const cell = byYear.get(year);
      if (cell && trendCellStatus(cell) === 'missing') {
        missing.push({ year, yearIndex, cell });
        return null;
      }
      const value = cell ? cellMetricVal(cell, metric) : null;
      return cell && value !== null
        ? {
            year,
            yearIndex,
            value,
            isYtd: Boolean(cell.isYtd || year === ytdYear),
            lowBase: Boolean(cell.lowBase),
            cell
          }
        : null;
    });
    return { row, hidden: Boolean(opts?.hiddenIds?.has(row.topicId)), vals, missing };
  });

  const pickNums = (onlyVisible: boolean) =>
    rawPerRow
      .filter(it => !onlyVisible || !it.hidden)
      .flatMap(it => it.vals.flatMap(v => (v ? [v.value] : [])));
  const visNums = pickNums(true);
  const nums = visNums.length ? visNums : pickNums(false);
  const scale = computeYScale(
    nums.length ? Math.min(...nums) : 0,
    nums.length ? Math.max(...nums) : 0,
    metric
  );
  const yLin = scaleLinear()
    .domain([scale.min, scale.max === scale.min ? scale.min + 1 : scale.max])
    .range([pad.top + plotH, pad.top]);
  const yOf = (v: number): number => r1(yLin(v));
  const zeroY = yOf(Math.max(scale.min, Math.min(scale.max, 0)));

  const series = rawPerRow.map((item, styleIndex) => {
    const points: Pt[] = item.vals.flatMap(v =>
      v ? [{ ...v, x: yearXs[v.yearIndex], y: yOf(v.value) }] : []
    );
    const missingPoints = item.missing.map(m => ({
      ...m,
      x: yearXs[m.yearIndex],
      y: missingY(points, m.yearIndex, zeroY)
    }));
    return {
      row: item.row,
      styleIndex,
      hidden: item.hidden,
      points,
      missingPoints,
      ...buildPaths(points, metric, zeroY)
    };
  });

  const ticks = scale.ticks.map(v => ({ value: v, y: yOf(v), label: formatChartValue(v, metric) }));
  return {
    width,
    height,
    pad,
    years: yearList,
    ytdYear,
    yearXs,
    metric,
    yScale: { ...scale, zeroY, ticks },
    series
  };
}

export type TrendChartModel = ReturnType<typeof buildTrendChartModel>;

export function fmtGrowthSub(r: TrendTopicRow, metric: TrendMetric = 'volume'): string {
  const vol = formatChartValue(r.totalVolume, 'volume');
  if (metric === 'citations') {
    return `${formatChartValue(r.citationHeat, 'citations')} · ${vol}`;
  }
  if (r.growth === null) {
    return `${researchText.growthUnavailable()} · ${vol}`;
  }
  if (r.lowBase) {
    return researchText.lowBaseTag();
  }
  const p = Math.round(r.growth * 100);
  return `${p > 0 ? `+${p}` : String(p === 0 ? 0 : p)}% · ${vol}`;
}

export const formatCellValue = (cell: TrendCell, metric: TrendMetric): string =>
  trendCellStatus(cell) === 'missing'
    ? researchText.missingValue()
    : formatChartValue(cellMetricVal(cell, metric), metric, cell.isYtd, cell.lowBase);

const GROWTH_BANDS = [
  [100, '4'],
  [40, '3'],
  [15, '2'],
  [1, '1']
] as const;
const RATIO_BANDS = [
  [0.75, '4'],
  [0.45, '3'],
  [0.2, '2']
] as const;

export function cellHeatLevel(cell: TrendCell, metric: TrendMetric, maxVal: number): string {
  if (trendCellStatus(cell) === 'missing') {
    return 'missing';
  }
  if (metric === 'growth') {
    if (cell.isYtd || cell.yoyGrowth === null || cell.lowBase) {
      return '0';
    }
    const pct = Math.round(cell.yoyGrowth * 100);
    return pct < 0 ? 'neg' : (GROWTH_BANDS.find(([min]) => pct >= min)?.[1] ?? '0');
  }
  const val = metric === 'volume' ? (cell.volume ?? 0) : cell.citationHeat;
  return val <= 0 || maxVal <= 0
    ? '0'
    : (RATIO_BANDS.find(([min]) => val / maxVal >= min)?.[1] ?? '1');
}

export const hasMissingPriorYoy = (row: TrendTopicRow, cell: TrendCell, metric: TrendMetric) =>
  metric === 'growth' &&
  !cell.isYtd &&
  cell.yoyGrowth === null &&
  row.cells.some(c => c.year === cell.year - 1 && trendCellStatus(c) === 'missing');
