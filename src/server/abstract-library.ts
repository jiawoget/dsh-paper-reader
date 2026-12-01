import { createHash, randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normTitle } from '../shared/academic-utils.js';
import { extractArxivId } from '../shared/citation-export.js';
import type { ErrorCode } from '../shared/errors.js';
import type { CreateAbstractInput, DocPageRecord, DocumentInfo } from '../shared/types.js';
import { articleUrl } from '../shared/web-article.js';
import { getDocument, upsertDocument } from './doc-catalog.js';
import { sanitizeDocMeta } from './library-meta.js';
import { extractPdfPages } from './pdf-text.js';
import { isObject, ServiceError, type DbStorePort } from './service-types.js';

function bad(message: string, status = 400, code: ErrorCode = 'INVALID_INPUT'): never {
  throw new ServiceError(status, message, code);
}

export async function writeAtomic(file: string, content: Buffer | string): Promise<void> {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, content, { flag: 'wx' });
  try {
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export function abstractDocId(input: CreateAbstractInput): string {
  const meta = sanitizeDocMeta({ ...input });
  const doi = meta.doi?.toLowerCase();
  const arxiv = extractArxivId(input.url, meta.doi)?.toLowerCase();
  const titleKey = normTitle(meta.paperTitle || input.title);
  let key = 'title:' + titleKey + '|' + (meta.year ?? '');
  if (doi) {
    key = 'doi:' + doi;
  } else if (arxiv) {
    key = 'arxiv:' + arxiv;
  }
  return 'abs-' + createHash('sha256').update(key).digest('hex');
}

export function createAbstractRecord(store: DbStorePort, input: unknown): DocumentInfo {
  if (!isObject(input)) {
    bad('Invalid abstract record payload.');
  }
  let rawTitle = '';
  if (typeof input.title === 'string' && input.title.trim()) {
    rawTitle = input.title.trim();
  } else if (typeof input.paperTitle === 'string') {
    rawTitle = input.paperTitle.trim();
  }
  const title = rawTitle
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 250);
  if (!title) {
    bad('A document title is required.');
  }
  const cleanMeta = sanitizeDocMeta(input);
  const safeUrl = typeof input.url === 'string' ? articleUrl(input.url)?.href : undefined;
  const id = abstractDocId({ title, ...(safeUrl ? { url: safeUrl } : {}), ...cleanMeta });
  const doc: DocumentInfo = {
    id,
    kind: 'abstract',
    title,
    ...(safeUrl ? { url: safeUrl } : {}),
    ...cleanMeta,
    createdAt: new Date().toISOString(),
    defaultPage: 1
  };
  return store.withDb(true, db =>
    upsertDocument(db, doc, { fillMissingMeta: cleanMeta, fillUrl: safeUrl })
  );
}

export async function attachPdfToRecord(
  dir: string,
  store: DbStorePort,
  doc: DocumentInfo,
  bytes: Buffer,
  limit: number
): Promise<{ doc: DocumentInfo; pages: DocPageRecord[] }> {
  if (doc.kind !== 'abstract') {
    bad('Only abstract-only records can attach a PDF.');
  }
  if (!bytes.length || bytes.length > limit || !bytes.subarray(0, 1024).includes('%PDF-')) {
    bad('Choose a valid PDF of up to 80 MB.', 400, 'PDF_INVALID');
  }
  let pages: DocPageRecord[];
  try {
    pages = await extractPdfPages(bytes);
  } catch {
    bad('The uploaded PDF is damaged or unreadable.', 400, 'PDF_INVALID');
  }
  if (!pages.length) {
    bad('The uploaded PDF has no readable pages.', 400, 'PDF_INVALID');
  }
  await mkdir(dir, { recursive: true });
  const pdfFile = path.join(dir, doc.id + '.pdf');
  const tmpFile = `${pdfFile}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmpFile, bytes, { flag: 'wx' });
  try {
    const updated = store.withDb(true, db => {
      const row = db.prepare('SELECT kind, deleted_at FROM documents WHERE id=?').get(doc.id);
      if (!row || row.deleted_at !== null) {
        bad('This document has not been imported.', 404, 'DOC_NOT_FOUND');
      }
      if (row.kind !== 'abstract') {
        bad('Only abstract-only records can attach a PDF.');
      }
      renameSync(tmpFile, pdfFile);
      db.prepare(
        "UPDATE documents SET kind='pdf' WHERE id=? AND kind='abstract' AND deleted_at IS NULL"
      ).run(doc.id);
      return getDocument(db, doc.id);
    });
    return { doc: updated, pages };
  } finally {
    await rm(tmpFile, { force: true }).catch(() => undefined);
  }
}
