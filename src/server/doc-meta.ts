import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import type { PaperAnnotation } from '../shared/annotations.js';
import {
  collectLibraryTags,
  isInternalTag,
  mergeTags,
  normalizeTagList,
  suggestOfflineTags
} from '../shared/tags.js';
import type { DocMeta, DocStatus, DocumentInfo, LibrarySearchHit } from '../shared/types.js';
import {
  activeDocSql,
  decodeDocMetaFromRow,
  hasDocumentsTable,
  writeDocumentMeta
} from './doc-catalog.js';
import { isAbortError } from './provider-http.js';
import type { ReaderModel, StreamOptions } from './reader-model.js';
import { getDocPages, listTopics } from './research-store.js';
import {
  parseLlmJsonAs,
  parseRpcInput,
  ServiceError,
  zFiniteNumber,
  zPageNumber,
  zSingleLine,
  type Input
} from './rpc-schema.js';
import type { DbStorePort } from './service-types.js';

type Row = Record<string, SQLOutputValue>;
type AnnContent = Omit<PaperAnnotation, 'id' | 'docId' | 'createdAt' | 'updatedAt'>;
interface DocReaderPort {
  get(id: unknown): Promise<DocumentInfo>;
  list(): Promise<DocumentInfo[]>;
}

const TAGS_ERR = 'Tags must be an array of strings.';
const zDocStatus = z.enum(['unread', 'reading', 'done'] as const satisfies readonly DocStatus[], {
  error: 'Choose unread, reading, or done.'
});
const zTagArray = (allowInternal: boolean) =>
  z
    .array(z.string({ error: TAGS_ERR }), { error: TAGS_ERR })
    .max(50, TAGS_ERR)
    .transform(tags =>
      allowInternal
        ? normalizeTagList(tags)
        : normalizeTagList(tags).filter(tag => !isInternalTag(tag))
    );

const docProgressSchema = z.object({
  docId: zSingleLine('document ID', 512),
  lastPage: zPageNumber.optional(),
  pageCount: zPageNumber.optional(),
  scrollFraction: zFiniteNumber('Scroll fraction must be a finite number.')
    .transform(v => Math.max(0, Math.min(1, v)))
    .optional()
});

const triageFields = {
  status: zDocStatus.optional(),
  starred: z.boolean({ error: 'Starred must be a boolean.' }).optional(),
  addTags: zTagArray(false).optional(),
  removeTags: zTagArray(false).optional()
};

const docTriageSchema = z.object({
  docId: zSingleLine('document ID', 512),
  ...triageFields,
  tags: zTagArray(true).optional()
});

const bulkDocIdsSchema = (required: boolean) => {
  const err = required ? 'Select between 1 and 5000 documents.' : 'Invalid document filter.';
  return z
    .array(zSingleLine('document ID', 512), { error: err })
    .min(required ? 1 : 0, err)
    .max(5000, err)
    .transform(ids => [...new Set(ids)]);
};

const bulkTriageSchema = z
  .object({
    docIds: bulkDocIdsSchema(true),
    ...triageFields
  })
  .refine(
    v =>
      v.status !== undefined ||
      v.starred !== undefined ||
      v.addTags !== undefined ||
      v.removeTags !== undefined,
    'Provide tags, status, or starred to update.'
  );

const suggestedTagsSchema = z.object({ tags: z.array(z.unknown()) });

function decodeLegacyMeta(row: Row): DocMeta {
  let tags: string[] = [];
  if (typeof row.tags === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.tags);
      if (Array.isArray(parsed)) {
        tags = parsed.filter((v): v is string => typeof v === 'string');
      }
    } catch {}
  }
  const statusParsed = zDocStatus.safeParse(row.status);
  return {
    status: statusParsed.success ? statusParsed.data : 'unread',
    starred: row.starred === 1,
    tags,
    ...(typeof row.lastOpenedAt === 'number' && { lastOpenedAt: row.lastOpenedAt }),
    ...(typeof row.lastPage === 'number' && { lastPage: row.lastPage }),
    ...(typeof row.pageCount === 'number' && { pageCount: row.pageCount }),
    ...(typeof row.scrollFraction === 'number' && { scrollFraction: row.scrollFraction })
  };
}

const META_COLS = 'id,status,starred,tags_json,last_opened_at,last_page,page_count,scroll_fraction';

export function listDocMeta(db: DatabaseSync, docId?: string): Map<string, DocMeta> {
  const out = new Map<string, DocMeta>();
  if (hasDocumentsTable(db)) {
    const rows =
      docId !== undefined
        ? db
            .prepare(`SELECT ${META_COLS} FROM documents WHERE id=? AND deleted_at IS NULL`)
            .all(docId)
        : db.prepare(`SELECT ${META_COLS} FROM documents WHERE deleted_at IS NULL`).all();
    for (const row of rows) {
      const meta = decodeDocMetaFromRow(row);
      if (typeof row.id === 'string' && meta) {
        out.set(row.id, meta);
      }
    }
    return out;
  }
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='doc_meta'").get()) {
    return out;
  }
  const rows =
    docId !== undefined
      ? db.prepare('SELECT * FROM doc_meta WHERE docId=?').all(docId)
      : db.prepare('SELECT * FROM doc_meta').all();
  for (const row of rows) {
    if (typeof row.docId === 'string') {
      out.set(row.docId, decodeLegacyMeta(row));
    }
  }
  return out;
}

function readActiveMetaOrThrow(db: DatabaseSync, docId: string): DocMeta {
  const row = db
    .prepare(`SELECT ${META_COLS} FROM documents WHERE id=? AND deleted_at IS NULL`)
    .get(docId);
  if (!row) {
    throw new ServiceError(404, 'This document has not been imported.', 'DOC_NOT_FOUND');
  }
  return decodeDocMetaFromRow(row) ?? { status: 'unread', starred: false, tags: [] };
}

export function saveDocProgress(db: DatabaseSync, input: Input): DocMeta {
  const { docId, lastPage, pageCount, scrollFraction } = parseRpcInput(docProgressSchema, input);
  const prev = readActiveMetaOrThrow(db, docId);
  const nextCount = pageCount ?? prev.pageCount;
  let nextPage = lastPage ?? prev.lastPage;
  if (nextPage !== undefined && nextCount !== undefined) {
    nextPage = Math.min(nextPage, nextCount);
  }
  const nextScroll = scrollFraction ?? prev.scrollFraction;
  const progressed =
    (nextPage !== undefined && nextPage > 1) || (nextScroll !== undefined && nextScroll > 0);
  return writeDocumentMeta(db, docId, {
    status: prev.status === 'unread' && progressed ? 'reading' : prev.status,
    starred: prev.starred,
    tags: prev.tags,
    lastOpenedAt: Date.now(),
    ...(nextPage !== undefined && { lastPage: nextPage }),
    ...(nextCount !== undefined && { pageCount: nextCount }),
    ...(nextScroll !== undefined && { scrollFraction: nextScroll })
  });
}

export function updateDocTriage(db: DatabaseSync, input: Input): DocMeta {
  const {
    docId,
    status,
    starred,
    addTags,
    removeTags,
    tags: explicitTags
  } = parseRpcInput(docTriageSchema, input);
  const prev = readActiveMetaOrThrow(db, docId);
  let tags = explicitTags ?? prev.tags;
  if (addTags?.length || removeTags?.length) {
    tags = mergeTags(tags, { remove: removeTags, add: addTags });
  }
  return writeDocumentMeta(db, docId, {
    ...prev,
    status: status ?? prev.status,
    starred: starred ?? prev.starred,
    tags
  });
}

export function readBulkDocIds(raw: unknown, required = true): string[] {
  return parseRpcInput(bulkDocIdsSchema(required), raw);
}

export function bulkUpdateDocTriage(db: DatabaseSync, input: Input): { updated: number } {
  const { docIds, status, starred, addTags, removeTags } = parseRpcInput(bulkTriageSchema, input);
  let updated = 0;
  const selectRow = db.prepare(
    `SELECT ${META_COLS} FROM documents WHERE id=? AND deleted_at IS NULL`
  );
  for (const docId of docIds) {
    const row = selectRow.get(docId);
    if (!row) {
      continue;
    }
    const prev = decodeDocMetaFromRow(row) ?? { status: 'unread', starred: false, tags: [] };
    const tags =
      removeTags?.length || addTags?.length
        ? mergeTags(prev.tags, { remove: removeTags, add: addTags })
        : prev.tags;
    writeDocumentMeta(db, docId, {
      ...prev,
      status: status ?? prev.status,
      starred: starred ?? prev.starred,
      tags
    });
    updated++;
  }
  return { updated };
}

const TAG_SUGGEST_SYSTEM =
  'Suggest 2 to 4 concise topical tags (1-3 words each) for this academic paper. Prefer matching tags from existingTags first before inventing new tags. Never repeat currentTags and never use "screen:" prefixes. Return ONLY valid JSON shaped as {"tags":["tag1","tag2"]}.';

function parseSuggestedTags(raw: string, currentKeys: ReadonlySet<string>): string[] {
  const parsed = parseLlmJsonAs(raw, suggestedTagsSchema, { extractObject: true });
  if (!parsed) {
    return [];
  }
  return normalizeTagList(parsed.tags.filter((v): v is string => typeof v === 'string'))
    .filter(tag => !isInternalTag(tag) && !currentKeys.has(tag.toLocaleLowerCase()))
    .slice(0, 4);
}

export async function suggestDocTags(
  input: Input,
  deps: { store: DbStorePort; library: DocReaderPort; model: ReaderModel },
  options?: StreamOptions
): Promise<{ tags: string[]; source: 'ai' | 'offline' }> {
  const docId = parseRpcInput(zSingleLine('document ID', 512), input.docId);
  const [doc, docs] = await Promise.all([deps.library.get(docId), deps.library.list()]);
  const { topics, firstPage } = deps.store.withDb(false, db => ({
    topics: listTopics(db),
    firstPage: doc.abstract ? '' : (getDocPages(db, doc.id)[0]?.text ?? '')
  }));
  const taxonomy = collectLibraryTags(docs, topics);
  const excerpt = (doc.abstract || doc.paragraphs?.slice(0, 4).join(' ') || firstPage || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1400);
  const docMeta = doc.meta;
  const docWithExcerpt: DocumentInfo = { ...doc, abstract: excerpt };
  const currentKeys = new Set((docMeta?.tags ?? []).map(t => t.toLocaleLowerCase()));
  try {
    const res = await deps.model.completeText(
      deps.store.settings(),
      TAG_SUGGEST_SYSTEM,
      {
        title: doc.paperTitle || doc.title,
        venue: doc.venue ?? '',
        excerpt,
        currentTags: docMeta?.tags ?? [],
        existingTags: taxonomy.slice(0, 40).map(t => t.tag)
      },
      { signal: options?.signal }
    );
    const aiTags = parseSuggestedTags(res.text, currentKeys);
    if (aiTags.length) {
      return { tags: aiTags, source: 'ai' };
    }
  } catch (error) {
    if (isAbortError(error, options?.signal)) {
      throw error;
    }
  }
  return { tags: suggestOfflineTags(docWithExcerpt, taxonomy, 4), source: 'offline' };
}

export async function bulkDeleteDocuments(
  library: {
    hasSync(id: unknown): boolean;
    isSampleSync(id: unknown): boolean;
    delete(id: unknown): Promise<{ id: string; deleted: boolean }>;
  },
  rawDocIds: unknown
): Promise<{ deletedIds: string[]; skippedIds: string[] }> {
  const docIds = readBulkDocIds(rawDocIds, true);
  const deletedIds: string[] = [];
  const skippedIds: string[] = [];
  for (const id of docIds) {
    if (library.isSampleSync(id) || !library.hasSync(id)) {
      skippedIds.push(id);
      continue;
    }
    const res = await library.delete(id);
    if (res.deleted) {
      deletedIds.push(id);
    } else {
      skippedIds.push(id);
    }
  }
  return { deletedIds, skippedIds };
}

function snippetFor(raw: string, needle: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  const idx = clean.toLocaleLowerCase().indexOf(needle);
  if (idx < 0) {
    return clean.slice(0, 120);
  }
  const start = Math.max(0, idx - 40);
  const end = Math.min(clean.length, idx + needle.length + 72);
  return (start > 0 ? '…' : '') + clean.slice(start, end).trim() + (end < clean.length ? '…' : '');
}

function matchFields(fields: (string | undefined)[], needle: string): string | undefined {
  for (const field of fields) {
    if (field && field.toLocaleLowerCase().includes(needle)) {
      return snippetFor(field, needle);
    }
  }
  return undefined;
}

const docKindOf = (doc: DocumentInfo): 'pdf' | 'web' | 'book' | 'abstract' =>
  doc.book ? 'book' : doc.kind;

function searchNoteHits(
  db: DatabaseSync,
  query: string,
  needle: string,
  docMap: ReadonlyMap<string, DocumentInfo>
): LibrarySearchHit[] {
  const unicodeCased =
    /[^\x00-\x7f]/.test(query) && query.toLocaleLowerCase() !== query.toLocaleUpperCase();
  const pattern = '%' + query.replace(/[\\%_]/g, '\\$&') + '%';
  const active = activeDocSql(db, 'docId');
  const noteRows = unicodeCased
    ? db
        .prepare(
          `SELECT id,docId,page,anchor,text,quote,label,updatedAt FROM entries WHERE kind='note'${active} ORDER BY updatedAt DESC,rowid DESC`
        )
        .all()
    : db
        .prepare(
          `SELECT id,docId,page,anchor,text,quote,label,updatedAt FROM entries WHERE kind='note'${active} AND (text LIKE ? ESCAPE '\\' OR quote LIKE ? ESCAPE '\\' OR label LIKE ? ESCAPE '\\') ORDER BY updatedAt DESC,rowid DESC`
        )
        .all(pattern, pattern, pattern);
  const hits: LibrarySearchHit[] = [];
  for (const row of noteRows) {
    const doc = typeof row.docId === 'string' ? docMap.get(row.docId) : undefined;
    if (!doc) {
      continue;
    }
    const text = String(row.text ?? '');
    const quote = String(row.quote ?? '');
    const anchor = String(row.anchor ?? '');
    const snippet = matchFields([text, quote, String(row.label ?? '')], needle);
    if (snippet) {
      hits.push({
        docId: doc.id,
        docTitle: doc.title,
        docKind: docKindOf(doc),
        kind: 'note',
        snippet,
        page: typeof row.page === 'number' ? row.page : undefined,
        anchor: anchor || undefined,
        quote: quote || undefined,
        id: String(row.id),
        updatedAt: String(row.updatedAt ?? '')
      });
    }
  }
  return hits;
}

function searchAnnotationHits(
  db: DatabaseSync,
  needle: string,
  docMap: ReadonlyMap<string, DocumentInfo>
): LibrarySearchHit[] {
  const hits: LibrarySearchHit[] = [];
  for (const row of db
    .prepare(
      `SELECT id,docId,content,updatedAt FROM annotations WHERE content IS NOT NULL${activeDocSql(db, 'docId')} ORDER BY updatedAt DESC,rowid DESC`
    )
    .all()) {
    const doc = typeof row.docId === 'string' ? docMap.get(row.docId) : undefined;
    if (!doc || typeof row.content !== 'string') {
      continue;
    }
    let parsed: AnnContent;
    try {
      parsed = JSON.parse(row.content) as AnnContent;
    } catch {
      continue;
    }
    const snippet = matchFields([parsed.text, parsed.quote, parsed.label], needle);
    if (snippet) {
      hits.push({
        docId: doc.id,
        docTitle: doc.title,
        docKind: docKindOf(doc),
        kind: 'mark',
        snippet,
        page: parsed.page,
        anchor: parsed.anchor || undefined,
        quote: parsed.quote || undefined,
        id: String(row.id),
        color: parsed.color,
        updatedAt: String(row.updatedAt ?? '')
      });
    }
  }
  return hits;
}

export function searchLibrary(
  db: DatabaseSync,
  query: string,
  docs: DocumentInfo[]
): LibrarySearchHit[] {
  const needle = query.toLocaleLowerCase();
  const docMap = new Map(docs.map(doc => [doc.id, doc]));
  const metas = listDocMeta(db);
  const docHits: LibrarySearchHit[] = [];
  for (const doc of docs) {
    const meta = doc.meta ?? metas.get(doc.id);
    const snippet = matchFields(
      [
        doc.title,
        doc.paperTitle,
        doc.authors,
        doc.venue,
        doc.year,
        ...(meta?.tags ?? []),
        doc.doi,
        doc.url,
        doc.id
      ],
      needle
    );
    if (snippet) {
      docHits.push({
        docId: doc.id,
        docTitle: doc.title,
        docKind: docKindOf(doc),
        kind: 'doc',
        snippet,
        page: meta?.lastPage ?? doc.defaultPage
      });
    }
  }
  const contentHits = [
    ...searchNoteHits(db, query, needle, docMap),
    ...searchAnnotationHits(db, needle, docMap)
  ];
  contentHits.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  return [...docHits, ...contentHits].slice(0, 60);
}
