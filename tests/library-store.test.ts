import assert from 'node:assert/strict';
import test from 'node:test';
import type * as T from '../src/shared/types.js';
import {
  createLibraryStore,
  type LibraryHost,
  type LibraryRpc
} from '../src/reader/library/library-store.js';

const doc = (id: string, title: string, isSample = false): T.DocumentInfo => ({
  id,
  title,
  kind: 'pdf',
  isSample,
  meta: { status: 'unread', starred: false, tags: [] }
});

function makeHarness(initial: T.DocumentInfo[], activeId = initial[0].id) {
  let docs = initial.map(d => doc(d.id, d.title, d.isSample));
  let trash: T.TrashedDocument[] = [];
  const navigated: string[] = [];
  const discarded: string[] = [];
  const toasts: { text: string; undo?: () => Promise<void> | void }[] = [];
  const searches: {
    query: string;
    resolve: (hits: T.LibrarySearchHit[]) => void;
    signal?: AbortSignal;
  }[] = [];
  const noop = async () => undefined;
  const dropDoc = (id: string) => {
    const hit = docs.find(d => d.id === id);
    if (!hit) {
      return false;
    }
    docs = docs.filter(d => d.id !== id);
    trash.unshift({
      docId: hit.id,
      title: hit.title,
      kind: hit.kind,
      deletedAt: '2026-01-01T00:00:00Z',
      counts: { highlights: 1, notes: 1, chats: 0, reviewCells: 0, resources: 0, tags: [] }
    });
    return true;
  };
  const app: LibraryHost = {
    doc: docs.find(d => d.id === activeId) ?? docs[0],
    navigate: async id => {
      navigated.push(id);
      app.doc = docs.find(d => d.id === id) ?? app.doc;
    },
    discardDocument: id => discarded.push(id),
    refresh: noop,
    showNotebook: () => undefined
  };
  const handlers: Record<string, (raw: unknown, sig?: AbortSignal) => Promise<unknown>> = {
    'library.list': async () => ({ docs: docs.map(d => ({ ...d })) }),
    'topics.list': async () => ({ topics: [] }),
    'library.listTrash': async () => ({ items: [...trash] }),
    'doc.resources.list': async () => ({ resources: [], pendingCounts: {} }),
    'library.bulkTriage': async raw => {
      const p = raw as T.Operations['library.bulkTriage'][0];
      const hit = docs.filter(d => p.docIds.includes(d.id));
      hit.forEach(d => {
        const tags = new Set(d.meta?.tags ?? []);
        p.addTags?.forEach(x => tags.add(x));
        p.removeTags?.forEach(x => tags.delete(x));
        d.meta = { status: 'unread', starred: false, tags: [...tags] };
      });
      return { updated: hit.length };
    },
    'library.delete': async raw => ({
      deleted: dropDoc((raw as T.Operations['library.delete'][0]).docId ?? '')
    }),
    'library.bulkDelete': async raw => {
      const [deletedIds, skippedIds]: [string[], string[]] = [[], []];
      for (const id of (raw as T.Operations['library.bulkDelete'][0]).docIds) {
        const hit = docs.find(d => d.id === id);
        if (hit && !hit.isSample && dropDoc(id)) {
          deletedIds.push(id);
        } else {
          skippedIds.push(id);
        }
      }
      return { deletedIds, skippedIds };
    },
    'library.restore': async raw => {
      const { docId } = raw as T.Operations['library.restore'][0];
      const item = trash.find(x => x.docId === docId);
      trash = trash.filter(x => x.docId !== docId);
      const restored = doc(docId, item?.title ?? docId);
      docs.unshift(restored);
      return { doc: restored };
    },
    'library.search': (raw, signal) =>
      new Promise(r =>
        searches.push({
          query: (raw as T.Operations['library.search'][0]).query,
          signal,
          resolve: hits => r({ hits })
        })
      )
  };
  const rpc: LibraryRpc = async (op, payload, _k, sig) =>
    (await handlers[op](payload, sig)) as T.Operations[typeof op][1];
  const store = createLibraryStore({
    app,
    read: noop,
    closeDialog: () => undefined,
    rpc,
    notify: (text, action) => {
      const act = Array.isArray(action) ? action[0] : action;
      toasts.push({ text, undo: act && 'run' in act ? act.run : undefined });
    },
    searchDebounceMs: 0,
    persistFilters: false
  });
  return { store, navigated, discarded, toasts, searches };
}

test('shift-range selection and bulk tag/delete workflows', async () => {
  const h = makeHarness([doc('d1', 'A'), doc('d2', 'B'), doc('d3', 'C'), doc('s', 'S', true)]);
  await h.store.load();
  h.store.toggleSelect('d1', true, false);
  h.store.toggleSelect('d3', true, true);
  assert.deepEqual([...h.store.selectedIds.value], ['d1', 'd2', 'd3']);
  await h.store.applyBulkTag('systems', 'add', true);
  assert.equal(h.store.docs.value.filter(d => d.meta?.tags.includes('systems')).length, 3);
  await h.store.confirmBulkDelete();
  assert.deepEqual(
    h.store.docs.value.map(d => d.id),
    ['s']
  );
  assert.equal(h.store.selectedIds.value.size, 0);
  assert.deepEqual(h.navigated, ['s']);
  assert.equal(h.store.trashItems.value.length, 3);
  h.store.dispose();
});

test('single delete fallback to sample and undo restore reopens active doc', async () => {
  const h = makeHarness([doc('active', 'Active'), doc('s', 'S', true)], 'active');
  await h.store.load();
  await h.store.deleteSingle('active');
  assert.deepEqual(h.navigated, ['s']);
  assert.deepEqual(h.discarded, ['active']);
  await h.toasts.at(-1)?.undo?.();
  assert.deepEqual(h.navigated, ['s', 'active']);
  assert.ok(h.store.docs.value.some(d => d.id === 'active'));
  assert.equal(h.store.trashItems.value.length, 0);
  h.store.dispose();
});

test('search aborts stale requests and ignores out-of-order responses', async () => {
  const h = makeHarness([doc('d1', 'Attention')]);
  await h.store.load();
  h.store.setFilter('query', 'alpha');
  h.store.setFilter('query', 'beta');
  assert.equal(h.searches.length, 2);
  assert.equal(h.searches[0].signal?.aborted, true);
  assert.equal(h.searches[1].signal?.aborted, false);
  const hit = (snippet: string): T.LibrarySearchHit => ({
    kind: 'note',
    docId: 'd1',
    docTitle: 'Attention',
    docKind: 'pdf',
    snippet
  });
  h.searches[0].resolve([hit('stale')]);
  h.searches[1].resolve([hit('fresh-beta')]);
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(
    h.store.searchState.value.notes.map(n => n.snippet),
    ['fresh-beta']
  );
  h.store.dispose();
});
