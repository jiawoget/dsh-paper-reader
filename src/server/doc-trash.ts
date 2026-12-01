import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { isInternalTag } from '../shared/tags.js';
import type {
  DocDeleteCounts,
  DocDeletePreview,
  DocDeleteResult,
  DocumentInfo,
  TrashedDocument
} from '../shared/types.js';
import { recordDiagnostic } from './diagnostics.js';
import { activeDocClause, getDocument, isSampleDoc } from './doc-catalog.js';
import { listDocMeta } from './doc-meta.js';
import { docBlobRels } from './library-base.js';
import { deleteResearchDocument } from './research-store.js';
import { isObject, ServiceError, zDocId, type Input } from './rpc-schema.js';
import type { DbStorePort } from './service-types.js';
import { DOC_PREFIX_TABLES, DOC_SIMPLE_TABLES } from './sqlite-migrations.js';

interface TrashDeps {
  root: string;
  store: DbStorePort;
}

export async function removeDocBlobs(root: string, id: string): Promise<void> {
  await Promise.all(
    docBlobRels(id).map(rel => rm(path.join(root, rel), { recursive: true, force: true }))
  );
}

function readDocId(store: DbStorePort, input: Input, allowSample = false): string {
  const parsed = zDocId.safeParse(input.docId ?? input.id);
  if (!parsed.success) {
    throw new ServiceError(404, 'Invalid document ID.', 'DOC_NOT_FOUND');
  }
  if (!allowSample && store.withDb(false, db => isSampleDoc(db, parsed.data))) {
    throw new ServiceError(400, 'The bundled sample paper cannot be deleted.', 'DOC_PROTECTED');
  }
  return parsed.data;
}

const countQuery = (db: DatabaseSync, sql: string, ...params: SQLInputValue[]): number =>
  Number((db.prepare(sql).get(...params) as { n?: number } | undefined)?.n ?? 0);

export function cascadeDeleteDocRows(db: DatabaseSync, docId: string): void {
  if (!docId || isSampleDoc(db, docId)) {
    return;
  }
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
  db.prepare('DELETE FROM documents WHERE id=?').run(docId);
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
      `SELECT COUNT(*) AS n FROM doc_resources WHERE doc_id=? AND status='linked' AND (target_doc_id IS NULL OR (url IS NOT NULL AND url != '') OR ${activeDocClause('target_doc_id')})`,
      docId
    ),
    tags: (listDocMeta(db, docId).get(docId)?.tags ?? []).filter(tag => !isInternalTag(tag))
  };
}

function deletePreview(deps: TrashDeps, input: Input): DocDeletePreview {
  const docId = readDocId(deps.store, input, true);
  return deps.store.withDb(false, db => {
    const doc = getDocument(db, docId);
    return { docId: doc.id, title: doc.title, ...computeDeleteCounts(db, doc.id) };
  });
}

export async function deleteDocumentWithTrash(
  deps: TrashDeps,
  input: Input
): Promise<DocDeleteResult> {
  const docId = readDocId(deps.store, input);
  if (input.permanent !== undefined && typeof input.permanent !== 'boolean') {
    throw new ServiceError(400, 'Invalid permanent option.');
  }
  if (input.permanent === true) {
    const res = deps.store.withDb(true, db => {
      const row = db.prepare('SELECT deleted_at FROM documents WHERE id=?').get(docId);
      if (!row) {
        return { existed: false };
      }
      const counts = row.deleted_at === null ? computeDeleteCounts(db, docId) : undefined;
      cascadeDeleteDocRows(db, docId);
      return { existed: true, counts };
    });
    if (!res.existed) {
      return { id: docId, deleted: false };
    }
    await removeDocBlobs(deps.root, docId);
    return {
      ok: true,
      id: docId,
      docId,
      deleted: true,
      recoverable: false,
      ...(res.counts ? { counts: res.counts } : {})
    };
  }
  const counts = deps.store.withDb(true, db => {
    const nextCounts = computeDeleteCounts(db, docId);
    const updated = db
      .prepare(
        'UPDATE documents SET deleted_at=?, deleted_counts_json=? WHERE id=? AND deleted_at IS NULL'
      )
      .run(new Date().toISOString(), JSON.stringify(nextCounts), docId);
    return updated.changes > 0 ? nextCounts : null;
  });
  return counts
    ? { ok: true, id: docId, docId, deleted: true, recoverable: true, counts }
    : { id: docId, deleted: false };
}

function listTrashDocuments(store: DbStorePort): TrashedDocument[] {
  return store.withDb(false, db =>
    db
      .prepare(
        'SELECT id, title, kind, deleted_at, deleted_counts_json FROM documents WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC'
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
          const parsed: unknown = JSON.parse(String(row.deleted_counts_json ?? '{}'));
          if (isObject(parsed)) {
            counts = { ...counts, ...parsed };
          }
        } catch (error) {
          recordDiagnostic('doc-trash', error, 'counts-json');
        }
        return {
          docId: String(row.id ?? ''),
          title: String(row.title ?? ''),
          kind,
          deletedAt: String(row.deleted_at ?? ''),
          counts
        };
      })
  );
}

function restoreTrashedDocument(deps: TrashDeps, input: Input): { ok: true; doc: DocumentInfo } {
  const docId = readDocId(deps.store, input);
  const doc = deps.store.withDb(true, db => {
    const row = db.prepare('SELECT deleted_at FROM documents WHERE id=?').get(docId);
    if (!row) {
      throw new ServiceError(404, 'Trashed document not found.', 'DOC_NOT_FOUND');
    }
    if (row.deleted_at === null) {
      throw new ServiceError(
        409,
        'This document is already in your library.',
        'DOC_ALREADY_IN_LIBRARY'
      );
    }
    db.prepare(
      'UPDATE documents SET deleted_at=NULL, deleted_counts_json=NULL WHERE id=? AND deleted_at IS NOT NULL'
    ).run(docId);
    return getDocument(db, docId);
  });
  return { ok: true, doc };
}

async function purgeTrashDocuments(
  deps: TrashDeps,
  input: Input
): Promise<{ ok: true; purged: number }> {
  const singleId =
    input.docId !== undefined || input.id !== undefined ? readDocId(deps.store, input) : null;
  const purgedIds = deps.store.withDb(true, db => {
    const rows = singleId
      ? db.prepare('SELECT id FROM documents WHERE id=? AND deleted_at IS NOT NULL').all(singleId)
      : db.prepare('SELECT id FROM documents WHERE deleted_at IS NOT NULL').all();
    const ids = rows.map(r => String(r.id ?? '')).filter(Boolean);
    for (const id of ids) {
      cascadeDeleteDocRows(db, id);
    }
    return ids;
  });
  await Promise.all(purgedIds.map(id => removeDocBlobs(deps.root, id)));
  return { ok: true, purged: purgedIds.length };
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
