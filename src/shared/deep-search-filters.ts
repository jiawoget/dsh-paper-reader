import type {
  DeepSearchConstraintStatus,
  DeepSearchHardFilters,
  WatchlistScope
} from './deep-search-types.js';
import type { GraphPaper } from './types.js';

interface HardFilterEval {
  excluded: boolean;
  status: DeepSearchConstraintStatus;
  evidence: string[];
}

const SURVEY_TITLE_RE =
  /\b(survey|systematic review|literature review|scoping review|meta-analysis|a review of|overview of|taxonomy of)\b|综述|文献回顾/i;
const SURVEY_VENUE_RE = /\b(surveys?|annual review|nature reviews|systematic reviews?)\b/i;
const PREPRINT_VENUE_RE =
  /^(?:arxiv|biorxiv|medrxiv|chemrxiv|ssrn|research\s+square|osf\s+preprints?|techrxiv|preprints?\.org|corr)\b/i;
const EXCLUDE_SURVEY_RE =
  /\b(?:exclude|excluding|no|without|avoid|not|non[-\s]?)\s+(?:any\s+)?(?:surveys?|systematic\s+reviews?|literature\s+reviews?|scoping\s+reviews?|meta-analyses?|reviews?|overviews?)\b|\boriginal\s+research\b|\bprimary\s+(?:studies|research)\b|(?:排除|不含|不要|剔除|过滤|非)\s*(?:综述|评论|系统综述)/i;
const PEER_REVIEWED_RE =
  /\b(?:peer[-\s]?reviewed|refereed|published\s+(?:in\s+)?(?:journals?|conferences?|venues?)|(?:exclude|excluding|no|without)\s+preprints?)\b|(?:同行评审|同行评议|顶会\/顶刊|仅期刊\/会议|排除预印本|不含预印本)/i;
const RANGE_RE =
  /(?:(?:from|between)\s+)?((?:19|20)\d{2})\s*(?:[-–—~]|to|and|至|到)\s*((?:19|20)\d{2})\b/i;
const SINCE_RE =
  /(?:since|from|>=)\s*((?:19|20)\d{2})\b|\b((?:19|20)\d{2})\+|((?:19|20)\d{2})\s*年?(?:及以后|以来|之后)/i;
const AFTER_RE = /\bafter\s+((?:19|20)\d{2})\b/i;
const REL_YEAR_RE = /(?:\b(?:last|past)\s+(\d{1,2})\s+years?\b|近\s*(\d{1,2})\s*年)/i;
const UNTIL_RE = /(?:until|<=|through)\s*((?:19|20)\d{2})\b|((?:19|20)\d{2})\s*年?(?:及以前|之前)/i;
const BEFORE_RE = /\bbefore\s+((?:19|20)\d{2})\b/i;
const CLAUSE_STRIP_RE = new RegExp(
  [
    EXCLUDE_SURVEY_RE,
    PEER_REVIEWED_RE,
    RANGE_RE,
    SINCE_RE,
    AFTER_RE,
    REL_YEAR_RE,
    UNTIL_RE,
    BEFORE_RE
  ]
    .map(r => r.source)
    .join('|'),
  'gi'
);

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const isPreprintVenue = (venue?: string): boolean =>
  Boolean(venue && PREPRINT_VENUE_RE.test(venue.trim()));
const isSurveyPaper = (p: GraphPaper): boolean =>
  p.workType?.toLowerCase() === 'review' ||
  SURVEY_TITLE_RE.test(p.title) ||
  Boolean(p.venue && SURVEY_VENUE_RE.test(p.venue));
const isKnownPreprint = (p: GraphPaper): boolean => {
  const v = p.venue?.trim();
  if (v) {
    return isPreprintVenue(v);
  }
  return (
    p.source === 'arxiv' ||
    p.workType?.toLowerCase() === 'preprint' ||
    Boolean(p.arxivId && !p.pmid) ||
    Boolean(p.doi && /^10\.48550\/arxiv\./i.test(p.doi))
  );
};

export function sanitizeHardFilters(raw: unknown): {
  value?: DeepSearchHardFilters;
  error?: string;
} {
  if (raw === undefined) {
    return {};
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { error: 'hardFilters must be an object.' };
  }
  const obj = raw as Record<string, unknown>;
  const out: DeepSearchHardFilters = {};
  for (const k of ['excludeSurveys', 'peerReviewedOnly'] as const) {
    if (obj[k] !== undefined) {
      if (typeof obj[k] !== 'boolean') {
        return { error: `hardFilters.${k} must be a boolean.` };
      }
      out[k] = obj[k] as boolean;
    }
  }
  for (const k of ['yearFrom', 'yearTo'] as const) {
    if (obj[k] !== undefined) {
      const y = obj[k];
      if (typeof y !== 'number' || !Number.isInteger(y) || y < 1900 || y > 2100) {
        return { error: `hardFilters.${k} must be a valid 4-digit year.` };
      }
      out[k] = y;
    }
  }
  if (obj.excludeTerms !== undefined) {
    if (
      !Array.isArray(obj.excludeTerms) ||
      obj.excludeTerms.length > 10 ||
      obj.excludeTerms.some(v => typeof v !== 'string')
    ) {
      return { error: 'hardFilters.excludeTerms must be up to 10 strings.' };
    }
    const terms = [
      ...new Set(
        obj.excludeTerms.map(v => v.replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean)
      )
    ];
    if (terms.length) {
      out.excludeTerms = terms;
    }
  }
  return { value: out };
}

export function parseHardFilters(
  query: string,
  answers?: Record<string, string>,
  explicit?: DeepSearchHardFilters,
  nowYear = new Date().getFullYear()
): DeepSearchHardFilters {
  const text = [query, ...Object.values(answers ?? {})].join(' ');
  const out: DeepSearchHardFilters = {};
  if (EXCLUDE_SURVEY_RE.test(text)) {
    out.excludeSurveys = true;
  }
  if (PEER_REVIEWED_RE.test(text)) {
    out.peerReviewedOnly = true;
  }
  const range = RANGE_RE.exec(text);
  const since = SINCE_RE.exec(text);
  const after = AFTER_RE.exec(text);
  const rel = REL_YEAR_RE.exec(text);
  const until = UNTIL_RE.exec(text);
  const before = BEFORE_RE.exec(text);
  if (range) {
    out.yearFrom = Math.min(+range[1], +range[2]);
    out.yearTo = Math.max(+range[1], +range[2]);
  } else {
    if (since) {
      out.yearFrom = Number(since[1] ?? since[2] ?? since[3]);
    } else if (after) {
      out.yearFrom = Number(after[1]) + 1;
    } else if (rel) {
      const n = Number(rel[1] ?? rel[2]);
      if (n >= 1 && n <= 30) {
        out.yearFrom = nowYear - n;
      }
    }
    if (until) {
      out.yearTo = Number(until[1] ?? until[2]);
    } else if (before) {
      out.yearTo = Number(before[1]) - 1;
    }
  }
  if (explicit) {
    Object.assign(
      out,
      Object.fromEntries(Object.entries(explicit).filter(([, v]) => v !== undefined))
    );
  }
  if (out.yearFrom !== undefined && out.yearTo !== undefined && out.yearFrom > out.yearTo) {
    [out.yearFrom, out.yearTo] = [out.yearTo, out.yearFrom];
  }
  return out;
}

const stripFilterText = (text: string): string =>
  text
    .replace(CLAUSE_STRIP_RE, ' ')
    .replace(/[,;，；]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function cleanHardFilters(
  filters?: DeepSearchHardFilters
): DeepSearchHardFilters | undefined {
  if (!filters) {
    return undefined;
  }
  const out: DeepSearchHardFilters = {};
  if (filters.excludeSurveys) {
    out.excludeSurveys = true;
  }
  if (filters.peerReviewedOnly) {
    out.peerReviewedOnly = true;
  }
  let from = filters.yearFrom;
  let to = filters.yearTo;
  if (from !== undefined && to !== undefined && from > to) {
    [from, to] = [to, from];
  }
  if (from !== undefined) {
    out.yearFrom = from;
  }
  if (to !== undefined) {
    out.yearTo = to;
  }
  if (filters.excludeTerms?.length) {
    const terms = [
      ...new Set(
        filters.excludeTerms.map(v => v.replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean)
      )
    ].slice(0, 10);
    if (terms.length) {
      out.excludeTerms = terms;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

export function sanitizeCriteriaList(
  raw: unknown,
  field: string,
  maxLen = 160
): { value?: string[]; error?: string } {
  if (raw === undefined) {
    return {};
  }
  if (
    !Array.isArray(raw) ||
    raw.length > 10 ||
    raw.some(v => typeof v !== 'string' || /[\u0000-\u001f\u007f]/.test(v))
  ) {
    return { error: `${field} must be up to 10 single-line strings.` };
  }
  const items = [
    ...new Set(raw.map(v => v.replace(/\s+/g, ' ').trim().slice(0, maxLen)).filter(Boolean))
  ];
  return { value: items.length ? items : undefined };
}

export function stripConstraintClauses(query: string): string {
  const cleaned = stripFilterText(query);
  return cleaned.length >= 3 ? cleaned : query.trim();
}

export function pickWatchlistScope(scope: WatchlistScope): WatchlistScope {
  const hardFilters = cleanHardFilters(scope.hardFilters);
  return {
    ...(hardFilters ? { hardFilters } : {}),
    ...(scope.preferences?.length ? { preferences: scope.preferences } : {}),
    ...(scope.uninheritedCriteria?.length ? { uninheritedCriteria: scope.uninheritedCriteria } : {})
  };
}

export function buildWatchlistScope(
  query: string,
  answers?: Record<string, string>,
  explicit?: DeepSearchHardFilters,
  nowYear = new Date().getFullYear()
): WatchlistScope {
  const hardFilters = cleanHardFilters(parseHardFilters(query, answers, explicit, nowYear));
  const soft: string[] = [];
  for (const val of Object.values(answers ?? {})) {
    const rem = stripFilterText(val);
    if (rem.length >= 3) {
      soft.push(rem.slice(0, 120));
    }
  }
  const preferences = [...new Set(soft)].slice(0, 10);
  return {
    ...(hardFilters ? { hardFilters } : {}),
    ...(preferences.length ? { preferences, uninheritedCriteria: [...preferences] } : {})
  };
}

export function formatHardFiltersSummary(filters?: DeepSearchHardFilters, zh = false): string[] {
  if (!filters) {
    return [];
  }
  const tags: string[] = [];
  if (filters.excludeSurveys) {
    tags.push(zh ? '排除综述' : 'No surveys');
  }
  if (filters.peerReviewedOnly) {
    tags.push(zh ? '仅同行评审' : 'Peer-reviewed');
  }
  if (filters.yearFrom !== undefined && filters.yearTo !== undefined) {
    tags.push(`${filters.yearFrom}–${filters.yearTo}`);
  } else if (filters.yearFrom !== undefined) {
    tags.push(`${filters.yearFrom}+`);
  } else if (filters.yearTo !== undefined) {
    tags.push(`≤${filters.yearTo}`);
  }
  if (filters.excludeTerms?.length) {
    tags.push((zh ? '排除词: ' : 'Exclude: ') + filters.excludeTerms.join(', '));
  }
  return tags;
}

export function evaluateHardFilters(
  paper: GraphPaper,
  filters: DeepSearchHardFilters,
  zh = false
): HardFilterEval {
  const evidence: string[] = [];
  let status: DeepSearchConstraintStatus = 'pass';
  if (filters.excludeSurveys && isSurveyPaper(paper)) {
    return { excluded: true, status, evidence };
  }
  if (filters.peerReviewedOnly) {
    if (isKnownPreprint(paper)) {
      return { excluded: true, status, evidence };
    }
    const v = paper.venue?.trim();
    if (v) {
      evidence.push(zh ? `同行评审期刊/会议 (${v})` : `Peer-reviewed venue (${v})`);
    } else {
      status = 'needs_check';
      evidence.push(zh ? '待核查：缺少期刊/会议信息' : 'Needs check: venue metadata missing');
    }
  }
  if (filters.yearFrom !== undefined || filters.yearTo !== undefined) {
    if (paper.year === undefined) {
      status = 'needs_check';
      evidence.push(zh ? '待核查：缺少年份信息' : 'Needs check: publication year missing');
    } else if (
      (filters.yearFrom !== undefined && paper.year < filters.yearFrom) ||
      (filters.yearTo !== undefined && paper.year > filters.yearTo)
    ) {
      return { excluded: true, status, evidence };
    }
  }
  if (filters.excludeTerms?.length) {
    const hay = `${paper.title} ${paper.abstract ?? ''} ${paper.venue ?? ''}`.toLowerCase();
    for (const term of filters.excludeTerms) {
      const t = term.toLowerCase();
      if (
        /^[a-z0-9\s-]+$/i.test(t)
          ? new RegExp(`(?:^|[^a-z0-9])${escapeRe(t)}(?![a-z0-9])`, 'i').test(hay)
          : hay.includes(t)
      ) {
        return { excluded: true, status, evidence };
      }
    }
  }
  return { excluded: false, status, evidence };
}
