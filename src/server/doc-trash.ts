import { existsSync } from 'node:fs';
import { cp, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { isInternalTag } from '../shared/tags.js';
import type {
  DocDeleteCounts,
  DocDeletePreview,
  DocDeleteResult,
  DocumentInfo,
  TrashedDocument
} from '../shared/types.js';
import { recordDiagnostic } from './diagnostics.js';
import { listDocMeta } from './doc-meta.js';
import type { Library } from './library.js';
import { deleteResearchDocument, segmentFtsText } from './research-store.js';
import { isObject, ServiceError, zMutableDocId, type Input } from './rpc-schema.js';
import type { DbStorePort } from './service-types.js';
import {
  DOC_PREFIX_TABLES,
  DOC_RESTORABLE_TABLES,
  DOC_SIMPLE_TABLES
} from './sqlite-migrations.js';

type Row = Record<string, SQLOutputValue>;
type JsonRow = Record<string, string | number | null>;
interface CaptureSnapshot {
  docId: string;
  page: number;
  anchor: string;
  imageBase64: string;
  regionText: string;
  label: string;
}
interface DocTrashSnapshot {
  tables: Record<string, JsonRow[]>;
  captures: CaptureSnapshot[];
  inboundResources: JsonRow[];
  unlinkedResourceIds: string[];
}
interface TrashDeps {
  root: string;
  library: Library;
  store: DbStorePort;
}

const docLocks = new Map<string, Promise<unknown>>();
const rootLocks = new Map<string, Promise<unknown>>();

async function withTrashLock<T>(
  root: string,
  docId: string | null,
  run: () => Promise<T>
): Promise<T> {
  const base = path.resolve(root);
  const map = docId === null ? rootLocks : docLocks;
  const key = docId === null ? base : base + '\0' + docId;
  const prevRoot = rootLocks.get(base);
  const prevDoc = docId === null ? undefined : docLocks.get(key);
  const prevActive =
    docId === null
      ? [...docLocks.entries()]
          .filter(([k]) => k.startsWith(base + '\0'))
          .map(([, p]) => p.catch(() => undefined))
      : [];
  const job = (async () => {
    await prevRoot?.catch(() => undefined);
    if (prevActive.length) {
      await Promise.all(prevActive);
    } else {
      await prevDoc?.catch(() => undefined);
    }
    return run();
  })();
  map.set(key, job);
  try {
    return await job;
  } finally {
    if (map.get(key) === job) {
      map.delete(key);
    }
  }
}

function readDocId(input: Input, allowSample = false): string {
  const raw = input.docId ?? input.id;
  if (raw === 'pagedattention') {
    if (allowSample) {
      return raw;
    }
    throw new ServiceError(400, 'The bundled sample paper cannot be deleted.');
  }
  const parsed = zMutableDocId.safeParse(raw);
  if (!parsed.success) {
    throw new ServiceError(404, 'Invalid document ID.');
  }
  return parsed.data;
}

const docArtifactPaths = (id: string): string[] => [
  path.join('documents', id + '.json'),
  path.join('documents', id + '.pdf'),
  path.join('documents', id + '.source-url'),
  path.join('documents', id + '.layout.json'),
  path.join('documents', 'book-sections', id),
  path.join('translations', id),
  path.join('article-images', id)
];

async function movePath(src: string, dst: string): Promise<void> {
  await mkdir(path.dirname(dst), { recursive: true });
  try {
    await rename(src, dst);
  } catch (error) {
    if (isObject(error) && error.code === 'EXDEV') {
      await cp(src, dst, { recursive: true });
      await rm(src, { recursive: true, force: true });
      return;
    }
    throw error;
  }
}

const rollbackMoved = async (moved: [string, string][]) => {
  for (const [src, dst] of moved.reverse()) {
    await movePath(dst, src).catch(error => recordDiagnostic('doc-trash', error, 'rollback'));
  }
};

async function moveArtifacts(
  fromRoot: string,
  toRoot: string,
  rels: readonly string[]
): Promise<[string, string][]> {
  const moved: [string, string][] = [];
  try {
    for (const rel of rels) {
      const src = path.join(fromRoot, rel);
      const dst = path.join(toRoot, rel);
      if (!existsSync(src)) {
        continue;
      }
      await movePath(src, dst);
      moved.push([src, dst]);
    }
    return moved;
  } catch (error) {
    await rollbackMoved(moved);
    throw error;
  }
}

function toJsonRow(row: Row): JsonRow {
  const out: JsonRow = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string' || typeof v === 'number' || v === null) {
      out[k] = v;
    } else if (typeof v === 'bigint') {
      out[k] = Number(v);
    }
  }
  return out;
}

const countQuery = (db: DatabaseSync, sql: string, ...params: SQLInputValue[]): number =>
  Number((db.prepare(sql).get(...params) as { n?: number } | undefined)?.n ?? 0);

export function cascadeDeleteDocRows(db: DatabaseSync, docId: string): void {
  const prefix = docId + '\u001f';
  for (const [table, col] of DOC_SIMPLE_TABLES) {
    db.prepare(`DELETE FROM ${table} WHERE ${col}=?`).run(docId);
  }
  db.prepare('DELETE FROM article_captures WHERE docId=?').run(docId);
  for (const table of DOC_PREFIX_TABLES) {
    db.prepare(`DELETE FROM ${table} WHERE docId=? OR substr(docId,1,?)=?`).run(
      docId,
      prefix.length,
      prefix
    );
  }
  deleteResearchDocument(db, docId);
  db.prepare('DELETE FROM citations WHERE identity=?').run('document/' + docId);
}

function computeDeleteCounts(db: DatabaseSync, docId: string): DocDeleteCounts {
  const prefix = docId + '\u001f';
  const entryNotes = countQuery(
    db,
    "SELECT COUNT(*) AS n FROM entries WHERE docId=? AND kind='note'",
    docId
  );
  const notebookDocs = countQuery(
    db,
    "SELECT COUNT(*) AS n FROM notebook_documents WHERE (docId=? OR substr(docId,1,?)=?) AND trim(markdown)!=''",
    docId,
    prefix.length,
    prefix
  );
  return {
    highlights: countQuery(
      db,
      'SELECT COUNT(*) AS n FROM annotations WHERE docId=? AND content IS NOT NULL',
      docId
    ),
    notes: Math.max(entryNotes, notebookDocs),
    chats: countQuery(db, 'SELECT COUNT(*) AS n FROM chat_exchanges WHERE docId=?', docId),
    reviewCells: countQuery(db, 'SELECT COUNT(*) AS n FROM extraction_cells WHERE doc_id=?', docId),
    resources: countQuery(
      db,
      "SELECT COUNT(*) AS n FROM doc_resources WHERE doc_id=? AND status='linked'",
      docId
    ),
    tags: (listDocMeta(db, docId).get(docId)?.tags ?? []).filter(tag => !isInternalTag(tag))
  };
}

function captureDocSnapshot(db: DatabaseSync, docId: string): DocTrashSnapshot {
  const prefix = docId + '\u001f';
  const tables: Record<string, JsonRow[]> = {};
  for (const [table, col] of DOC_SIMPLE_TABLES) {
    tables[table] = db.prepare(`SELECT * FROM ${table} WHERE ${col}=?`).all(docId).map(toJsonRow);
  }
  for (const table of DOC_PREFIX_TABLES) {
    tables[table] = db
      .prepare(`SELECT * FROM ${table} WHERE docId=? OR substr(docId,1,?)=?`)
      .all(docId, prefix.length, prefix)
      .map(toJsonRow);
  }
  tables.citations = db
    .prepare('SELECT * FROM citations WHERE identity=?')
    .all('document/' + docId)
    .map(toJsonRow);
  tables.citation_stances = db
    .prepare('SELECT * FROM citation_stances WHERE doc_id=? OR citing_doc_id=?')
    .all(docId, docId)
    .map(toJsonRow);
  tables.doc_resources = db
    .prepare('SELECT * FROM doc_resources WHERE doc_id=?')
    .all(docId)
    .map(toJsonRow);
  const captures: CaptureSnapshot[] = [];
  for (const r of db
    .prepare('SELECT docId,page,anchor,image,regionText,label FROM article_captures WHERE docId=?')
    .all(docId)) {
    if (r.image instanceof Uint8Array) {
      captures.push({
        docId: String(r.docId),
        page: Number(r.page),
        anchor: String(r.anchor),
        imageBase64: Buffer.from(r.image).toString('base64'),
        regionText: String(r.regionText ?? ''),
        label: String(r.label ?? '')
      });
    }
  }
  const inboundResources = db
    .prepare("SELECT * FROM doc_resources WHERE target_doc_id=? AND (url IS NULL OR url='')")
    .all(docId)
    .map(toJsonRow);
  const unlinkedResourceIds = db
    .prepare("SELECT id FROM doc_resources WHERE target_doc_id=? AND url IS NOT NULL AND url!=''")
    .all(docId)
    .map(r => String(r.id ?? ''))
    .filter(Boolean);
  return { tables, captures, inboundResources, unlinkedResourceIds };
}

function insertRows(db: DatabaseSync, table: string, rows: readonly JsonRow[]): void {
  if (!rows.length || !DOC_RESTORABLE_TABLES.has(table)) {
    return;
  }
  const allowed = new Set(
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map(r => String(r.name ?? ''))
  );
  for (const row of rows) {
    const cols = Object.keys(row).filter(c => allowed.has(c));
    if (cols.length) {
      db.prepare(
        `INSERT OR REPLACE INTO ${table}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`
      ).run(...cols.map(c => row[c]));
    }
  }
}

async function deletePreview(deps: TrashDeps, input: Input): Promise<DocDeletePreview> {
  const doc = await deps.library.get(readDocId(input, true));
  return {
    docId: doc.id,
    title: doc.title,
    ...deps.store.withDb(false, db => computeDeleteCounts(db, doc.id))
  };
}

export async function deleteDocumentWithTrash(
  deps: TrashDeps,
  input: Input
): Promise<DocDeleteResult> {
  const docId = readDocId(input);
  if (input.permanent !== undefined && typeof input.permanent !== 'boolean') {
    throw new ServiceError(400, 'Invalid permanent option.');
  }
  return withTrashLock(deps.root, docId, async () => {
    const permanent = input.permanent === true;
    const trashDir = path.join(deps.root, 'trash', docId);
    if (!deps.library.hasSync(docId)) {
      if (permanent) {
        const removed = deps.store.withDb(true, db =>
          Boolean(db.prepare('DELETE FROM doc_trash WHERE doc_id=?').run(docId).changes)
        );
        const hadDir = existsSync(trashDir);
        if (hadDir) {
          await rm(trashDir, { recursive: true, force: true });
        }
        if (removed || hadDir) {
          return { ok: true, id: docId, docId, deleted: true, recoverable: false };
        }
      }
      return { id: docId, deleted: false };
    }
    if (permanent) {
      const counts = deps.store.withDb(false, db => computeDeleteCounts(db, docId));
      const res = await deps.library.delete(docId);
      deps.store.withDb(true, db => {
        db.prepare('DELETE FROM doc_trash WHERE doc_id=?').run(docId);
      });
      await rm(trashDir, { recursive: true, force: true });
      return res.deleted
        ? { ok: true, id: docId, docId, deleted: true, recoverable: false, counts }
        : { id: docId, deleted: false };
    }
    const doc = await deps.library.get(docId);
    await rm(trashDir, { recursive: true, force: true });
    const moved = await moveArtifacts(deps.root, trashDir, docArtifactPaths(docId));
    try {
      const counts = deps.store.withDb(true, db => {
        const nextCounts = computeDeleteCounts(db, docId);
        const snapshot = captureDocSnapshot(db, docId);
        db.prepare(
          'INSERT OR REPLACE INTO doc_trash(doc_id,title,kind,deleted_at,counts_json,snapshot_json) VALUES(?,?,?,?,?,?)'
        ).run(
          docId,
          doc.title,
          doc.kind,
          new Date().toISOString(),
          JSON.stringify(nextCounts),
          JSON.stringify(snapshot)
        );
        cascadeDeleteDocRows(db, docId);
        return nextCounts;
      });
      return { ok: true, id: docId, docId, deleted: true, recoverable: true, counts };
    } catch (error) {
      await rollbackMoved(moved);
      await rm(trashDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  });
}

function listTrashDocuments(store: DbStorePort): TrashedDocument[] {
  return store.withDb(false, db =>
    db
      .prepare(
        'SELECT doc_id,title,kind,deleted_at,counts_json FROM doc_trash ORDER BY deleted_at DESC'
      )
      .all()
      .map(row => {
        const kind =
          row.kind === 'pdf' || row.kind === 'web' || row.kind === 'abstract' ? row.kind : 'pdf';
        let counts: DocDeleteCounts = {
          highlights: 0,
          notes: 0,
          chats: 0,
          reviewCells: 0,
          resources: 0,
          tags: []
        };
        try {
          const parsed: unknown = JSON.parse(String(row.counts_json ?? '{}'));
          if (isObject(parsed)) {
            counts = { ...counts, ...parsed };
          }
        } catch (error) {
          recordDiagnostic('doc-trash', error, 'counts-json');
        }
        return {
          docId: String(row.doc_id ?? ''),
          title: String(row.title ?? ''),
          kind,
          deletedAt: String(row.deleted_at ?? ''),
          counts
        };
      })
  );
}

async function restoreTrashedDocument(
  deps: TrashDeps,
  input: Input
): Promise<{ ok: true; doc: DocumentInfo }> {
  const docId = readDocId(input);
  return withTrashLock(deps.root, docId, async () => {
    if (deps.library.hasSync(docId)) {
      throw new ServiceError(409, 'This document is already in your library.');
    }
    const raw = deps.store.withDb(false, db =>
      db.prepare('SELECT snapshot_json FROM doc_trash WHERE doc_id=?').get(docId)
    );
    if (!raw || typeof raw.snapshot_json !== 'string') {
      throw new ServiceError(404, 'Trashed document not found.');
    }
    const trashDir = path.join(deps.root, 'trash', docId);
    if (!existsSync(path.join(trashDir, 'documents', docId + '.json'))) {
      throw new ServiceError(404, 'Trashed document files are missing.');
    }
    const snapshot = JSON.parse(raw.snapshot_json) as DocTrashSnapshot;
    const moved = await moveArtifacts(trashDir, deps.root, docArtifactPaths(docId).reverse());
    const cleanOutbound = (rows: readonly JsonRow[]): JsonRow[] =>
      rows.flatMap(r =>
        typeof r.target_doc_id !== 'string' ||
        !r.target_doc_id ||
        deps.library.hasSync(r.target_doc_id)
          ? [r]
          : typeof r.url === 'string' && r.url
            ? [{ ...r, target_doc_id: null }]
            : []
      );
    try {
      deps.store.withDb(true, db => {
        for (const [table, rows] of Object.entries(snapshot.tables ?? {})) {
          insertRows(db, table, table === 'doc_resources' ? cleanOutbound(rows) : rows);
        }
        const insCap = db.prepare(
          'INSERT OR REPLACE INTO article_captures(docId,page,anchor,image,regionText,label) VALUES(?,?,?,?,?,?)'
        );
        for (const c of snapshot.captures ?? []) {
          insCap.run(
            c.docId,
            c.page,
            c.anchor,
            Buffer.from(c.imageBase64, 'base64'),
            c.regionText,
            c.label
          );
        }
        db.prepare('DELETE FROM doc_pages_fts WHERE docId=?').run(docId);
        const insFts = db.prepare('INSERT INTO doc_pages_fts(docId,page,text) VALUES(?,?,?)');
        for (const p of snapshot.tables?.doc_pages ?? []) {
          const seg = segmentFtsText(String(p.text ?? ''));
          if (seg) {
            insFts.run(docId, Number(p.page), seg);
          }
        }
        insertRows(
          db,
          'doc_resources',
          (snapshot.inboundResources ?? []).filter(
            r => typeof r.doc_id === 'string' && deps.library.hasSync(r.doc_id)
          )
        );
        const relink = db.prepare(
          'UPDATE doc_resources SET target_doc_id=? WHERE id=? AND target_doc_id IS NULL'
        );
        for (const id of snapshot.unlinkedResourceIds ?? []) {
          relink.run(docId, id);
        }
        db.prepare('DELETE FROM doc_trash WHERE doc_id=?').run(docId);
      });
      await rm(trashDir, { recursive: true, force: true }).catch(() => undefined);
      const doc = await deps.library.get(docId);
      const meta = deps.store.listDocMeta(doc.id).get(doc.id);
      return { ok: true, doc: meta ? { ...doc, meta } : doc };
    } catch (error) {
      await rollbackMoved(moved);
      throw error;
    }
  });
}

async function purgeTrashDocuments(
  deps: TrashDeps,
  input: Input
): Promise<{ ok: true; purged: number }> {
  const singleId = input.docId !== undefined || input.id !== undefined ? readDocId(input) : null;
  return withTrashLock(deps.root, singleId, async () => {
    const purged = deps.store.withDb(true, db =>
      Number(
        (singleId
          ? db.prepare('DELETE FROM doc_trash WHERE doc_id=?').run(singleId)
          : db.prepare('DELETE FROM doc_trash').run()
        ).changes
      )
    );
    await rm(singleId ? path.join(deps.root, 'trash', singleId) : path.join(deps.root, 'trash'), {
      recursive: true,
      force: true
    });
    return { ok: true, purged };
  });
}

export function createTrashHandlers(deps: TrashDeps) {
  return {
    'library.deletePreview': (input: Input) => deletePreview(deps, input),
    'library.delete': (input: Input) => deleteDocumentWithTrash(deps, input),
    'library.listTrash': () => ({ items: listTrashDocuments(deps.store) }),
    'library.restore': (input: Input) => restoreTrashedDocument(deps, input),
    'library.purgeTrash': (input: Input) => purgeTrashDocuments(deps, input)
  };
}
