import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { formatDiagnosticsReport, type DiagnosticEntry } from '../src/shared/diagnostics.js';
import type { ExtractionCell, ReviewTable } from '../src/shared/review-types.js';
import {
  clearDiagnostics,
  diagnosticSummary,
  listDiagnostics,
  MAX_DIAGNOSTIC_ENTRIES,
  recordDiagnostic,
  sanitizeDiagnosticText
} from '../src/server/diagnostics.js';
import { cascadeDeleteDocRows, createTrashHandlers } from '../src/server/doc-trash.js';
import { Library } from '../src/server/library.js';
import { parseDocxBuffer, parsePptxBuffer } from '../src/server/ooxml-parser.js';
import {
  readBoundedBytes,
  boundedResponseText,
  providerFailure,
  readJson,
  send
} from '../src/server/provider-http.js';
import { ReaderStore } from '../src/server/reader-store.js';
import {
  decodeReviewTable,
  getReviewCell,
  listReviewCells,
  upsertReviewTable,
  writeReviewCell
} from '../src/server/review-store.js';
import { ServiceError } from '../src/server/service-types.js';
import { createServices } from '../src/server/services.js';
import { readSqliteDiagnostics } from '../src/server/sqlite-migrations.js';
import {
  checkWatchlist,
  deleteWatchlist,
  listWatchlist,
  markWatchlistRead,
  saveWatchlist
} from '../src/server/watchlist.js';
import { buildZip, makeOaWork, mountPluginRoutes } from './helpers/fixtures.js';
import { createTempDir, onCleanup } from './helpers/test-env.js';

function makeTempEnv(t: TestContext, prefix: string) {
  const root = createTempDir(t, prefix);
  const store = new ReaderStore(root);
  onCleanup(t, () => store.close());
  const library = new Library(
    root,
    async () => {
      throw new Error('offline');
    },
    undefined,
    store
  );
  return { root, store, library };
}

test('diagnostics sanitization, ring buffer FIFO eviction, and report formatting', t => {
  clearDiagnostics();
  t.after(clearDiagnostics);
  const sample = sanitizeDiagnosticText(
    'Failed Bearer tok_abc123 sk-proj-9876543210 api_key=my_secret token=tok_9 key=k_7 /home/alice/reader.sqlite C:\\Users\\alice\\vault\\a.md "secret"... is not valid JSON'
  );
  assert.doesNotMatch(
    sample,
    /tok_abc123|9876543210|my_secret|tok_9|k_7|alice|reader\.sqlite|"secret"/
  );
  assert.match(sample, /\[redacted\]/);
  assert.match(sample, /<path>/);
  assert.match(sample, /<json> is not valid JSON/);
  const secretVariants = sanitizeDiagnosticText(
    'Authorization: Basic dXNlcjpwYXNz {"api_key":"json_secret_val","authorization":"Basic YWJj"} api_key="quoted_secret" token=\'single_quoted\' zotero_api_key=zot_secret_123 openAlexApiKey=oa_secret_456'
  );
  assert.doesNotMatch(
    secretVariants,
    /dXNlcjpwYXNz|json_secret_val|YWJj|quoted_secret|single_quoted|zot_secret_123|oa_secret_456/
  );
  const piiVariants = sanitizeDiagnosticText(
    'mailto=user@uni.edu Contact alice.smith@example.org proxy user:secretpass@10.0.0.1:8080'
  );
  assert.doesNotMatch(piiVariants, /user@uni\.edu|alice\.smith@example\.org|secretpass/);
  assert.match(piiVariants, /<email>/);
  assert.match(piiVariants, /\[redacted\]@10\.0\.0\.1:8080/);
  assert.ok(sanitizeDiagnosticText('x'.repeat(400)).length <= 200);
  assert.equal(
    diagnosticSummary({ code: 'EIO', errcode: 10, message: 'disk error at /var/db/a' }),
    'code=EIO errcode=10 disk error at <path>'
  );
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(diagnosticSummary(circular), 'unknown error');
  assert.equal(diagnosticSummary(null), 'null');
  assert.equal(diagnosticSummary(Symbol('diag')), 'Symbol(diag)');
  const emptyDb = new DatabaseSync(':memory:');
  t.after(() => emptyDb.close());
  assert.deepEqual(readSqliteDiagnostics(emptyDb).migrationVersions, []);

  for (let i = 1; i <= MAX_DIAGNOSTIC_ENTRIES + 5; i++) {
    recordDiagnostic('unit', new Error(`err-${i}`), `ctx-${i}`);
  }
  const listed: DiagnosticEntry[] = listDiagnostics();
  assert.equal(listed.length, MAX_DIAGNOSTIC_ENTRIES);
  assert.match(listed[0].summary, /^ctx-6: err-6$/);
  assert.match(listed[listed.length - 1].summary, /^ctx-25: err-25$/);
  listed[0].summary = 'mutated';
  assert.match(listDiagnostics()[0].summary, /^ctx-6: err-6$/);

  const baseSummary = {
    version: '0.1.1',
    nodeVersion: 'v24.9.0',
    schemaUserVersion: 2,
    migrationVersions: [1, 2, 3],
    journalMode: 'wal',
    docCount: 3
  };
  const report = formatDiagnosticsReport({ ...baseSummary, recentErrors: listed.slice(0, 1) });
  assert.match(report, /Version: 0\.1\.1/);
  assert.match(report, /SQLite: user_version=2, migrations=\[1, 2, 3\], journal=wal/);
  assert.match(report, /Documents: 3/);
  assert.match(report, /Recent errors \(1\):/);
  assert.match(formatDiagnosticsReport({ ...baseSummary, recentErrors: [] }), /\(none\)/);
});

test('diagnostics.summary RPC records SQLite & 5xx HTTP errors while ignoring 4xx client errors', async t => {
  clearDiagnostics();
  t.after(clearDiagnostics);
  const { root, store, library } = makeTempEnv(t, 'pr-diag-rpc-');
  const origErr = console.error;
  console.error = () => {};
  try {
    assert.throws(
      () => store.withDb(false, db => db.prepare('SELECT * FROM nonexistent_diag_tbl').all()),
      (e: unknown) => e instanceof ServiceError && e.status === 500
    );
  } finally {
    console.error = origErr;
  }
  const services = createServices({ root, store, library });
  const summary = await services('diagnostics.summary', {});
  assert.equal(summary.schemaUserVersion, 2);
  assert.deepEqual(summary.migrationVersions, [1, 2, 3, 4]);
  assert.equal(summary.journalMode.toLowerCase(), 'wal');
  assert.ok(summary.docCount >= 1);
  assert.ok(
    summary.recentErrors.some(e => e.source === 'sqlite' && /nonexistent_diag_tbl/.test(e.summary))
  );

  clearDiagnostics();
  const action = mountPluginRoutes(t, root).get('/api/paper-reader/action')!;
  const postAction = (body: string) =>
    action(
      new Request('http://dsh.internal/api/paper-reader/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body
      })
    );
  assert.equal((await postAction(JSON.stringify({ op: 'unknown.op', payload: {} }))).status, 404);
  assert.equal((await postAction('{not-json')).status, 400);
  assert.equal(listDiagnostics().length, 0);
  const serverErr = await postAction(
    JSON.stringify({
      op: 'obsidian.export',
      payload: { docId: 'pagedattention', title: 'Sample', sourceUrl: 'http://127.0.0.1/' }
    })
  );
  assert.equal(serverErr.status, 503);
  assert.ok(listDiagnostics().some(e => e.source === 'http' && /^action:/.test(e.summary)));
});

test('provider-http send, providerFailure, bounded responses, and readJson', async () => {
  const hasStatus = (status: number) => (e: unknown) =>
    e instanceof ServiceError && e.status === status;
  let seenRedirect: RequestRedirect | undefined;
  const okRes = await send(
    async (_url, init) => {
      seenRedirect = init?.redirect;
      return new Response('{"ok":true}', { status: 200 });
    },
    'https://api.example.test/v1',
    { method: 'GET' },
    'Example',
    2000
  );
  assert.equal(okRes.status, 200);
  assert.equal(seenRedirect, 'error');
  await send(
    async (_url, init) => {
      seenRedirect = init?.redirect;
      return new Response('', { status: 302 });
    },
    'https://api.example.test/v1',
    { method: 'GET', redirect: 'manual' },
    'Example',
    2000
  );
  assert.equal(seenRedirect, 'manual');

  await assert.rejects(
    () =>
      send(
        async () => {
          throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
        },
        'https://api.example.test/slow',
        {},
        'SlowAPI',
        50
      ),
    hasStatus(504)
  );
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      send(
        async (_u, init) => {
          throw init?.signal?.reason ?? new Error('aborted');
        },
        'https://api.example.test/cancel',
        {},
        'CancelAPI',
        2000,
        ac.signal
      ),
    hasStatus(499)
  );
  await assert.rejects(
    () =>
      send(
        async () => {
          throw new TypeError('fetch failed');
        },
        'https://api.example.test/down',
        {},
        'DownAPI',
        2000
      ),
    hasStatus(502)
  );

  for (const [code, expected] of [
    [401, 403],
    [403, 403],
    [429, 429],
    [409, 409],
    [412, 409],
    [404, 502],
    [503, 502]
  ]) {
    assert.equal(providerFailure('Svc', code).status, expected);
  }
  assert.equal(await boundedResponseText(new Response('hello world'), 64), 'hello world');
  await assert.rejects(() => readBoundedBytes(new Response('0123456789'), 5), /size limit/i);
  await assert.rejects(() => readBoundedBytes(new Response(null), 10), /Empty response/);
  assert.deepEqual(await readJson(new Response('{"a":1}'), 'Svc', 64), { a: 1 });
  await assert.rejects(() => readJson(new Response('not-json'), 'Svc', 64), hasStatus(502));
  await assert.rejects(
    () => readJson(new Response('rate limited', { status: 429 }), 'Svc', 64),
    hasStatus(429)
  );
});

test('review-store persists tables, cells, manual override locks, and cascade deletes', t => {
  const { store } = makeTempEnv(t, 'pr-review-store-');
  const table: ReviewTable = {
    id: 'tbl-1',
    name: 'Benchmarks',
    preset: 'cs_ai',
    criteria: [{ id: 'c1', label: 'KV cache', required: true }],
    columns: [{ id: 'method', name: 'Method', prompt: 'Core method', type: 'text' }],
    strictCriterion: true,
    threshold: 0.7,
    updatedAt: 1700000000000
  };
  store.withDb(true, db => upsertReviewTable(db, table));
  const decoded = store.withDb(false, db =>
    decodeReviewTable(db.prepare('SELECT * FROM extraction_tables WHERE id=?').get('tbl-1')!)
  );
  assert.equal(decoded.name, 'Benchmarks');
  assert.equal(decoded.strictCriterion, true);
  assert.equal(decoded.columns[0].id, 'method');

  const corrupt = decodeReviewTable({
    id: 'bad',
    preset: 'general',
    criteria_json: '{',
    columns_json: '{'
  });
  assert.equal(corrupt.id, 'bad');
  assert.ok(corrupt.columns.length > 0);

  const baseCell: ExtractionCell = {
    tableId: 'tbl-1',
    docId: 'abs-' + 'a'.repeat(64),
    colId: 'method',
    value: 'PagedAttention',
    quote: 'block table',
    page: 6,
    reasoning: 'Exact match',
    verified: true,
    quoteStatus: 'located',
    humanVerified: false,
    manualOverride: false,
    sourceKind: 'pdf',
    status: 'done',
    updatedAt: 1700000001000
  };
  store.withDb(true, db => writeReviewCell(db, baseCell, false));
  const fetched = store.withDb(false, db => getReviewCell(db, 'tbl-1', baseCell.docId, 'method'));
  assert.equal(fetched?.value, 'PagedAttention');
  assert.equal(fetched?.verified, true);

  store.withDb(true, db =>
    writeReviewCell(
      db,
      { ...baseCell, value: 'Manual Edit', manualOverride: true, updatedAt: 1700000002000 },
      false
    )
  );
  const protectedWrite = store.withDb(true, db =>
    writeReviewCell(
      db,
      {
        ...baseCell,
        value: 'Auto Overwrite',
        status: 'not_reported',
        manualOverride: false,
        updatedAt: 1700000003000
      },
      true
    )
  );
  assert.equal(protectedWrite.value, 'Manual Edit');
  assert.equal(protectedWrite.manualOverride, true);
  assert.equal(store.withDb(false, db => listReviewCells(db, 'tbl-1', [baseCell.docId])).length, 1);

  store.withDb(true, db => cascadeDeleteDocRows(db, baseCell.docId));
  assert.equal(store.withDb(false, db => listReviewCells(db, 'tbl-1')).length, 0);
});

test('watchlist save, list, check with dedupe, markRead, and delete', async t => {
  const { store, library } = makeTempEnv(t, 'pr-watchlist-');
  const oaWork = makeOaWork('W9001', 'Speculative Decoding Survey', 2025, 12, [], ['Bob Lee'], {
    publication_date: '2025-05-01',
    doi: 'https://doi.org/10.1234/spec.2025'
  });
  const fetchFn: typeof fetch = async url => {
    assert.match(String(url), /api\.openalex\.org\/works/);
    return new Response(JSON.stringify({ results: [oaWork, oaWork] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  const deps = { store, library, fetchFn, sleepFn: async () => {} };

  await assert.rejects(() => saveWatchlist({ kind: 'invalid', query: 'x' }, deps), { status: 400 });
  const { entry } = await saveWatchlist(
    {
      kind: 'topic',
      label: 'Speculative Decoding',
      query: 'speculative decoding',
      sources: ['openalex'],
      cursorDate: '2025-01-01'
    },
    deps
  );
  assert.equal(listWatchlist(deps).entries.length, 1);

  const first = await checkWatchlist({ id: entry.id }, deps);
  assert.equal(first.status, 'up_to_date');
  assert.equal(first.newItemsCount, 1);
  assert.equal(first.entries[0].unread.length, 1);

  const second = await checkWatchlist({ id: entry.id }, deps);
  assert.equal(second.newItemsCount, 0);

  const read = markWatchlistRead({ id: entry.id }, deps);
  assert.equal(read.entry.unread.length, 0);

  const removed = deleteWatchlist({ id: entry.id }, deps);
  assert.equal(removed.deleted, true);
  assert.equal(listWatchlist(deps).entries.length, 0);
});

test('doc-trash soft-deletes with snapshot, restores records, and purges trash', async t => {
  const { root, store, library } = makeTempEnv(t, 'pr-doc-trash-');
  const doc = await library.createAbstract({
    title: 'Trashable Study',
    abstract: 'Abstract content for trash test.',
    year: '2025'
  });
  store.save('note', {
    docId: doc.id,
    title: doc.title,
    page: 1,
    anchor: 'p-1',
    sourceUrl: 'http://127.0.0.1/api/paper-reader/app/index.html',
    quote: 'Abstract content',
    text: 'Keep this note'
  });
  store.updateDocTriage({ docId: doc.id, addTags: ['trash-tag'] });
  const handlers = createTrashHandlers({ root, store });

  const preview = await handlers['library.deletePreview']({ docId: doc.id });
  assert.equal(preview.notes, 1);
  assert.deepEqual(preview.tags, ['trash-tag']);

  const del = await handlers['library.delete']({ docId: doc.id });
  assert.equal(del.deleted, true);
  assert.equal(del.recoverable, true);
  assert.equal(library.hasSync(doc.id), false);
  assert.equal(handlers['library.listTrash']().items.length, 1);
  assert.equal(store.state().notes.length, 0);

  const restored = await handlers['library.restore']({ docId: doc.id });
  assert.equal(restored.ok, true);
  assert.equal(library.hasSync(doc.id), true);
  assert.equal(store.state().notes.length, 1);
  assert.deepEqual(store.listDocMeta(doc.id).get(doc.id)?.tags, ['trash-tag']);
  assert.equal(handlers['library.listTrash']().items.length, 0);

  await handlers['library.delete']({ docId: doc.id });
  const purged = await handlers['library.purgeTrash']({ docId: doc.id });
  assert.equal(purged.purged, 1);
  assert.equal(existsSync(path.join(root, 'trash', doc.id)), false);
  assert.equal(handlers['library.listTrash']().items.length, 0);
});

test('ooxml-parser rejects invalid archives and parses minimal docx & pptx edge cases', () => {
  assert.throws(() => parseDocxBuffer(Buffer.from('not-a-zip')), { status: 400 });
  assert.throws(() => parsePptxBuffer(Buffer.from('not-a-zip')), { status: 400 });
  assert.throws(() => parseDocxBuffer(buildZip([{ name: 'empty.txt', data: 'hi' }])), {
    status: 415
  });
  assert.throws(() => parsePptxBuffer(buildZip([{ name: 'empty.txt', data: 'hi' }])), {
    status: 415
  });

  const docx = buildZip([
    {
      name: 'word/document.xml',
      data: '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Alpha &amp; Beta &#x2014; Overview</w:t></w:r></w:p><w:p><w:del><w:r><w:t>DELETED</w:t></w:r></w:del><w:r><w:t>Kept text</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Col1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Val1</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'
    }
  ]);
  const parsedDocx = parseDocxBuffer(docx, 'sample.docx');
  assert.equal(parsedDocx.article.title, 'Alpha & Beta — Overview');
  assert.equal(parsedDocx.article.paragraphs[1], 'Kept text');
  assert.ok(!parsedDocx.article.paragraphs.join(' ').includes('DELETED'));
  assert.equal(parsedDocx.article.articleLayout?.['p-3']?.kind, 'table');

  const pptx = buildZip([
    {
      name: 'ppt/slides/slide1.xml',
      data: '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Intro Deck</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>42</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:t>Bullet item</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
    }
  ]);
  const parsedPptx = parsePptxBuffer(pptx, 'deck.pptx');
  assert.equal(parsedPptx.title, 'Intro Deck');
  assert.equal(parsedPptx.sharded.sections.length, 1);
  assert.ok(!parsedPptx.sharded.sections[0].paragraphs.includes('42'));
  assert.equal(parsedPptx.sharded.sections[0].articleLayout?.['p-2']?.kind, 'list');
});

test('onCleanup executes registered teardown hooks in strict LIFO order and drains all hooks on error', async t => {
  const events: string[] = [];
  await t.test('inner scope registers rmSync, store.close, db.close', inner => {
    onCleanup(inner, () => {
      events.push('rmSync');
    });
    onCleanup(inner, async () => {
      await Promise.resolve();
      events.push('store.close');
    });
    onCleanup(inner, () => {
      events.push('db.close');
    });
  });
  assert.deepEqual(events, ['db.close', 'store.close', 'rmSync']);

  let afterFn: (() => Promise<void>) | undefined;
  const fakeCtx = {
    after(fn: () => Promise<void>) {
      afterFn = fn;
    }
  };
  const ran: string[] = [];
  onCleanup(fakeCtx, () => {
    ran.push('rmSync');
  });
  onCleanup(fakeCtx, () => {
    ran.push('store.close');
    throw new Error('first-boom');
  });
  onCleanup(fakeCtx, () => {
    ran.push('db.close');
  });
  await assert.rejects(() => Promise.resolve(afterFn?.()), /first-boom/);
  assert.deepEqual(ran, ['db.close', 'store.close', 'rmSync']);
});
