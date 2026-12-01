import { createHash, randomUUID } from 'node:crypto';
import { link, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AppError, type AppErrorData, type ErrorCode } from '../shared/errors.js';
import type { OpenStaxLocation } from '../shared/openstax.js';
import type { DocMetadata, DocumentInfo, OpenDocument } from '../shared/types.js';
import type { ArticleLayout } from '../shared/web-article.js';

export const PDF_LIMIT = 80 * 1024 * 1024;
const SAMPLE_AUTHORS = [
  'Woosuk Kwon',
  'Zhuohan Li',
  'Siyuan Zhuang',
  'Ying Sheng',
  'Lianmin Zheng',
  'Cody Hao Yu',
  'Joseph E. Gonzalez',
  'Hao Zhang',
  'Ion Stoica'
];
export const sample: DocumentInfo = {
  id: 'pagedattention',
  kind: 'pdf',
  title: 'PagedAttention.pdf',
  authors: SAMPLE_AUTHORS.join(', '),
  authorList: SAMPLE_AUTHORS,
  venue: 'SOSP 2023',
  paperTitle: 'Efficient Memory Management for Large Language Model Serving with PagedAttention',
  url: 'https://arxiv.org/abs/2309.06180',
  doi: '10.1145/3600006.3613165',
  defaultPage: 6,
  isSample: true
};
export const hash = (bytes: string | Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

export const docBlobRels = (id: string): string[] => [
  path.join('documents', id + '.pdf'),
  path.join('documents', 'book-sections', id),
  path.join('translations', id),
  path.join('article-images', id)
];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function fail(message: string, status = 400, code?: ErrorCode, data?: AppErrorData): never {
  throw new AppError(status, message, {
    ...(code ? { code } : {}),
    ...(data ? { data } : {})
  });
}

export function isFsError(error: unknown, code: string): boolean {
  return isRecord(error) && error.code === code;
}

export async function writeOnce(file: string, bytes: Buffer | string): Promise<void> {
  const temporary = file + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, bytes, { flag: 'wx' });
  try {
    try {
      await link(temporary, file);
    } catch (error) {
      if (!isFsError(error, 'EEXIST')) {
        throw error;
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

export interface LibraryPort {
  readonly root: string;
  get(id: unknown): Promise<DocumentInfo>;
  storeCatalog(
    doc: DocumentInfo,
    webContent?: { paragraphs: string[]; articleLayout?: ArticleLayout }
  ): DocumentInfo;
  openBook(location: OpenStaxLocation): Promise<OpenDocument>;
  bookSection(id: unknown, page: unknown): Promise<DocumentInfo>;
  importWebDocument(input: unknown): Promise<OpenDocument>;
  importPdf(title: string, bytes: Buffer, url?: string, meta?: DocMetadata): Promise<DocumentInfo>;
}
