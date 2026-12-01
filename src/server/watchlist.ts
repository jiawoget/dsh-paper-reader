import { randomUUID } from 'node:crypto';
import { extractArxivId } from '../shared/citation-export.js';
import {
  cleanHardFilters,
  evaluateHardFilters,
  parseHardFilters,
  pickWatchlistScope,
  sanitizeCriteriaList,
  sanitizeHardFilters,
  stripConstraintClauses
} from '../shared/deep-search-filters.js';
import type {
  DeepSearchHardFilters,
  WatchlistCheckResult,
  WatchlistCheckStatus,
  WatchlistEntry,
  WatchlistItem,
  WatchlistKind
} from '../shared/deep-search-types.js';
import type { DocumentInfo, GraphPaper, GraphSource } from '../shared/types.js';
import {
  arrOf,
  attachLibraryMatch,
  cleanDoi,
  fetchJson,
  normTitle,
  paperCanonKey,
  paperIdentityKeys,
  parseS2Paper,
  resolveAcademicPaper,
  S2_FIELDS,
  s2Headers,
  shortOaId,
  type GraphContext
} from './academic-graph.js';
import { searchSourcePapers } from './deep-search.js';
import type { Library } from './library.js';
import type { ReaderStore } from './reader-store.js';
import {
  deleteWatchlistEntry,
  getWatchlistEntry,
  listWatchlistEntries,
  upsertWatchlistEntry,
  VALID_GRAPH_SOURCES
} from './research-store.js';
import { isObject, ServiceError, single, type Input } from './service-types.js';

interface WatchlistDeps {
  store: ReaderStore;
  library: Library;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}
interface WatchRow {
  paper: GraphPaper;
  pubDate?: string;
}
interface FetchWatchResult {
  bySource: Map<GraphSource, WatchRow[]>;
  succeeded: Set<GraphSource>;
  failed: Set<GraphSource>;
  workId?: string;
  selfKeys: Set<string>;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isIsoDate = (s: string): boolean => {
  if (!DATE_RE.test(s)) {
    return false;
  }
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const todayIso = (): string => new Date().toISOString().slice(0, 10);
const defaultCursor = (): string =>
  new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
const isAbort = (err: unknown, signal?: AbortSignal): boolean =>
  Boolean(signal?.aborted) ||
  (err instanceof ServiceError && err.status === 499) ||
  (err instanceof Error && err.name === 'AbortError');
const minCursor = (
  sources: readonly GraphSource[],
  cursors: Partial<Record<GraphSource, string>>,
  fallback: string
): string => {
  const vals = sources.map(s => cursors[s]).filter((v): v is string => Boolean(v && isIsoDate(v)));
  return vals.length ? vals.reduce((a, b) => (b < a ? b : a)) : fallback;
};

function advanceSourceCursor(prev: string, items: readonly WatchRow[], today: string): string {
  let maxDate = '';
  let hasDate = false;
  for (const { pubDate } of items) {
    if (pubDate && isIsoDate(pubDate)) {
      hasDate = true;
      if (pubDate <= today && pubDate > maxDate) {
        maxDate = pubDate;
      }
    }
  }
  if (maxDate > prev) {
    return maxDate;
  }
  if ((!items.length || !hasDate) && today > prev) {
    return today;
  }
  return prev;
}

function preferenceScore(paper: GraphPaper, preferences: readonly string[]): number {
  const hay = normTitle(`${paper.title} ${paper.abstract ?? ''} ${paper.venue ?? ''}`);
  if (!hay) {
    return 0;
  }
  let hits = 0;
  for (const pref of preferences) {
    const tokens = normTitle(pref)
      .split(' ')
      .filter(w => w.length >= 2);
    if (tokens.length && tokens.every(tok => hay.includes(tok))) {
      hits += 2;
    } else if (tokens.some(tok => tok.length >= 4 && hay.includes(tok))) {
      hits += 1;
    }
  }
  return hits;
}

function parseSources(
  raw: unknown,
  kind: WatchlistKind,
  hardFilters?: DeepSearchHardFilters
): GraphSource[] {
  if (raw === undefined) {
    return kind === 'paper'
      ? ['openalex', 's2']
      : hardFilters?.peerReviewedOnly
        ? ['openalex', 'europepmc']
        : ['openalex', 'europepmc', 'arxiv'];
  }
  if (!Array.isArray(raw) || !raw.length || raw.length > 4) {
    throw new ServiceError(400, 'Choose 1 to 4 watchlist sources.');
  }
  const out = [
    ...new Set(
      raw.filter(
        (s): s is GraphSource => typeof s === 'string' && VALID_GRAPH_SOURCES.has(s as GraphSource)
      )
    )
  ];
  if (!out.length || out.length !== new Set(raw).size) {
    throw new ServiceError(400, 'Choose valid watchlist sources.');
  }
  return out;
}

export const listWatchlist = (deps: WatchlistDeps): { entries: WatchlistEntry[] } => ({
  entries: deps.store.withDb(false, listWatchlistEntries)
});
export const deleteWatchlist = (
  input: Input,
  deps: WatchlistDeps
): { id: string; deleted: boolean } =>
  deps.store.withDb(true, db =>
    deleteWatchlistEntry(db, single(input.id, 'watchlist ID', 128, true))
  );

export async function saveWatchlist(
  input: Input,
  deps: WatchlistDeps
): Promise<{ entry: WatchlistEntry }> {
  if (input.kind !== 'topic' && input.kind !== 'paper') {
    throw new ServiceError(400, 'Choose topic or paper watchlist kind.');
  }
  const kind: WatchlistKind = input.kind;
  const id = input.id === undefined ? randomUUID() : single(input.id, 'watchlist ID', 128, true);
  const prev = deps.store.withDb(false, db => getWatchlistEntry(db, id));
  const docId =
    input.docId === undefined ? prev?.docId : single(input.docId, 'document ID', 512) || undefined;
  const doc = docId ? await deps.library.get(docId) : undefined;
  const rawQuery =
    input.query === undefined
      ? (prev?.query ?? (doc ? doc.doi || doc.paperTitle || doc.title : ''))
      : single(input.query, 'watchlist query', 500);
  const workId =
    input.workId === undefined
      ? (prev?.workId ?? (doc?.doi ? cleanDoi(doc.doi) : undefined))
      : single(input.workId, 'work ID', 200) || undefined;
  const query = rawQuery || workId || '';
  if (!query) {
    throw new ServiceError(400, 'Provide a query, document, or work ID for this watchlist.');
  }
  const parsedFilters = sanitizeHardFilters(input.hardFilters);
  if (parsedFilters.error) {
    throw new ServiceError(400, parsedFilters.error);
  }
  const parsedPrefs = sanitizeCriteriaList(input.preferences, 'preferences', 120);
  if (parsedPrefs.error) {
    throw new ServiceError(400, parsedPrefs.error);
  }
  const parsedUninh = sanitizeCriteriaList(input.uninheritedCriteria, 'uninheritedCriteria', 160);
  if (parsedUninh.error) {
    throw new ServiceError(400, parsedUninh.error);
  }
  const hardFilters =
    input.hardFilters !== undefined
      ? cleanHardFilters(parsedFilters.value)
      : prev
        ? prev.hardFilters
        : kind === 'topic'
          ? cleanHardFilters(parseHardFilters(query))
          : undefined;
  const preferences = input.preferences !== undefined ? parsedPrefs.value : prev?.preferences;
  const uninheritedCriteria =
    input.uninheritedCriteria !== undefined ? parsedUninh.value : prev?.uninheritedCriteria;
  const label =
    input.label !== undefined
      ? single(input.label, 'watchlist label', 120, true)
      : prev?.label || (doc?.paperTitle || doc?.title || query).slice(0, 120);
  const sources =
    input.sources === undefined && prev
      ? prev.sources
      : parseSources(input.sources, kind, hardFilters);
  const baseCursor =
    input.cursorDate === undefined
      ? prev?.cursorDate || defaultCursor()
      : single(input.cursorDate, 'cursor date', 16, true);
  if (!isIsoDate(baseCursor)) {
    throw new ServiceError(400, 'Cursor date must be a valid YYYY-MM-DD date.');
  }
  const cursorsBySource: Partial<Record<GraphSource, string>> = {};
  for (const s of sources) {
    cursorsBySource[s] =
      input.cursorDate !== undefined ? baseCursor : (prev?.cursorsBySource?.[s] ?? baseCursor);
  }
  const cursorDate = minCursor(sources, cursorsBySource, baseCursor);
  const lastFailedSources =
    input.cursorDate !== undefined
      ? []
      : (prev?.lastFailedSources ?? []).filter(s => sources.includes(s));
  const lastCheckStatus: WatchlistCheckStatus =
    input.cursorDate !== undefined ? 'idle' : (prev?.lastCheckStatus ?? 'idle');
  const now = new Date().toISOString();
  return {
    entry: deps.store.withDb(true, db =>
      upsertWatchlistEntry(db, {
        id,
        kind,
        label,
        query,
        ...(docId ? { docId } : {}),
        ...(workId ? { workId } : {}),
        sources,
        ...pickWatchlistScope({ hardFilters, preferences, uninheritedCriteria }),
        cursorDate,
        cursorsBySource,
        lastCheckStatus,
        ...(lastFailedSources.length ? { lastFailedSources } : {}),
        seenKeys: prev?.seenKeys ?? [],
        unread: prev?.unread ?? [],
        ...(prev?.lastCheckedAt ? { lastCheckedAt: prev.lastCheckedAt } : {}),
        createdAt: prev?.createdAt ?? now,
        updatedAt: now
      })
    )
  };
}

export function markWatchlistRead(input: Input, deps: WatchlistDeps): { entry: WatchlistEntry } {
  const id = single(input.id, 'watchlist ID', 128, true);
  const keys =
    input.keys === undefined
      ? undefined
      : (() => {
          if (!Array.isArray(input.keys) || input.keys.length > 500) {
            throw new ServiceError(400, 'Invalid watchlist keys.');
          }
          return new Set(input.keys.map(k => single(k, 'watchlist item key', 256, true)));
        })();
  return {
    entry: deps.store.withDb(true, db => {
      const cur = getWatchlistEntry(db, id);
      if (!cur) {
        throw new ServiceError(404, 'Watchlist entry not found.');
      }
      return upsertWatchlistEntry(db, {
        ...cur,
        unread: keys ? cur.unread.filter(i => !keys.has(i.key)) : [],
        updatedAt: new Date().toISOString()
      });
    })
  };
}

async function fetchWatchPapers(
  entry: WatchlistEntry,
  docs: DocumentInfo[],
  ctx: GraphContext
): Promise<FetchWatchResult> {
  const bySource = new Map<GraphSource, WatchRow[]>();
  const succeeded = new Set<GraphSource>();
  const failed = new Set<GraphSource>();
  const selfKeys = new Set<string>();
  let workId = entry.workId;
  const cursorOf = (src: GraphSource): string => entry.cursorsBySource?.[src] ?? entry.cursorDate;
  const runSource = async (
    src: GraphSource,
    task: (srcDeg: Set<string>) => Promise<WatchRow[]>
  ) => {
    const srcDeg = new Set<string>();
    try {
      const rows = await task(srcDeg);
      if (srcDeg.size) {
        failed.add(src);
      } else {
        succeeded.add(src);
        bySource.set(src, rows);
      }
    } catch (err) {
      if (isAbort(err, ctx.signal)) {
        throw err;
      }
      failed.add(src);
    }
  };
  if (entry.kind === 'topic') {
    const searchQ = stripConstraintClauses(entry.query);
    const yearFloor = entry.hardFilters?.yearFrom ? `${entry.hardFilters.yearFrom}-01-01` : '';
    for (const src of entry.sources) {
      const srcCursor = cursorOf(src);
      const since = yearFloor > srcCursor ? yearFloor : srcCursor;
      await runSource(src, srcDeg =>
        searchSourcePapers(src, searchQ, ctx, srcDeg, {
          since,
          limit: 20,
          noCache: true,
          cacheKey: `wl:${src}:${entry.id}`
        })
      );
    }
    return { bySource, succeeded, failed, workId, selfKeys };
  }
  const localDoc = entry.docId ? docs.find(d => d.id === entry.docId) : undefined;
  const oaId0 = shortOaId(workId);
  const docDoi = cleanDoi(localDoc?.doi);
  const workDoi = workId && !oaId0 ? cleanDoi(workId) : undefined;
  const axId = workId && !oaId0 && !workDoi?.startsWith('10.') ? extractArxivId(workId) : undefined;
  let oaId = oaId0;
  let s2Key = workDoi?.startsWith('10.')
    ? 'DOI:' + workDoi
    : axId
      ? 'ARXIV:' + axId
      : workId && !oaId
        ? workId
        : docDoi
          ? 'DOI:' + docDoi
          : '';
  for (const k of [
    oaId && 'oa:' + oaId,
    docDoi && 'doi:' + docDoi.toLowerCase(),
    workDoi?.startsWith('10.') && 'doi:' + workDoi.toLowerCase(),
    axId && 'arxiv:' + axId.toLowerCase()
  ]) {
    if (k) {
      selfKeys.add(k);
    }
  }
  if ((entry.sources.includes('openalex') && !oaId) || (entry.sources.includes('s2') && !s2Key)) {
    const resolved = await resolveAcademicPaper(
      (!oaId && workId) ||
        docDoi ||
        localDoc?.url ||
        localDoc?.paperTitle ||
        localDoc?.title ||
        entry.query,
      ctx
    );
    if (resolved.paper) {
      oaId = oaId ?? resolved.paper.openAlexId;
      s2Key =
        s2Key ||
        resolved.paper.s2Id ||
        (resolved.paper.doi
          ? 'DOI:' + resolved.paper.doi
          : resolved.paper.arxivId
            ? 'ARXIV:' + resolved.paper.arxivId
            : '');
      workId =
        oaId ?? resolved.paper.doi ?? resolved.paper.arxivId ?? resolved.paper.s2Id ?? workId;
      for (const k of paperIdentityKeys(resolved.paper)) {
        selfKeys.add(k);
      }
    }
  }
  if (entry.sources.includes('openalex')) {
    if (oaId) {
      const oaCursor = cursorOf('openalex');
      await runSource('openalex', srcDeg =>
        searchSourcePapers('openalex', '', ctx, srcDeg, {
          oaFilter: `cites:${oaId},from_publication_date:${oaCursor}`,
          limit: 20,
          noCache: true,
          cacheKey: `wl:oacite:${entry.id}`
        })
      );
    } else {
      failed.add('openalex');
    }
  }
  if (entry.sources.includes('s2')) {
    if (s2Key) {
      const s2Year = Number(cursorOf('s2').slice(0, 4)) || 1900;
      await runSource('s2', async srcDeg => {
        const res = await fetchJson(
          's2',
          `wl:s2cite:${entry.id}`,
          `https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(s2Key)}/citations?fields=${S2_FIELDS}&limit=20`,
          ctx,
          srcDeg,
          60_000,
          { method: 'GET', headers: s2Headers(ctx.settings) },
          true
        );
        const rows: WatchRow[] = [];
        for (const row of arrOf(isObject(res?.data) ? res.data.data : undefined)) {
          const p = parseS2Paper(isObject(row) ? row.citingPaper : undefined);
          if (p && (!p.year || p.year >= s2Year)) {
            rows.push({ paper: p });
          }
        }
        return rows;
      });
    } else {
      failed.add('s2');
    }
  }
  return { bySource, succeeded, failed, workId, selfKeys };
}

export async function checkWatchlist(
  input: Input,
  deps: WatchlistDeps,
  signal?: AbortSignal
): Promise<WatchlistCheckResult> {
  const targetId = input.id === undefined ? undefined : single(input.id, 'watchlist ID', 128, true);
  const all = deps.store.withDb(false, listWatchlistEntries);
  const targets = targetId ? all.filter(e => e.id === targetId) : all;
  if (targetId && !targets.length) {
    throw new ServiceError(404, 'Watchlist entry not found.');
  }
  const docs = await deps.library.list();
  const allDegraded = new Set<string>();
  const ctx: GraphContext = {
    withDb: (w, run) => deps.store.withDb(w, run),
    settings: deps.store.settings(),
    fetchFn: deps.fetchFn,
    sleepFn: deps.sleepFn,
    docs,
    signal
  };
  let newItemsCount = 0;
  let checkedCount = 0;
  let anySucceeded = false;
  let anyFailed = false;
  for (const entry of targets) {
    if (signal?.aborted) {
      break;
    }
    const { bySource, succeeded, failed, workId, selfKeys } = await fetchWatchPapers(
      entry,
      docs,
      ctx
    );
    checkedCount++;
    if (succeeded.size) {
      anySucceeded = true;
    }
    if (failed.size || !succeeded.size) {
      anyFailed = true;
    }
    for (const d of failed) {
      allDegraded.add(d);
    }
    deps.store.withDb(true, db => {
      const cur = getWatchlistEntry(db, entry.id);
      if (!cur) {
        return;
      }
      const seen = new Set(cur.seenKeys);
      const curUnreadKeys = new Set(
        cur.unread.flatMap(i => [i.key, ...paperIdentityKeys(i.paper)])
      );
      const nowIso = new Date().toISOString();
      const today = todayIso();
      const fresh: WatchlistItem[] = [];
      const nextCursors: Partial<Record<GraphSource, string>> = {};
      for (const s of cur.sources) {
        const curC = cur.cursorsBySource?.[s] ?? cur.cursorDate;
        const startC = entry.cursorsBySource?.[s] ?? entry.cursorDate;
        nextCursors[s] =
          succeeded.has(s) && !failed.has(s) && curC === startC
            ? advanceSourceCursor(startC, bySource.get(s) ?? [], today)
            : curC;
      }
      for (const s of entry.sources) {
        if (!succeeded.has(s)) {
          continue;
        }
        for (const { paper } of bySource.get(s) ?? []) {
          if (cur.hardFilters && evaluateHardFilters(paper, cur.hardFilters).excluded) {
            continue;
          }
          const key = paperCanonKey(paper);
          const pKeys = paperIdentityKeys(paper);
          const allKeys = pKeys.length ? pKeys : [key];
          if (allKeys.some(k => selfKeys.has(k))) {
            continue;
          }
          if (curUnreadKeys.has(key) || allKeys.some(k => curUnreadKeys.has(k) || seen.has(k))) {
            for (const k of allKeys) {
              seen.add(k);
            }
            continue;
          }
          for (const k of allKeys) {
            seen.add(k);
            curUnreadKeys.add(k);
          }
          fresh.push({ key, paper: attachLibraryMatch(paper, docs), foundAt: nowIso });
        }
      }
      if (fresh.length > 1 && cur.preferences?.length) {
        const prefs = cur.preferences;
        fresh.sort((a, b) => preferenceScore(b.paper, prefs) - preferenceScore(a.paper, prefs));
      }
      const nextCursorDate =
        cur.cursorDate === entry.cursorDate
          ? minCursor(cur.sources, nextCursors, cur.cursorDate)
          : cur.cursorDate;
      const lastCheckStatus: WatchlistCheckStatus =
        failed.size === 0 && succeeded.size > 0
          ? 'up_to_date'
          : succeeded.size > 0
            ? 'partial_failure'
            : 'failed';
      const lastFailedSources = failed.size
        ? [...failed]
        : succeeded.size
          ? []
          : [...entry.sources];
      newItemsCount += fresh.length;
      upsertWatchlistEntry(db, {
        ...cur,
        ...(workId && cur.workId === entry.workId ? { workId } : {}),
        cursorDate: nextCursorDate,
        cursorsBySource: nextCursors,
        lastCheckStatus,
        ...(lastFailedSources.length ? { lastFailedSources } : { lastFailedSources: undefined }),
        seenKeys: [...seen].slice(-1000),
        unread: [...fresh, ...cur.unread].slice(0, 100),
        lastCheckedAt: nowIso,
        updatedAt: nowIso
      });
    });
  }
  const status: Exclude<WatchlistCheckStatus, 'idle'> = !anyFailed
    ? 'up_to_date'
    : anySucceeded
      ? 'partial_failure'
      : 'failed';
  return {
    entries: deps.store.withDb(false, listWatchlistEntries),
    checkedCount,
    newItemsCount,
    degraded: [...allDegraded],
    status
  };
}
