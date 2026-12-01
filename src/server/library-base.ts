import { createHash, randomUUID } from 'node:crypto';
import { link, rm, writeFile } from 'node:fs/promises';
import type { OpenStaxLocation } from '../shared/openstax.js';
import type { DocMetadata, DocumentInfo, OpenDocument } from '../shared/types.js';

export const PDF_LIMIT = 80 * 1024 * 1024;
export const hash = (bytes: string | Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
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
  openBook(location: OpenStaxLocation): Promise<OpenDocument>;
  bookSection(id: unknown, page: unknown): Promise<DocumentInfo>;
  importWebDocument(input: unknown): Promise<OpenDocument>;
  importPdf(title: string, bytes: Buffer, url?: string, meta?: DocMetadata): Promise<DocumentInfo>;
}
