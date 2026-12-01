import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { registerPaperReaderTools, type HostToolDefinition } from '../src/server/host-tools.js';
import { Library } from '../src/server/library.js';
import { publicResource } from '../src/server/public-resource.js';
import { ReaderStore } from '../src/server/reader-store.js';
import { createServices } from '../src/server/services.js';
import { migrateDatabase } from '../src/server/sqlite-migrations.js';

const sha = (val: string | Buffer): string => createHash('sha256').update(val).digest('hex');
const writeJson = (file: string, data: unknown) => writeFile(file, JSON.stringify(data));
const noteRow = (
  id: string,
  identity: string,
  docId: string,
  title: string,
  text: string,
  now: string
) => ({
  id,
  kind: 'note',
  identity,
  docId,
  title,
  page: 1,
  anchor: 'p1',
  sourceUrl: '',
  text,
  label: 'p1',
  quote: 'q',
  meaning: '',
  context: '',
  createdAt: now,
  updatedAt: now
});
const trashCounts = (tags: string[] = [], highlights = 0, notes = 0) =>
  JSON.stringify({ highlights, notes, chats: 0, reviewCells: 0, resources: 0, tags });
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC',
  'base64'
);

function seedLegacyV3Database(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  migrateDatabase(db);
  db.exec(`
    DROP TABLE documents;
    DROP TABLE doc_web_content;
    DELETE FROM schema_migrations WHERE version = 4;
    CREATE TABLE doc_meta(docId TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'unread', starred INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]', lastOpenedAt INTEGER, lastPage INTEGER, pageCount INTEGER, scrollFraction REAL) STRICT;
    CREATE TABLE doc_trash(doc_id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, deleted_at TEXT NOT NULL, counts_json TEXT NOT NULL, snapshot_json TEXT NOT NULL) STRICT;
  `);
  return db;
}

function bindTools(root: string, library: Library): Map<string, HostToolDefinition> {
  const registered = new Map<string, HostToolDefinition>();
  const register = (def: HostToolDefinition) => registered.set(def.name, def);
  registerPaperReaderTools(
    { inject: (_s, setup) => setup({ tools: { register } }) },
    { root, library }
  );
  return registered;
}

test('v4 migration imports legacy FS JSON, sidecars, doc_meta, and doc_trash losslessly and drops legacy artifacts', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-v4-migrate-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const pdfBytes = Buffer.from('%PDF-1.7\nlegacy active pdf');
  const pdfId = 'pdf-' + sha(pdfBytes);
  const webId = 'web-' + sha('legacy-active-web');
  const bookId = 'book-' + sha('legacy-active-book');
  const trashPdfBytes = Buffer.from('%PDF-1.7\nlegacy trashed pdf');
  const trashPdfId = 'pdf-' + sha(trashPdfBytes);
  const trashWebId = 'web-' + sha('legacy-trashed-web');
  const now = '2026-01-01T00:00:00.000Z';

  const docsDir = path.join(root, 'documents');
  await mkdir(path.join(docsDir, 'book-sections', bookId), { recursive: true });
  await writeFile(path.join(docsDir, pdfId + '.pdf'), pdfBytes);
  await writeJson(path.join(docsDir, pdfId + '.json'), {
    id: pdfId,
    kind: 'pdf',
    title: 'Legacy.pdf',
    createdAt: now,
    defaultPage: 1
  });
  await writeFile(path.join(docsDir, pdfId + '.source-url'), 'https://example.org/legacy.pdf');
  await writeJson(path.join(docsDir, webId + '.json'), {
    id: webId,
    kind: 'web',
    title: 'Legacy Web',
    url: 'https://example.org/web',
    paragraphs: ['Para one.', 'Para two.'],
    createdAt: now,
    defaultPage: 1
  });
  await writeJson(path.join(docsDir, webId + '.layout.json'), {
    'p-1': { kind: 'paragraph' },
    'p-2': { kind: 'paragraph' }
  });
  const sec = {
    slug: '1-1',
    title: '1.1 Intro',
    chapterId: 'ch-1',
    chapterTitle: 'Ch 1',
    url: 'https://openstax.org/books/legacy/pages/1-1'
  };
  await writeJson(path.join(docsDir, bookId + '.json'), {
    id: bookId,
    kind: 'web',
    title: 'Legacy Book',
    url: sec.url,
    book: { slug: 'legacy', sections: [sec] },
    createdAt: now
  });
  await writeJson(path.join(docsDir, 'book-sections', bookId, sha('1-1') + '.json'), {
    paragraphs: ['Book section text.'],
    articleLayout: { 'p-1': { kind: 'paragraph' } }
  });

  const trashPdfDir = path.join(root, 'trash', trashPdfId);
  await mkdir(path.join(trashPdfDir, 'documents'), { recursive: true });
  await writeFile(path.join(trashPdfDir, 'documents', trashPdfId + '.pdf'), trashPdfBytes);
  await writeJson(path.join(trashPdfDir, 'documents', trashPdfId + '.json'), {
    id: trashPdfId,
    kind: 'pdf',
    title: 'Trashed Legacy.pdf',
    createdAt: now,
    defaultPage: 1
  });

  const trashWebDir = path.join(root, 'trash', trashWebId);
  await mkdir(path.join(trashWebDir, 'documents'), { recursive: true });
  await mkdir(path.join(trashWebDir, 'translations', trashWebId), { recursive: true });
  await writeJson(path.join(trashWebDir, 'documents', trashWebId + '.json'), {
    id: trashWebId,
    kind: 'web',
    title: 'Trashed Legacy Web',
    url: 'https://example.org/trashed-web',
    paragraphs: ['TrashedSentinelV4 token text.'],
    createdAt: now,
    defaultPage: 1
  });
  await writeJson(path.join(trashWebDir, 'documents', trashWebId + '.layout.json'), {
    'p-1': { kind: 'paragraph' }
  });
  await writeJson(path.join(trashWebDir, 'translations', trashWebId, '1.json'), {
    'p-1': '已翻译段落。'
  });

  const db = seedLegacyV3Database(path.join(root, 'reader.sqlite'));
  const annId = randomUUID();
  const resId = randomUUID();
  const capAnchor = 'article-source-p-1-p-1-100-100-900-900-' + 'a'.repeat(32);
  try {
    const insMeta = db.prepare('INSERT INTO doc_meta VALUES(?,?,?,?,?,?,?,?)');
    insMeta.run('pagedattention', 'done', 1, '["sample-tag"]', 123456, 6, 16, 0.5);
    insMeta.run(pdfId, 'reading', 1, '["migrated"]', 123457, 3, 10, 0.3);
    db.prepare('INSERT INTO doc_pages VALUES(?,?,?,?)').run(
      pdfId,
      1,
      'ActiveLegacyFtsToken77',
      1000
    );
    db.prepare('INSERT INTO doc_pages_fts VALUES(?,?,?)').run(pdfId, 1, 'ActiveLegacyFtsToken77');
    db.prepare('INSERT INTO doc_resources VALUES(?,?,?,?,?,?,?,?,?,?)').run(
      resId,
      pdfId,
      'code',
      'Hybrid Link',
      'https://example.org/hybrid',
      null,
      'linked',
      'manual',
      1000,
      1000
    );
    const insTrash = db.prepare('INSERT INTO doc_trash VALUES(?,?,?,?,?,?)');
    // Stale doc_trash row for an already-active re-imported doc must be skipped without corrupting active FTS/rows
    insTrash.run(
      pdfId,
      'Stale Legacy.pdf',
      'pdf',
      now,
      trashCounts(),
      JSON.stringify({
        tables: {
          doc_pages: [{ docId: pdfId, page: 1, text: 'StaleTrashPoison99', updatedAt: 500 }],
          entries: [noteRow('n-stale-conflict', 'id-stale', pdfId, 'Stale', 'Stale note', now)]
        }
      })
    );
    insTrash.run(
      trashPdfId,
      'Trashed Legacy.pdf',
      'pdf',
      now,
      trashCounts(['old-trash'], 1, 1),
      JSON.stringify({
        tables: {
          doc_meta: [
            {
              docId: trashPdfId,
              status: 'reading',
              starred: 1,
              tags: '["old-trash"]',
              lastOpenedAt: 100,
              lastPage: 2,
              pageCount: 4,
              scrollFraction: 0.25
            }
          ],
          entries: [
            noteRow('n-trash-1', 'id-t1', trashPdfId, 'Trashed Legacy.pdf', 'Trashed note', now)
          ],
          annotations: [
            {
              id: annId,
              docId: trashPdfId,
              content: JSON.stringify({
                kind: 'highlight',
                color: 'yellow',
                page: 1,
                anchor: 'p1',
                label: 'p1',
                title: 'Trashed Legacy.pdf',
                sourceUrl: '',
                quote: 'q',
                text: 'Trashed hl'
              }),
              createdAt: now,
              updatedAt: now
            }
          ]
        },
        unlinkedResourceIds: [resId]
      })
    );
    insTrash.run(
      trashWebId,
      'Trashed Legacy Web',
      'web',
      now,
      trashCounts(),
      JSON.stringify({
        tables: {
          doc_pages: [
            { docId: trashWebId, page: 1, text: 'TrashedSentinelV4 token text.', updatedAt: 1000 }
          ]
        },
        captures: [
          {
            docId: trashWebId,
            page: 1,
            anchor: capAnchor,
            imageBase64: PNG_BYTES.toString('base64'),
            regionText: 'Fig',
            label: 'Fig 1'
          }
        ]
      })
    );
  } finally {
    db.close();
  }

  const store = new ReaderStore(root);
  t.after(() => store.close());
  const library = new Library(root, publicResource, undefined, store);
  const act = createServices({ root, library, store });

  const listed = (await act('library.list', {})).docs;
  assert.deepEqual(listed.map(d => d.id).sort(), ['pagedattention', pdfId, webId, bookId].sort());
  const sampleDoc = listed.find(d => d.id === 'pagedattention');
  assert.equal(sampleDoc?.meta?.starred, true);
  assert.deepEqual(sampleDoc?.meta?.tags, ['sample-tag']);
  assert.equal(sampleDoc?.meta?.status, 'done');

  const migratedPdf = await act('library.get', { id: pdfId });
  assert.equal(migratedPdf.doc.url, 'https://example.org/legacy.pdf');
  assert.deepEqual(migratedPdf.doc.meta?.tags, ['migrated']);
  assert.equal((await act('pages.search', { query: 'ActiveLegacyFtsToken77' })).hits.length, 1);
  assert.equal((await act('pages.search', { query: 'StaleTrashPoison99' })).hits.length, 0);

  const migratedWeb = await act('library.get', { id: webId });
  assert.deepEqual(migratedWeb.doc.paragraphs, ['Para one.', 'Para two.']);
  assert.ok(migratedWeb.doc.articleLayout?.['p-1']);
  assert.equal(listed.find(d => d.id === webId)?.paragraphs, undefined);

  // Legacy FS JSON/sidecars, trash directory, and legacy tables must be completely gone
  for (const gone of [
    path.join(docsDir, pdfId + '.json'),
    path.join(docsDir, pdfId + '.source-url'),
    path.join(docsDir, webId + '.json'),
    path.join(docsDir, webId + '.layout.json'),
    path.join(docsDir, bookId + '.json'),
    path.join(root, 'trash')
  ]) {
    assert.equal(existsSync(gone), false);
  }
  assert.equal(existsSync(path.join(docsDir, trashPdfId + '.pdf')), true);
  assert.equal(existsSync(path.join(root, 'translations', trashWebId, '1.json')), true);

  store.withDb(false, ro => {
    for (const oldTbl of ['doc_meta', 'doc_trash']) {
      assert.equal(
        ro.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(oldTbl),
        undefined
      );
    }
  });

  // Trashed docs are invisible until restored
  await assert.rejects(act('library.get', { id: trashPdfId }), { status: 404 });
  assert.equal((await act('state', {})).notes.length, 0);
  assert.equal((await act('annotation.list', { docId: trashPdfId })).annotations.length, 0);
  assert.equal((await act('pages.search', { query: 'TrashedSentinelV4' })).hits.length, 0);
  assert.equal(
    (await act('doc.resources.list', { docId: pdfId })).resources[0]?.targetDocId,
    undefined
  );
  assert.equal((await act('library.listTrash', {})).items.length, 2);

  // Restore both migrated trashed documents and verify 100% lossless recovery
  const restoredPdf = await act('library.restore', { docId: trashPdfId });
  assert.deepEqual(restoredPdf.doc.meta?.tags, ['old-trash']);
  assert.equal(Buffer.compare(await library.bytes(trashPdfId), trashPdfBytes), 0);
  assert.equal((await act('state', {})).notes.length, 1);
  assert.equal((await act('annotation.list', { docId: trashPdfId })).annotations.length, 1);
  assert.equal(
    (await act('doc.resources.list', { docId: pdfId })).resources[0]?.targetDocId,
    trashPdfId
  );

  const restoredWeb = await act('library.restore', { docId: trashWebId });
  assert.deepEqual(restoredWeb.doc.paragraphs, ['TrashedSentinelV4 token text.']);
  assert.ok(restoredWeb.doc.articleLayout?.['p-1']);
  assert.deepEqual(await library.translations(trashWebId, 1), { 'p-1': '已翻译段落。' });
  assert.equal(
    (await act('article.capture.get', { docId: trashWebId, page: 1, anchor: capAnchor })).image,
    'data:image/png;base64,' + PNG_BYTES.toString('base64')
  );
  assert.equal((await act('pages.search', { query: 'TrashedSentinelV4' })).hits.length, 1);

  // Idempotency across reopen
  store.close();
  assert.equal((await library.list()).length, 6);
});

test('re-importing trashed content-addressed doc atomically un-trashes and fills missing metadata', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-reimport-untrash-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ReaderStore(root);
  t.after(() => store.close());
  const library = new Library(root, publicResource, undefined, store);
  const act = createServices({ root, library, store });

  const bytes = Buffer.from('%PDF-1.7\nreimport-payload');
  const first = await library.importPdf('First.pdf', bytes);
  await act('library.triage', { docId: first.id, tags: ['keep-me'], starred: true });
  await act('library.delete', { docId: first.id });
  assert.equal(library.hasSync(first.id), false);
  assert.equal((await act('library.listTrash', {})).items.length, 1);

  const reimported = await library.importPdf('First.pdf', bytes, 'https://example.org/re.pdf', {
    doi: '10.1000/reimport.2026',
    venue: 'NeurIPS'
  });
  assert.equal(reimported.id, first.id);
  assert.equal(reimported.url, 'https://example.org/re.pdf');
  assert.equal(reimported.doi, '10.1000/reimport.2026');
  assert.equal(reimported.venue, 'NeurIPS');
  assert.deepEqual(reimported.meta?.tags, ['keep-me']);
  assert.equal(reimported.meta?.starred, true);
  assert.equal((await act('library.listTrash', {})).items.length, 0);
});

test('host-tools performs zero writes on chmod 0444 v4 reader.sqlite and hides soft-deleted docs', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-ro-v4-'));
  const dbPath = path.join(root, 'reader.sqlite');
  t.after(async () => {
    await chmod(dbPath, 0o600).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });

  const store = new ReaderStore(root);
  const library = new Library(root, publicResource, undefined, store);
  const act = createServices({ root, library, store });

  const active = (
    await act('web.import', {
      url: 'https://example.org/active-ro',
      title: 'Visible RO Paper',
      paragraphs: ['VisibleRoSentinel91 active passage.']
    })
  ).doc;
  const hidden = (
    await act('web.import', {
      url: 'https://example.org/hidden-ro',
      title: 'Trashed RO Paper',
      paragraphs: ['HiddenRoSentinel92 trashed passage.']
    })
  ).doc;
  await act('library.triage', { docId: active.id, tags: ['ro-topic'] });
  await act('library.triage', { docId: hidden.id, tags: ['ro-topic'] });
  await act('library.delete', { docId: hidden.id });
  store.close();
  // Switch offline DB snapshot to rollback journal mode so readOnly open does not create WAL shm/wal sidecars.
  const prep = new DatabaseSync(dbPath);
  prep.exec('PRAGMA journal_mode = DELETE');
  prep.close();

  await chmod(dbPath, 0o444);
  const beforeBytes = await readFile(dbPath);
  const beforeMtime = statSync(dbPath).mtimeMs;
  const beforeFiles = readdirSync(root).sort();

  const tools = bindTools(root, new Library(root, publicResource));
  const runTool = <T>(name: string, args: Record<string, unknown>) =>
    tools.get(name)!.execute(args) as Promise<T>;
  const vis = await runTool<{ pageHits: { docId: string }[] }>('paper_reader_search', {
    query: 'VisibleRoSentinel91'
  });
  const hid = await runTool<{ pageHits: { docId: string }[]; metadataHits: { docId: string }[] }>(
    'paper_reader_search',
    { query: 'HiddenRoSentinel92' }
  );
  const sum = await runTool<{ documents: { id: string }[] }>('paper_reader_topic_summary', {
    topic: 'ro-topic'
  });
  await assert.rejects(
    runTool('paper_reader_citation_stance', { docId: hidden.id, direction: 'cited_by' }),
    { status: 404 }
  );

  assert.deepEqual(
    vis.pageHits.map(h => h.docId),
    [active.id]
  );
  assert.deepEqual([hid.pageHits, hid.metadataHits], [[], []]);
  assert.deepEqual(
    sum.documents.map(d => d.id),
    [active.id]
  );
  assert.equal(Buffer.compare(beforeBytes, await readFile(dbPath)), 0);
  assert.equal(statSync(dbPath).mtimeMs, beforeMtime);
  assert.deepEqual(readdirSync(root).sort(), beforeFiles);
});

test('mid-migration failure rolls back already-moved trash blobs cleanly', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-v4-rollback-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const now = '2026-01-01T00:00:00.000Z';
  const bytesA = Buffer.from('%PDF-1.7\nrollback-target-a');
  const idA = 'pdf-' + sha(bytesA);
  const idB = 'pdf-' + sha('rollback-trigger-b');
  const trashFileA = path.join(root, 'trash', idA, 'documents', idA + '.pdf');
  await mkdir(path.dirname(trashFileA), { recursive: true });
  await writeFile(trashFileA, bytesA);

  const db = seedLegacyV3Database(path.join(root, 'reader.sqlite'));
  try {
    db.exec(
      "CREATE TRIGGER fail_v4_doc_pages BEFORE INSERT ON doc_pages BEGIN SELECT RAISE(ABORT, 'inject-v4-fail'); END;"
    );
    const ins = db.prepare('INSERT INTO doc_trash VALUES(?,?,?,?,?,?)');
    ins.run(idA, 'A.pdf', 'pdf', now, '{}', '{}');
    ins.run(
      idB,
      'B.pdf',
      'pdf',
      now,
      '{}',
      JSON.stringify({ tables: { doc_pages: [{ docId: idB, page: 1, text: 'x', updatedAt: 1 }] } })
    );
  } finally {
    db.close();
  }

  const reopen = new DatabaseSync(path.join(root, 'reader.sqlite'));
  t.after(() => reopen.close());
  assert.throws(() => migrateDatabase(reopen, root), /inject-v4-fail/);
  assert.equal(existsSync(trashFileA), true);
  assert.equal(Buffer.compare(await readFile(trashFileA), bytesA), 0);
  assert.equal(existsSync(path.join(root, 'documents', idA + '.pdf')), false);
});
