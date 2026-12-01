import type { GraphPaper, GraphSource, QuestionModel } from './core-types.js';

export type GraphEdgeRelationType =
  'direct_citation' | 'co_citation' | 'bib_coupling' | 'external_rec';
export type GraphEdgeDirection = 'source_cites_target' | 'undirected';
export type GraphEdgeProvider = GraphSource | 'local';

export type TrendMetric = 'volume' | 'growth' | 'citations';
export type TrendSort = 'fastest_growing' | 'hottest' | 'blind_spots_first';
export type TrendSource = 'openalex' | 'europepmc' | 'all';
export type TrendWindow = 3 | 5 | 8;
export type TrendPaperSort = 'representative' | 'newest' | 'library';

type TrendCellStatus = 'ok' | 'missing' | 'ytd';

export interface TrendCell {
  year: number;
  volume: number | null;
  status?: TrendCellStatus;
  error?: string;
  isYtd: boolean;
  yoyGrowth: number | null;
  lowBase: boolean;
  citations: number;
  citationHeat: number;
}
export interface TrendTopicRow {
  topicId: string;
  topicName: string;
  totalVolume: number;
  recent2yr: number;
  prior2yr: number;
  growth: number | null;
  lowBase: boolean;
  citationHeat: number;
  localCount: number;
  localDocIds: string[];
  cells: TrendCell[];
}
export interface TrendYearRange {
  startYear: number;
  endYear: number;
}
export interface TrendQueryInput {
  query: string;
  source?: TrendSource;
  windowYears?: TrendWindow;
  startYear?: number;
  endYear?: number;
  metric?: TrendMetric;
  sort?: TrendSort;
  blindSpotsOnly?: boolean;
  topicLimit?: number;
  retryMissing?: boolean;
  retryYears?: number[];
  forceRefresh?: boolean;
}
export interface TrendQueryResult {
  query: string;
  source: TrendSource;
  windowYears: number;
  years: number[];
  ytdYear: number | null;
  requestedWindow: TrendYearRange;
  actualWindow: TrendYearRange | null;
  missingRequestedYears: number[];
  metric: TrendMetric;
  sort: TrendSort;
  blindSpotsOnly: boolean;
  topics: TrendTopicRow[];
  degraded: string[];
  fromCache: boolean;
  cachedAt?: number;
}
export interface TrendPapersInput {
  query: string;
  topicId: string;
  topicName?: string;
  year: number;
  source?: TrendSource;
  sort?: TrendPaperSort;
  limit?: number;
}
export interface TrendPaper extends GraphPaper {
  primaryTopicId?: string;
  primaryTopicName?: string;
  localDocId?: string;
}
export interface TrendPapersResult {
  query: string;
  topicId: string;
  topicName: string;
  year: number;
  source: TrendSource;
  sort: TrendPaperSort;
  papers: TrendPaper[];
  degraded: string[];
  fromCache: boolean;
  cachedAt?: number;
}

const readCount = (
  counts: ReadonlyMap<number, number> | Record<number, number>,
  year: number
): number => ('get' in counts ? (counts.get(year) ?? 0) : (counts[year] ?? 0));

export const trendCellStatus = (
  cell: Pick<TrendCell, 'status' | 'volume' | 'isYtd'>
): TrendCellStatus => cell.status ?? (cell.volume === null ? 'missing' : cell.isYtd ? 'ytd' : 'ok');

const sumWindow = (
  counts: ReadonlyMap<number, number> | Record<number, number>,
  yrs: ReadonlyArray<number>,
  miss?: ReadonlySet<number>
) => yrs.reduce((sum, y) => sum + (miss?.has(y) ? 0 : readCount(counts, y)), 0);

const finishGrowth = (
  recent2yr: number,
  prior2yr: number,
  missing: boolean
): { recent2yr: number; prior2yr: number; growth: number | null; lowBase: boolean } =>
  missing
    ? { recent2yr, prior2yr, growth: null, lowBase: false }
    : {
        recent2yr,
        prior2yr,
        growth: (recent2yr - prior2yr) / Math.max(prior2yr, 1),
        lowBase: prior2yr < 10
      };

export function computeTrendGrowth(
  counts: ReadonlyMap<number, number> | Record<number, number>,
  ytdYear: number,
  missingYears?: ReadonlySet<number>
): { recent2yr: number; prior2yr: number; growth: number | null; lowBase: boolean } {
  const recent = [ytdYear - 2, ytdYear - 1];
  const prior = [ytdYear - 4, ytdYear - 3];
  return finishGrowth(
    sumWindow(counts, recent, missingYears),
    sumWindow(counts, prior, missingYears),
    [...prior, ...recent].some(y => Boolean(missingYears?.has(y)))
  );
}

export function computeWindowTrendGrowth(
  counts: ReadonlyMap<number, number> | Record<number, number>,
  years: ReadonlyArray<number>,
  ytdYear: number | null,
  missingYears?: ReadonlySet<number>
): { recent2yr: number; prior2yr: number; growth: number | null; lowBase: boolean } {
  const complete = ytdYear === null ? [...years] : years.filter(y => y !== ytdYear);
  const span = Math.min(2, Math.floor(complete.length / 2));
  if (span === 0) {
    const hasMiss = complete.some(y => Boolean(missingYears?.has(y)));
    return {
      recent2yr: sumWindow(counts, complete, missingYears),
      prior2yr: 0,
      growth: hasMiss ? null : 0,
      lowBase: !hasMiss
    };
  }
  const recent = complete.slice(-span);
  const prior = complete.slice(-span * 2, -span);
  return finishGrowth(
    sumWindow(counts, recent, missingYears),
    sumWindow(counts, prior, missingYears),
    [...prior, ...recent].some(y => Boolean(missingYears?.has(y)))
  );
}

export function computeCellYoyGrowth(
  volume: number | null,
  prevVolume: number | null | undefined,
  isYtd: boolean
): { yoyGrowth: number | null; lowBase: boolean } {
  if (volume === null || prevVolume === null) {
    return { yoyGrowth: null, lowBase: false };
  }
  if (isYtd || prevVolume === undefined) {
    return { yoyGrowth: null, lowBase: (prevVolume ?? volume) < 10 };
  }
  return { yoyGrowth: (volume - prevVolume) / Math.max(prevVolume, 1), lowBase: prevVolume < 10 };
}

export function computeCitationHeat(totalCitations: number, sampledWorks: number): number {
  if (
    !Number.isFinite(totalCitations) ||
    !Number.isFinite(sampledWorks) ||
    sampledWorks <= 0 ||
    totalCitations <= 0
  ) {
    return 0;
  }
  return Math.round((totalCitations / sampledWorks) * 10) / 10;
}

export function buildTrendCells(
  years: ReadonlyArray<number>,
  yearSet: ReadonlySet<number>,
  ytdYear: number | null,
  explicit: boolean,
  counts: ReadonlyMap<number, number>,
  failedYears: ReadonlyMap<number, string>,
  citesByYear: ReadonlyMap<number, { sum: number; n: number }>
): TrendCell[] {
  return years.map(year => {
    const missing = failedYears.has(year);
    const isYtd = year === ytdYear;
    const status: TrendCellStatus = missing ? 'missing' : isYtd ? 'ytd' : 'ok';
    const volume = missing ? null : (counts.get(year) ?? 0);
    const prev = failedYears.has(year - 1)
      ? null
      : explicit
        ? yearSet.has(year - 1)
          ? (counts.get(year - 1) ?? 0)
          : undefined
        : counts.has(year - 1)
          ? counts.get(year - 1)
          : yearSet.has(year - 1)
            ? 0
            : undefined;
    const { yoyGrowth, lowBase } = computeCellYoyGrowth(volume, prev, isYtd);
    const c = citesByYear.get(year);
    return {
      year,
      volume,
      status,
      ...(missing ? { error: failedYears.get(year) } : {}),
      isYtd,
      yoyGrowth,
      lowBase,
      citations: missing ? 0 : (c?.sum ?? 0),
      citationHeat: missing ? 0 : computeCitationHeat(c?.sum ?? 0, c?.n ?? 0)
    };
  });
}

const cmpGrowthVal = (a: number | null, b: number | null): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : b - a;

export function sortTrendTopics(
  rows: ReadonlyArray<TrendTopicRow>,
  sort: TrendSort,
  metric: TrendMetric = 'volume'
): TrendTopicRow[] {
  const byGrowth = (a: TrendTopicRow, b: TrendTopicRow) =>
    Number(a.growth === null) - Number(b.growth === null) ||
    (a.growth === null
      ? 0
      : Number(a.lowBase) - Number(b.lowBase) || cmpGrowthVal(a.growth, b.growth)) ||
    b.totalVolume - a.totalVolume ||
    b.citationHeat - a.citationHeat;
  const byCites = (a: TrendTopicRow, b: TrendTopicRow) =>
    b.citationHeat - a.citationHeat ||
    b.totalVolume - a.totalVolume ||
    cmpGrowthVal(a.growth, b.growth);
  const byVol = (a: TrendTopicRow, b: TrendTopicRow) =>
    b.totalVolume - a.totalVolume ||
    b.citationHeat - a.citationHeat ||
    cmpGrowthVal(a.growth, b.growth);
  return [...rows].sort((a, b) => {
    if (sort === 'fastest_growing') {
      return byGrowth(a, b) || a.topicId.localeCompare(b.topicId);
    }
    if (sort === 'hottest') {
      return (
        (metric === 'citations' ? byCites(a, b) : byVol(a, b)) || a.topicId.localeCompare(b.topicId)
      );
    }
    const cov = a.localCount - b.localCount;
    if (cov !== 0) {
      return cov;
    }
    const secondary =
      metric === 'growth' ? byGrowth(a, b) : metric === 'citations' ? byCites(a, b) : byVol(a, b);
    return secondary || a.topicId.localeCompare(b.topicId);
  });
}

export function filterTrendTopics(
  rows: ReadonlyArray<TrendTopicRow>,
  blindSpotsOnly: boolean
): TrendTopicRow[] {
  return blindSpotsOnly ? rows.filter(r => r.localCount === 0) : [...rows];
}

export interface PaperCard {
  docId: string;
  sourceKind: 'pdf' | 'abstract';
  problem: string;
  method: string;
  findings: string;
  limitations: string;
  futureWork: string;
  sourceHash: string;
  updatedAt: number;
}
export type LibraryChatPreset =
  'compare_methods' | 'innovation_gaps' | 'limitations_open_problems' | 'cross_paper_disagreements';
export interface LibraryCitationRef {
  key: string;
  docId: string;
  authorLabel: string;
  year: string;
  page?: number;
  quote: string;
  title: string;
  kind: 'pdf' | 'web' | 'abstract';
}
export interface LibraryChatSource {
  docId: string;
  kind: 'fulltext' | 'abstract';
  title: string;
}
export interface LibraryChatMessage {
  role: 'user' | 'assistant';
  content: string;
  scopeDocIds?: string[];
}
export interface PaperCardsInput {
  docIds: string[];
  refresh?: boolean;
  questionModel?: QuestionModel | null;
}
export interface PaperCardsResult {
  cards: PaperCard[];
  truncatedCount: number;
  generatedCount: number;
}
export interface LibraryChatInput {
  docIds: string[];
  question?: string;
  preset?: LibraryChatPreset;
  history?: LibraryChatMessage[];
  questionModel?: QuestionModel | null;
}
export interface LibraryChatResult {
  answer: string;
  citations: LibraryCitationRef[];
  truncatedCount: number;
  usedDocIds: string[];
  usedAbstractOnlyIds: string[];
  scopeDocIds?: string[];
  sources?: LibraryChatSource[];
}
