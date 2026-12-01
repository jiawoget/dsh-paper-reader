import { parseAcademicInput } from '../../shared/academic-intake.js';
import { computeCitationTallies } from '../../shared/citation-coverage.js';
import { extractArxivId } from '../../shared/citation-export.js';
import type {
  CitationAnalyzeInput,
  CitationDirection,
  CitationReport,
  CitationStance,
  CitationStatement,
  CitationTargetInfo
} from '../../shared/citation-stance-types.js';
import type { DocumentInfo, GraphPaper, GraphSource } from '../../shared/types.js';

export const CITATIONS_RECENT_KEY = 'reader.citations.recent';
export const SNIPPET_CAP = 220;
export const EMPTY_TALLIES = computeCitationTallies([]);
export type SourceFilter = 'all' | 'local' | 'external';
export type YearFilter = 'all' | '2y' | '5y';
export type SortMode = 'local' | 'newest' | 'influential' | 'contrasting';
export interface RecentCitationEntry {
  key: string;
  title: string;
  year?: number;
  docId?: string;
  doi?: string;
  arxivId?: string;
  query?: string;
}
export const defaultFilters = () => ({
  section: '',
  source: 'all' as SourceFilter,
  excludeSelf: false,
  yearRange: 'all' as YearFilter,
  search: '',
  sort: 'local' as SortMode
});
export type CitFilters = ReturnType<typeof defaultFilters>;
export const emptyCitationTarget = (docId = '') => ({ docId, doi: '', arxivId: '', query: '' });
export type CitationsTarget = ReturnType<typeof emptyCitationTarget>;
type IdFields = { key?: string; docId?: string; doi?: string; arxivId?: string; query?: string };

const PRIO: Record<CitationStance, number> = {
  contrasting: 0,
  extending: 1,
  supporting: 2,
  mentioning: 3,
  unclassified: 4
};
const YR_OFF: Record<YearFilter, number> = { all: 0, '2y': 1, '5y': 4 };
const BARE_ID = /^10\.\d{4,9}\/\S+$|^arxiv:\S+$|^pmid:?\s*\d+$|^w\d+$/i;
const cleanDoi = (v?: string) =>
  (v ?? '')
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
const norm = (s?: string) =>
  (s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const asStr = (v: unknown) => (typeof v === 'string' ? v : undefined);
const axOf = (ax?: string, doi?: string) => (ax?.trim() || extractArxivId(doi) || '').toLowerCase();
const isBareId = (s: string, doi?: string, ax?: string) => {
  const low = s.trim().toLowerCase();
  return !low || low === doi?.toLowerCase() || low === `arxiv:${ax}` || BARE_ID.test(low);
};
const store = () => (typeof localStorage !== 'undefined' ? localStorage : null);

export const isStance = (v?: string): v is CitationStance => Boolean(v && v in PRIO);
export const formatAuthors = (a: readonly string[]) =>
  a.length > 4 ? `${a.slice(0, 4).join(', ')} et al.` : a.join(', ');
export const hasCitationTarget = (t: CitationsTarget) =>
  Boolean(t.docId || t.doi || t.arxivId || t.query);
export const pickTarget = (x?: Partial<CitationsTarget>): CitationsTarget => ({
  docId: x?.docId ?? '',
  doi: x?.doi ?? '',
  arxivId: x?.arxivId ?? '',
  query: x?.query ?? ''
});

export function citationAnalyzePayload(
  t: CitationsTarget,
  direction: CitationDirection,
  forceRefresh: boolean
): CitationAnalyzeInput {
  if (!hasCitationTarget(t)) {
    return {};
  }
  const base = { direction, ...(forceRefresh && { forceRefresh: true }) };
  if (t.docId) {
    return { docId: t.docId, ...base };
  }
  return {
    ...(t.doi && { doi: t.doi }),
    ...(t.arxivId && { arxivId: t.arxivId }),
    ...(t.query && { query: t.query }),
    ...base
  };
}

export function citationTargetTitle(
  t: CitationsTarget,
  report: CitationReport | null,
  docs: readonly DocumentInfo[],
  hint = ''
): string {
  const doc = t.docId ? docs.find(d => d.id === t.docId) : undefined;
  const ax = t.arxivId ? `arXiv:${t.arxivId}` : '';
  return report?.target.title || doc?.paperTitle || doc?.title || hint || t.query || t.doi || ax;
}

export function resolveTargetAfterReport(
  prev: CitationsTarget,
  info: CitationTargetInfo
): CitationsTarget {
  const docId = prev.docId || info.docId || '';
  const doi = prev.doi || info.doi || '';
  const arxivId = prev.arxivId || info.arxivId || '';
  const fb = info.pmid ? `PMID:${info.pmid}` : info.title || prev.query;
  return { docId, doi, arxivId, query: docId || doi || arxivId ? '' : fb };
}

export function statementToGraphPaper(
  s: CitationStatement,
  docs: readonly DocumentInfo[],
  saved: Readonly<Record<string, string>>
): GraphPaper {
  const { citingKey, citingTitle, citingAuthors, citingDoi, citingArxiv } = s;
  const doiL = citingDoi?.toLowerCase();
  const axL = citingArxiv?.toLowerCase();
  const nt = norm(citingTitle);
  const direct = [s.citingDocId, saved[citingKey]].find(k => k && docs.some(d => d.id === k));
  const localId =
    direct ??
    docs.find(
      d =>
        (doiL && d.doi?.toLowerCase().includes(doiL)) ||
        (axL && (d.url?.toLowerCase().includes(axL) || d.doi?.toLowerCase().includes(axL))) ||
        (nt.length >= 16 && norm(d.paperTitle || d.title) === nt)
    )?.id;
  const source: GraphSource = s.source === 's2' || s.source === 'europepmc' ? s.source : 'openalex';
  const oaPdfUrl = citingArxiv ? `https://arxiv.org/pdf/${citingArxiv}.pdf` : undefined;
  return {
    id: citingKey,
    title: citingTitle,
    authors: citingAuthors,
    firstAuthor: citingAuthors[0] ?? '',
    lastAuthor: citingAuthors.at(-1) ?? '',
    ...(s.citingYear && { year: s.citingYear }),
    ...(citingDoi && { doi: citingDoi }),
    ...(citingArxiv && { arxivId: citingArxiv, oaPdfUrl }),
    ...(s.citingUrl && { url: s.citingUrl }),
    source,
    inLibrary: Boolean(localId),
    ...(localId && { docId: localId })
  };
}

export function canonicalCitationTargetKey(t: IdFields): string {
  if (t.docId?.trim()) {
    return `doc:${t.docId.trim()}`;
  }
  const doi = cleanDoi(t.doi).toLowerCase();
  if (doi && !/^10\.48550\/arxiv\./i.test(doi)) {
    return `doi:${doi}`;
  }
  const ax = axOf(t.arxivId, doi);
  if (ax) {
    return `arxiv:${ax}`;
  }
  if (doi) {
    return `doi:${doi}`;
  }
  const q = t.query?.trim().toLowerCase();
  return q ? `q:${q}` : '';
}

export function sameCitationIdentity(a: IdFields, b: IdFields): boolean {
  const axA = axOf(a.arxivId, a.doi);
  const doiEq = a.doi && b.doi && cleanDoi(a.doi).toLowerCase() === cleanDoi(b.doi).toLowerCase();
  return Boolean(
    (a.key && a.key === b.key) ||
    (a.docId && a.docId === b.docId) ||
    doiEq ||
    (axA && axA === axOf(b.arxivId, b.doi))
  );
}

export function upsertRecentCitations(
  list: readonly RecentCitationEntry[],
  input: Omit<RecentCitationEntry, 'key'> & { key?: string },
  max = 8
): RecentCitationEntry[] {
  const rawTitle = input.title.trim();
  const docId = input.docId?.trim() || undefined;
  const doi = cleanDoi(input.doi) || undefined;
  const arxivId = axOf(input.arxivId, doi) || undefined;
  const query = !docId && !doi && !arxivId ? input.query?.trim() || rawTitle : undefined;
  const key = input.key?.trim() || canonicalCitationTargetKey({ docId, doi, arxivId, query });
  if (!rawTitle || !key) {
    return [...list];
  }
  const prev = list.find(i => sameCitationIdentity(i, { key, docId, doi, arxivId }));
  const keep = prev && !isBareId(prev.title, doi, arxivId) && isBareId(rawTitle, doi, arxivId);
  const yr = input.year;
  const year =
    typeof yr === 'number' && Number.isFinite(yr) && yr > 1800 ? Math.round(yr) : prev?.year;
  const next: RecentCitationEntry = {
    key,
    title: (keep ? prev.title : rawTitle).slice(0, 220),
    ...(year && { year }),
    ...(docId && { docId }),
    ...(doi && { doi }),
    ...(arxivId && { arxivId }),
    ...(query && { query })
  };
  return [next, ...list.filter(i => !sameCitationIdentity(i, next))].slice(0, Math.max(1, max));
}

export function parseRecentCitations(raw: string | null): RecentCitationEntry[] {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return [...parsed].reverse().reduce<RecentCitationEntry[]>((out, row) => {
      const r = row && typeof row === 'object' ? (row as Record<string, unknown>) : null;
      const title = r ? asStr(r.title) : undefined;
      if (!r || !title?.trim()) {
        return out;
      }
      const year = typeof r.year === 'number' ? r.year : undefined;
      return upsertRecentCitations(out, {
        key: asStr(r.key),
        title,
        year,
        docId: asStr(r.docId),
        doi: asStr(r.doi),
        arxivId: asStr(r.arxivId),
        query: asStr(r.query)
      });
    }, []);
  } catch {
    return [];
  }
}

export function parseDirectCitationTarget(
  raw: string,
  docs: readonly DocumentInfo[]
): CitationsTarget | null {
  const text = raw.trim();
  const parsed = text ? parseAcademicInput(text) : null;
  if (parsed?.kind === 'arxiv') {
    const id = parsed.id.toLowerCase();
    const hit = docs.find(d => extractArxivId(d.url, d.doi)?.toLowerCase() === id);
    return { ...emptyCitationTarget(hit?.id ?? ''), arxivId: id };
  }
  if (parsed?.kind === 'doi') {
    const hit = docs.find(d => cleanDoi(d.doi).toLowerCase() === parsed.doi.toLowerCase());
    return { ...emptyCitationTarget(hit?.id ?? ''), doi: parsed.doi };
  }
  const pmid = /^pmid:?\s*(\d+)$/i.exec(text)?.[1];
  const oa = /^(?:https?:\/\/openalex\.org\/)?(W\d+)\/?$/i.exec(text)?.[1]?.toUpperCase();
  const query = pmid ? `PMID:${pmid}` : oa;
  return query ? { ...emptyCitationTarget(), query } : null;
}

export function pruneDeletedDocFromRecent(
  list: readonly RecentCitationEntry[],
  docId: string
): RecentCitationEntry[] | null {
  if (!list.some(i => i.docId === docId)) {
    return null;
  }
  return list.flatMap(item => {
    if (item.docId !== docId) {
      return [item];
    }
    const { docId: _d, query: _q, ...rest } = item;
    const key = rest.doi || rest.arxivId ? canonicalCitationTargetKey(rest) : '';
    return key ? [{ ...rest, key }] : [];
  });
}

export const loadRecentCitations = () => {
  try {
    return parseRecentCitations(store()?.getItem(CITATIONS_RECENT_KEY) ?? null);
  } catch {
    return [];
  }
};
export const saveRecentCitations = (list: readonly RecentCitationEntry[]) => {
  try {
    store()?.setItem(CITATIONS_RECENT_KEY, JSON.stringify(list));
  } catch {}
};
export const activeFacetCount = (f: CitFilters, stances: readonly CitationStance[]) =>
  stances.length +
  Number(Boolean(f.section)) +
  Number(f.source !== 'all') +
  Number(f.excludeSelf) +
  Number(f.yearRange !== 'all');

export function matchesCitationFilters(
  s: CitationStatement,
  f: CitFilters,
  stances: readonly CitationStance[],
  nowY = new Date().getFullYear()
): boolean {
  const minY = f.yearRange === 'all' ? 0 : nowY - YR_OFF[f.yearRange];
  if (
    (stances.length && !stances.includes(s.stance)) ||
    (f.section && s.section !== f.section) ||
    (f.source !== 'all' && (f.source === 'local') !== (s.source === 'local')) ||
    (f.excludeSelf && s.isSelfCitation) ||
    (minY > 0 && (!s.citingYear || s.citingYear < minY))
  ) {
    return false;
  }
  const q = f.search.trim().toLowerCase();
  const hay = `${s.citingTitle} ${s.citingAuthors.join(' ')} ${s.context} ${s.rationale}`;
  return !q || hay.toLowerCase().includes(q);
}

export const sortCitationStatements = (items: readonly CitationStatement[], sort: SortMode) =>
  [...items].sort((a, b) => {
    const loc = Number(a.source !== 'local') - Number(b.source !== 'local');
    const yr = (b.citingYear ?? 0) - (a.citingYear ?? 0);
    if (sort === 'newest') {
      return yr || loc;
    }
    if (sort === 'influential') {
      return Number(b.isInfluential) - Number(a.isInfluential) || yr;
    }
    return sort === 'contrasting' ? PRIO[a.stance] - PRIO[b.stance] || yr : loc || yr;
  });
