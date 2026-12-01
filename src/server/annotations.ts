import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import type { PaperAnnotation } from '../shared/annotations.js';
import { parseRpcInput, ServiceError, zPageNumber, zSingleLine, type Input } from './rpc-schema.js';
import { activeDocSql } from './doc-catalog.js';
import { address, single, stringValue } from './service-types.js';

type Content = Omit<PaperAnnotation, 'id' | 'docId' | 'createdAt' | 'updatedAt'>;
type Row = Record<string, SQLOutputValue>;

export const annotationSchema = `
  CREATE TABLE IF NOT EXISTS annotations(
    id TEXT PRIMARY KEY, docId TEXT NOT NULL, content TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS annotations_document ON annotations(docId) WHERE content IS NOT NULL;
`;

const POINT_ERR = 'Choose a position on the original page.';
const zFraction = z.number({ error: POINT_ERR }).min(0, POINT_ERR).max(1, POINT_ERR);
const zAnnotationId = zSingleLine('annotation ID', 36)
  .transform(v => v.toLowerCase())
  .refine(
    v => /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(v),
    'Use a UUID for the annotation ID.'
  );
const annotationMetaSchema = z
  .object({
    kind: z.enum(['pin', 'highlight'], { error: 'Choose a highlight or a margin pin.' }),
    color: z.enum(['yellow', 'green', 'purple'], { error: 'Choose a supported annotation color.' }),
    page: zPageNumber,
    point: z.object({ x: zFraction, y: zFraction }, { error: POINT_ERR }).optional()
  })
  .refine(v => v.kind !== 'pin' || v.point !== undefined, POINT_ERR);

function readContent(input: Input): Content {
  const { kind, color, page, point } = parseRpcInput(annotationMetaSchema, input);
  return {
    kind,
    color,
    page,
    anchor: single(input.anchor, 'passage anchor', 4096),
    label: single(input.label, 'label', 512),
    title: stringValue(input.title, 'document title', 2048),
    sourceUrl: address(input.sourceUrl),
    quote: stringValue(input.quote, 'quotation', 100_000, kind === 'highlight', true),
    text: stringValue(input.text, 'annotation text', 100_000, false, true),
    ...(point && { point })
  };
}

function decode(row: Row): PaperAnnotation {
  return {
    ...(JSON.parse(String(row.content)) as Content),
    id: String(row.id),
    docId: String(row.docId),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt)
  };
}
function nextTimestamp(row?: Row): string {
  return new Date(
    Math.max(Date.now(), row ? Date.parse(String(row.updatedAt)) + 1 : 0)
  ).toISOString();
}

export function listAnnotations(db: DatabaseSync, input: Input): PaperAnnotation[] {
  const docId = single(input.docId, 'document ID', 512, true);
  return db
    .prepare(
      `SELECT * FROM annotations WHERE docId=? AND content IS NOT NULL${activeDocSql(db, 'docId')} ORDER BY createdAt,rowid`
    )
    .all(docId)
    .map(decode);
}

export function saveAnnotation(db: DatabaseSync, input: Input): PaperAnnotation {
  const id = parseRpcInput(zAnnotationId, input.id);
  const docId = single(input.docId, 'document ID', 512, true);
  const content = readContent(input);
  const serialized = JSON.stringify(content);
  const row = db.prepare('SELECT * FROM annotations WHERE id=?').get(id);
  if (row && row.docId !== docId) {
    throw new ServiceError(409, 'This annotation ID belongs to another paper.');
  }
  // A committed save may be retried after the transport lost the response.
  if (row?.content === serialized) {
    return decode(row);
  }
  const expected = input.expectedUpdatedAt;
  if (row?.content ? row.updatedAt !== expected : expected !== undefined) {
    throw new ServiceError(409, 'This annotation changed. Reopen it to review the saved version.');
  }
  const updatedAt = nextTimestamp(row);
  const createdAt = row ? String(row.createdAt) : updatedAt;
  db.prepare(
    `INSERT INTO annotations(id,docId,content,createdAt,updatedAt) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET content=excluded.content,updatedAt=excluded.updatedAt`
  ).run(id, docId, serialized, createdAt, updatedAt);
  return { ...content, id, docId, createdAt, updatedAt };
}

export function deleteAnnotation(db: DatabaseSync, input: Input): boolean {
  const id = parseRpcInput(zAnnotationId, input.id);
  const docId = single(input.docId, 'document ID', 512, true);
  const expected = single(input.expectedUpdatedAt, 'annotation revision', 64, true);
  const row = db
    .prepare('SELECT * FROM annotations WHERE id=? AND docId=? AND content IS NOT NULL')
    .get(id, docId);
  if (!row) {
    return false;
  }
  if (row.updatedAt !== expected) {
    throw new ServiceError(409, 'This annotation changed. Review it before deleting.');
  }
  // Retain only identity and revision so undo can restore this ID without reusing a stale revision.
  db.prepare('UPDATE annotations SET content=NULL,updatedAt=? WHERE id=?').run(
    nextTimestamp(row),
    id
  );
  return true;
}
