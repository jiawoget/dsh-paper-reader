import type {
  DocPageHit,
  DocStatus,
  DocumentInfo,
  LibrarySearchHit,
  LibrarySearchKind
} from '../shared/types.js';

type SearchGroupKind = LibrarySearchKind | 'page';
type LibrarySearchGroup =
  { kind: LibrarySearchKind; items: LibrarySearchHit[] } | { kind: 'page'; items: DocPageHit[] };
export interface LibrarySearchState {
  seq: number;
  query: string;
  phase: 'idle' | 'pending' | 'ready' | 'error';
  error: string;
  docs: LibrarySearchHit[];
  notes: LibrarySearchHit[];
  marks: LibrarySearchHit[];
  pages: DocPageHit[];
}
interface FilterOptions {
  excludeDocIds?: ReadonlySet<string>;
  eligibleDocIds?: ReadonlySet<string>;
}
interface LibrarySearchSummary {
  docs: number;
  notes: number;
  marks: number;
  pages: number;
  total: number;
  pending: boolean;
  globalEmpty: boolean;
  groups: LibrarySearchGroup[];
}
const LABELS: Record<SearchGroupKind, readonly [string, string, string, string, string]> = {
  doc: ['Doc', '文档', 'Documents', 'document', '篇文档'],
  note: ['Note', '笔记', 'Notes', 'note', '条笔记'],
  mark: ['Mark', '标记', 'Marks', 'mark', '条标记'],
  page: ['Page', '页面', 'Pages', 'page', '页']
};
const EMPTY_HITS = {
  docs: [] as LibrarySearchHit[],
  notes: [] as LibrarySearchHit[],
  marks: [] as LibrarySearchHit[],
  pages: [] as DocPageHit[]
};

export const createLibrarySearchState = (): LibrarySearchState => ({
  seq: 0,
  query: '',
  phase: 'idle',
  error: '',
  ...EMPTY_HITS
});
export const bumpSearchSeq = (state: LibrarySearchState): LibrarySearchState => ({
  ...state,
  seq: state.seq + 1
});

export function beginLibrarySearch(
  state: LibrarySearchState,
  rawQuery: string,
  keepHits = false
): LibrarySearchState {
  const query = rawQuery.trim();
  const seq = state.seq + 1;
  if (query.length < 2) {
    return { seq, query, phase: 'idle', error: '', ...EMPTY_HITS };
  }
  return keepHits
    ? { ...state, seq, query, phase: 'pending', error: '' }
    : { seq, query, phase: 'pending', error: '', ...EMPTY_HITS };
}

export function applyLibrarySearchResult(
  state: LibrarySearchState,
  seq: number,
  hits: readonly LibrarySearchHit[],
  pages: readonly DocPageHit[] = []
): LibrarySearchState {
  if (seq !== state.seq) {
    return state;
  }
  const docs: LibrarySearchHit[] = [];
  const notes: LibrarySearchHit[] = [];
  const marks: LibrarySearchHit[] = [];
  for (const hit of hits) {
    (hit.kind === 'note' ? notes : hit.kind === 'mark' ? marks : docs).push(hit);
  }
  return { ...state, phase: 'ready', docs, notes, marks, pages: [...pages], error: '' };
}
export const applyLibrarySearchError = (
  state: LibrarySearchState,
  seq: number,
  error: string
): LibrarySearchState =>
  seq !== state.seq ? state : { ...state, phase: 'error', ...EMPTY_HITS, error };

export function renameDocInSearch(
  state: LibrarySearchState,
  docId: string,
  docTitle: string
): LibrarySearchState {
  const sync = <T extends { docId: string; docTitle: string }>(items: readonly T[]): T[] =>
    items.map(x => (x.docId === docId ? { ...x, docTitle } : x));
  return {
    ...state,
    seq: state.seq + 1,
    docs: sync(state.docs),
    notes: sync(state.notes),
    marks: sync(state.marks),
    pages: sync(state.pages)
  };
}
export function removeDocsFromSearch(
  state: LibrarySearchState,
  ids: string | ReadonlySet<string>
): LibrarySearchState {
  const drop = typeof ids === 'string' ? new Set([ids]) : ids;
  const keep = <T extends { docId: string }>(items: readonly T[]): T[] =>
    items.filter(x => !drop.has(x.docId));
  return {
    ...state,
    seq: state.seq + 1,
    docs: keep(state.docs),
    notes: keep(state.notes),
    marks: keep(state.marks),
    pages: keep(state.pages)
  };
}

export function filterLibraryDocs(
  allDocs: readonly DocumentInfo[],
  opts: {
    query: string;
    status: string;
    type: string;
    tag: string;
    sortBy: string;
    order: ReadonlyMap<string, number>;
  }
): { eligible: DocumentInfo[]; shown: DocumentInfo[] } {
  const q = opts.query.trim().toLocaleLowerCase();
  const tagFilter = opts.tag.toLocaleLowerCase();
  const eligible = allDocs.filter(doc => {
    const docStatus: DocStatus = doc.meta?.status ?? 'unread';
    if (
      opts.status === 'starred'
        ? !doc.meta?.starred
        : opts.status !== 'all' && docStatus !== opts.status
    ) {
      return false;
    }
    if (tagFilter && !(doc.meta?.tags ?? []).some(tag => tag.toLocaleLowerCase() === tagFilter)) {
      return false;
    }
    return opts.type === 'all' || (doc.book ? 'book' : doc.kind) === opts.type;
  });
  const shown = q
    ? eligible.filter(doc =>
        [doc.title, doc.paperTitle, doc.authors, doc.url, ...(doc.meta?.tags ?? [])].some(f =>
          f?.toLocaleLowerCase().includes(q)
        )
      )
    : [...eligible];
  shown.sort((a, b) =>
    opts.sortBy === 'title'
      ? a.title.localeCompare(b.title)
      : opts.sortBy === 'added'
        ? (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0) ||
          (opts.order.get(a.id) ?? 0) - (opts.order.get(b.id) ?? 0)
        : (b.meta?.lastOpenedAt ?? 0) - (a.meta?.lastOpenedAt ?? 0) ||
          (opts.order.get(a.id) ?? 0) - (opts.order.get(b.id) ?? 0)
  );
  return { eligible, shown };
}

function getOrderedSearchGroups(
  state: LibrarySearchState,
  opts?: FilterOptions
): LibrarySearchGroup[] {
  const allow = <T extends { docId: string }>(items: readonly T[]): T[] =>
    opts?.eligibleDocIds ? items.filter(x => opts.eligibleDocIds!.has(x.docId)) : [...items];
  const docs = allow(state.docs).filter(x => !opts?.excludeDocIds?.has(x.docId));
  const notes = allow(state.notes);
  const marks = allow(state.marks);
  const pages = allow(state.pages);
  return [
    ...(docs.length ? [{ kind: 'doc' as const, items: docs }] : []),
    ...(notes.length ? [{ kind: 'note' as const, items: notes }] : []),
    ...(marks.length ? [{ kind: 'mark' as const, items: marks }] : []),
    ...(pages.length ? [{ kind: 'page' as const, items: pages }] : [])
  ];
}

export function summarizeLibrarySearch(
  state: LibrarySearchState,
  localDocCount: number,
  opts?: FilterOptions
): LibrarySearchSummary {
  const groups = getOrderedSearchGroups(state, opts);
  const count = (k: SearchGroupKind) => groups.find(g => g.kind === k)?.items.length ?? 0;
  const docs = localDocCount + count('doc');
  const notes = count('note');
  const marks = count('mark');
  const pages = count('page');
  const total = docs + notes + marks + pages;
  const pending = state.phase === 'pending';
  return {
    docs,
    notes,
    marks,
    pages,
    total,
    pending,
    globalEmpty: state.query.length > 0 && !pending && state.phase !== 'error' && total === 0,
    groups
  };
}

export const formatHitKind = (kind: SearchGroupKind, locale: 'en' | 'zh'): string =>
  LABELS[kind][locale === 'zh' ? 1 : 0];
export const formatGroupHeading = (
  kind: SearchGroupKind,
  count: number,
  locale: 'en' | 'zh'
): string => `${LABELS[kind][locale === 'zh' ? 1 : 2]} (${count})`;

export function formatSearchLiveSummary(
  summary: LibrarySearchSummary,
  rawQuery: string,
  locale: 'en' | 'zh'
): string {
  const query = rawQuery.trim();
  if (!query || summary.pending) {
    return '';
  }
  if (summary.globalEmpty) {
    return locale === 'zh'
      ? `未找到与「${query}」相关的文档、笔记或标记。`
      : `No matches for "${query}".`;
  }
  if (!summary.total) {
    return '';
  }
  const entries = (['doc', 'note', 'mark', 'page'] as const)
    .map(kind => ({
      kind,
      count:
        kind === 'doc'
          ? summary.docs
          : kind === 'note'
            ? summary.notes
            : kind === 'mark'
              ? summary.marks
              : summary.pages
    }))
    .filter(e => e.count > 0);
  if (entries.length === 1) {
    const { kind, count } = entries[0];
    return locale === 'zh'
      ? `找到 ${count} ${LABELS[kind][4]}命中`
      : `${count} ${LABELS[kind][3]} ${count === 1 ? 'match' : 'matches'}`;
  }
  const parts = entries.map(({ kind, count }) =>
    locale === 'zh'
      ? `${count} ${LABELS[kind][4]}`
      : `${count} ${LABELS[kind][3]}${count === 1 ? '' : 's'}`
  );
  return locale === 'zh' ? `找到 ${parts.join('、')}` : parts.join(', ');
}
