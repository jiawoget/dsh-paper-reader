import type { Signal } from '@preact/signals';
import { isInternalTag, mergeTags, normalizeTag } from '../../shared/tags.js';
import type * as T from '../../shared/types.js';
import * as ls from '../library-search.js';
import { researchText } from '../research/labels.js';
import { broadcastDocTags } from '../tag-picker.js';
import * as ui from '../ui.js';
import { clearDocumentStorage } from './library-format.js';

export type LibraryHost = Pick<
  ui.ReaderPort,
  | 'doc'
  | 'navigate'
  | 'refresh'
  | 'showNotebook'
  | 'discardDocument'
  | 'notifyDocumentMutated'
  | 'openResearchWorkspace'
> & { state?: Pick<ui.ReaderPort['state'], 'settings'> };
export type LibraryRpc = <K extends keyof T.Operations>(
  op: K,
  payload: T.Operations[K][0],
  keepalive?: boolean,
  signal?: AbortSignal
) => Promise<T.Operations[K][1]>;
export type DeletePreviewState =
  | { status: 'loading' }
  | { status: 'ready'; preview: T.DocDeletePreview }
  | { status: 'error'; error: string };
export type LibraryUiState = {
  loading: boolean;
  loadError: string;
  trashOpen: boolean;
  pageLimit: number;
  hitLimit: number;
  editingDocId: string;
  confirmingDocId: string;
  focusRestore: { id: string; kind: 'rename' | 'delete' } | null;
  busy: boolean;
  bulkMode: 'idle' | 'tag' | 'collection' | 'confirm-delete';
};
export interface StoreCtx {
  readonly app: LibraryHost;
  readonly rpc: LibraryRpc;
  readonly notify: typeof ui.toast;
  readonly ac: AbortController;
  readonly docs: Signal<T.DocumentInfo[]>;
  readonly trashItems: Signal<T.TrashedDocument[]>;
  readonly searchState: Signal<ls.LibrarySearchState>;
  readonly deletePreviews: Signal<Readonly<Record<string, DeletePreviewState>>>;
  readonly ui: Signal<LibraryUiState>;
  disposed: boolean;
  patch: (p: Partial<LibraryUiState>) => void;
  reconcileTag: () => void;
  refreshSearch: (keepHits: boolean) => void;
  pruneAfterDelete: (deleted: ReadonlySet<string>, kind: 'single' | 'bulk', id0: string) => void;
}
const L = ui.readerLabel;

export function applyDocMeta(s: StoreCtx, id: string, meta: T.DocMeta, bcast = true, ping = true) {
  if (!s.disposed) {
    s.docs.value = s.docs.peek().map(d => (d.id === id ? { ...d, meta } : d));
    s.reconcileTag();
  }
  if (s.app.doc.id === id) {
    s.app.doc.meta = meta;
  }
  if (bcast) {
    broadcastDocTags(id, meta);
  }
  if (ping) {
    s.app.notifyDocumentMutated?.(id);
  }
}

export async function bulkTagDocs(
  s: StoreCtx,
  docIds: string[],
  raw: string,
  mode: 'add' | 'remove',
  close: boolean
) {
  const clean = normalizeTag(raw);
  if (!clean || isInternalTag(clean) || !docIds.length) {
    return;
  }
  const add = mode === 'add';
  const req = add ? { docIds, addTags: [clean] } : { docIds, removeTags: [clean] };
  const { updated } = await s.rpc('library.bulkTriage', req);
  const ids = new Set(docIds);
  const patch = add ? { add: [clean] } : { remove: [clean] };
  s.docs.value = s.docs.peek().map(d => {
    if (!ids.has(d.id)) {
      return d;
    }
    const base = d.meta ?? { status: 'unread', starred: false, tags: [] };
    const meta: T.DocMeta = { ...base, tags: mergeTags(base.tags, patch) };
    if (s.app.doc.id === d.id) {
      s.app.doc.meta = meta;
    }
    broadcastDocTags(d.id, meta);
    return { ...d, meta };
  });
  s.reconcileTag();
  s.app.notifyDocumentMutated?.(docIds[0]);
  const msg = add
    ? researchText.libraryBulkTagged(updated, clean)
    : researchText.libraryBulkUntagged(updated, clean);
  s.notify(msg);
  if (close) {
    s.patch({ bulkMode: 'idle' });
  }
}

export async function renameLibraryDoc(s: StoreCtx, docId: string, title: string) {
  const next = (await s.rpc('library.rename', { id: docId, title })).doc.title;
  s.docs.value = s.docs.peek().map(d => (d.id === docId ? { ...d, title: next } : d));
  if (s.app.doc.id === docId) {
    s.app.doc.title = next;
    const el = typeof document !== 'undefined' ? document.getElementById('docTitle') : null;
    if (el) {
      el.textContent = next;
    }
  }
  s.searchState.value = ls.renameDocInSearch(s.searchState.peek(), docId, next);
  s.refreshSearch(true);
  s.patch({ editingDocId: '', focusRestore: { id: docId, kind: 'rename' } });
}

export async function removeDocActiveTag(s: StoreCtx, docId: string, tag: string) {
  const { meta } = await s.rpc('library.triage', { docId, removeTags: [tag] });
  s.patch({ confirmingDocId: '' });
  applyDocMeta(s, docId, meta);
  const run = async () =>
    applyDocMeta(s, docId, (await s.rpc('library.triage', { docId, addTags: [tag] })).meta);
  s.notify(L(`Removed from "${tag}".`, `已从「${tag}」移出。`), { label: ui.undoLabel(), run });
}

export async function restoreLibraryDoc(s: StoreCtx, docId: string, reopen = false) {
  const { doc } = await s.rpc('library.restore', { docId });
  s.trashItems.value = s.trashItems.peek().filter(x => x.docId !== docId);
  s.app.notifyDocumentMutated?.(doc.id);
  await (reopen ? s.app.navigate(doc.id) : s.app.refresh());
  if (!s.disposed) {
    if (!s.docs.peek().some(d => d.id === doc.id)) {
      s.docs.value = [doc, ...s.docs.peek()];
    }
    s.searchState.value = ls.bumpSearchSeq(s.searchState.peek());
    s.refreshSearch(false);
    s.reconcileTag();
    if (s.ui.peek().trashOpen && !s.trashItems.peek().length) {
      s.patch({ trashOpen: false });
    }
  }
  s.notify(L('Document restored.', '文档已恢复。'));
}

export async function deleteLibraryDocs(s: StoreCtx, docIds: string[], kind: 'single' | 'bulk') {
  if (!docIds.length) {
    return;
  }
  const id0 = docIds[0];
  let deletedIds = [id0];
  let skipped = 0;
  if (kind === 'single') {
    await s.rpc('library.delete', { docId: id0 });
  } else {
    const res = await s.rpc('library.bulkDelete', { docIds });
    deletedIds = res.deletedIds;
    skipped = res.skippedIds.length;
  }
  const delSet = new Set(deletedIds);
  const wasActive = delSet.has(s.app.doc.id);
  deletedIds.forEach(id => {
    s.app.discardDocument?.(id);
    clearDocumentStorage(id);
  });
  s.docs.value = s.docs.peek().filter(d => !delSet.has(d.id));
  s.pruneAfterDelete(delSet, kind, id0);
  const fb = wasActive ? (s.docs.peek().find(d => d.isSample)?.id ?? s.docs.peek()[0]?.id) : '';
  if (fb) {
    await s.app.navigate(fb);
  } else if (!wasActive && deletedIds.length) {
    await s.app.refresh();
  }
  const tr = await s.rpc('library.listTrash', {}, false, s.ac.signal).catch(() => null);
  if (!s.disposed && tr) {
    s.trashItems.value = tr.items;
  }
  s.reconcileTag();
  if (kind === 'single') {
    const undo = { label: ui.undoLabel(), run: () => restoreLibraryDoc(s, id0, wasActive) };
    s.notify(L('Moved to Trash.', '已移入回收站。'), undo);
  } else {
    s.notify(researchText.libraryBulkDeleted(deletedIds.length, skipped));
  }
}

export async function purgeLibraryTrash(s: StoreCtx, docId?: string) {
  await s.rpc('library.purgeTrash', docId ? { docId } : {});
  s.trashItems.value = docId ? s.trashItems.peek().filter(x => x.docId !== docId) : [];
  if (!s.trashItems.peek().length) {
    s.patch({ trashOpen: false });
  }
  const msg = docId
    ? L('Deleted permanently.', '已永久删除。')
    : L('Trash emptied.', '已清空回收站。');
  s.notify(msg);
}

export function fetchDeletePreview(s: StoreCtx, docId: string): void {
  s.patch({ editingDocId: '', confirmingDocId: docId });
  const setP = (st: DeletePreviewState) => {
    if (!s.disposed) {
      s.deletePreviews.value = { ...s.deletePreviews.peek(), [docId]: st };
    }
  };
  setP({ status: 'loading' });
  void s.rpc('library.deletePreview', { docId }, false, s.ac.signal).then(
    preview => setP({ status: 'ready', preview }),
    err => {
      if (!s.ac.signal.aborted) {
        setP({ status: 'error', error: ui.message(err) });
      }
    }
  );
}
