import { el, message, toast } from './ui.js';

interface LibraryFilterState {
  query: string;
  status: string;
  type: string;
  tag: string;
  sortBy: string;
}

const STORAGE_KEY = 'reader.library-filters';
const PARAM_KEYS = ['libq', 'libstatus', 'libtype', 'libtag', 'libsort'] as const;
const VALID_STATUS = new Set(['all', 'unread', 'reading', 'done', 'starred']);
const VALID_TYPE = new Set(['all', 'pdf', 'abstract', 'web', 'book']);
const VALID_SORT = new Set(['recent', 'added', 'title']);
const DEFAULT_FILTERS: LibraryFilterState = {
  query: '',
  status: 'all',
  type: 'all',
  tag: '',
  sortBy: 'recent'
};

export function normalizeLibraryFilters(
  raw?: Partial<LibraryFilterState> | null
): LibraryFilterState {
  return {
    query: typeof raw?.query === 'string' ? raw.query.slice(0, 256) : '',
    status: typeof raw?.status === 'string' && VALID_STATUS.has(raw.status) ? raw.status : 'all',
    type: typeof raw?.type === 'string' && VALID_TYPE.has(raw.type) ? raw.type : 'all',
    tag: typeof raw?.tag === 'string' ? raw.tag.trim().slice(0, 80) : '',
    sortBy: typeof raw?.sortBy === 'string' && VALID_SORT.has(raw.sortBy) ? raw.sortBy : 'recent'
  };
}

export function readLibraryFilterParams(input: URL | string): Partial<LibraryFilterState> {
  const params = (typeof input === 'string' ? new URL(input, 'http://localhost') : input)
    .searchParams;
  const out: Partial<LibraryFilterState> = {};
  const q = params.get('libq');
  const status = params.get('libstatus');
  const type = params.get('libtype');
  const tag = params.get('libtag');
  const sortBy = params.get('libsort');
  if (q !== null) {
    out.query = q;
  }
  if (status && VALID_STATUS.has(status)) {
    out.status = status;
  }
  if (type && VALID_TYPE.has(type)) {
    out.type = type;
  }
  if (tag !== null) {
    out.tag = tag;
  }
  if (sortBy && VALID_SORT.has(sortBy)) {
    out.sortBy = sortBy;
  }
  return out;
}

export function applyLibraryFilterParams(url: URL, raw: LibraryFilterState): URL {
  const state = normalizeLibraryFilters(raw);
  const next = new URL(url.href);
  const entries: [(typeof PARAM_KEYS)[number], string, string][] = [
    ['libq', state.query.trim(), ''],
    ['libstatus', state.status, 'all'],
    ['libtype', state.type, 'all'],
    ['libtag', state.tag, ''],
    ['libsort', state.sortBy, 'recent']
  ];
  for (const [key, val, def] of entries) {
    if (val && val !== def) {
      next.searchParams.set(key, val);
    } else {
      next.searchParams.delete(key);
    }
  }
  return next;
}

export function preserveLibraryFilterParams(target: URL, sourceHref?: string): URL {
  const href = sourceHref ?? (typeof location !== 'undefined' ? location.href : '');
  if (!href) {
    return target;
  }
  const parsed = readLibraryFilterParams(href);
  if (!Object.keys(parsed).length) {
    return target;
  }
  const clean = applyLibraryFilterParams(target, normalizeLibraryFilters(parsed));
  for (const key of PARAM_KEYS) {
    const val = clean.searchParams.get(key);
    if (val) {
      target.searchParams.set(key, val);
    } else {
      target.searchParams.delete(key);
    }
  }
  return target;
}

export function loadLibraryFilterState(): LibraryFilterState {
  const fromUrl = typeof location !== 'undefined' ? readLibraryFilterParams(location.href) : {};
  if (Object.keys(fromUrl).length > 0) {
    return normalizeLibraryFilters(fromUrl);
  }
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      return normalizeLibraryFilters(JSON.parse(raw) as Partial<LibraryFilterState>);
    }
  } catch {}
  return { ...DEFAULT_FILTERS };
}

export function saveLibraryFilterState(raw: LibraryFilterState): void {
  const state = normalizeLibraryFilters(raw);
  const isDefault =
    !state.query.trim() &&
    state.status === 'all' &&
    state.type === 'all' &&
    !state.tag &&
    state.sortBy === 'recent';
  try {
    if (isDefault) {
      sessionStorage.removeItem(STORAGE_KEY);
    } else {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {}
  if (typeof location !== 'undefined' && typeof history !== 'undefined') {
    const next = applyLibraryFilterParams(new URL(location.href), state);
    if (next.href !== location.href) {
      history.replaceState(history.state, '', next);
    }
  }
}

export function docHref(docId: string, page?: number, anchor?: string, quote?: string): string {
  const params = new URLSearchParams({ doc: docId });
  if (page && page > 0) {
    params.set('page', String(page));
  }
  if (anchor) {
    params.set('anchor', anchor);
  }
  if (quote) {
    params.set('quote', quote);
  }
  return '?' + params.toString();
}

export function createDocLink(
  href: string,
  css: string,
  onOpen: () => Promise<void> | void
): HTMLAnchorElement {
  const link = el('a', css);
  link.href = href;
  let busy = false;
  link.addEventListener('click', async event => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    if (busy) {
      return;
    }
    busy = true;
    try {
      await onOpen();
    } catch (error) {
      toast(message(error));
    } finally {
      busy = false;
    }
  });
  return link;
}

export function formatReadingProgress(
  fraction: number,
  locale = typeof navigator !== 'undefined' ? navigator.language : 'en'
): string {
  const safe = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(safe);
}
