export const DOI_RE = /^10\.\d{4,9}\/[^\s<>"]+$/i;

export const STOPWORDS_EN: ReadonlySet<string> = /* @__PURE__ */ new Set([
  'a',
  'about',
  'across',
  'an',
  'and',
  'are',
  'as',
  'at',
  'based',
  'be',
  'between',
  'but',
  'by',
  'can',
  'for',
  'from',
  'had',
  'has',
  'have',
  'in',
  'into',
  'is',
  'it',
  'may',
  'not',
  'of',
  'on',
  'or',
  'our',
  'such',
  'that',
  'the',
  'their',
  'these',
  'this',
  'those',
  'to',
  'toward',
  'towards',
  'using',
  'via',
  'was',
  'were',
  'when',
  'where',
  'which',
  'while',
  'with'
]);

export function extendStopwords(
  base: ReadonlySet<string>,
  extra: Iterable<string>
): ReadonlySet<string> {
  return new Set([...base, ...extra]);
}

export const STOPWORDS_ACADEMIC: ReadonlySet<string> = /* @__PURE__ */ extendStopwords(
  STOPWORDS_EN,
  [
    'abstract',
    'analysis',
    'approach',
    'approaches',
    'benchmark',
    'data',
    'deep',
    'evaluation',
    'figure',
    'framework',
    'large',
    'learning',
    'method',
    'methods',
    'model',
    'models',
    'neural',
    'paper',
    'papers',
    'result',
    'results',
    'section',
    'study',
    'system',
    'systems',
    'table',
    'through',
    'without',
    'work',
    'works'
  ]
);

export function normalizeDoi(
  value: unknown,
  opts?: { strict?: boolean; stripTrailingPunct?: boolean }
): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const stripped = value
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  if (!stripped) {
    return undefined;
  }
  if (!opts?.strict) {
    if (opts?.stripTrailingPunct) {
      return stripped.replace(/[.,;]+$/, '').trim() || undefined;
    }
    return stripped;
  }
  let decoded = stripped;
  try {
    decoded = decodeURIComponent(stripped);
  } catch {}
  decoded = decoded.trim();
  const hasUnsafeSegment = (value: string) =>
    /\\/.test(value) || /(?:^|\/)\.\.(?:\/|$)/.test(value);
  // SECURITY: Reject backslash and path-traversal segments before AND after stripping trailing punctuation.
  if (hasUnsafeSegment(decoded)) {
    return undefined;
  }
  const candidate = opts.stripTrailingPunct ? decoded.replace(/[.,;]+$/, '').trim() : decoded;
  if (hasUnsafeSegment(candidate)) {
    return undefined;
  }
  return DOI_RE.test(candidate) ? candidate : undefined;
}

export function normTitle(text?: string): string {
  return (text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function extractSurname(author?: string, opts?: { normalize?: boolean }): string {
  const cleaned = (author ?? '').replace(/\bet\s+al\.?/gi, '').trim();
  if (!cleaned) {
    return '';
  }
  const part = cleaned.includes(',')
    ? cleaned.split(',')[0].trim() || cleaned
    : (cleaned.split(/\s+/).filter(Boolean).at(-1) ?? '');
  if (!opts?.normalize) {
    return part;
  }
  return part
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, '');
}

export function stripJsonFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export function parseLlmJson(raw: string, opts?: { extractObject?: boolean }): unknown | undefined {
  const cleaned = stripJsonFences(raw);
  if (!cleaned) {
    return undefined;
  }
  let candidate = cleaned;
  if (opts?.extractObject) {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) {
      return undefined;
    }
    candidate = cleaned.slice(start, end + 1);
  }
  try {
    return JSON.parse(candidate) as unknown;
  } catch {
    return undefined;
  }
}

export function sanitizeEpmcQuery(query: string): string {
  return query
    .replace(/[()"[\]{}\\:]/g, ' ')
    .replace(/&&|\|\|/g, ' ')
    .replace(/\b(?:AND|OR|NOT)\b/g, m => m.toLowerCase())
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeEpmcMesh(mesh: string): string {
  return mesh.replace(/[\\"]/g, '').trim();
}
