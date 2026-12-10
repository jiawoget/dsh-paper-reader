import { computed, signal } from '@preact/signals';
import { LIBRARY_PAGE_SIZE, slicePage } from '../../shared/library-relevance.js';
import { collectLibraryTags, MAX_DOC_TAGS } from '../../shared/tags.js';
import type * as T from '../../shared/types.js';
import * as ls from '../library-search.js';
import * as url from '../library-url-state.js';
import { closeTagPopover } from '../tag-picker.js';
import * as ui from '../ui.js';
import * as act from './library-actions.js';
import { nextDocStatus } from './library-format.js';

export type { DeletePreviewState, LibraryHost, LibraryRpc } from './library-actions.js';
export interface LibraryStoreOptions {
  app: act.LibraryHost;
  read: (doc: T.DocumentInfo) => Promise<void>;
  closeDialog: () => void;
  onSelectionChange?: (docIds: string[]) => void;
  rpc?: act.LibraryRpc;
  notify?: typeof ui.toast;
  searchDebounceMs?: number;
  persistFilters?: boolean;
}
const initUi = (): act.LibraryUiState => ({
  loading: true,
  loadError: '',
  trashOpen: false,
  pageLimit: LIBRARY_PAGE_SIZE,
  hitLimit: LIBRARY_PAGE_SIZE,
  editingDocId: '',
  confirmingDocId: '',
  focusRestore: null,
  busy: false,
  bulkMode: 'idle'
});
const DEF_F = { query: '', status: 'all', type: 'all', tag: '', sortBy: 'recent' };
const rangeIds = (ids: string[], a: string, b: string) => {
  const [i, j] = [ids.indexOf(a), ids.indexOf(b)];
  return i >= 0 && j >= 0 ? ids.slice(Math.min(i, j), Math.max(i, j) + 1) : null;
};

export class LibraryStore implements act.StoreCtx {
  readonly app: act.LibraryHost;
  readonly rpc: act.LibraryRpc;
  readonly notify: typeof ui.toast;
  readonly ac = new AbortController();
  readonly docs = signal<T.DocumentInfo[]>([]);
  readonly topics = signal<T.TopicRecord[]>([]);
  readonly pendingCounts = signal<Readonly<Record<string, number>>>({});
  readonly trashItems = signal<T.TrashedDocument[]>([]);
  readonly filters = signal<url.LibraryFilterState>(DEF_F);
  readonly selectedIds = signal<ReadonlySet<string>>(new Set());
  readonly searchState = signal<ls.LibrarySearchState>(ls.createLibrarySearchState());
  readonly deletePreviews = signal<Readonly<Record<string, act.DeletePreviewState>>>({});
  readonly ui = signal<act.LibraryUiState>(initUi());
  disposed = false;

  readonly tagStats = computed(() => collectLibraryTags(this.docs.value, this.topics.value));
  readonly editions = computed(() => {
    const m = new Map<string, T.DocumentInfo[]>();
    [...this.docs.value].reverse().forEach(d => {
      const k = d.title.toLocaleLowerCase();
      m.set(k, [...(m.get(k) ?? []), d]);
    });
    return m;
  });
  readonly filtered = computed(() =>
    ls.filterLibraryDocs(this.docs.value, {
      ...this.filters.value,
      order: new Map(this.docs.value.map((d, i) => [d.id, i]))
    })
  );
  readonly page = computed(() => slicePage(this.filtered.value.shown, this.ui.value.pageLimit));
  readonly shownIds = computed(() => new Set(this.filtered.value.shown.map(d => d.id)));
  readonly selectedTagStats = computed(() =>
    collectLibraryTags(this.docs.value.filter(d => this.selectedIds.value.has(d.id)))
  );
  readonly searchSummary = computed(() =>
    ls.summarizeLibrarySearch(this.searchState.value, this.shownIds.value.size, {
      eligibleDocIds: new Set(this.filtered.value.eligible.map(d => d.id)),
      excludeDocIds: this.shownIds.value
    })
  );
  readonly statusLine = computed(() => {
    const u = this.ui.value;
    if (u.loading || u.loadError) {
      return u.loadError || ui.readerLabel('Loading documents…', '正在读取文档…');
    }
    const q = this.filters.value.query.trim();
    const n = this.shownIds.value.size;
    if (!q) {
      return n ? '' : ui.readerLabel('No matching documents.', '没有找到符合条件的文档。');
    }
    if (this.searchState.value.phase === 'error' && !n) {
      return this.searchState.value.error;
    }
    return ls.formatSearchLiveSummary(this.searchSummary.value, q, ui.isZhLocale() ? 'zh' : 'en');
  });

  private searchAc: AbortController | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private lastClicked: string | null = null;

  constructor(readonly opts: LibraryStoreOptions) {
    this.app = opts.app;
    this.rpc = opts.rpc ?? ui.api;
    this.notify = opts.notify ?? ui.toast;
    if (opts.persistFilters !== false) {
      this.writeFilters(url.loadLibraryFilterState());
    }
  }
  patch = (p: Partial<act.LibraryUiState>) => {
    this.ui.value = { ...this.ui.peek(), ...p };
  };
  getTaxonomy = () => this.tagStats.peek();
  openDoc = (doc: T.DocumentInfo) => this.opts.read(doc);
  async load(): Promise<void> {
    const sig = this.ac.signal;
    void this.rpc('doc.resources.list', {}, false, sig).then(
      r => {
        if (!this.disposed && r.pendingCounts && Object.keys(r.pendingCounts).length) {
          this.pendingCounts.value = r.pendingCounts;
        }
      },
      () => undefined
    );
    try {
      const [lib, top, tr] = await Promise.all([
        this.rpc('library.list', {}, false, sig),
        this.rpc('topics.list', {}, false, sig).catch(() => ({ topics: [] })),
        this.rpc('library.listTrash', {}, false, sig).catch(() => ({ items: [] }))
      ]);
      if (this.disposed) {
        return;
      }
      this.docs.value = lib.docs;
      this.topics.value = top.topics;
      this.trashItems.value = tr.items;
      this.patch({ loading: false });
      this.reconcileTag();
      if (this.filters.peek().query.trim()) {
        this.scheduleSearch(this.filters.peek().query);
      }
    } catch (e) {
      if (!this.disposed && !sig.aborted) {
        this.patch({ loading: false, loadError: ui.message(e) });
      }
    }
  }
  setFilter<K extends keyof url.LibraryFilterState>(key: K, val: url.LibraryFilterState[K]): void {
    this.writeFilters({ ...this.filters.peek(), [key]: val });
    this.patch({ pageLimit: LIBRARY_PAGE_SIZE });
    if (key === 'query') {
      this.scheduleSearch(String(val));
    }
  }
  toggleSelect(docId: string, checked: boolean, shiftKey: boolean): void {
    const next = new Set(this.selectedIds.peek());
    const a = shiftKey && this.lastClicked && this.lastClicked !== docId ? this.lastClicked : '';
    const pIds = this.page.peek().items.map(d => d.id);
    const sIds = this.filtered.peek().shown.map(d => d.id);
    const items = (a && (rangeIds(pIds, a, docId) ?? rangeIds(sIds, a, docId))) || [docId];
    items.forEach(id => (checked ? next.add(id) : next.delete(id)));
    this.lastClicked = docId;
    this.setSelection(next);
  }
  toggleVisible = (): void => {
    const vis = this.page.peek().items.map(d => d.id);
    if (!vis.length || this.ui.peek().busy) {
      return;
    }
    const next = new Set(this.selectedIds.peek());
    const all = vis.every(id => next.has(id));
    vis.forEach(id => (all ? next.delete(id) : next.add(id)));
    this.setSelection(next);
  };
  clearSelection = (): void => {
    this.lastClicked = null;
    this.setSelection(new Set());
  };
  applyBulkTag = (raw: string, mode: 'add' | 'remove', close: boolean) =>
    this.runBusy(() => act.bulkTagDocs(this, [...this.selectedIds.peek()], raw, mode, close));
  addToCollection = (raw: string) =>
    this.runBusy(async () => {
      const name = raw.trim();
      const ids = [...this.selectedIds.peek()];
      if (!name || !ids.length) {
        return;
      }
      const { topics } = await this.rpc('topics.list', {});
      let topic = topics.find(
        item => item.tag.startsWith('collection:') && item.name.toLowerCase() === name.toLowerCase()
      );
      const tag = topic?.tag ?? 'collection: ' + name;
      if (tag.length > 40) {
        throw new Error(
          ui.readerLabel(
            'Use a collection name of 28 characters or fewer.',
            '集合名称最多 28 个字符。'
          )
        );
      }
      const { docs } = await this.rpc('library.list', {});
      if (
        docs.some(
          doc =>
            ids.includes(doc.id) &&
            (doc.meta?.tags.length ?? 0) >= MAX_DOC_TAGS &&
            !doc.meta?.tags.includes(tag)
        )
      ) {
        throw new Error(
          ui.readerLabel(
            'A selected paper has reached its tag limit.',
            '选中的文章已达到标签上限。'
          )
        );
      }
      if (!topic) {
        topic = (
          await this.rpc('topics.save', {
            id: 'reader-collection:' + name.toLowerCase(),
            name,
            tag
          })
        ).topic;
      }
      this.topics.value = [...topics.filter(item => item.id !== topic.id), topic];
      await act.bulkTagDocs(this, ids, tag, 'add', true);
      this.setFilter('tag', tag);
    });
  openReview = (): void => {
    const ids = [...this.selectedIds.peek()];
    this.opts.closeDialog();
    this.app.openResearchWorkspace?.('review-table', ids.length ? { docIds: ids } : undefined);
  };
  confirmBulkDelete = () =>
    this.runBusy(() => act.deleteLibraryDocs(this, [...this.selectedIds.peek()], 'bulk'));
  async triageDoc(doc: T.DocumentInfo, kind: 'star' | 'status'): Promise<void> {
    const pl =
      kind === 'star'
        ? { docId: doc.id, starred: !doc.meta?.starred }
        : { docId: doc.id, status: nextDocStatus(doc.meta?.status ?? 'unread') };
    act.applyDocMeta(this, doc.id, (await this.rpc('library.triage', pl)).meta, false, false);
  }
  onTagMeta = (id: string, meta: T.DocMeta) => act.applyDocMeta(this, id, meta, false, true);
  renameDoc = (id: string, title: string) => act.renameLibraryDoc(this, id, title);
  removeActiveTag = (id: string, tag: string) => act.removeDocActiveTag(this, id, tag);
  deleteSingle = (id: string) => act.deleteLibraryDocs(this, [id], 'single');
  restoreDoc = (id: string, reopen = false) => act.restoreLibraryDoc(this, id, reopen);
  purgeTrash = (id?: string) => act.purgeLibraryTrash(this, id);
  startConfirmDelete = (id: string) => act.fetchDeletePreview(this, id);
  toggleTrash = (trashOpen: boolean) => {
    closeTagPopover();
    this.patch({ trashOpen });
  };
  async openHit(kind: 'doc' | 'note' | 'mark' | 'page', id: string, p?: number, a = '', q = '') {
    await (kind === 'page' ? this.app.navigate(id, p) : this.app.navigate(id, p, a, q));
    if (kind === 'note') {
      this.app.showNotebook();
    }
    this.opts.closeDialog();
  }
  reconcileTag(): void {
    const cur = this.filters.peek().tag;
    const low = cur.toLocaleLowerCase();
    const hit = cur ? this.tagStats.peek().find(s => s.tag.toLocaleLowerCase() === low)?.tag : '';
    if (cur && (hit ?? '') !== cur) {
      this.writeFilters({ ...this.filters.peek(), tag: hit ?? '' });
    }
  }
  refreshSearch(keepHits: boolean): void {
    if (this.filters.peek().query.trim().length >= 2) {
      this.scheduleSearch(this.filters.peek().query, true, keepHits);
    }
  }
  pruneAfterDelete(delSet: ReadonlySet<string>, kind: 'single' | 'bulk', id0: string): void {
    const pending = this.searchState.peek().phase === 'pending';
    clearTimeout(this.searchTimer);
    this.searchAc?.abort();
    this.searchState.value = ls.removeDocsFromSearch(this.searchState.peek(), delSet);
    if (pending) {
      this.refreshSearch(true);
    }
    const u = this.ui.peek();
    const clear: Partial<act.LibraryUiState> = {};
    if (u.editingDocId && delSet.has(u.editingDocId)) {
      clear.editingDocId = '';
    }
    if (kind === 'single' || (u.confirmingDocId && delSet.has(u.confirmingDocId))) {
      clear.confirmingDocId = '';
    }
    if (Object.keys(clear).length) {
      this.patch(clear);
    }
    if (kind === 'bulk') {
      return this.clearSelection();
    }
    if (this.selectedIds.peek().has(id0)) {
      const next = new Set(this.selectedIds.peek());
      next.delete(id0);
      this.lastClicked = this.lastClicked === id0 ? null : this.lastClicked;
      this.setSelection(next);
    }
  }
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.searchTimer);
    this.searchAc?.abort();
    this.ac.abort();
    this.searchState.value = ls.bumpSearchSeq(this.searchState.peek());
  }
  private writeFilters(next: url.LibraryFilterState): void {
    this.filters.value = next;
    if (this.opts.persistFilters !== false) {
      url.saveLibraryFilterState(next);
    }
  }
  private setSelection(next: ReadonlySet<string>): void {
    this.selectedIds.value = next;
    if (!next.size || this.ui.peek().bulkMode === 'confirm-delete') {
      this.patch({ bulkMode: 'idle' });
    }
    this.opts.onSelectionChange?.([...next]);
  }
  private scheduleSearch(raw: string, immediate = false, keepHits = false): void {
    clearTimeout(this.searchTimer);
    this.searchAc?.abort();
    this.searchAc = null;
    if (!keepHits) {
      this.patch({ hitLimit: LIBRARY_PAGE_SIZE });
    }
    const next = ls.beginLibrarySearch(this.searchState.peek(), raw, keepHits);
    this.searchState.value = next;
    if (next.phase !== 'pending') {
      return;
    }
    const run = () => {
      const reqAc = (this.searchAc = new AbortController());
      const set = (st: ls.LibrarySearchState) => {
        if (!this.disposed && !reqAc.signal.aborted && st !== this.searchState.peek()) {
          this.searchState.value = st;
        }
      };
      void this.rpc('library.search', { query: next.query }, false, reqAc.signal).then(
        ({ hits }) => set(ls.applyLibrarySearchResult(this.searchState.peek(), next.seq, hits)),
        err => set(ls.applyLibrarySearchError(this.searchState.peek(), next.seq, ui.message(err)))
      );
    };
    const ms = this.opts.searchDebounceMs ?? 180;
    if (immediate || ms <= 0) {
      run();
    } else {
      this.searchTimer = setTimeout(run, ms);
    }
  }
  private async runBusy(work: () => Promise<void>): Promise<void> {
    if (this.ui.peek().busy) {
      return;
    }
    this.patch({ busy: true });
    try {
      await work();
    } catch (e) {
      this.notify(ui.message(e));
    } finally {
      this.patch({ busy: false });
    }
  }
}

export const createLibraryStore = (opts: LibraryStoreOptions): LibraryStore =>
  new LibraryStore(opts);
