import { createHash } from 'node:crypto';
import { glossaryTermPattern, parseGlossary, type GlossaryEntry } from '../shared/glossary.js';

export interface ProtectedTerm {
  start: number;
  end: number;
  target: string;
}

const LOCAL_CACHE_VERSION = 3;

const HEADINGS = new Map(
  Object.entries({
    abstract: '摘要',
    introduction: '引言',
    'related work': '相关工作',
    background: '背景',
    preliminaries: '预备知识',
    method: '方法',
    methods: '方法',
    methodology: '方法论',
    experiment: '实验',
    experiments: '实验',
    evaluation: '评估',
    results: '结果',
    discussion: '讨论',
    limitations: '局限性',
    'future work': '未来工作',
    conclusion: '结论',
    conclusions: '结论',
    acknowledgments: '致谢',
    acknowledgements: '致谢',
    appendix: '附录',
    appendices: '附录',
    references: '参考文献'
  })
);

const URL_LITERAL_RE = new RegExp(
  [
    /https?:\/\/[^\s<>"{}]+(?<![.,;:!?])/,
    /(?:\{[\w.,+\s-]+\}|[\w.+-]+)@(?:[\w-]+\.)+[\w-]+/,
    /\barXiv:\s*\d{4}\.\d{4,5}(?:v\d+)?(?:\s*\[[\w.-]+\])?/
  ]
    .map(re => re.source)
    .join('|'),
  'gi'
);

const OTHER_LITERAL_PATTERNS = [
  /\b[A-Za-z](?:[ \t]*→[ \t]*[A-Za-z]\b)+/,
  /\b[A-Za-z]\([A-Za-z]\w*\)(?:\s*(?::=|[=+\-−×÷])\s*(?:[A-Za-z]\([A-Za-z]\w*\)|[A-Za-z0-9]\b))*/,
  /\[\d+(?:[,\s–-]+\d+)*\]/,
  /\b\d+(?:\.\d+)?\s*%|\b\d+\.\d+\b/
];

const CANDIDATE_RE = new RegExp(
  '(?<literal>' +
    OTHER_LITERAL_PATTERNS.map(re => re.source).join('|') +
    ')|\\b(?<word>[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*)\\b',
  'gi'
);

function pushIfFree(terms: ProtectedTerm[], start: number, end: number, target: string): void {
  if (!terms.some(term => start < term.end && end > term.start)) {
    terms.push({ start, end, target });
  }
}

function collectGlossaryTerms(
  source: string,
  userGlossary: readonly GlossaryEntry[],
  terms: ProtectedTerm[]
): void {
  const sorted = [...userGlossary].sort((a, b) => b.term.length - a.term.length);
  for (const entry of sorted) {
    const raw = entry.term.trim();
    if (!raw) {
      continue;
    }
    const norm = raw.normalize('NFKC');
    const pattern =
      norm !== raw
        ? `${glossaryTermPattern(raw)}|${glossaryTermPattern(norm)}`
        : glossaryTermPattern(raw);
    const target = entry.translation || raw;
    for (const match of source.matchAll(new RegExp(pattern, 'giu'))) {
      pushIfFree(terms, match.index, match.index + match[0].length, target);
    }
  }
}

export function localTranslationCacheScope(rawGlossary?: string): string {
  const entries = parseGlossary(rawGlossary);
  if (!entries.length) {
    return `local-v${LOCAL_CACHE_VERSION}`;
  }
  const canonical = entries
    .map(entry => `${entry.term.normalize('NFKC').toLowerCase()}=${entry.translation ?? ''}`)
    .sort()
    .join('\n');
  return `local-v${LOCAL_CACHE_VERSION}-${createHash('sha256').update(canonical).digest('hex').slice(0, 12)}`;
}

export function resolveHeading(
  source: string,
  userGlossary: readonly GlossaryEntry[] = []
): string | undefined {
  const heading = /^(\d+(?:\.\d+)*\.?\s+)?([a-z ]+)$/i.exec(source.trim());
  if (!heading) {
    return undefined;
  }
  const key = heading[2].trim().toLowerCase().replace(/\s+/g, ' ');
  const user = userGlossary.find(
    entry => entry.term.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') === key
  );
  if (user) {
    return (heading[1] ?? '') + (user.translation || user.term);
  }
  const title = HEADINGS.get(key);
  return title ? (heading[1] ?? '') + title : undefined;
}

export function protectedTerms(
  source: string,
  userGlossary: readonly GlossaryEntry[] = []
): ProtectedTerm[] {
  const terms: ProtectedTerm[] = [];
  for (const match of source.matchAll(URL_LITERAL_RE)) {
    pushIfFree(terms, match.index, match.index + match[0].length, match[0]);
  }
  if (userGlossary.length) {
    collectGlossaryTerms(source, userGlossary, terms);
  }
  for (const match of source.matchAll(CANDIDATE_RE)) {
    const word = match[0];
    if (match.groups?.literal || /[a-z][A-Z]|^[A-Z]{2}/.test(word)) {
      pushIfFree(terms, match.index, match.index + word.length, word);
    }
  }
  return terms.sort((a, b) => a.start - b.start);
}
