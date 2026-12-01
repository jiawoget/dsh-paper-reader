import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { diagnosticSummary } from '../src/server/diagnostics.js';
import { ReaderStore } from '../src/server/reader-store.js';
import { ServiceError } from '../src/server/service-types.js';
import {
  CURRENT_MIGRATION_VERSION,
  DOC_PREFIX_TABLES,
  DOC_SCOPED_TABLE_NAMES,
  DOC_SIMPLE_TABLES,
  DOC_SPECIAL_TABLES,
  SCHEMA_USER_VERSION
} from '../src/server/sqlite-migrations.js';

const LEGACY_BASE_DDL =
  'CREATE TABLE prefs(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL) STRICT; CREATE TABLE entries(id TEXT PRIMARY KEY, kind TEXT NOT NULL, identity TEXT NOT NULL, docId TEXT NOT NULL, title TEXT NOT NULL, page INTEGER NOT NULL, anchor TEXT NOT NULL, sourceUrl TEXT NOT NULL, text TEXT NOT NULL, label TEXT NOT NULL, quote TEXT NOT NULL, meaning TEXT NOT NULL, context TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, UNIQUE(kind, identity)) STRICT';
const LEGACY_V2_EXTRA_DDL =
  'CREATE TABLE citations(library TEXT NOT NULL, identity TEXT NOT NULL, itemKey TEXT NOT NULL, PRIMARY KEY(library,identity)) STRICT; CREATE TABLE notebooks(vault TEXT NOT NULL, docId TEXT NOT NULL, filename TEXT NOT NULL, PRIMARY KEY(vault,docId)) STRICT; CREATE TABLE notebook_documents(docId TEXT PRIMARY KEY, title TEXT NOT NULL, sourceUrl TEXT NOT NULL, markdown TEXT NOT NULL) STRICT; CREATE TABLE notebook_vaults(vault TEXT NOT NULL, docId TEXT NOT NULL, filename TEXT NOT NULL, baseline TEXT NOT NULL, PRIMARY KEY(vault,docId)) STRICT; CREATE TABLE chat_exchanges(requestId TEXT PRIMARY KEY, docId TEXT NOT NULL, thread TEXT NOT NULL, exchange TEXT NOT NULL) STRICT; PRAGMA user_version=2';

function makeStore(t: TestContext, prefix: string): { root: string; store: ReaderStore } {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  const store = new ReaderStore(root);
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, store };
}

const dbHandle = (store: ReaderStore) => store.withDb(false, db => db);
const migrationVersions = (store: ReaderStore) =>
  store.withDb(false, db =>
    db
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all()
      .map(row => Number(row.version))
  );

function seedLegacyDb(root: string, sql: string, id?: string, text?: string): void {
  const db = new DatabaseSync(path.join(root, 'reader.sqlite'));
  try {
    db.exec(sql);
    if (id && text) {
      const now = '2025-01-01T00:00:00.000Z';
      const row = [
        id,
        'note',
        id,
        'doc-' + id,
        'T',
        1,
        'p1',
        '',
        text,
        'p.1',
        '',
        '',
        '',
        now,
        now
      ];
      db.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...row);
    }
  } finally {
    db.close();
  }
}

const expectServiceError = (status: number, message: string) => (error: unknown) =>
  error instanceof ServiceError && error.status === status && error.message === message;

test('dynamic schema completeness guard covers every doc-scoped table and has no stale entries', t => {
  const { store } = makeStore(t, 'reader-schema-guard-');
  store.state();
  const union = new Set<string>([
    ...DOC_SIMPLE_TABLES.map(([n]) => n),
    ...DOC_PREFIX_TABLES,
    ...DOC_SPECIAL_TABLES
  ]);
  assert.deepEqual([...DOC_SCOPED_TABLE_NAMES].sort(), [...union].sort());
  const tables = store.withDb(false, db => {
    const names = db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'doc_pages_fts_%'"
      )
      .all()
      .map(row => String(row.name));
    for (const name of names) {
      const cols = db
        .prepare(`PRAGMA table_info(${name})`)
        .all()
        .map(row => String(row.name));
      if (cols.some(col => /^(?:doc_?id|citing_doc_id|target_doc_id)$/i.test(col))) {
        assert.ok(
          DOC_SCOPED_TABLE_NAMES.has(name),
          `Doc-scoped table "${name}" missing from DOC_SCOPED_TABLE_NAMES`
        );
      }
    }
    return new Set(names);
  });
  for (const name of DOC_SCOPED_TABLE_NAMES) {
    assert.ok(tables.has(name), `DOC_SCOPED_TABLE_NAMES contains stale table "${name}"`);
  }
});

test('WAL mode, pragmas, persistent handle reuse, concurrent read-only reader, and close/reopen', t => {
  const { root, store } = makeStore(t, 'reader-wal-reuse-');
  const firstDb = store.withDb(false, db => {
    assert.equal(
      String(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toLowerCase(),
      'wal'
    );
    assert.equal(Number(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys), 1);
    assert.equal(
      Number(db.prepare('PRAGMA user_version').get()?.user_version),
      SCHEMA_USER_VERSION
    );
    return db;
  });
  assert.deepEqual(migrationVersions(store), [1, 2, 3, 4]);
  assert.equal(migrationVersions(store).at(-1), CURRENT_MIGRATION_VERSION);
  assert.equal(dbHandle(store), firstDb);
  for (let i = 0; i < 50; i++) {
    store.save('history', {
      docId: 'doc-burst',
      page: 1,
      text: `term-${i}`,
      meaning: `meaning-${i}`
    });
    assert.equal(store.state().history.length, i + 1);
  }
  const ro = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  try {
    assert.equal(
      Number(ro.prepare("SELECT COUNT(*) AS n FROM entries WHERE kind='history'").get()?.n),
      50
    );
  } finally {
    ro.close();
  }
  store.close();
  assert.notEqual(dbHandle(store), firstDb);
  assert.equal(store.state().history.length, 50);
});

test('legacy v0 and minimal 7-table v2 DBs upgrade losslessly and file replacement reopens cleanly', t => {
  const { root: v0Root, store: v0Store } = makeStore(t, 'reader-legacy-v0-');
  seedLegacyDb(v0Root, LEGACY_BASE_DDL, 'v0', 'v0 note');
  assert.equal(v0Store.state().notes[0]?.text, 'v0 note');
  assert.equal(
    Number(v0Store.withDb(false, db => db.prepare('PRAGMA user_version').get()?.user_version)),
    2
  );
  assert.deepEqual(migrationVersions(v0Store), [1, 2, 3, 4]);

  const { root: v2Root, store: v2Store } = makeStore(t, 'reader-legacy-v2-');
  seedLegacyDb(v2Root, `${LEGACY_BASE_DDL}; ${LEGACY_V2_EXTRA_DDL}`, 'v2', 'v2 note');
  assert.equal(v2Store.state().notes[0]?.text, 'v2 note');
  assert.deepEqual(migrationVersions(v2Store), [1, 2, 3, 4]);

  const beforeHandle = dbHandle(v2Store);
  const { root: nextRoot, store: nextStore } = makeStore(t, 'reader-replace-src-');
  nextStore.save('note', { docId: 'doc-new', page: 1, text: 'replaced note' });
  nextStore.close();
  rmSync(path.join(v2Root, 'reader.sqlite-wal'), { force: true });
  rmSync(path.join(v2Root, 'reader.sqlite-shm'), { force: true });
  renameSync(path.join(nextRoot, 'reader.sqlite'), path.join(v2Root, 'reader.sqlite'));
  assert.equal(v2Store.state().notes[0]?.text, 'replaced note');
  assert.notEqual(dbHandle(v2Store), beforeHandle);
});

test('unsupported future user_version rejects cleanly and unexpected SQLite errors log sanitized diagnostics', t => {
  const { root: futureRoot, store: futureStore } = makeStore(t, 'reader-future-ver-');
  seedLegacyDb(futureRoot, 'PRAGMA user_version = 99');
  assert.throws(
    () => futureStore.state(),
    expectServiceError(500, 'This reader database version is unsupported.')
  );

  const { store: diagStore } = makeStore(t, 'reader-diag-');
  diagStore.state();
  const logged: unknown[][] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => logged.push(args);
  try {
    assert.throws(
      () =>
        diagStore.withDb(false, db => db.prepare('SELECT * FROM missing_diag_probe_table').all()),
      expectServiceError(
        500,
        'Local data could not be accessed. Check directory permissions and available disk space.'
      )
    );
  } finally {
    console.error = origError;
  }
  assert.equal(logged.length, 1);
  assert.equal(logged[0][0], '[paper-reader:sqlite]');
  assert.match(String(logged[0][1]), /no such table: missing_diag_probe_table/);
  assert.deepEqual(diagStore.state().notes, []);

  const redactedFs = diagnosticSummary({
    code: 'EACCES',
    message:
      "permission denied, open '/home/alice/.dsh/reader.sqlite' and C:\\Users\\alice\\reader.sqlite"
  });
  assert.doesNotMatch(redactedFs, /alice|reader\.sqlite/);
  assert.match(redactedFs, /<path>/);
  const redactedJson = diagnosticSummary(
    new SyntaxError('Unexpected token s, "sk-proj-secret12345"... is not valid JSON')
  );
  assert.doesNotMatch(redactedJson, /sk-proj-secret12345/);
  assert.match(redactedJson, /<json> is not valid JSON/);
  assert.doesNotMatch(
    diagnosticSummary(new Error('auth failed Bearer tok_secret_999')),
    /tok_secret_999/
  );
});
