import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { annotationSchema } from './annotations.js';
import type { SqliteDiagnosticsInfo } from './diagnostics.js';
import { docMetaSchema } from './doc-meta.js';
import { ensureResearchSchema, hasResearchSchema } from './research-store.js';
import { isObject, ServiceError } from './service-types.js';

export const CURRENT_MIGRATION_VERSION = 3;
// COMPAT: Keep PRAGMA user_version at 2 so already-open v0.1 readers stay compatible while ordered migrations track in schema_migrations.
export const SCHEMA_USER_VERSION = 2;

export const DOC_SIMPLE_TABLES: readonly [string, string][] = [
  ['entries', 'docId'],
  ['annotations', 'docId'],
  ['chat_exchanges', 'docId'],
  ['book_positions', 'docId'],
  ['pdf_outlines', 'docId'],
  ['doc_meta', 'docId'],
  ['doc_pages', 'docId'],
  ['paper_cards', 'doc_id'],
  ['extraction_cells', 'doc_id'],
  ['watchlist', 'doc_id']
];

export const DOC_PREFIX_TABLES = ['notebook_documents', 'notebook_vaults', 'notebooks'] as const;

export const DOC_SPECIAL_TABLES = [
  'article_captures',
  'citations',
  'citation_stances',
  'doc_resources',
  'doc_pages_fts',
  'doc_trash'
] as const;

export const DOC_SCOPED_TABLE_NAMES: ReadonlySet<string> = new Set<string>([
  ...DOC_SIMPLE_TABLES.map(([table]) => table),
  ...DOC_PREFIX_TABLES,
  ...DOC_SPECIAL_TABLES
]);

export const DOC_RESTORABLE_TABLES: ReadonlySet<string> = new Set<string>([
  ...DOC_SIMPLE_TABLES.map(([table]) => table),
  ...DOC_PREFIX_TABLES,
  'citations',
  'citation_stances',
  'doc_resources'
]);

const CORE_TABLES = [
  'prefs',
  'entries',
  'citations',
  'notebooks',
  'notebook_documents',
  'notebook_vaults',
  'chat_exchanges',
  'zotero_authorizations',
  'zotero_sources',
  'annotations',
  'doc_meta',
  'book_positions',
  'pdf_outlines',
  'article_captures'
] as const;

const V1_SCHEMA_SQL = [
  'CREATE TABLE IF NOT EXISTS prefs(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL) STRICT',
  `CREATE TABLE IF NOT EXISTS entries(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, identity TEXT NOT NULL, docId TEXT NOT NULL,
    title TEXT NOT NULL, page INTEGER NOT NULL, anchor TEXT NOT NULL, sourceUrl TEXT NOT NULL,
    text TEXT NOT NULL, label TEXT NOT NULL, quote TEXT NOT NULL, meaning TEXT NOT NULL,
    context TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
    UNIQUE(kind, identity)
  ) STRICT`,
  'CREATE INDEX IF NOT EXISTS entries_doc ON entries(docId,kind)',
  'CREATE TABLE IF NOT EXISTS citations(library TEXT NOT NULL, identity TEXT NOT NULL, itemKey TEXT NOT NULL, PRIMARY KEY(library,identity)) STRICT',
  'CREATE TABLE IF NOT EXISTS notebooks(vault TEXT NOT NULL, docId TEXT NOT NULL, filename TEXT NOT NULL, PRIMARY KEY(vault,docId)) STRICT'
];

const V2_SCHEMA_SQL = [
  'CREATE TABLE IF NOT EXISTS notebook_documents(docId TEXT PRIMARY KEY, title TEXT NOT NULL, sourceUrl TEXT NOT NULL, markdown TEXT NOT NULL) STRICT',
  'CREATE TABLE IF NOT EXISTS notebook_vaults(vault TEXT NOT NULL, docId TEXT NOT NULL, filename TEXT NOT NULL, baseline TEXT NOT NULL, PRIMARY KEY(vault,docId)) STRICT',
  'CREATE TABLE IF NOT EXISTS chat_exchanges(requestId TEXT PRIMARY KEY, docId TEXT NOT NULL, thread TEXT NOT NULL, exchange TEXT NOT NULL) STRICT',
  'CREATE INDEX IF NOT EXISTS chat_document ON chat_exchanges(docId,thread)',
  'CREATE TABLE IF NOT EXISTS zotero_authorizations(serverId TEXT PRIMARY KEY, apiKey TEXT NOT NULL) STRICT',
  'CREATE TABLE IF NOT EXISTS zotero_sources(library TEXT NOT NULL,itemKey TEXT NOT NULL,original TEXT NOT NULL,webUrl TEXT NOT NULL,PRIMARY KEY(library,itemKey)) STRICT',
  annotationSchema,
  docMetaSchema,
  'CREATE TABLE IF NOT EXISTS book_positions(docId TEXT PRIMARY KEY, updated INTEGER NOT NULL, place TEXT NOT NULL) STRICT',
  'CREATE TABLE IF NOT EXISTS pdf_outlines(docId TEXT PRIMARY KEY, contents TEXT NOT NULL) STRICT',
  `CREATE TABLE IF NOT EXISTS article_captures(
    docId TEXT NOT NULL, page INTEGER NOT NULL, anchor TEXT NOT NULL,
    image BLOB NOT NULL, regionText TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY(docId,page,anchor)
  ) STRICT`
];

interface Migration {
  version: number;
  apply(db: DatabaseSync): void;
}

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    apply(db) {
      for (const sql of V1_SCHEMA_SQL) {
        db.exec(sql);
      }
    }
  },
  {
    version: 2,
    apply(db) {
      for (const sql of V2_SCHEMA_SQL) {
        db.exec(sql);
      }
    }
  },
  {
    version: 3,
    apply(db) {
      ensureResearchSchema(db);
    }
  }
];

function hasCoreSchema(db: DatabaseSync): boolean {
  const placeholders = CORE_TABLES.map(() => '?').join(',');
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN (${placeholders})`
    )
    .get(...CORE_TABLES);
  return Number(row?.n ?? 0) === CORE_TABLES.length;
}

function hasCurrentMigration(db: DatabaseSync): boolean {
  const table = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'")
    .get();
  if (!table) {
    return false;
  }
  return Boolean(
    db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(CURRENT_MIGRATION_VERSION)
  );
}

export function ensureSqliteFile(root: string): { file: string; statKey: string } {
  const file = path.join(root, 'reader.sqlite');
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if (!isObject(error) || error.code !== 'ENOENT') {
      throw error;
    }
    mkdirSync(root, { recursive: true, mode: 0o700 });
    try {
      closeSync(openSync(file, 'wx', 0o600));
    } catch (createError) {
      if (!isObject(createError) || createError.code !== 'EEXIST') {
        throw createError;
      }
    }
    stat = lstatSync(file);
  }
  if (!stat.isFile()) {
    throw new ServiceError(500, 'The reader database must be a regular file.');
  }
  return { file, statKey: `${stat.dev}:${stat.ino}` };
}

export function readSqliteDiagnostics(db: DatabaseSync): SqliteDiagnosticsInfo {
  const hasMigrations = Boolean(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'").get()
  );
  return {
    schemaUserVersion: Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0),
    journalMode: String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? 'unknown'),
    migrationVersions: hasMigrations
      ? db
          .prepare('SELECT version FROM schema_migrations ORDER BY version')
          .all()
          .map(row => Number(row.version))
      : []
  };
}

export function configureDatabase(db: DatabaseSync): void {
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
}

export function migrateDatabase(db: DatabaseSync): void {
  const rawVersion = db.prepare('PRAGMA user_version').get()?.user_version;
  const version = typeof rawVersion === 'number' ? rawVersion : Number(rawVersion ?? 0);
  if (!Number.isInteger(version) || version < 0 || version > SCHEMA_USER_VERSION) {
    throw new ServiceError(500, 'This reader database version is unsupported.');
  }
  if (
    version === SCHEMA_USER_VERSION &&
    hasCurrentMigration(db) &&
    hasCoreSchema(db) &&
    hasResearchSchema(db)
  ) {
    return;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL) STRICT'
    );
    const applied = new Set(
      db
        .prepare('SELECT version FROM schema_migrations')
        .all()
        .map(row => Number(row.version))
    );
    const needsCoreRepair = !hasCoreSchema(db);
    const needsResearchRepair = !hasResearchSchema(db);
    const record = db.prepare(
      'INSERT OR REPLACE INTO schema_migrations(version, applied_at) VALUES(?, ?)'
    );
    for (const migration of MIGRATIONS) {
      // COMPAT: Re-run idempotent migrations if a legacy or externally edited v2 DB is missing extension tables/columns.
      const repair =
        (migration.version <= 2 && needsCoreRepair) ||
        (migration.version === 3 && needsResearchRepair);
      if (applied.has(migration.version) && !repair) {
        continue;
      }
      migration.apply(db);
      record.run(migration.version, Date.now());
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_USER_VERSION}`);
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch {}
    }
    throw error;
  }
}
