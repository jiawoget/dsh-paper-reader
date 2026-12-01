import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { bookSlug } from '../shared/openstax.js';
import type {
  BookInfo,
  BookSection,
  DocMeta,
  DocMetadata,
  DocStatus,
  DocumentInfo
} from '../shared/types.js';
import type { ArticleLayout } from '../shared/web-article.js';
import { sample } from './library-base.js';
import { applyMetaPatch, missingDocMeta } from './library-meta.js';
import { isObject, ServiceError } from './rpc-schema.js';

type Row = Record<string, SQLOutputValue>;
const VALID_STATUSES = new Set<DocStatus>(['unread', 'reading', 'done']);
const VALID_KINDS = new Set<DocumentInfo['kind']>(['pdf', 'web', 'abstract']);
const DOC_COLS =
  'id,kind,title,url,paper_title,authors,author_list_json,venue,year,doi,publisher,book_json,default_page,created_at,status,starred,tags_json,last_opened_at,last_page,page_count,scroll_fraction,is_sample';
const STR_COLS = [
  ['url', 'url'],
  ['paperTitle', 'paper_title'],
  ['authors', 'authors'],
  ['venue', 'venue'],
  ['year', 'year'],
  ['doi', 'doi'],
  ['publisher', 'publisher'],
  ['createdAt', 'created_at']
] as const;

export const activeDocClause = (col: string): string =>
  `NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = ${col} AND d.deleted_at IS NOT NULL)`;
export const hasDocumentsTable = (db: DatabaseSync): boolean =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='documents'").get());
export const activeDocSql = (db: DatabaseSync, col: string): string =>
  hasDocumentsTable(db) ? ` AND ${activeDocClause(col)}` : '';
export const whereActiveDoc = (db: DatabaseSync, col: string): string =>
  hasDocumentsTable(db) ? ` WHERE ${activeDocClause(col)}` : '';
export const isSoftDeletedDoc = (db: DatabaseSync, id: string): boolean =>
  hasDocumentsTable(db) &&
  Boolean(db.prepare('SELECT 1 FROM documents WHERE id=? AND deleted_at IS NOT NULL').get(id));
export const isSampleDoc = (db: DatabaseSync, id: string): boolean =>
  hasDocumentsTable(db) &&
  Boolean(db.prepare('SELECT 1 FROM documents WHERE id=? AND is_sample=1').get(id));
export const hasDocCatalogSchema = (db: DatabaseSync): boolean =>
  Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('documents','doc_web_content')"
      )
      .get()?.n ?? 0
  ) === 2;

export function ensureDocCatalogSchema(db: DatabaseSync): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS documents(
      id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('pdf','web','abstract')), title TEXT NOT NULL,
      url TEXT, paper_title TEXT, authors TEXT, author_list_json TEXT, venue TEXT, year TEXT, doi TEXT,
      publisher TEXT, abstract TEXT, book_json TEXT, default_page INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unread' CHECK(status IN ('unread','reading','done')),
      starred INTEGER NOT NULL DEFAULT 0 CHECK(starred IN (0,1)), tags_json TEXT NOT NULL DEFAULT '[]',
      last_opened_at INTEGER, last_page INTEGER, page_count INTEGER, scroll_fraction REAL,
      is_sample INTEGER NOT NULL DEFAULT 0 CHECK(is_sample IN (0,1)),
      deleted_at TEXT, deleted_counts_json TEXT, CHECK(is_sample = 0 OR deleted_at IS NULL)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_documents_active ON documents(created_at DESC) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_documents_deleted ON documents(deleted_at DESC) WHERE deleted_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS doc_web_content(doc_id TEXT PRIMARY KEY, paragraphs_json TEXT NOT NULL, layout_json TEXT) STRICT;`
  );
  db.prepare(
    'INSERT OR IGNORE INTO documents(id,kind,title,url,paper_title,authors,author_list_json,venue,doi,default_page,created_at,is_sample) VALUES(?,?,?,?,?,?,?,?,?,?,?,1)'
  ).run(
    sample.id,
    sample.kind,
    sample.title,
    sample.url ?? null,
    sample.paperTitle ?? null,
    sample.authors ?? null,
    JSON.stringify(sample.authorList),
    sample.venue ?? null,
    sample.doi ?? null,
    sample.defaultPage ?? 6,
    ''
  );
}

const optStr = (val: SQLOutputValue | undefined): string | undefined =>
  typeof val === 'string' && val.length > 0 ? val : undefined;

const parseStrArray = (raw: SQLOutputValue | undefined): string[] => {
  if (typeof raw !== 'string') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
};

export function decodeDocMetaFromRow(row: Row): DocMeta | undefined {
  const rawStatus = typeof row.status === 'string' ? row.status : 'unread';
  const status: DocStatus = VALID_STATUSES.has(rawStatus as DocStatus)
    ? (rawStatus as DocStatus)
    : 'unread';
  const starred = row.starred === 1;
  const tags = parseStrArray(row.tags_json);
  const meta: DocMeta = { status, starred, tags };
  let hasNum = false;
  for (const [key, col] of [
    ['lastOpenedAt', 'last_opened_at'],
    ['lastPage', 'last_page'],
    ['pageCount', 'page_count'],
    ['scrollFraction', 'scroll_fraction']
  ] as const) {
    if (typeof row[col] === 'number') {
      meta[key] = row[col];
      hasNum = true;
    }
  }
  return status === 'unread' && !starred && !tags.length && !hasNum ? undefined : meta;
}

const isBookSection = (s: unknown): s is BookSection =>
  isObject(s) &&
  typeof s.slug === 'string' &&
  bookSlug(s.slug) &&
  typeof s.title === 'string' &&
  typeof s.chapterId === 'string' &&
  typeof s.chapterTitle === 'string' &&
  typeof s.url === 'string';

export function parseBookInfo(raw: unknown): BookInfo {
  if (
    !isObject(raw) ||
    typeof raw.slug !== 'string' ||
    !bookSlug(raw.slug) ||
    !Array.isArray(raw.sections) ||
    !raw.sections.length ||
    !raw.sections.every(isBookSection)
  ) {
    throw new ServiceError(500, 'The saved book contents are damaged.');
  }
  return {
    slug: raw.slug,
    sections: raw.sections,
    ...(isObject(raw.anchorPages) ? { anchorPages: raw.anchorPages as Record<string, number> } : {})
  };
}

function decodeDocumentRow(row: Row, includeAbstract: boolean): DocumentInfo {
  const kindRaw = String(row.kind ?? '');
  if (!VALID_KINDS.has(kindRaw as DocumentInfo['kind'])) {
    throw new ServiceError(500, 'The document index is damaged.');
  }
  const doc: DocumentInfo = {
    id: String(row.id ?? ''),
    kind: kindRaw as DocumentInfo['kind'],
    title: String(row.title ?? ''),
    defaultPage: typeof row.default_page === 'number' ? row.default_page : 1,
    ...(row.is_sample === 1 ? { isSample: true } : {})
  };
  for (const [prop, col] of STR_COLS) {
    const val = optStr(row[col]);
    if (val) {
      doc[prop] = val;
    }
  }
  const abs = includeAbstract ? optStr(row.abstract) : undefined;
  if (abs) {
    doc.abstract = abs;
  }
  const authorList = parseStrArray(row.author_list_json);
  if (authorList.length) {
    doc.authorList = authorList;
  }
  if (typeof row.book_json === 'string' && row.book_json) {
    doc.book = parseBookInfo(JSON.parse(row.book_json));
  }
  const meta = decodeDocMetaFromRow(row);
  if (meta) {
    doc.meta = meta;
  }
  return doc;
}

export function bindDocMetaTuple(src: Record<string, unknown>): SQLInputValue[] {
  const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  const list = Array.isArray(src.authorList)
    ? src.authorList.filter((v): v is string => typeof v === 'string')
    : [];
  return [
    s(src.paperTitle),
    s(src.authors),
    list.length ? JSON.stringify(list) : null,
    s(src.venue),
    s(src.year),
    s(src.doi),
    s(src.publisher),
    s(src.abstract)
  ];
}

export const hasActiveDocument = (db: DatabaseSync, id: string): boolean =>
  Boolean(db.prepare('SELECT 1 FROM documents WHERE id=? AND deleted_at IS NULL').get(id));

export function getDocument(db: DatabaseSync, id: string): DocumentInfo {
  const row = db
    .prepare(`SELECT ${DOC_COLS},abstract FROM documents WHERE id=? AND deleted_at IS NULL`)
    .get(id);
  if (!row) {
    throw new ServiceError(404, 'This document has not been imported.');
  }
  const doc = decodeDocumentRow(row, true);
  if (id.startsWith('book-')) {
    if (doc.kind !== 'web' || !doc.book) {
      throw new ServiceError(500, 'The saved book contents are damaged.');
    }
    return doc;
  }
  if (doc.kind !== 'web') {
    return doc;
  }
  const content = db
    .prepare('SELECT paragraphs_json,layout_json FROM doc_web_content WHERE doc_id=?')
    .get(id);
  const paragraphs: unknown =
    typeof content?.paragraphs_json === 'string' ? JSON.parse(content.paragraphs_json) : null;
  if (!Array.isArray(paragraphs) || !paragraphs.every((p: unknown) => typeof p === 'string')) {
    throw new ServiceError(500, 'The saved article is damaged.');
  }
  doc.paragraphs = paragraphs;
  if (typeof content?.layout_json === 'string' && content.layout_json) {
    doc.articleLayout = JSON.parse(content.layout_json) as ArticleLayout;
  }
  return doc;
}

export const listActiveDocuments = (db: DatabaseSync): DocumentInfo[] =>
  db
    .prepare(
      `SELECT ${DOC_COLS} FROM documents WHERE deleted_at IS NULL ORDER BY is_sample DESC, created_at DESC`
    )
    .all()
    .map(row => decodeDocumentRow(row, false));

export interface UpsertDocumentOptions {
  fillMissingMeta?: DocMetadata;
  fillUrl?: string;
  webContent?: { paragraphs: string[]; articleLayout?: ArticleLayout };
}

export function upsertDocument(
  db: DatabaseSync,
  doc: DocumentInfo,
  opts?: UpsertDocumentOptions
): DocumentInfo {
  const web =
    opts?.webContent ??
    (doc.kind === 'web' && !doc.book && doc.paragraphs
      ? { paragraphs: doc.paragraphs, articleLayout: doc.articleLayout }
      : undefined);
  if (web) {
    db.prepare(
      'INSERT INTO doc_web_content(doc_id,paragraphs_json,layout_json) VALUES(?,?,?) ON CONFLICT(doc_id) DO UPDATE SET paragraphs_json=excluded.paragraphs_json,layout_json=COALESCE(excluded.layout_json,doc_web_content.layout_json)'
    ).run(
      doc.id,
      JSON.stringify(web.paragraphs),
      web.articleLayout ? JSON.stringify(web.articleLayout) : null
    );
  }
  const existing = db
    .prepare(`SELECT ${DOC_COLS},abstract,deleted_at FROM documents WHERE id=?`)
    .get(doc.id);
  if (!existing) {
    db.prepare(
      'INSERT INTO documents(id,kind,title,url,paper_title,authors,author_list_json,venue,year,doi,publisher,abstract,book_json,default_page,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).run(
      doc.id,
      doc.kind,
      doc.title,
      doc.url ?? null,
      ...bindDocMetaTuple({ ...doc }),
      doc.book ? JSON.stringify(doc.book) : null,
      doc.defaultPage ?? 1,
      doc.createdAt ?? new Date().toISOString()
    );
    return getDocument(db, doc.id);
  }
  const saved: Record<string, unknown> = { ...decodeDocumentRow(existing, true) };
  const patch = missingDocMeta(saved, opts?.fillMissingMeta ?? doc);
  const fillUrl = !saved.url ? (opts?.fillUrl ?? doc.url) : undefined;
  if (existing.deleted_at !== null || fillUrl || Object.keys(patch).length) {
    db.prepare(
      'UPDATE documents SET url=COALESCE(url,?),paper_title=?,authors=?,author_list_json=?,venue=?,year=?,doi=?,publisher=?,abstract=?,deleted_at=NULL,deleted_counts_json=NULL WHERE id=?'
    ).run(fillUrl ?? null, ...bindDocMetaTuple({ ...saved, ...patch }), doc.id);
  }
  return getDocument(db, doc.id);
}

function updateActiveDoc(db: DatabaseSync, setClause: string, params: SQLInputValue[]): void {
  const { changes } = db
    .prepare(`UPDATE documents SET ${setClause} WHERE id=? AND deleted_at IS NULL`)
    .run(...params);
  if (!changes) {
    throw new ServiceError(404, 'This document has not been imported.');
  }
}

export function renameDocument(db: DatabaseSync, id: string, title: string): DocumentInfo {
  updateActiveDoc(db, 'title=?', [title, id]);
  return getDocument(db, id);
}

export function updateDocumentMeta(
  db: DatabaseSync,
  id: string,
  input: Record<string, unknown>
): DocumentInfo {
  const saved: Record<string, unknown> = { ...getDocument(db, id) };
  applyMetaPatch(saved, input);
  updateActiveDoc(
    db,
    'paper_title=?,authors=?,author_list_json=?,venue=?,year=?,doi=?,publisher=?,abstract=?',
    [...bindDocMetaTuple(saved), id]
  );
  return getDocument(db, id);
}

export function writeDocumentMeta(db: DatabaseSync, docId: string, meta: DocMeta): DocMeta {
  updateActiveDoc(
    db,
    'status=?,starred=?,tags_json=?,last_opened_at=?,last_page=?,page_count=?,scroll_fraction=?',
    [
      meta.status,
      meta.starred ? 1 : 0,
      JSON.stringify(meta.tags),
      meta.lastOpenedAt ?? null,
      meta.lastPage ?? null,
      meta.pageCount ?? null,
      meta.scrollFraction ?? null,
      docId
    ]
  );
  return meta;
}
