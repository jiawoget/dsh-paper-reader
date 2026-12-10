import { mkdir, readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { shouldShardArticle } from '../shared/doc-sharding.js';
import {
  DEFAULT_TARGET_LANGUAGE,
  findTargetLanguagePreset,
  parseTargetLanguage,
  targetsSimplifiedChinese
} from '../shared/languages.js';
import { openStaxLocation, openStaxUrl, type OpenStaxLocation } from '../shared/openstax.js';
import type {
  DocMetadata,
  DocPageRecord,
  DocumentInfo,
  OpenDocument,
  ReaderBlock
} from '../shared/types.js';
import {
  articleLiterals,
  retainsArticleLiterals,
  articleUrl,
  type ArticleLayout,
  type WebArticle
} from '../shared/web-article.js';
import {
  hasInflatedWordTranslation,
  hasDecoderRepetition,
  translationQualityError
} from '../shared/translation-quality.js';
import { attachPdfToRecord, createAbstractRecord, writeAtomic } from './abstract-library.js';
import { readArticleLayout } from './article-layout.js';
import { importShardedWebArticle } from './book-import.js';
import {
  getDocument,
  hasActiveDocument,
  isSampleDoc,
  listActiveDocuments,
  renameDocument,
  updateDocumentMeta,
  upsertDocument,
  type UpsertDocumentOptions
} from './doc-catalog.js';
import { cascadeDeleteDocRows, removeDocBlobs } from './doc-trash.js';
import { fail, hash, isFsError, isRecord, PDF_LIMIT, sample, writeOnce } from './library-base.js';
import { sanitizeDocMeta } from './library-meta.js';
import { parseOpenStaxPage, publishedEntry, type ReadBookResource } from './openstax.js';
import { publicResource } from './public-resource.js';
import { ReaderStore } from './reader-store.js';
import { zDocId } from './rpc-schema.js';

export { fail, isRecord, PDF_LIMIT, sample };
const sampleDigest = '55b3b324d779a67c59dac2519445e3b07c14e6ff5c656fadb47a3d7b5997469e';
export function translationCacheSlug(targetLanguage: unknown = DEFAULT_TARGET_LANGUAGE): string {
  const parsed = parseTargetLanguage(targetLanguage);
  if (!parsed.ok) {
    fail(parsed.error, 400);
  }
  const preset = findTargetLanguagePreset(parsed.value);
  if (preset) {
    return preset.slug;
  }
  const normalized = parsed.value.normalize('NFC').toLowerCase();
  const ascii = normalized
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return 'custom-' + (ascii ? ascii + '-' : '') + hash(normalized).slice(0, 16);
}
const validDocId = (id: unknown): id is string => zDocId.safeParse(id).success;

type Translate = (
  blocks: ReaderBlock[],
  documentKind: DocumentInfo['kind'],
  literals: Record<string, string[]>
) => Promise<Record<string, string>>;
type ArticleImage = { type: string; bytes: Buffer };
const pictureType = /^image\/(png|jpeg|gif|webp|avif|svg\+xml|bmp|x-icon)$/;

function readCachedModels(data: unknown, sources?: Record<string, string>) {
  if (isRecord(data) && isRecord(data['/models'])) {
    if (sources) {
      for (const [id, value] of Object.entries(data['/models'])) {
        if (typeof value === 'string' && Object.hasOwn(data, id)) {
          sources[id] = value;
        }
      }
    }
    delete data['/models'];
  }
}

export class Library {
  private readonly directory: string;
  private readonly translationDir: string;
  private readonly imageDir: string;
  private readonly imageJobs = new Map<string, Promise<ArticleImage>>();
  private readonly jobs = new Map<string, Promise<Record<string, string>>>();
  private readonly bookJobs = new Map<string, Promise<DocumentInfo>>();
  private storeInstance?: ReaderStore;
  constructor(
    readonly root: string,
    private readonly readBook: ReadBookResource = publicResource,
    private readonly onDelete?: (id: string) => void,
    store?: ReaderStore
  ) {
    this.directory = path.join(root, 'documents');
    this.translationDir = path.join(root, 'translations');
    this.imageDir = path.join(root, 'article-images');
    this.storeInstance = store;
  }
  private db(): ReaderStore {
    this.storeInstance ??= new ReaderStore(this.root);
    return this.storeInstance;
  }
  storeCatalog(
    doc: DocumentInfo,
    webContent?: { paragraphs: string[]; articleLayout?: ArticleLayout },
    opts?: Omit<UpsertDocumentOptions, 'webContent'>
  ): DocumentInfo {
    return this.db().withDb(true, db =>
      upsertDocument(db, doc, { ...opts, ...(webContent ? { webContent } : {}) })
    );
  }
  hasSync(id: unknown): boolean {
    return validDocId(id) && this.db().withDb(false, db => hasActiveDocument(db, id));
  }
  isSampleSync(id: unknown): boolean {
    return typeof id === 'string' && this.db().withDb(false, db => isSampleDoc(db, id));
  }
  async get(id: unknown): Promise<DocumentInfo> {
    if (!validDocId(id)) {
      fail('Invalid document ID.', 404, 'DOC_NOT_FOUND');
    }
    return this.db().withDb(false, db => getDocument(db, id));
  }
  async list(): Promise<DocumentInfo[]> {
    return this.db().withDb(false, listActiveDocuments);
  }
  async rename(id: unknown, title: unknown): Promise<DocumentInfo> {
    if (this.isSampleSync(id)) {
      fail('The bundled sample paper cannot be renamed.', 400, 'DOC_PROTECTED');
    }
    const nextTitle = typeof title === 'string' ? title.trim().slice(0, 250) : '';
    if (!nextTitle) {
      fail('A document title is required.', 400, 'INVALID_INPUT');
    }
    if (!validDocId(id)) {
      fail('Invalid document ID.', 404, 'DOC_NOT_FOUND');
    }
    return this.db().withDb(true, db => renameDocument(db, id, nextTitle));
  }
  async updateMeta(input: unknown): Promise<DocumentInfo> {
    if (!isRecord(input)) {
      fail('Invalid metadata payload.', 400, 'INVALID_INPUT');
    }
    if (this.isSampleSync(input.id)) {
      fail('The bundled sample paper metadata cannot be edited.', 400, 'DOC_PROTECTED');
    }
    if (!validDocId(input.id)) {
      fail('Invalid document ID.', 404, 'DOC_NOT_FOUND');
    }
    const docId = input.id;
    return this.db().withDb(true, db => updateDocumentMeta(db, docId, input));
  }
  async delete(id: unknown): Promise<{ id: string; deleted: boolean }> {
    if (this.isSampleSync(id)) {
      fail('The bundled sample paper cannot be deleted.', 400, 'DOC_PROTECTED');
    }
    if (!validDocId(id)) {
      fail('Invalid document ID.', 404, 'DOC_NOT_FOUND');
    }
    const existed = this.db().withDb(true, db => {
      const present = Boolean(db.prepare('SELECT 1 FROM documents WHERE id=?').get(id));
      cascadeDeleteDocRows(db, id);
      return present;
    });
    await removeDocBlobs(this.root, id);
    this.onDelete?.(id);
    return { id, deleted: existed };
  }
  private bookJob(key: string, start: () => Promise<DocumentInfo>): Promise<DocumentInfo> {
    const pending = this.bookJobs.get(key);
    if (pending) {
      return pending;
    }
    const job = start().finally(() => this.bookJobs.delete(key));
    this.bookJobs.set(key, job);
    return job;
  }
  private sectionFile(id: string, slug: string): string {
    return path.join(this.directory, 'book-sections', id, hash(slug) + '.json');
  }
  /** Export uses only already-imported material, even when the publisher is offline. */
  cachedSection(
    doc: DocumentInfo,
    page: number
  ): Pick<DocumentInfo, 'paragraphs' | 'articleLayout'> | undefined {
    const section = doc.book?.sections[page - 1];
    if (!section) {
      return;
    }
    try {
      return JSON.parse(readFileSync(this.sectionFile(doc.id, section.slug), 'utf8'));
    } catch (error) {
      if (!isFsError(error, 'ENOENT')) {
        throw error;
      }
    }
    return undefined;
  }
  pdfFile(doc: DocumentInfo): string {
    if (doc.kind !== 'pdf' || !validDocId(doc.id)) {
      fail('This document has no saved PDF.');
    }
    if (doc.id !== sample.id) {
      return path.join(this.directory, doc.id + '.pdf');
    }
    const bundled = fileURLToPath(new URL('../web/assets/pagedattention.pdf', import.meta.url));
    return existsSync(bundled)
      ? bundled
      : fileURLToPath(new URL('../../public/assets/pagedattention.pdf', import.meta.url));
  }
  private async saveSection(file: string, article: WebArticle): Promise<void> {
    await mkdir(path.dirname(file), { recursive: true });
    await writeOnce(
      file,
      JSON.stringify({ paragraphs: article.paragraphs, articleLayout: article.articleLayout })
    );
  }
  async openBook(location: OpenStaxLocation): Promise<OpenDocument> {
    const url = openStaxUrl(location.book);
    const id = 'book-' + hash(url);
    const doc = await this.bookJob(id, async () => {
      try {
        return await this.get(id);
      } catch (error) {
        if (!isRecord(error) || error.status !== 404) {
          throw error;
        }
      }
      const section = location.section ?? (await publishedEntry(location.book, this.readBook));
      const source = await this.readBook(openStaxUrl(location.book, section), 'document');
      const { article, catalog } = parseOpenStaxPage(
        source.bytes.toString('utf8'),
        location.book,
        section,
        true,
        location.section ? undefined : section
      );
      if (!catalog || !catalog.book.sections.some(item => item.slug === section)) {
        fail('This section is missing from the OpenStax table of contents.', 502);
      }
      // Publish the catalog only after the requested section is on disk.
      await this.saveSection(this.sectionFile(id, section), article);
      return this.storeCatalog({
        ...catalog,
        kind: 'web',
        id,
        url,
        venue: 'OpenStax',
        createdAt: new Date().toISOString()
      });
    });
    if (!location.section) {
      return { doc };
    }
    const page = (doc.book?.sections.findIndex(item => item.slug === location.section) ?? -1) + 1;
    if (!page) {
      fail('This section is not in the saved OpenStax table of contents.', 404);
    }
    const loaded = await this.readSection(doc, page);
    const fragment = location.fragment;
    const anchor =
      fragment &&
      Object.entries(loaded.articleLayout ?? {}).find(([, block]) =>
        block.ids?.includes(fragment)
      )?.[0];
    return { doc: loaded, page, ...(anchor ? { anchor } : {}) };
  }
  async bookSection(id: unknown, page: unknown): Promise<DocumentInfo> {
    return this.readSection(await this.get(id), page);
  }
  private async readSection(
    doc: DocumentInfo,
    page: unknown,
    cachedOnly = false
  ): Promise<DocumentInfo> {
    const book = doc.book;
    if (
      !book ||
      typeof page !== 'number' ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > book.sections.length
    ) {
      fail('Unknown book section.', 404);
    }
    const section = book.sections[page - 1];
    const file = this.sectionFile(doc.id, section.slug);
    const read = async (): Promise<DocumentInfo> => {
      const saved: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (
        !isRecord(saved) ||
        !Array.isArray(saved.paragraphs) ||
        !saved.paragraphs.every((p: unknown) => typeof p === 'string') ||
        !isRecord(saved.articleLayout)
      ) {
        fail('The saved book section is damaged.', 500);
      }
      return {
        ...doc,
        sectionPage: page,
        ...(section.url ? { url: section.url } : {}),
        paragraphs: saved.paragraphs,
        articleLayout: saved.articleLayout as DocumentInfo['articleLayout']
      };
    };
    if (cachedOnly) {
      try {
        return await read();
      } catch (error) {
        if (isFsError(error, 'ENOENT')) {
          fail('This section has not been opened yet.', 404);
        }
        throw error;
      }
    }
    return this.bookJob(file, async () => {
      try {
        return await read();
      } catch (error) {
        if (!isFsError(error, 'ENOENT')) {
          throw error;
        }
      }
      if (!openStaxLocation(doc.url)) {
        fail('This saved book section is missing.', 404);
      }
      const source = await this.readBook(openStaxUrl(book.slug, section.slug), 'document');
      const { article } = parseOpenStaxPage(
        source.bytes.toString('utf8'),
        book.slug,
        section.slug,
        false
      );
      await this.saveSection(file, article);
      return read();
    });
  }
  async importWeb(input: unknown): Promise<DocumentInfo> {
    return (await this.importWebDocument(input)).doc;
  }
  async importWebDocument(input: unknown): Promise<OpenDocument> {
    if (!isRecord(input) || typeof input.url !== 'string' || !URL.canParse(input.url)) {
      fail('A valid article URL is required.', 400, 'RESOURCE_INVALID_URL');
    }
    const book = openStaxLocation(input.url);
    if (book) {
      return this.openBook(book);
    }
    const url = new URL(input.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      fail('Only HTTP and HTTPS articles are supported.', 400, 'RESOURCE_INVALID_URL');
    }
    const raw = input.paragraphs;
    if (
      !Array.isArray(raw) ||
      raw.length > 25_000 ||
      !raw.every((p: unknown): p is string => typeof p === 'string')
    ) {
      fail('Invalid article paragraphs.', 400, 'INVALID_INPUT');
    }
    const structured = input.articleLayout !== undefined;
    const paragraphs = structured ? raw : raw.map(p => p.trim()).filter(Boolean);
    if (structured && paragraphs.some(p => !p.trim())) {
      fail('Invalid article paragraphs.', 400, 'INVALID_INPUT');
    }
    if (!paragraphs.length) {
      fail('The article is empty or too long.', 400, 'RESOURCE_UNREADABLE');
    }
    if (shouldShardArticle({ paragraphs })) {
      return importShardedWebArticle(this, input, url, paragraphs);
    }
    url.hash = '';
    const id = 'web-' + hash(JSON.stringify([url.href, paragraphs]));
    const layout = structured ? readArticleLayout(input.articleLayout, paragraphs) : undefined;
    const cleanMeta = sanitizeDocMeta(input);
    const doc = this.storeCatalog(
      {
        kind: 'web',
        id,
        url: url.href,
        title:
          typeof input.title === 'string' && input.title.trim()
            ? input.title.trim().slice(0, 250)
            : url.hostname,
        ...cleanMeta,
        createdAt: new Date().toISOString(),
        defaultPage: 1,
        paragraphs,
        ...(layout ? { articleLayout: layout } : {})
      },
      { paragraphs, ...(layout ? { articleLayout: layout } : {}) },
      { fillMissingMeta: cleanMeta, fillUrl: url.href }
    );
    return { doc };
  }
  async importPdf(
    title: string,
    bytes: Buffer,
    url?: string,
    meta?: DocMetadata
  ): Promise<DocumentInfo> {
    if (bytes.length > PDF_LIMIT || !bytes.subarray(0, 1024).includes('%PDF-')) {
      fail('Choose a valid PDF of up to 80 MB.', 400, 'PDF_INVALID');
    }
    const digest = hash(bytes);
    if (digest === sampleDigest) {
      return this.get(sample.id);
    }
    const id = 'pdf-' + digest;
    const safeUrl = articleUrl(url)?.href;
    const cleanMeta = meta ? sanitizeDocMeta({ ...meta }) : {};
    await mkdir(this.directory, { recursive: true });
    await writeOnce(path.join(this.directory, id + '.pdf'), bytes);
    return this.storeCatalog(
      {
        id,
        kind: 'pdf',
        title: title.trim().slice(0, 250) || 'Document.pdf',
        ...(safeUrl ? { url: safeUrl } : {}),
        ...cleanMeta,
        createdAt: new Date().toISOString(),
        defaultPage: 1
      },
      undefined,
      { fillMissingMeta: cleanMeta, fillUrl: safeUrl }
    );
  }
  async createAbstract(input: unknown): Promise<DocumentInfo> {
    return createAbstractRecord(this.db(), input);
  }
  async attachPdf(
    id: unknown,
    bytes: Buffer
  ): Promise<{ doc: DocumentInfo; pages: DocPageRecord[] }> {
    return attachPdfToRecord(this.directory, this.db(), await this.get(id), bytes, PDF_LIMIT);
  }
  async bytes(id: unknown): Promise<Buffer> {
    const doc = await this.get(id);
    if (doc.kind !== 'pdf') {
      fail('This document has no saved PDF.');
    }
    return readFile(this.pdfFile(doc));
  }
  async articleImage(
    id: unknown,
    anchor: unknown,
    download: (url: string) => Promise<ArticleImage>,
    page?: number
  ): Promise<ArticleImage> {
    if (
      !validDocId(id) ||
      !/^(?:web|book)-/.test(id) ||
      typeof anchor !== 'string' ||
      !/^p-[1-9]\d{0,3}$/.test(anchor)
    ) {
      fail('Unknown article illustration.', 404);
    }
    const book = id.startsWith('book-');
    if (book && (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1)) {
      fail('A book illustration needs its section number.', 404);
    }
    if (!this.hasSync(id)) {
      fail('This document has not been imported.', 404, 'DOC_NOT_FOUND');
    }
    const directory = book
      ? path.join(this.imageDir, id, String(page))
      : path.join(this.imageDir, id);
    const file = path.join(directory, anchor);
    const read = async (): Promise<ArticleImage> => {
      const saved = await readFile(file);
      const end = saved.indexOf(10);
      const type = end > 0 && end < 40 ? saved.toString('ascii', 0, end) : '';
      if (!pictureType.test(type)) {
        fail('The saved illustration is damaged.', 500);
      }
      return { type, bytes: saved.subarray(end + 1) };
    };
    try {
      return await read();
    } catch (error) {
      if (!isFsError(error, 'ENOENT')) {
        throw error;
      }
    }
    const pending = this.imageJobs.get(file);
    if (pending) {
      return pending;
    }
    const job = (async () => {
      const metadata = await this.get(id);
      const doc = book ? await this.readSection(metadata, page, true) : metadata;
      const url = doc.articleLayout?.[anchor]?.image?.url;
      if (!url || !articleUrl(url)) {
        fail('This illustration is not part of the saved article.', 404);
      }
      const picture = await download(url);
      if (!pictureType.test(picture.type) || !picture.bytes.length) {
        fail('The website did not return an illustration.', 415);
      }
      await mkdir(directory, { recursive: true });
      // The MIME and image become visible together. A second reader can only see the complete original.
      await writeOnce(
        file,
        Buffer.concat([Buffer.from(picture.type + '\n', 'ascii'), picture.bytes])
      );
      return read();
    })();
    this.imageJobs.set(file, job);
    try {
      return await job;
    } finally {
      this.imageJobs.delete(file);
    }
  }
  private pageFile(
    id: unknown,
    page: unknown,
    targetLanguage: unknown = DEFAULT_TARGET_LANGUAGE,
    cacheScope = ''
  ): string {
    if (
      !validDocId(id) ||
      typeof page !== 'number' ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 100000
    ) {
      fail('Invalid document or page number.');
    }
    if (cacheScope && !/^[a-z0-9_-]{1,48}$/.test(cacheScope)) {
      fail('Invalid translation cache scope.');
    }
    const slug = [translationCacheSlug(targetLanguage), cacheScope].filter(Boolean).join('-');
    return slug
      ? path.join(this.translationDir, id, slug, page + '.json')
      : path.join(this.translationDir, id, page + '.json');
  }
  async translations(
    id: unknown,
    page: unknown,
    targetLanguage: unknown = DEFAULT_TARGET_LANGUAGE,
    cacheScope = '',
    sources?: Record<string, string>
  ): Promise<Record<string, string>> {
    const file = this.pageFile(id, page, targetLanguage, cacheScope);
    if (!this.hasSync(id)) {
      return {};
    }
    const chinese = typeof targetLanguage === 'string' && targetsSimplifiedChinese(targetLanguage);
    try {
      const data: unknown = JSON.parse(await readFile(file, 'utf8'));
      readCachedModels(data, sources);
      if (!isRecord(data) || !Object.values(data).every(v => typeof v === 'string')) {
        fail('The translation cache is damaged.', 500);
      }
      const translations = data as Record<string, string>;
      if (typeof id === 'string' && /^(?:web|book)-/.test(id)) {
        if (Object.values(translations).some(value => value.length >= 128)) {
          const doc = await this.get(id);
          const content =
            doc.book && typeof page === 'number' ? this.cachedSection(doc, page) : doc;
          return Object.fromEntries(
            Object.entries(translations).filter(([key, text]) => {
              const index = /^p-(\d+)$/.exec(key)?.[1];
              const source = index && content?.paragraphs?.[Number(index) - 1];
              return !source || !hasInflatedWordTranslation(source, text);
            })
          );
        }
        return translations;
      }
      if (!chinese) {
        return translations;
      }
      return Object.fromEntries(
        Object.entries(translations).filter(([, text]) => !hasDecoderRepetition(text))
      );
    } catch (error) {
      if (isFsError(error, 'ENOENT')) {
        return {};
      }
      throw error;
    }
  }
  async translate(
    id: unknown,
    page: unknown,
    input: unknown,
    translate: Translate,
    targetLanguage: unknown = DEFAULT_TARGET_LANGUAGE,
    force = false,
    signal?: AbortSignal,
    cacheScope = '',
    sources: Record<string, string> = Object.create(null),
    batchSource?: () => string
  ): Promise<Record<string, string>> {
    if (signal?.aborted) {
      fail('Request canceled.', 499, 'REQUEST_ABORTED');
    }
    const doc = await this.get(id);
    const file = this.pageFile(id, page, targetLanguage, cacheScope);
    const checkChineseQuality =
      doc.kind === 'pdf' &&
      typeof targetLanguage === 'string' &&
      targetsSimplifiedChinese(targetLanguage);
    if (!Array.isArray(input) || !input.length) {
      fail('No translatable paragraphs or page too long.', 400, 'INVALID_INPUT');
    }
    if (input.length > 4000) {
      fail('No translatable paragraphs or page too long.', 400, 'RESOURCE_TOO_LARGE');
    }
    const seen = new Set<string>();
    const blocks = input.map((b: unknown): ReaderBlock => {
      if (
        !isRecord(b) ||
        typeof b.id !== 'string' ||
        !/^[\w.:-]{1,120}$/.test(b.id) ||
        ['__proto__', 'prototype', 'constructor'].includes(b.id) ||
        seen.has(b.id) ||
        typeof b.text !== 'string' ||
        !b.text.trim() ||
        b.text.length > 24000
      ) {
        fail('Invalid paragraph format.');
      }
      seen.add(b.id);
      return { id: b.id, text: b.text };
    });
    const content = doc.book && typeof page === 'number' ? this.cachedSection(doc, page) : doc;
    const literals: Record<string, string[]> = Object.create(null);
    for (const block of blocks) {
      const index = /^p-(\d+)$/.exec(block.id)?.[1];
      if (!index || content?.paragraphs?.[Number(index) - 1] !== block.text) {
        continue;
      }
      const terms = articleLiterals(content.articleLayout?.[block.id], block.text);
      if (terms.length) {
        literals[block.id] = terms;
      }
    }
    const validateLiterals = (value: string, terms: string[] = []) => {
      if (!retainsArticleLiterals(value, terms)) {
        fail('The model omitted a literal from the source.', 502, 'TRANSLATION_QUALITY_FAILED');
      }
    };
    const saveBatch = async (
      batch: ReaderBlock[],
      translated: Record<string, string>,
      result: Record<string, string>
    ) => {
      for (const { id: key, text } of batch) {
        if (!Object.hasOwn(translated, key) || !translated[key]?.trim()) {
          fail(
            'The model omitted a paragraph. Retry to resume the translation.',
            502,
            'TRANSLATION_INCOMPLETE'
          );
        }
        validateLiterals(translated[key], literals[key]);
        const problem = checkChineseQuality && translationQualityError(text, translated[key]);
        if (problem) {
          fail(problem, 502, 'TRANSLATION_QUALITY_FAILED');
        }
        result[key] = translated[key];
        if (batchSource) {
          sources[key] = batchSource();
        } else {
          delete sources[key];
        }
      }
      await writeAtomic(
        file,
        JSON.stringify(Object.keys(sources).length ? { ...result, '/models': sources } : result)
      );
    };
    const previous = this.jobs.get(file);
    const job = (async () => {
      if (previous) {
        await previous.catch(() => undefined);
      }
      if (signal?.aborted) {
        fail('Request canceled.', 499, 'REQUEST_ABORTED');
      }
      const result = await this.translations(id, page, targetLanguage, cacheScope, sources);
      const pending = force
        ? blocks
        : blocks.filter(
            b =>
              !Object.hasOwn(result, b.id) ||
              !result[b.id]?.trim() ||
              !retainsArticleLiterals(result[b.id], literals[b.id] ?? []) ||
              (checkChineseQuality && translationQualityError(b.text, result[b.id]))
          );
      await mkdir(path.dirname(file), { recursive: true });
      for (let i = 0; i < pending.length; i += 12) {
        if (signal?.aborted) {
          fail('Request canceled.', 499, 'REQUEST_ABORTED');
        }
        const batch = pending.slice(i, i + 12);
        const translated = await translate(batch, doc.kind, literals);
        await saveBatch(batch, translated, result);
      }
      return result;
    })();
    this.jobs.set(file, job);
    try {
      return await job;
    } finally {
      if (this.jobs.get(file) === job) {
        this.jobs.delete(file);
      }
    }
  }
}
