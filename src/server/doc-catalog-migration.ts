import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { recordDiagnostic } from './diagnostics.js';
import { bindDocMetaTuple, ensureDocCatalogSchema } from './doc-catalog.js';
import { docBlobRels, sample } from './library-base.js';
import { segmentFtsText } from './research-store.js';
import { isObject } from './rpc-schema.js';

type Row = Record<string, SQLOutputValue>;
type JsonRow = Record<string, string | number | null>;
type MetaTuple = SQLInputValue[];
interface TrashSnap {
  tables?: Record<string, JsonRow[]>;
  captures?: {
    docId: string;
    page: number;
    anchor: string;
    imageBase64: string;
    regionText: string;
    label: string;
  }[];
  inboundResources?: JsonRow[];
  unlinkedResourceIds?: string[];
}
export interface LegacyMigrationCleanup {
  cleanupPaths: string[];
  movedBlobs: [string, string][];
}

const DOC_JSON_RE = /^(pdf|web|book|abs)-[a-f0-9]{64}\.json$/;
const VALID_KINDS = new Set(['pdf', 'web', 'abstract']);
const VALID_STATUSES = new Set(['unread', 'reading', 'done']);
const RESTORABLE = new Set(
  'entries annotations chat_exchanges book_positions pdf_outlines doc_pages paper_cards extraction_cells watchlist notebook_documents notebook_vaults notebooks citations citation_stances doc_resources'.split(
    ' '
  )
);
const DEFAULT_META: MetaTuple = ['unread', 0, '[]', null, null, null, null];

const hasTable = (db: DatabaseSync, name: string): boolean =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
const numNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

function parseLegacyMeta(row: Record<string, unknown>): MetaTuple {
  const status =
    typeof row.status === 'string' && VALID_STATUSES.has(row.status) ? row.status : 'unread';
  let tagsJson = '[]';
  if (typeof row.tags === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.tags);
      if (Array.isArray(parsed)) {
        tagsJson = JSON.stringify(parsed.filter((v): v is string => typeof v === 'string'));
      }
    } catch {}
  }
  return [
    status,
    row.starred === 1 ? 1 : 0,
    tagsJson,
    numNull(row.lastOpenedAt),
    numNull(row.lastPage),
    numNull(row.pageCount),
    numNull(row.scrollFraction)
  ];
}

function readLegacyMetaTable(db: DatabaseSync): Map<string, MetaTuple> {
  const out = new Map<string, MetaTuple>();
  if (hasTable(db, 'doc_meta')) {
    for (const row of db.prepare('SELECT * FROM doc_meta').all()) {
      if (typeof row.docId === 'string' && row.docId) {
        out.set(row.docId, parseLegacyMeta(row));
      }
    }
  }
  return out;
}

function moveSync(src: string, dst: string): void {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.renameSync(src, dst);
  } catch (error) {
    if (!isObject(error) || error.code !== 'EXDEV') {
      throw error;
    }
    fs.cpSync(src, dst, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

export function rollbackLegacyBlobMoves(moved: [string, string][]): void {
  for (const [src, dst] of [...moved].reverse()) {
    if (fs.existsSync(dst) && !fs.existsSync(src)) {
      try {
        moveSync(dst, src);
      } catch (error) {
        recordDiagnostic('doc-migration', error, 'rollback-blob');
      }
    }
  }
}

export function cleanupLegacyMigrationFiles(paths: readonly string[]): void {
  for (const target of paths) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (error) {
      recordDiagnostic('doc-migration', error, 'cleanup');
    }
  }
}

function safeJsonParse(raw: string, ctx: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    recordDiagnostic('doc-migration', error, ctx);
    return undefined;
  }
}

function readLegacyJsonDoc(
  docsDir: string,
  id: string,
  cleanup?: string[]
): Record<string, unknown> | undefined {
  const jsonPath = path.join(docsDir, id + '.json');
  const parsed = fs.existsSync(jsonPath)
    ? safeJsonParse(fs.readFileSync(jsonPath, 'utf8'), 'parse-json')
    : undefined;
  if (!isObject(parsed) || parsed.id !== id || typeof parsed.title !== 'string') {
    return undefined;
  }
  const doc: Record<string, unknown> = { ...parsed };
  const urlPath = path.join(docsDir, id + '.source-url');
  if (fs.existsSync(urlPath)) {
    if (doc.kind === 'pdf' && !doc.url) {
      doc.url = fs.readFileSync(urlPath, 'utf8');
    }
    cleanup?.push(urlPath);
  }
  const layoutPath = path.join(docsDir, id + '.layout.json');
  if (fs.existsSync(layoutPath)) {
    const layout =
      doc.kind === 'web' && !doc.articleLayout
        ? safeJsonParse(fs.readFileSync(layoutPath, 'utf8'), 'parse-layout')
        : undefined;
    if (isObject(layout)) {
      doc.articleLayout = layout;
    }
    cleanup?.push(layoutPath);
  }
  cleanup?.push(jsonPath);
  return doc;
}

function insertCatalogRow(
  db: DatabaseSync,
  doc: Record<string, unknown>,
  meta: MetaTuple | undefined,
  deletedAt: string | null,
  deletedCountsJson: string | null
): void {
  const id = String(doc.id);
  const kind = VALID_KINDS.has(String(doc.kind)) ? String(doc.kind) : 'pdf';
  const defaultPage =
    typeof doc.defaultPage === 'number' &&
    Number.isSafeInteger(doc.defaultPage) &&
    doc.defaultPage >= 1
      ? doc.defaultPage
      : 1;
  const createdAt =
    typeof doc.createdAt === 'string' && doc.createdAt
      ? doc.createdAt
      : (deletedAt ?? new Date().toISOString());
  const rowParams: SQLInputValue[] = [
    id,
    kind,
    typeof doc.title === 'string' ? doc.title : id,
    typeof doc.url === 'string' && doc.url ? doc.url : null,
    ...bindDocMetaTuple(doc),
    isObject(doc.book) ? JSON.stringify(doc.book) : null,
    defaultPage,
    createdAt,
    ...(meta ?? DEFAULT_META),
    doc.isSample === true ? 1 : 0,
    deletedAt,
    deletedCountsJson
  ];
  db.prepare(
    'INSERT OR IGNORE INTO documents(id,kind,title,url,paper_title,authors,author_list_json,venue,year,doi,publisher,abstract,book_json,default_page,created_at,status,starred,tags_json,last_opened_at,last_page,page_count,scroll_fraction,is_sample,deleted_at,deleted_counts_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
  ).run(...rowParams);
  if (kind === 'web' && !id.startsWith('book-') && Array.isArray(doc.paragraphs)) {
    const paras = doc.paragraphs.filter((p): p is string => typeof p === 'string');
    const layout = isObject(doc.articleLayout) ? JSON.stringify(doc.articleLayout) : null;
    db.prepare(
      'INSERT OR IGNORE INTO doc_web_content(doc_id,paragraphs_json,layout_json) VALUES(?,?,?)'
    ).run(id, JSON.stringify(paras), layout);
  }
}

function insertSnapRows(db: DatabaseSync, table: string, rows: readonly JsonRow[]): void {
  if (!rows.length || !RESTORABLE.has(table) || !hasTable(db, table)) {
    return;
  }
  const colsInfo = db.prepare(`PRAGMA table_info(${table})`).all();
  const allowed = new Set(colsInfo.map(r => String(r.name ?? '')));
  for (const row of rows) {
    const cols = Object.keys(row).filter(c => allowed.has(c));
    if (cols.length) {
      const q = cols.map(() => '?').join(',');
      db.prepare(`INSERT OR IGNORE INTO ${table}(${cols.join(',')}) VALUES(${q})`).run(
        ...cols.map(c => row[c] as SQLInputValue)
      );
    }
  }
}

function replaySnapExtras(db: DatabaseSync, id: string, snap: TrashSnap): void {
  if (snap.captures?.length) {
    const ins = db.prepare(
      'INSERT OR IGNORE INTO article_captures(docId,page,anchor,image,regionText,label) VALUES(?,?,?,?,?,?)'
    );
    for (const c of snap.captures) {
      const img = Buffer.from(c.imageBase64, 'base64');
      ins.run(c.docId, c.page, c.anchor, img, c.regionText, c.label);
    }
  }
  const pages = snap.tables?.doc_pages;
  if (pages?.length && hasTable(db, 'doc_pages_fts')) {
    db.prepare('DELETE FROM doc_pages_fts WHERE docId=?').run(id);
    const insFts = db.prepare('INSERT INTO doc_pages_fts(docId,page,text) VALUES(?,?,?)');
    for (const page of pages) {
      const seg = segmentFtsText(String(page.text ?? ''));
      if (seg) {
        insFts.run(id, Number(page.page), seg);
      }
    }
  }
  insertSnapRows(db, 'doc_resources', snap.inboundResources ?? []);
  const relink = db.prepare(
    'UPDATE doc_resources SET target_doc_id=? WHERE id=? AND target_doc_id IS NULL'
  );
  for (const resId of snap.unlinkedResourceIds ?? []) {
    relink.run(id, resId);
  }
}

function moveTrashBlobs(
  root: string | undefined,
  trashDir: string | undefined,
  id: string,
  movedBlobs: [string, string][]
): void {
  if (!root || !trashDir || !fs.existsSync(trashDir)) {
    return;
  }
  for (const rel of docBlobRels(id)) {
    const src = path.join(trashDir, rel);
    const dst = path.join(root, rel);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      moveSync(src, dst);
      movedBlobs.push([src, dst]);
    }
  }
}

function replayLegacyTrashRow(
  db: DatabaseSync,
  root: string | undefined,
  row: Row,
  legacyMeta: Map<string, MetaTuple>,
  movedBlobs: [string, string][]
): void {
  const id = String(row.doc_id ?? '');
  if (!id || db.prepare('SELECT 1 FROM documents WHERE id=?').get(id)) {
    return;
  }
  const deletedAt = String(row.deleted_at ?? new Date().toISOString());
  const countsJson = String(row.deleted_counts_json ?? row.counts_json ?? '{}');
  const rawSnap =
    typeof row.snapshot_json === 'string'
      ? safeJsonParse(row.snapshot_json, 'trash-snapshot')
      : undefined;
  const snap: TrashSnap = isObject(rawSnap) ? (rawSnap as TrashSnap) : {};
  const trashDir = root ? path.join(root, 'trash', id) : undefined;
  const doc: Record<string, unknown> = (trashDir
    ? readLegacyJsonDoc(path.join(trashDir, 'documents'), id)
    : undefined) ?? {
    id,
    title: String(row.title ?? id),
    kind: String(row.kind ?? 'pdf'),
    createdAt: deletedAt
  };
  if (doc.isSample === true) {
    return;
  }
  moveTrashBlobs(root, trashDir, id, movedBlobs);
  const snapMeta = snap.tables?.doc_meta?.[0];
  const meta = snapMeta ? parseLegacyMeta(snapMeta) : legacyMeta.get(id);
  insertCatalogRow(db, doc, meta, deletedAt, countsJson);
  for (const [table, rows] of Object.entries(snap.tables ?? {})) {
    if (table !== 'doc_meta' && Array.isArray(rows)) {
      insertSnapRows(db, table, rows);
    }
  }
  replaySnapExtras(db, id, snap);
}

export function migrateLegacyCatalog(
  db: DatabaseSync,
  root?: string,
  cleanup: LegacyMigrationCleanup = { cleanupPaths: [], movedBlobs: [] }
): LegacyMigrationCleanup {
  try {
    ensureDocCatalogSchema(db);
    const legacyMeta = readLegacyMetaTable(db);
    const sampleMeta = legacyMeta.get(sample.id);
    if (sampleMeta) {
      db.prepare(
        'UPDATE documents SET status=?,starred=?,tags_json=?,last_opened_at=?,last_page=?,page_count=?,scroll_fraction=? WHERE id=?'
      ).run(...sampleMeta, sample.id);
    }
    const docsDir = root ? path.join(root, 'documents') : undefined;
    if (docsDir && fs.existsSync(docsDir)) {
      for (const file of fs.readdirSync(docsDir).filter(f => DOC_JSON_RE.test(f))) {
        const id = file.slice(0, -5);
        const doc = readLegacyJsonDoc(docsDir, id, cleanup.cleanupPaths);
        if (doc) {
          insertCatalogRow(db, doc, legacyMeta.get(id), null, null);
        }
      }
    }
    if (hasTable(db, 'doc_trash')) {
      for (const row of db.prepare('SELECT * FROM doc_trash').all()) {
        replayLegacyTrashRow(db, root, row, legacyMeta, cleanup.movedBlobs);
      }
    }
    if (root && fs.existsSync(path.join(root, 'trash'))) {
      cleanup.cleanupPaths.push(path.join(root, 'trash'));
    }
    db.exec('DROP TABLE IF EXISTS doc_meta; DROP TABLE IF EXISTS doc_trash;');
    return cleanup;
  } catch (error) {
    rollbackLegacyBlobMoves(cleanup.movedBlobs);
    cleanup.movedBlobs.length = 0;
    throw error;
  }
}
