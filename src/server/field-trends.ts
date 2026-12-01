import type { DocumentInfo } from '../shared/types.js';
import {
  buildTrendCells,
  computeCitationHeat,
  computeTrendGrowth,
  computeWindowTrendGrowth,
  filterTrendTopics,
  sortTrendTopics,
  type TrendMetric,
  type TrendPaper,
  type TrendPapersInput,
  type TrendPapersResult,
  type TrendPaperSort,
  type TrendQueryInput,
  type TrendQueryResult,
  type TrendSort,
  type TrendSource,
  type TrendTopicRow,
  type TrendWindow,
  type TrendYearRange
} from '../shared/research-types.js';
import {
  arrOf,
  attachLibraryMatch,
  fetchJson,
  normTitle,
  oaUrl,
  parseEpmcItem,
  parseOaWork,
  shortTopicId,
  type GraphContext
} from './academic-graph.js';
import { isObject, ServiceError, single, type Input } from './service-types.js';

export interface TrendContext extends GraphContext {
  nowYear?: number;
}

const TTL_TRENDS = 21_600_000;
const MIN_TREND_YEAR = 1950;
const MAX_TREND_SPAN = 15;
const STOPWORDS = new Set([
  'and',
  'the',
  'for',
  'with',
  'from',
  'into',
  'via',
  'of',
  'in',
  'on',
  'to',
  'by',
  'at',
  'an',
  'or',
  'using',
  'based'
]);
const sigTokens = (text: string): string[] => [
  ...new Set(
    normTitle(text)
      .split(' ')
      .filter(t => t.length >= 3 && !STOPWORDS.has(t))
  )
];

export function matchLocalDocsForTopic(
  topicId: string,
  topicName: string,
  docs: ReadonlyArray<DocumentInfo>,
  pageSnippets?: ReadonlyMap<string, string>
): string[] {
  const cleanName = topicName.replace(/\s*\(Europe PMC \/ PubMed\)$/i, '').trim();
  const idLow = topicId.trim().toLowerCase();
  const normName = normTitle(cleanName);
  const nameTokens = sigTokens(cleanName);
  const nameTokenSet = new Set(nameTokens);
  const needed = nameTokens.length >= 2 ? 2 : 1;
  const matched: string[] = [];
  for (const doc of docs) {
    const tagHit = (doc.meta?.tags ?? []).some(raw => {
      const low = raw.trim().toLowerCase();
      const normTag = normTitle(raw);
      if (!low || !normTag) {
        return false;
      }
      if (
        low === idLow ||
        normTag === normName ||
        (normTag.length >= 3 &&
          !STOPWORDS.has(normTag) &&
          (' ' + normName + ' ').includes(' ' + normTag + ' '))
      ) {
        return true;
      }
      const tks = sigTokens(raw);
      return tks.length > 0 && tks.every(t => nameTokenSet.has(t));
    });
    if (tagHit) {
      matched.push(doc.id);
      continue;
    }
    const body = normTitle(
      [doc.paperTitle, doc.title, doc.abstract, pageSnippets?.get(doc.id)].filter(Boolean).join(' ')
    );
    if (!body) {
      continue;
    }
    if (normName.length >= 4 && (' ' + body + ' ').includes(' ' + normName + ' ')) {
      matched.push(doc.id);
      continue;
    }
    if (!nameTokens.length || (nameTokens.length === 1 && nameTokens[0].length < 4)) {
      continue;
    }
    const bodyWords = new Set(body.split(' '));
    let hits = 0;
    for (const tk of nameTokens) {
      if (bodyWords.has(tk)) {
        hits++;
      }
    }
    if (hits >= needed) {
      matched.push(doc.id);
    }
  }
  return matched;
}

async function mapConcurrent<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  signal: AbortSignal | undefined,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      if (signal?.aborted) {
        throw new ServiceError(499, 'Request canceled.');
      }
      const idx = cursor++;
      out[idx] = await fn(items[idx]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

function loadPageSnippets(ctx: TrendContext): Map<string, string> {
  const out = new Map<string, string>();
  try {
    ctx.withDb(false, db => {
      for (const r of db.prepare('SELECT docId, text FROM doc_pages WHERE page=1').all()) {
        if (typeof r.docId === 'string' && typeof r.text === 'string') {
          out.set(r.docId, r.text.slice(0, 1500));
        }
      }
    });
  } catch {}
  return out;
}

interface CacheTracker {
  total: number;
  hits: number;
  minAt?: number;
}
const trackCache = (
  tracker: CacheTracker,
  res: { fromCache: boolean; fetchedAt: number } | undefined
) => {
  tracker.total++;
  if (!res) {
    return;
  }
  if (res.fromCache) {
    tracker.hits++;
  }
  if (res.fetchedAt > 0 && (tracker.minAt === undefined || res.fetchedAt < tracker.minAt)) {
    tracker.minAt = res.fetchedAt;
  }
};

interface RawTrendRow {
  topicId: string;
  topicName: string;
  counts: Map<number, number>;
  failedYears: Map<number, string>;
  citesItems: { year: number; cites: number }[];
}

const yearSeq = (start: number, end: number): number[] =>
  Array.from({ length: end - start + 1 }, (_, i) => start + i);

export function resolveTrendYearWindow(
  input: { windowYears?: TrendWindow; startYear?: unknown; endYear?: unknown },
  nowYear?: number
): {
  currentYear: number;
  requestedWindow: TrendYearRange;
  requestedYears: number[];
  windowYears: number;
  explicit: boolean;
} {
  const currentYear = nowYear ?? new Date().getUTCFullYear();
  const hasStart = input.startYear !== undefined;
  const hasEnd = input.endYear !== undefined;
  if (hasStart || hasEnd) {
    if (!hasStart || !hasEnd) {
      throw new ServiceError(400, 'Provide both startYear and endYear.');
    }
    const startYear = readInt(
      input.startYear,
      MIN_TREND_YEAR,
      currentYear,
      `startYear must be an integer between ${MIN_TREND_YEAR} and ${currentYear}.`
    );
    const endYear = readInt(
      input.endYear,
      MIN_TREND_YEAR,
      currentYear,
      `endYear must be an integer between ${MIN_TREND_YEAR} and ${currentYear}.`
    );
    if (startYear > endYear) {
      throw new ServiceError(400, 'startYear must be less than or equal to endYear.');
    }
    const span = endYear - startYear + 1;
    if (span > MAX_TREND_SPAN) {
      throw new ServiceError(400, `Year range cannot exceed ${MAX_TREND_SPAN} years.`);
    }
    return {
      currentYear,
      requestedWindow: { startYear, endYear },
      requestedYears: yearSeq(startYear, endYear),
      windowYears: span,
      explicit: true
    };
  }
  const windowYears: TrendWindow = readEnum<TrendWindow>(
    input.windowYears,
    5,
    [3, 5, 8],
    'Choose a 3, 5, or 8 year window.'
  );
  const startYear = currentYear - windowYears + 1;
  return {
    currentYear,
    requestedWindow: { startYear, endYear: currentYear },
    requestedYears: yearSeq(startYear, currentYear),
    windowYears,
    explicit: false
  };
}

function extractCitationItems(
  items: unknown[],
  yearField: string,
  citeField: string
): { year: number; cites: number }[] {
  const out: { year: number; cites: number }[] = [];
  for (const item of items) {
    if (!isObject(item)) {
      continue;
    }
    const y = Number(item[yearField]);
    const c = Number(item[citeField]);
    if (Number.isInteger(y) && Number.isFinite(c) && c >= 0) {
      out.push({ year: y, cites: c });
    }
  }
  return out;
}

function aggregateCitations(
  items: ReadonlyArray<{ year: number; cites: number }>,
  yearSet: ReadonlySet<number>
): { byYear: Map<number, { sum: number; n: number }>; sum: number; n: number } {
  const byYear = new Map<number, { sum: number; n: number }>();
  let sum = 0;
  let n = 0;
  for (const item of items) {
    if (!yearSet.has(item.year)) {
      continue;
    }
    sum += item.cites;
    n++;
    const prev = byYear.get(item.year) ?? { sum: 0, n: 0 };
    byYear.set(item.year, { sum: prev.sum + item.cites, n: prev.n + 1 });
  }
  return { byYear, sum, n };
}

function buildTopicRow(
  raw: RawTrendRow,
  years: number[],
  yearSet: ReadonlySet<number>,
  ytdYear: number | null,
  explicit: boolean,
  docs: ReadonlyArray<DocumentInfo>,
  snippets: ReadonlyMap<string, string>
): TrendTopicRow {
  const counts = explicit
    ? new Map(years.filter(y => !raw.failedYears.has(y)).map(y => [y, raw.counts.get(y) ?? 0]))
    : raw.counts;
  const cites = aggregateCitations(raw.citesItems, yearSet);
  const cells = buildTrendCells(
    years,
    yearSet,
    ytdYear,
    explicit,
    counts,
    raw.failedYears,
    cites.byYear
  );
  const totalVolume = cells.reduce((acc, c) => acc + (c.volume ?? 0), 0);
  const missingSet = raw.failedYears.size ? new Set(raw.failedYears.keys()) : undefined;
  const { recent2yr, prior2yr, growth, lowBase } =
    !explicit && ytdYear !== null
      ? computeTrendGrowth(counts, ytdYear, missingSet)
      : computeWindowTrendGrowth(counts, years, ytdYear, missingSet);
  const localDocIds = matchLocalDocsForTopic(raw.topicId, raw.topicName, docs, snippets);
  return {
    topicId: raw.topicId,
    topicName: raw.topicName,
    totalVolume,
    recent2yr,
    prior2yr,
    growth,
    lowBase,
    citationHeat: computeCitationHeat(cites.sum, cites.n),
    localCount: localDocIds.length,
    localDocIds,
    cells
  };
}

function parseGroupByYear(data: unknown, fetchStart: number, endYear: number): Map<number, number> {
  const counts = new Map<number, number>();
  for (const row of arrOf(isObject(data) ? data.group_by : undefined)) {
    if (!isObject(row)) {
      continue;
    }
    const y = Number(row.key);
    const n = Number(row.count);
    if (Number.isInteger(y) && y >= fetchStart && y <= endYear && Number.isFinite(n) && n >= 0) {
      counts.set(y, n);
    }
  }
  return counts;
}

const sanitizeEpmcQuery = (q: string): string =>
  q
    .replace(/[()"[\]{}\\:]/g, ' ')
    .replace(/&&|\|\|/g, ' ')
    .replace(/\b(?:AND|OR|NOT)\b/g, m => m.toLowerCase())
    .replace(/\s+/g, ' ')
    .trim();
const sanitizeEpmcMesh = (m: string): string => m.replace(/[\\"]/g, '').trim();
const epmcResults = (data: unknown): unknown[] =>
  arrOf(isObject(data) && isObject(data.resultList) ? data.resultList.result : undefined);
const epmcUrl = (
  q: string,
  resultType: 'lite' | 'core',
  pageSize: number,
  sort?: string
): string => {
  const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
  for (const [k, v] of Object.entries({
    query: q,
    format: 'json',
    resultType,
    pageSize: String(pageSize),
    ...(sort ? { sort } : {})
  })) {
    url.searchParams.set(k, v);
  }
  return url.href;
};

async function fetchEpmcRawRow(
  topicId: string,
  topicName: string,
  baseQuery: string,
  requestedStart: number,
  requestedEnd: number,
  fetchStart: number,
  ctx: TrendContext,
  degraded: Set<string>,
  cache: CacheTracker,
  refreshYears: ReadonlySet<number>,
  forceRefresh: boolean
): Promise<RawTrendRow | undefined> {
  const counts = new Map<number, number>();
  const failedYears = new Map<number, string>();
  let anyYearOk = false;
  await mapConcurrent(yearSeq(fetchStart, requestedEnd), 3, ctx.signal, async y => {
    let errMsg = '';
    const mode = forceRefresh || refreshYears.has(y) ? 'refresh' : false;
    const res = await fetchJson(
      'europepmc',
      `epmc:trends:y:${normTitle(baseQuery)}:${y}`,
      epmcUrl(`(${baseQuery}) AND PUB_YEAR:${y}`, 'lite', 1),
      ctx,
      degraded,
      TTL_TRENDS,
      { method: 'GET' },
      mode,
      r => {
        errMsg = r;
      }
    );
    trackCache(cache, res);
    if (res && isObject(res.data)) {
      const n = Number(res.data.hitCount);
      if (Number.isFinite(n) && n >= 0) {
        anyYearOk = true;
        counts.set(y, n);
        return;
      }
      errMsg = errMsg || 'Invalid hitCount';
    }
    failedYears.set(y, errMsg || 'Upstream request failed');
  });
  if (!anyYearOk) {
    return undefined;
  }
  const sampleQ = `(${baseQuery}) AND PUB_YEAR:[${requestedStart} TO ${requestedEnd}]`;
  const sampleRes = await fetchJson(
    'europepmc',
    `epmc:trends:cites:${normTitle(baseQuery)}:${requestedStart}-${requestedEnd}`,
    epmcUrl(sampleQ, 'lite', 25, 'CITED desc'),
    ctx,
    degraded,
    TTL_TRENDS,
    { method: 'GET' },
    forceRefresh ? 'refresh' : false
  );
  trackCache(cache, sampleRes);
  return {
    topicId,
    topicName,
    counts,
    failedYears,
    citesItems: extractCitationItems(epmcResults(sampleRes?.data), 'pubYear', 'citedByCount')
  };
}

export async function queryFieldTrends(
  rawInput: TrendQueryInput,
  ctx: TrendContext
): Promise<TrendQueryResult> {
  const query = single(rawInput.query, 'search query', 250, true);
  const source: TrendSource = rawInput.source ?? 'openalex';
  const metric: TrendMetric = rawInput.metric ?? 'volume';
  const sort: TrendSort = rawInput.sort ?? 'fastest_growing';
  const blindSpotsOnly = rawInput.blindSpotsOnly === true;
  const topicLimit = Math.min(10, Math.max(1, Math.floor(rawInput.topicLimit ?? 8)));
  const forceRefresh = rawInput.forceRefresh === true;
  const retryMissing = rawInput.retryMissing === true;
  const refreshYears = new Set(rawInput.retryYears ?? []);
  const { currentYear, requestedWindow, requestedYears, windowYears, explicit } =
    resolveTrendYearWindow(rawInput, ctx.nowYear);
  const { startYear: requestedStart, endYear: requestedEnd } = requestedWindow;
  const fetchStart = explicit ? requestedStart : Math.min(requestedStart - 1, currentYear - 4);
  const normQ = normTitle(query);
  const docs = ctx.docs ?? [];
  const snippets = loadPageSnippets(ctx);
  const degraded = new Set<string>();
  const cache: CacheTracker = { total: 0, hits: 0 };
  const rawRows: RawTrendRow[] = [];

  if (source === 'openalex' || source === 'all') {
    const discUrl = oaUrl(
      '/works',
      {
        search: query,
        filter: `publication_year:${requestedStart}-${requestedEnd}`,
        group_by: 'primary_topic.id',
        'per-page': '20'
      },
      ctx.settings
    );
    const disc = await fetchJson(
      'openalex',
      `oa:trends:topics:${normQ}:${requestedStart}-${requestedEnd}`,
      discUrl,
      ctx,
      degraded,
      TTL_TRENDS,
      { method: 'GET' },
      forceRefresh ? 'refresh' : false
    );
    trackCache(cache, disc);
    const discovered: { id: string; name: string }[] = [];
    for (const entry of arrOf(isObject(disc?.data) ? disc.data.group_by : undefined)) {
      if (!isObject(entry)) {
        continue;
      }
      const tid = shortTopicId(entry.key);
      const name = typeof entry.key_display_name === 'string' ? entry.key_display_name.trim() : '';
      if (tid && name && !discovered.some(d => d.id === tid)) {
        discovered.push({ id: tid, name });
      }
      if (discovered.length >= topicLimit) {
        break;
      }
    }
    const oaYrMode = forceRefresh || retryMissing ? 'refresh' : false;
    const oaRows = await mapConcurrent(discovered, 3, ctx.signal, async topic => {
      const yrUrl = oaUrl(
        '/works',
        {
          search: query,
          filter: `primary_topic.id:${topic.id},publication_year:${fetchStart}-${requestedEnd}`,
          group_by: 'publication_year'
        },
        ctx.settings
      );
      const ctUrl = oaUrl(
        '/works',
        {
          search: query,
          filter: `primary_topic.id:${topic.id},publication_year:${requestedStart}-${requestedEnd}`,
          sort: 'cited_by_count:desc',
          'per-page': '25',
          select: 'publication_year,cited_by_count'
        },
        ctx.settings
      );
      const [yrRes, ctRes] = await Promise.all([
        fetchJson(
          'openalex',
          `oa:trends:years:${normQ}:${topic.id}:${fetchStart}-${requestedEnd}`,
          yrUrl,
          ctx,
          degraded,
          TTL_TRENDS,
          { method: 'GET' },
          oaYrMode
        ),
        fetchJson(
          'openalex',
          `oa:trends:cites:${normQ}:${topic.id}:${requestedStart}-${requestedEnd}`,
          ctUrl,
          ctx,
          degraded,
          TTL_TRENDS,
          { method: 'GET' },
          forceRefresh ? 'refresh' : false
        )
      ]);
      trackCache(cache, yrRes);
      trackCache(cache, ctRes);
      if (!yrRes) {
        return undefined;
      }
      const counts = parseGroupByYear(yrRes.data, fetchStart, requestedEnd);
      const citesItems = extractCitationItems(
        arrOf(isObject(ctRes?.data) ? ctRes.data.results : undefined),
        'publication_year',
        'cited_by_count'
      );
      return {
        topicId: topic.id,
        topicName: topic.name,
        counts,
        failedYears: new Map<number, string>(),
        citesItems
      };
    });
    for (const row of oaRows) {
      if (row) {
        rawRows.push(row);
      }
    }
  }

  const safeQ = sanitizeEpmcQuery(query);
  let needEpmcAll = source === 'all';
  if (source === 'europepmc') {
    if (!safeQ) {
      throw new ServiceError(400, 'Enter a valid search query.');
    }
    const coreRes = await fetchJson(
      'europepmc',
      `epmc:trends:mesh:${normQ}:${requestedStart}-${requestedEnd}`,
      epmcUrl(`(${safeQ}) AND PUB_YEAR:[${requestedStart} TO ${requestedEnd}]`, 'core', 25),
      ctx,
      degraded,
      TTL_TRENDS,
      { method: 'GET' },
      forceRefresh ? 'refresh' : false
    );
    trackCache(cache, coreRes);
    const meshCounts = new Map<string, number>();
    for (const item of epmcResults(coreRes?.data)) {
      for (const h of arrOf(
        isObject(item) && isObject(item.meshHeadingList)
          ? item.meshHeadingList.meshHeading
          : undefined
      )) {
        const desc =
          isObject(h) && typeof h.descriptorName === 'string'
            ? sanitizeEpmcMesh(h.descriptorName)
            : '';
        if (desc && !/^(humans|animals|male|female|adult|aged|middle aged)$/i.test(desc)) {
          meshCounts.set(desc, (meshCounts.get(desc) ?? 0) + 1);
        }
      }
    }
    const topMesh = [...meshCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, Math.min(topicLimit, 5))
      .map(([m]) => m);
    if (topMesh.length) {
      const epmcRows = await mapConcurrent(topMesh, 2, ctx.signal, m =>
        fetchEpmcRawRow(
          `epmc:mesh:${normTitle(m)}`,
          m,
          `(${safeQ}) AND MESH:"${m}"`,
          requestedStart,
          requestedEnd,
          fetchStart,
          ctx,
          degraded,
          cache,
          refreshYears,
          forceRefresh
        )
      );
      for (const row of epmcRows) {
        if (row) {
          rawRows.push(row);
        }
      }
    } else {
      needEpmcAll = true;
    }
  }
  if (needEpmcAll && safeQ) {
    const epmcSummary = await fetchEpmcRawRow(
      'epmc:all',
      `${query} (Europe PMC / PubMed)`,
      safeQ,
      requestedStart,
      requestedEnd,
      fetchStart,
      ctx,
      degraded,
      cache,
      refreshYears,
      forceRefresh
    );
    if (epmcSummary) {
      rawRows.push(epmcSummary);
    }
  }

  const observedInRequested = new Set<number>();
  const failedInRequested = new Set<number>();
  for (const raw of rawRows) {
    for (const y of raw.counts.keys()) {
      if (y >= requestedStart && y <= requestedEnd) {
        observedInRequested.add(y);
      }
    }
    for (const y of raw.failedYears.keys()) {
      if (y >= requestedStart && y <= requestedEnd) {
        failedInRequested.add(y);
      }
    }
  }
  const years = requestedYears.filter(y => observedInRequested.has(y) || failedInRequested.has(y));
  const missingRequestedYears = requestedYears.filter(
    y => !observedInRequested.has(y) || failedInRequested.has(y)
  );
  const observedYears = requestedYears.filter(y => observedInRequested.has(y));
  const actualWindow: TrendYearRange | null = observedYears.length
    ? { startYear: observedYears[0], endYear: observedYears[observedYears.length - 1] }
    : null;
  const ytdYear: number | null =
    actualWindow && currentYear >= actualWindow.startYear && currentYear <= actualWindow.endYear
      ? currentYear
      : null;
  const yearSet = new Set(years);
  const rows = rawRows.map(raw =>
    buildTopicRow(raw, years, yearSet, ytdYear, explicit, docs, snippets)
  );

  const topics = filterTrendTopics(sortTrendTopics(rows, sort, metric), blindSpotsOnly);
  const fromCache = cache.total > 0 && cache.hits === cache.total;
  return {
    query,
    source,
    windowYears,
    years,
    ytdYear,
    requestedWindow,
    actualWindow,
    missingRequestedYears,
    metric,
    sort,
    blindSpotsOnly,
    topics,
    degraded: [...degraded],
    fromCache,
    ...(cache.minAt !== undefined ? { cachedAt: cache.minAt } : {})
  };
}

function docToTrendPaper(
  doc: DocumentInfo,
  topicId: string,
  topicName: string,
  source: 'openalex' | 'europepmc'
): TrendPaper {
  const authors = (doc.authors ?? '').split(/\s*[;,]\s*/).filter(Boolean);
  const yr = Number(doc.year);
  return {
    id: doc.id,
    title: doc.paperTitle || doc.title,
    authors,
    firstAuthor: authors[0] ?? '',
    lastAuthor: authors.at(-1) ?? '',
    year: Number.isInteger(yr) && yr > 1800 ? yr : undefined,
    venue: doc.venue,
    doi: doc.doi,
    abstract: doc.abstract,
    url: doc.url,
    source,
    inLibrary: true,
    docId: doc.id,
    localDocId: doc.id,
    primaryTopicId: topicId,
    primaryTopicName: topicName
  };
}

const withLibraryMatch = (
  paper: TrendPaper,
  docs: DocumentInfo[],
  primaryTopicId: string,
  primaryTopicName: string
): TrendPaper => {
  const matched = attachLibraryMatch(paper, docs);
  return {
    ...matched,
    ...(matched.docId ? { localDocId: matched.docId } : {}),
    primaryTopicId,
    primaryTopicName
  };
};
const readEnum = <T extends string | number>(
  v: unknown,
  def: T,
  allowed: readonly T[],
  msg: string
): T => {
  const hit = allowed.find(a => a === (v === undefined ? def : v));
  if (hit === undefined) {
    throw new ServiceError(400, msg);
  }
  return hit;
};
const readInt = (v: unknown, min: number, max: number, msg: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
    throw new ServiceError(400, msg);
  }
  return v;
};

export async function queryTrendPapers(
  rawInput: TrendPapersInput,
  ctx: TrendContext
): Promise<TrendPapersResult> {
  const query = single(rawInput.query, 'search query', 250, true);
  const topicId = single(rawInput.topicId, 'topic ID', 128, true);
  const topicName = rawInput.topicName ? single(rawInput.topicName, 'topic name', 200) : topicId;
  const year = rawInput.year;
  if (!Number.isInteger(year) || year < 1900 || year > 2100) {
    throw new ServiceError(400, 'Enter a valid publication year.');
  }
  const source: TrendSource = rawInput.source ?? 'openalex';
  const sort: TrendPaperSort = rawInput.sort ?? 'representative';
  const limit = Math.min(25, Math.max(1, Math.floor(rawInput.limit ?? 15)));
  const docs = ctx.docs ?? [];
  const degraded = new Set<string>();
  const finish = (
    tid: string,
    papers: TrendPaper[],
    res?: { fromCache: boolean; fetchedAt: number }
  ): TrendPapersResult => ({
    query,
    topicId: tid,
    topicName,
    year,
    source,
    sort,
    papers,
    degraded: [...degraded],
    fromCache: Boolean(res?.fromCache),
    ...(res?.fetchedAt ? { cachedAt: res.fetchedAt } : {})
  });

  const isEpmc = source === 'europepmc' || topicId.startsWith('epmc:');
  if (sort === 'library') {
    const matched = new Set(
      matchLocalDocsForTopic(topicId, topicName, docs, loadPageSnippets(ctx))
    );
    const papers = docs
      .filter(d => matched.has(d.id))
      .map(d => docToTrendPaper(d, topicId, topicName, isEpmc ? 'europepmc' : 'openalex'))
      .sort(
        (a, b) =>
          Number(b.year === year) - Number(a.year === year) ||
          (b.year ?? 0) - (a.year ?? 0) ||
          a.title.localeCompare(b.title)
      )
      .slice(0, limit);
    return finish(topicId, papers);
  }

  if (isEpmc) {
    const isAll = topicId === 'epmc:all';
    const meshSlug = topicId.startsWith('epmc:mesh:')
      ? topicId.slice('epmc:mesh:'.length).trim()
      : '';
    const cleanMesh = meshSlug ? sanitizeEpmcMesh(rawInput.topicName ? topicName : meshSlug) : '';
    if (!isAll && !cleanMesh) {
      throw new ServiceError(400, 'Invalid Europe PMC topic ID.');
    }
    const safeQ = sanitizeEpmcQuery(query);
    if (!safeQ) {
      throw new ServiceError(400, 'Enter a valid search query.');
    }
    const epmcQ = isAll
      ? `(${safeQ}) AND PUB_YEAR:${year}`
      : `(${safeQ}) AND MESH:"${cleanMesh}" AND PUB_YEAR:${year}`;
    const res = await fetchJson(
      'europepmc',
      `epmc:trends:papers:${normTitle(query)}:${topicId}:${year}:${sort}:${limit}`,
      epmcUrl(epmcQ, 'core', limit, sort === 'newest' ? 'P_PDATE_D desc' : 'CITED desc'),
      ctx,
      degraded,
      TTL_TRENDS
    );
    const papers = epmcResults(res?.data)
      .map(parseEpmcItem)
      .filter((p): p is NonNullable<typeof p> => Boolean(p && p.year === year))
      .map(p => withLibraryMatch(p, docs, topicId, topicName))
      .slice(0, limit);
    return finish(topicId, papers, res);
  }

  const oaTopicId = shortTopicId(topicId);
  if (!oaTopicId) {
    throw new ServiceError(400, 'Invalid OpenAlex topic ID.');
  }
  const url = oaUrl(
    '/works',
    {
      search: query,
      filter: `primary_topic.id:${oaTopicId},publication_year:${year}`,
      sort: sort === 'newest' ? 'publication_date:desc' : 'cited_by_count:desc',
      'per-page': String(limit)
    },
    ctx.settings
  );
  const res = await fetchJson(
    'openalex',
    `oa:trends:papers:${normTitle(query)}:${oaTopicId}:${year}:${sort}:${limit}`,
    url,
    ctx,
    degraded,
    TTL_TRENDS
  );
  const papers = arrOf(isObject(res?.data) ? res.data.results : undefined)
    .map(parseOaWork)
    .filter((w): w is NonNullable<typeof w> =>
      Boolean(w && w.paper.year === year && w.primaryTopicId === oaTopicId)
    )
    .map(w => withLibraryMatch(w.paper, docs, oaTopicId, w.primaryTopicName ?? topicName))
    .slice(0, limit);
  return finish(oaTopicId, papers, res);
}

const readOptBool = (v: unknown, name: string): boolean => {
  if (v !== undefined && typeof v !== 'boolean') {
    throw new ServiceError(400, `Invalid ${name} option.`);
  }
  return v === true;
};

export function readTrendQueryInput(input: Input): TrendQueryInput {
  const blindSpotsOnly = readOptBool(input.blindSpotsOnly, 'blindSpotsOnly');
  const retryMissing = readOptBool(input.retryMissing, 'retryMissing');
  const forceRefresh = readOptBool(input.forceRefresh, 'forceRefresh');
  const windowYears = readEnum<TrendWindow>(
    input.windowYears,
    5,
    [3, 5, 8],
    'Choose a 3, 5, or 8 year window.'
  );
  const range =
    input.startYear !== undefined || input.endYear !== undefined
      ? resolveTrendYearWindow({ windowYears, startYear: input.startYear, endYear: input.endYear })
          .requestedWindow
      : undefined;
  if (
    input.retryYears !== undefined &&
    (!Array.isArray(input.retryYears) || input.retryYears.length > MAX_TREND_SPAN)
  ) {
    throw new ServiceError(400, 'Invalid retryYears.');
  }
  const cur = new Date().getUTCFullYear();
  const retryYears = Array.isArray(input.retryYears)
    ? [
        ...new Set(
          input.retryYears.map(y => readInt(y, MIN_TREND_YEAR, cur, 'Invalid retry year.'))
        )
      ]
    : undefined;
  return {
    query: single(input.query, 'search query', 250, true),
    source: readEnum<TrendSource>(
      input.source,
      'openalex',
      ['openalex', 'europepmc', 'all'],
      'Choose openalex, europepmc, or all.'
    ),
    windowYears,
    ...(range ? { startYear: range.startYear, endYear: range.endYear } : {}),
    metric: readEnum<TrendMetric>(
      input.metric,
      'volume',
      ['volume', 'growth', 'citations'],
      'Choose volume, growth, or citations.'
    ),
    sort: readEnum<TrendSort>(
      input.sort,
      'fastest_growing',
      ['fastest_growing', 'hottest', 'blind_spots_first'],
      'Choose fastest_growing, hottest, or blind_spots_first.'
    ),
    blindSpotsOnly,
    topicLimit:
      input.topicLimit === undefined
        ? undefined
        : readInt(input.topicLimit, 1, 10, 'Invalid topic limit.'),
    ...(retryMissing ? { retryMissing: true } : {}),
    ...(forceRefresh ? { forceRefresh: true } : {}),
    ...(retryYears?.length ? { retryYears } : {})
  };
}
export function readTrendPapersInput(input: Input): TrendPapersInput {
  return {
    query: single(input.query, 'search query', 250, true),
    topicId: single(input.topicId, 'topic ID', 128, true),
    topicName:
      input.topicName === undefined ? undefined : single(input.topicName, 'topic name', 200),
    year: readInt(input.year, 1900, 2100, 'Enter a valid publication year.'),
    source: readEnum<TrendSource>(
      input.source,
      'openalex',
      ['openalex', 'europepmc', 'all'],
      'Choose openalex, europepmc, or all.'
    ),
    sort: readEnum<TrendPaperSort>(
      input.sort,
      'representative',
      ['representative', 'newest', 'library'],
      'Choose representative, newest, or library.'
    ),
    limit:
      input.limit === undefined ? undefined : readInt(input.limit, 1, 25, 'Invalid paper limit.')
  };
}
