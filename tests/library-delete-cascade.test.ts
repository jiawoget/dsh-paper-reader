import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Library } from '../src/server/library.js';
import { ReaderStore } from '../src/server/reader-store.js';
import { createServices } from '../src/server/services.js';

function countRows(db: DatabaseSync, sql: string, ...params: (string | number)[]): number {
  const row = db.prepare(sql).get(...params) as { n: number };
  return Number(row.n);
}

test('library.delete cascades all 10 document-scoped SQLite tables and disk files while isolating other documents and global state', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-delete-cascade-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));

  // Import Doc A (to delete) and Doc B (control)
  const docA = await library.importPdf(
    'Alpha.pdf',
    Buffer.from('%PDF-1.7\nalpha document payload'),
    'https://example.org/alpha.pdf'
  );
  const docB = await library.importPdf(
    'Beta.pdf',
    Buffer.from('%PDF-1.7\nbeta document payload'),
    'https://example.org/beta.pdf'
  );

  // Create OpenStax Book C with 2 chapters + book-sections + article-images + translations
  const bookC = 'book-' + 'c'.repeat(64);
  const docsDir = path.join(root, 'documents');
  await mkdir(path.join(docsDir, 'book-sections', bookC), { recursive: true });
  library.storeCatalog({
    id: bookC,
    title: 'Sample OpenStax Book',
    kind: 'web',
    url: 'https://openstax.org/books/sample/pages/1-1-intro',
    book: {
      slug: 'sample',
      sections: [
        {
          slug: '1-1-intro',
          title: '1.1 Intro',
          chapterId: 'ch-1',
          chapterTitle: 'Chapter 1',
          url: 'https://openstax.org/books/sample/pages/1-1-intro'
        },
        {
          slug: '2-1-next',
          title: '2.1 Next',
          chapterId: 'ch-2',
          chapterTitle: 'Chapter 2',
          url: 'https://openstax.org/books/sample/pages/2-1-next'
        }
      ]
    }
  });
  await writeFile(
    path.join(docsDir, 'book-sections', bookC, 'sec1.json'),
    JSON.stringify({ paragraphs: ['Chapter 1 body'] })
  );
  await mkdir(path.join(root, 'article-images', bookC, '1'), { recursive: true });
  await writeFile(
    path.join(root, 'article-images', bookC, '1', 'fig.png'),
    Buffer.from([137, 80, 78, 71])
  );
  await mkdir(path.join(root, 'translations', docA.id, 'ja'), { recursive: true });
  await writeFile(
    path.join(root, 'translations', docA.id, '1.json'),
    JSON.stringify({ p1: '中文译文' })
  );
  await writeFile(
    path.join(root, 'translations', docA.id, 'ja', '1.json'),
    JSON.stringify({ p1: '日本語訳' })
  );
  await mkdir(path.join(root, 'translations', docB.id, 'ja'), { recursive: true });
  await writeFile(
    path.join(root, 'translations', docB.id, '1.json'),
    JSON.stringify({ p1: '保留中文' })
  );
  await writeFile(
    path.join(root, 'translations', docB.id, 'ja', '1.json'),
    JSON.stringify({ p1: '保留日本語' })
  );
  await mkdir(path.join(root, 'translations', bookC), { recursive: true });
  await writeFile(
    path.join(root, 'translations', bookC, '1.json'),
    JSON.stringify({ p1: '书籍译文' })
  );

  // Ensure SQLite schema is initialized
  store.configure({ targetLanguage: 'Japanese' });
  store.zoteroAuthorization('srv-1', 'secret-key');

  const now = new Date().toISOString();
  const db = new DatabaseSync(path.join(root, 'reader.sqlite'));
  t.after(() => db.close());

  const populateDoc = (id: string, chapterKeys: string[] = []) => {
    const baseUrl = `http://127.0.0.1:29812/api/paper-reader/app/index.html?doc=${id}&page=1`;
    db.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      `note-${id}`,
      'note',
      `id-note-${id}`,
      id,
      'Title',
      1,
      'p1',
      baseUrl,
      'A note',
      'Page 1',
      'quote',
      '',
      '',
      now,
      now
    );
    db.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      `word-${id}`,
      'word',
      `id-word-${id}`,
      id,
      'Title',
      1,
      'p1',
      baseUrl,
      'term',
      'Page 1',
      '',
      'meaning',
      'ctx',
      now,
      now
    );
    db.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      `hist-${id}`,
      'history',
      `id-hist-${id}`,
      id,
      'Title',
      1,
      'p1',
      baseUrl,
      'lookup',
      'Page 1',
      '',
      'meaning',
      'ctx',
      now,
      now
    );

    // Active annotation + soft-deleted tombstone (content IS NULL)
    db.prepare('INSERT INTO annotations VALUES(?,?,?,?,?)').run(
      `ann-live-${id}`,
      id,
      JSON.stringify({ kind: 'highlight', color: 'yellow', page: 1 }),
      now,
      now
    );
    db.prepare('INSERT INTO annotations VALUES(?,?,?,?,?)').run(
      `ann-dead-${id}`,
      id,
      null,
      now,
      now
    );

    db.prepare('INSERT INTO chat_exchanges VALUES(?,?,?,?)').run(
      `chat-paper-${id}`,
      id,
      'paper',
      JSON.stringify({ question: 'Q?', answer: 'A.' })
    );
    db.prepare('INSERT INTO chat_exchanges VALUES(?,?,?,?)').run(
      `chat-sel-${id}`,
      id,
      'selection-' + '1'.repeat(64),
      JSON.stringify({ question: 'Sel?', answer: 'Ans.' })
    );

    for (const key of [id, ...chapterKeys.map(ch => id + '\u001f' + ch)]) {
      db.prepare('INSERT INTO notebook_documents VALUES(?,?,?,?)').run(
        key,
        'Title',
        baseUrl,
        '# Notes'
      );
      db.prepare('INSERT INTO notebook_vaults VALUES(?,?,?,?)').run(
        '/tmp/vault',
        key,
        key + '.md',
        '# Notes'
      );
      db.prepare('INSERT INTO notebooks VALUES(?,?,?)').run('/tmp/vault', key, key + '.md');
    }

    db.prepare('INSERT INTO book_positions VALUES(?,?,?)').run(
      id,
      Date.now(),
      JSON.stringify({ page: 1, anchor: 'p-1', fraction: 0.2, side: 'source', updated: 1 })
    );
    db.prepare('INSERT INTO pdf_outlines VALUES(?,?)').run(
      id,
      JSON.stringify([{ title: 'Intro', page: 1, level: 1 }])
    );
    db.prepare('INSERT INTO article_captures VALUES(?,?,?,?,?,?)').run(
      id,
      1,
      'region-1',
      new Uint8Array([137, 80, 78, 71]),
      'region text',
      'Figure 1'
    );
    db.prepare('INSERT INTO citations VALUES(?,?,?)').run(
      '/users/1',
      'document/' + id,
      'ITEM' + id.slice(4, 8).toUpperCase()
    );
    db.prepare(
      'UPDATE documents SET status=?,starred=?,tags_json=?,last_opened_at=?,last_page=?,page_count=?,scroll_fraction=? WHERE id=?'
    ).run('reading', 1, '["ml"]', Date.now(), 2, 10, 0.4, id);
    db.prepare('INSERT INTO doc_pages VALUES(?,?,?,?)').run(
      id,
      1,
      'PagedAttention block table memory',
      Date.now()
    );
    db.prepare('INSERT INTO doc_pages_fts VALUES(?,?,?)').run(
      id,
      1,
      'PagedAttention block table memory'
    );
  };

  populateDoc(docA.id);
  populateDoc(docB.id);
  populateDoc(bookC, ['ch-1', 'ch-2']);
  // Also populate a row for pagedattention + global Zotero dedup citation + zotero_sources
  populateDoc('pagedattention');
  db.prepare('INSERT INTO citations VALUES(?,?,?)').run(
    '/users/1',
    'doi/10.1234/shared',
    'SHARED01'
  );
  db.prepare('INSERT INTO zotero_sources VALUES(?,?,?,?)').run(
    '/users/1',
    'SHARED01',
    'https://example.org/shared',
    'https://zotero.org/shared'
  );

  // Delete Doc A and Book C
  assert.deepEqual(await library.delete(docA.id), { id: docA.id, deleted: true });
  assert.deepEqual(await library.delete(bookC), { id: bookC, deleted: true });

  // Verify 0 remaining rows across all 10 tables for Doc A and Book C (including \u001f chapters & tombstones)
  for (const deletedId of [docA.id, bookC]) {
    const prefix = deletedId + '\u001f';
    assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM entries WHERE docId=?', deletedId), 0);
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM annotations WHERE docId=?', deletedId),
      0
    );
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM chat_exchanges WHERE docId=?', deletedId),
      0
    );
    assert.equal(
      countRows(
        db,
        'SELECT COUNT(*) AS n FROM notebook_documents WHERE docId=? OR substr(docId,1,?)=?',
        deletedId,
        prefix.length,
        prefix
      ),
      0
    );
    assert.equal(
      countRows(
        db,
        'SELECT COUNT(*) AS n FROM notebook_vaults WHERE docId=? OR substr(docId,1,?)=?',
        deletedId,
        prefix.length,
        prefix
      ),
      0
    );
    assert.equal(
      countRows(
        db,
        'SELECT COUNT(*) AS n FROM notebooks WHERE docId=? OR substr(docId,1,?)=?',
        deletedId,
        prefix.length,
        prefix
      ),
      0
    );
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM book_positions WHERE docId=?', deletedId),
      0
    );
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM pdf_outlines WHERE docId=?', deletedId),
      0
    );
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM article_captures WHERE docId=?', deletedId),
      0
    );
    assert.equal(
      countRows(
        db,
        'SELECT COUNT(*) AS n FROM citations WHERE identity=?',
        'document/' + deletedId
      ),
      0
    );
    assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM documents WHERE id=?', deletedId), 0);
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM doc_web_content WHERE doc_id=?', deletedId),
      0
    );
    assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM doc_pages WHERE docId=?', deletedId), 0);
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM doc_pages_fts WHERE docId=?', deletedId),
      0
    );
  }

  // Verify disk files removed for Doc A & Book C
  assert.equal(existsSync(path.join(docsDir, docA.id + '.pdf')), false);
  assert.equal(existsSync(path.join(root, 'translations', docA.id)), false);
  assert.equal(existsSync(path.join(docsDir, 'book-sections', bookC)), false);
  assert.equal(existsSync(path.join(root, 'article-images', bookC)), false);
  assert.equal(existsSync(path.join(root, 'translations', bookC)), false);

  // Verify Doc B retains 100% of its rows & disk files
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM entries WHERE docId=?', docB.id), 3);
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM annotations WHERE docId=?', docB.id), 2);
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM chat_exchanges WHERE docId=?', docB.id), 2);
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM notebook_documents WHERE docId=?', docB.id),
    1
  );
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM notebook_vaults WHERE docId=?', docB.id),
    1
  );
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM notebooks WHERE docId=?', docB.id), 1);
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM book_positions WHERE docId=?', docB.id), 1);
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM pdf_outlines WHERE docId=?', docB.id), 1);
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM article_captures WHERE docId=?', docB.id),
    1
  );
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM citations WHERE identity=?', 'document/' + docB.id),
    1
  );
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM documents WHERE id=? AND deleted_at IS NULL', docB.id),
    1
  );
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM doc_pages WHERE docId=?', docB.id), 1);
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM doc_pages_fts WHERE docId=?', docB.id), 1);
  assert.equal(existsSync(path.join(docsDir, docB.id + '.pdf')), true);
  assert.equal(existsSync(path.join(root, 'translations', docB.id, 'ja', '1.json')), true);

  // Verify global tables, pagedattention, and non-document citations are untouched
  assert.equal(store.settings().targetLanguage, 'Japanese');
  assert.equal(store.zoteroAuthorization('srv-1'), 'secret-key');
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM citations WHERE identity=?', 'doi/10.1234/shared'),
    1
  );
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM zotero_sources WHERE itemKey=?', 'SHARED01'),
    1
  );

  // Direct store.deleteDocument('pagedattention') must be a safe no-op
  store.deleteDocument('pagedattention');
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM entries WHERE docId=?', 'pagedattention'),
    3
  );
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM annotations WHERE docId=?', 'pagedattention'),
    2
  );
  assert.equal(
    countRows(
      db,
      "SELECT COUNT(*) AS n FROM documents WHERE id='pagedattention' AND deleted_at IS NULL"
    ),
    1
  );
});

test('library.delete enforces boundary status codes (400 sample, 404 traversal/malformed, 200 nonexistent)', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-delete-bounds-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));

  await assert.rejects(
    library.delete('pagedattention'),
    (error: unknown) =>
      error instanceof Error && 'status' in error && (error as { status: number }).status === 400
  );
  for (const invalid of ['../etc/passwd', 'pdf-123', '', 42, null]) {
    await assert.rejects(
      library.delete(invalid),
      (error: unknown) =>
        error instanceof Error && 'status' in error && (error as { status: number }).status === 404
    );
  }
  const missingId = 'pdf-' + 'a'.repeat(64);
  assert.deepEqual(await library.delete(missingId), { id: missingId, deleted: false });
});

test('book.progress.save, notebook.get, and notebook.write reject deleted stored library documents with 404 and zero resurrection', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-delete-resurrect-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root });

  const pdfDoc = await library.importPdf(
    'Resurrect-Guard.pdf',
    Buffer.from('%PDF-1.7\nguard payload')
  );
  const pdfUrl = `http://127.0.0.1:29812/api/paper-reader/app/index.html?doc=${pdfDoc.id}&page=1`;
  const pdfNb = await act('notebook.get', {
    docId: pdfDoc.id,
    title: pdfDoc.title,
    page: 1,
    sourceUrl: pdfUrl
  });
  await act('notebook.write', {
    docId: pdfDoc.id,
    title: pdfDoc.title,
    page: 1,
    sourceUrl: pdfUrl,
    expectedRevision: pdfNb.revision,
    markdown: '# Initial PDF'
  });

  const bookId = 'book-' + 'd'.repeat(64);
  library.storeCatalog({
    id: bookId,
    title: 'Resurrect Guard Book',
    kind: 'web',
    url: 'https://openstax.org/books/guard/pages/1-1-intro',
    book: {
      slug: 'guard',
      sections: [
        {
          slug: '1-1-intro',
          title: '1.1 Intro',
          chapterId: 'ch-1',
          chapterTitle: 'Chapter 1',
          url: 'https://openstax.org/books/guard/pages/1-1-intro'
        }
      ]
    }
  });
  const bookUrl = `http://127.0.0.1:29812/api/paper-reader/app/index.html?doc=${bookId}&page=1`;
  const bookNb = await act('notebook.get', {
    docId: bookId,
    title: 'Resurrect Guard Book',
    page: 1,
    sourceUrl: bookUrl
  });
  await act('notebook.write', {
    docId: bookId,
    title: 'Resurrect Guard Book',
    page: 1,
    sourceUrl: bookUrl,
    expectedRevision: bookNb.revision,
    markdown: '# Initial Book'
  });
  await act('book.progress.save', {
    docId: bookId,
    place: { page: 1, anchor: 'p-1', fraction: 0.25, side: 'source', updated: 100 }
  });
  await act('library.progress.save', {
    docId: pdfDoc.id,
    lastPage: 2,
    pageCount: 5,
    scrollFraction: 0.3
  });
  await act('library.triage', { docId: pdfDoc.id, starred: true, tags: ['guard'] });

  assert.deepEqual(await library.delete(pdfDoc.id), { id: pdfDoc.id, deleted: true });
  assert.deepEqual(await library.delete(bookId), { id: bookId, deleted: true });

  await assert.rejects(act('library.progress.save', { docId: pdfDoc.id, lastPage: 1 }), {
    status: 404
  });
  await assert.rejects(act('library.triage', { docId: pdfDoc.id, starred: false }), {
    status: 404
  });

  await assert.rejects(
    act('book.progress.save', {
      docId: bookId,
      place: { page: 1, anchor: 'p-2', fraction: 0.5, side: 'source', updated: 200 }
    }),
    (error: unknown) =>
      error instanceof Error && 'status' in error && (error as { status: number }).status === 404
  );
  for (const [docId, title, sourceUrl, expectedRevision] of [
    [pdfDoc.id, pdfDoc.title, pdfUrl, pdfNb.revision],
    [bookId, 'Resurrect Guard Book', bookUrl, bookNb.revision]
  ] as const) {
    await assert.rejects(
      act('notebook.get', { docId, title, page: 1, sourceUrl }),
      (error: unknown) =>
        error instanceof Error && 'status' in error && (error as { status: number }).status === 404
    );
    await assert.rejects(
      act('notebook.write', {
        docId,
        title,
        page: 1,
        sourceUrl,
        expectedRevision,
        markdown: '# Resurrected'
      }),
      (error: unknown) =>
        error instanceof Error && 'status' in error && (error as { status: number }).status === 404
    );
  }

  const db = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  t.after(() => db.close());
  const bookPrefix = bookId + '\u001f';
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM book_positions WHERE docId=?', bookId), 0);
  assert.equal(
    countRows(db, 'SELECT COUNT(*) AS n FROM notebook_documents WHERE docId=?', pdfDoc.id),
    0
  );
  assert.equal(
    countRows(
      db,
      'SELECT COUNT(*) AS n FROM notebook_documents WHERE docId=? OR substr(docId,1,?)=?',
      bookId,
      bookPrefix.length,
      bookPrefix
    ),
    0
  );
  assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM documents WHERE id=?', pdfDoc.id), 0);
});

test('concurrent library.delete vs library.progress.save and library.triage never resurrects deleted documents', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-delete-race-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const act = createServices({ root });
  const ids: string[] = [];
  for (let i = 0; i < 15; i++) {
    const { doc } = await act('web.import', {
      url: `https://example.org/race-${i}`,
      title: `Race ${i}`,
      paragraphs: [`Paragraph ${i}`]
    });
    await act('library.progress.save', { docId: doc.id, lastPage: 1, scrollFraction: 0.25 });
    ids.push(doc.id);
    await Promise.allSettled([
      act('library.delete', { id: doc.id }),
      act('library.progress.save', { docId: doc.id, lastPage: 1, scrollFraction: 0.85 }),
      act('library.triage', { docId: doc.id, starred: true, status: 'done', tags: ['race'] })
    ]);
  }
  const db = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  t.after(() => db.close());
  for (const id of ids) {
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM documents WHERE id=? AND deleted_at IS NULL', id),
      0
    );
  }
});

test('library.deletePreview, soft-delete trash, lossless restore across DB reopen, and permanent purge', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-trash-restore-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const act = createServices({ root });
  const lib = new Library(root);
  const pdfBytes = Buffer.from('%PDF-1.7\nrecoverable-pdf-bytes');
  const pdfDoc = await lib.importPdf('Recoverable.pdf', pdfBytes, 'https://example.org/rec.pdf');
  const webDoc = (
    await act('web.import', {
      url: 'https://example.org/rec-web',
      title: 'Recoverable Web',
      paragraphs: ['Unique sentinel token KVBlockRestore99 in web text.']
    })
  ).doc;
  const companion = (
    await act('library.createAbstract', {
      title: 'Companion Paper',
      abstract: 'Companion abstract.'
    })
  ).doc;
  const pdfUrl = `http://127.0.0.1:29812/api/paper-reader/app/index.html?doc=${pdfDoc.id}&page=1`;
  const ann1 = (
    await act('annotation.save', {
      id: randomUUID(),
      docId: pdfDoc.id,
      title: pdfDoc.title,
      page: 1,
      anchor: 'p1',
      label: 'Page 1',
      sourceUrl: pdfUrl,
      kind: 'highlight',
      color: 'yellow',
      quote: 'important quote',
      text: 'Keep this comment verbatim.'
    })
  ).annotation;
  const ann2 = (
    await act('annotation.save', {
      id: randomUUID(),
      docId: pdfDoc.id,
      title: pdfDoc.title,
      page: 1,
      anchor: 'point-200000-300000',
      label: 'Page note',
      sourceUrl: pdfUrl,
      kind: 'pin',
      color: 'purple',
      quote: '',
      text: 'Deleted mark tombstone',
      point: { x: 0.2, y: 0.3 }
    })
  ).annotation;
  await act('annotation.delete', {
    docId: pdfDoc.id,
    id: ann2.id,
    expectedUpdatedAt: ann2.updatedAt
  });
  await act('note.save', {
    docId: pdfDoc.id,
    title: pdfDoc.title,
    page: 1,
    anchor: 'p1',
    label: 'Page 1',
    sourceUrl: pdfUrl,
    quote: 'q1',
    text: 'Structured note 1'
  });
  await act('note.save', {
    docId: pdfDoc.id,
    title: pdfDoc.title,
    page: 1,
    anchor: 'p1',
    label: 'Page 1',
    sourceUrl: pdfUrl,
    quote: 'q2',
    text: 'Structured note 2',
    insert: true
  });
  await act('library.triage', {
    docId: pdfDoc.id,
    status: 'reading',
    starred: true,
    tags: ['systems', 'screen:yes', 'llm']
  });
  await act('doc.resources.add', {
    docId: pdfDoc.id,
    url: 'https://github.com/example/rec',
    title: 'Rec Code'
  });
  const dismissedRes = (
    await act('doc.resources.add', {
      docId: pdfDoc.id,
      url: 'https://example.org/dismissed',
      title: 'Dismissed'
    })
  ).resource;
  await act('doc.resources.update', { id: dismissedRes.id, status: 'dismissed' });
  await act('doc.resources.add', {
    docId: companion.id,
    targetDocId: pdfDoc.id,
    title: 'Backlink to Recoverable'
  });
  const review = await act('review.get', {});
  await act('review.setCell', {
    tableId: review.table.id,
    docId: pdfDoc.id,
    colId: review.table.columns[0].id,
    value: 'Paged KV'
  });
  const seedStore = new ReaderStore(root);
  seedStore.saveExchange({
    docId: pdfDoc.id,
    requestId: randomUUID(),
    thread: 'paper',
    question: 'How?',
    answer: 'Blocks.',
    createdAt: new Date().toISOString()
  });
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';
  const cap = await act('article.capture.save', {
    docId: webDoc.id,
    page: 1,
    location: 'source-p-1-p-1-100-100-900-900',
    image: png,
    regionText: 'Fig cap',
    label: 'Figure 1'
  });

  const preview = await act('library.deletePreview', { docId: pdfDoc.id });
  assert.deepEqual(preview, {
    docId: pdfDoc.id,
    title: 'Recoverable.pdf',
    highlights: 1,
    notes: 2,
    chats: 1,
    reviewCells: 1,
    resources: 1,
    tags: ['systems', 'llm']
  });

  const delRes = await act('library.delete', { docId: pdfDoc.id });
  assert.equal(delRes.ok, true);
  assert.equal(delRes.deleted, true);
  assert.equal(delRes.recoverable, true);
  assert.equal(delRes.docId, pdfDoc.id);
  assert.deepEqual(delRes.counts, {
    highlights: 1,
    notes: 2,
    chats: 1,
    reviewCells: 1,
    resources: 1,
    tags: ['systems', 'llm']
  });
  await assert.rejects(act('library.get', { id: pdfDoc.id }), { status: 404 });
  assert.equal(
    (await act('library.list', {})).docs.some(d => d.id === pdfDoc.id),
    false
  );
  assert.equal((await act('state', {})).notes.filter(n => n.docId === pdfDoc.id).length, 0);
  assert.equal((await act('annotation.list', { docId: pdfDoc.id })).annotations.length, 0);
  assert.equal((await act('chat.history', { docId: pdfDoc.id })).exchanges.length, 0);
  assert.equal((await act('review.get', {})).cells.filter(c => c.docId === pdfDoc.id).length, 0);
  assert.deepEqual(await act('doc.resources.list', { docId: pdfDoc.id }), {
    resources: [],
    backlinks: []
  });
  assert.equal((await act('doc.resources.list', { docId: companion.id })).resources.length, 0);
  const dbMid = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  try {
    assert.equal(
      countRows(
        dbMid,
        'SELECT COUNT(*) AS n FROM documents WHERE id=? AND deleted_at IS NOT NULL',
        pdfDoc.id
      ),
      1
    );
  } finally {
    dbMid.close();
  }

  await act('library.delete', { docId: webDoc.id });
  const trashed = (await act('library.listTrash', {})).items;
  assert.equal(trashed.length, 2);
  assert.ok(
    trashed.some(
      item =>
        item.docId === pdfDoc.id &&
        item.title === 'Recoverable.pdf' &&
        item.counts.highlights === 1 &&
        item.counts.reviewCells === 1
    )
  );

  const reopened = createServices({ root });
  const restoredPdf = await reopened('library.restore', { docId: pdfDoc.id });
  assert.equal(restoredPdf.ok, true);
  assert.equal(restoredPdf.doc.id, pdfDoc.id);
  assert.deepEqual(restoredPdf.doc.meta?.tags, ['systems', 'screen:yes', 'llm']);
  assert.equal(restoredPdf.doc.meta?.starred, true);
  assert.equal(Buffer.compare(await new Library(root).bytes(pdfDoc.id), pdfBytes), 0);
  const restoredMarks = (await reopened('annotation.list', { docId: pdfDoc.id })).annotations;
  assert.equal(restoredMarks.length, 1);
  assert.equal(restoredMarks[0].id, ann1.id);
  assert.equal(restoredMarks[0].text, 'Keep this comment verbatim.');
  assert.equal((await reopened('state', {})).notes.filter(n => n.docId === pdfDoc.id).length, 2);
  assert.equal((await reopened('chat.history', { docId: pdfDoc.id })).exchanges.length, 1);
  assert.equal(
    (await reopened('review.get', {})).cells.filter(
      c => c.docId === pdfDoc.id && c.value === 'Paged KV'
    ).length,
    1
  );
  const resList = await reopened('doc.resources.list', { docId: pdfDoc.id });
  assert.equal(resList.resources.length, 1);
  assert.equal(resList.backlinks.length, 1);

  const restoredWeb = await reopened('library.restore', { docId: webDoc.id });
  assert.equal(restoredWeb.doc.id, webDoc.id);
  assert.equal(
    (await reopened('article.capture.get', { docId: webDoc.id, page: 1, anchor: cap.anchor }))
      .image,
    png
  );
  assert.equal(
    (await reopened('pages.search', { query: 'KVBlockRestore99', docIds: [webDoc.id] })).hits
      .length,
    1
  );
  assert.equal((await reopened('library.listTrash', {})).items.length, 0);
  assert.equal(existsSync(path.join(root, 'trash', pdfDoc.id)), false);

  await assert.rejects(reopened('library.restore', { docId: pdfDoc.id }), { status: 409 });
  await assert.rejects(reopened('library.restore', { docId: 'pdf-' + 'b'.repeat(64) }), {
    status: 404
  });
  await assert.rejects(reopened('library.restore', { docId: '../escape' }), { status: 404 });
  await assert.rejects(reopened('library.delete', { docId: 'pagedattention', permanent: true }), {
    status: 400
  });

  const permDel = await reopened('library.delete', { docId: pdfDoc.id, permanent: true });
  assert.equal(permDel.deleted, true);
  assert.equal(permDel.recoverable, false);
  await assert.rejects(reopened('library.restore', { docId: pdfDoc.id }), { status: 404 });
  assert.equal(existsSync(path.join(root, 'documents', pdfDoc.id + '.pdf')), false);
  const dbPerm = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  try {
    for (const [sql, p] of [
      ['SELECT COUNT(*) AS n FROM documents WHERE id=?', pdfDoc.id],
      ['SELECT COUNT(*) AS n FROM entries WHERE docId=?', pdfDoc.id],
      ['SELECT COUNT(*) AS n FROM annotations WHERE docId=?', pdfDoc.id],
      ['SELECT COUNT(*) AS n FROM chat_exchanges WHERE docId=?', pdfDoc.id],
      ['SELECT COUNT(*) AS n FROM extraction_cells WHERE doc_id=?', pdfDoc.id],
      ['SELECT COUNT(*) AS n FROM doc_resources WHERE doc_id=? OR target_doc_id=?', pdfDoc.id]
    ] as const) {
      assert.equal(countRows(dbPerm, sql, ...(sql.includes('OR') ? [p, p] : [p])), 0);
    }
  } finally {
    dbPerm.close();
  }

  await reopened('library.delete', { docId: webDoc.id });
  assert.equal((await reopened('library.listTrash', {})).items.length, 1);
  assert.deepEqual(await reopened('library.purgeTrash', { docId: webDoc.id }), {
    ok: true,
    purged: 1
  });
  assert.equal((await reopened('library.listTrash', {})).items.length, 0);
  const dbPurged = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  try {
    assert.equal(
      countRows(dbPurged, 'SELECT COUNT(*) AS n FROM documents WHERE id=?', webDoc.id),
      0
    );
    assert.equal(
      countRows(dbPurged, 'SELECT COUNT(*) AS n FROM doc_web_content WHERE doc_id=?', webDoc.id),
      0
    );
    assert.equal(
      countRows(dbPurged, 'SELECT COUNT(*) AS n FROM article_captures WHERE docId=?', webDoc.id),
      0
    );
  } finally {
    dbPurged.close();
  }
});

test('concurrent library.delete and library.restore serialize cleanly without 500s, FTS duplicates, or dangling links', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-trash-race-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const act = createServices({ root });
  const doc = (
    await act('web.import', {
      url: 'https://example.org/race-trash',
      title: 'Race Trash',
      paragraphs: ['Unique token RaceTrashFts77.']
    })
  ).doc;
  const target = (
    await act('library.createAbstract', { title: 'Target Paper', abstract: 'Target.' })
  ).doc;
  await act('doc.resources.add', {
    docId: doc.id,
    targetDocId: target.id,
    url: 'https://example.org/target',
    title: 'Both'
  });
  await act('doc.resources.add', { docId: doc.id, targetDocId: target.id, title: 'Doc only' });

  const delBoth = await Promise.all([
    act('library.delete', { docId: doc.id }),
    act('library.delete', { docId: doc.id })
  ]);
  assert.equal(delBoth.filter(r => r.deleted).length, 1);
  assert.equal(delBoth.filter(r => !r.deleted).length, 1);
  await act('library.delete', { docId: target.id, permanent: true });

  const resBoth = await Promise.allSettled([
    act('library.restore', { docId: doc.id }),
    act('library.restore', { docId: doc.id })
  ]);
  assert.equal(resBoth.filter(r => r.status === 'fulfilled').length, 1);
  const rej = resBoth.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  assert.ok(
    rej &&
      typeof rej.reason === 'object' &&
      rej.reason !== null &&
      'status' in rej.reason &&
      rej.reason.status === 409
  );

  const db = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  try {
    assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM doc_pages_fts WHERE docId=?', doc.id), 1);
    const links = (await act('doc.resources.list', { docId: doc.id })).resources;
    assert.equal(links.length, 1);
    assert.equal(links[0].url, 'https://example.org/target');
    assert.equal(links[0].targetDocId, undefined);
  } finally {
    db.close();
  }

  await act('library.delete', { docId: doc.id });
  const [purgeAll, restoreRace] = await Promise.allSettled([
    act('library.purgeTrash', {}),
    act('library.restore', { docId: doc.id })
  ]);
  assert.equal(purgeAll.status, 'fulfilled');
  assert.equal(restoreRace.status, 'rejected');
});
