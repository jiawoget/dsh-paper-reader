import { z } from 'zod';
import type { BulkImportItem, DocPageHit, DocumentInfo } from '../shared/types.js';
import {
  classifyResourceKind,
  defaultResourceTitle,
  DOC_RESOURCE_KINDS,
  sanitizeResourceUrl,
  type DocResourceKind
} from '../shared/doc-resources.js';
import { buildCitationMetadata } from '../shared/citation-export.js';
import type { BulkRefEntry } from '../shared/citation-bulk.js';
import { exportBulkRefs, parseBulkRefs } from './citation-bulk.js';
import type { ResourceReader } from './academic-intake.js';
import { captureWebImport, captureWebOpen } from './capture-receipt.js';
import { resolveDocAbstract } from './doc-abstract.js';
import {
  bulkDeleteDocuments,
  bulkUpdateDocTriage,
  readBulkDocIds,
  suggestDocTags
} from './doc-meta.js';
import { discoverDocResources } from './doc-resources-discover.js';
import {
  addDocResource,
  listDocResources,
  pendingResourceCounts,
  removeDocResource,
  updateDocResourceStatus
} from './doc-resources-store.js';
import { createTrashHandlers, deleteDocumentWithTrash } from './doc-trash.js';
import type { Library } from './library.js';
import type { ReaderModel, StreamOptions } from './reader-model.js';
import type { ReaderStore } from './reader-store.js';
import { getDocPages, searchDocPagesFts } from './research-store.js';
import {
  parseRpcInput,
  ServiceError,
  validated,
  zBoolFlag,
  zIntRange,
  zMultilineText,
  zOptionalSingleLine,
  zSingleLine,
  type Input
} from './rpc-schema.js';
import { readArxivFormat, single, stringValue, type PrivateSettings } from './service-types.js';
import { cachedTranslationPages } from './translation-meta.js';

function pageModel(translations: Record<string, string>, sources: Record<string, string>) {
  const values = new Set(Object.keys(translations).map(id => sources[id] ?? 'unknown'));
  return values.size > 1 ? 'mixed' : values.values().next().value;
}

export interface LibraryServiceRuntime {
  readonly database: ReaderStore;
  readonly documents: Library;
  readonly model: ReaderModel;
  readonly readResource: ResourceReader;
  readonly resourceDeps: {
    root: string;
    library: Library;
    store: ReaderStore;
    readResource: ResourceReader;
  };
  scheduleDiscover(doc: DocumentInfo): void;
  withDoc<T>(id: unknown, write: () => T): Promise<T>;
  indexDoc(doc: DocumentInfo, force?: boolean): Promise<number>;
  translationTarget(input: Input): { settings: PrivateSettings; target: string };
}

const importRefsSchema = z.object({
  text: zMultilineText('references text', 4 * 1024 * 1024, { required: true }),
  format: z
    .enum(['auto', 'bibtex', 'ris', 'csv'], { error: 'Choose BibTeX, RIS, CSV, or auto.' })
    .default('auto'),
  tag: zOptionalSingleLine('tag', 40)
});
const exportRefsSchema = z.object({
  format: z.enum(['bibtex', 'ris', 'csv'], { error: 'Choose BibTeX, RIS, or CSV.' }),
  docIds: z.unknown().optional()
});
const pagesSearchSchema = z.object({
  query: zOptionalSingleLine('search query', 500),
  docIds: z.unknown().optional(),
  limit: zIntRange(1, 200, 'Invalid search limit.').optional()
});
const docResourcesAddSchema = z.object({
  docId: zSingleLine('document ID', 512),
  url: z.unknown().optional(),
  targetDocId: z.preprocess(
    v => (v === '' ? undefined : v),
    zSingleLine('target document ID', 512).optional()
  ),
  kind: z.enum(DOC_RESOURCE_KINDS, { error: 'Choose a valid resource kind.' }).optional(),
  title: zOptionalSingleLine('resource title', 200)
});
const forceOptionSchema = zBoolFlag('Invalid force option.');

function inferResourceKind(
  requestedKind: DocResourceKind | undefined,
  cleanUrl: string | undefined,
  rawTitle: string,
  targetDoc: DocumentInfo | undefined
): DocResourceKind {
  if (requestedKind) {
    return requestedKind;
  }
  if (cleanUrl) {
    return classifyResourceKind(cleanUrl, rawTitle);
  }
  return /\.pptx?$/i.test(targetDoc?.title ?? '') ? 'slides' : 'other';
}

async function importSingleRef(
  rt: Pick<LibraryServiceRuntime, 'documents' | 'database' | 'indexDoc'>,
  entry: BulkRefEntry,
  tag: string,
  before: ReadonlySet<string>,
  seen: Set<string>
): Promise<{ dup: boolean; doc?: DocumentInfo; item: BulkImportItem }> {
  const doc = await rt.documents.createAbstract(entry);
  const dup = before.has(doc.id) || seen.has(doc.id);
  const extra = [...(entry.tags ?? []), ...(tag ? [tag] : [])];
  let meta = doc.meta;
  if (extra.length) {
    meta = rt.database.updateDocTriage({
      docId: doc.id,
      tags: [...new Set([...(meta?.tags ?? []), ...extra])].slice(0, 50)
    });
  }
  await rt.indexDoc(doc, doc.kind === 'abstract').catch(() => 0);
  let addedDoc: DocumentInfo | undefined;
  if (!seen.has(doc.id)) {
    seen.add(doc.id);
    addedDoc = meta ? { ...doc, meta } : doc;
  }
  return {
    dup,
    doc: addedDoc,
    item: { label: entry.title, status: dup ? 'duplicate' : 'imported', docId: doc.id }
  };
}

export function createLibraryHandlers(rt: LibraryServiceRuntime) {
  const { database, documents, model, readResource, resourceDeps, scheduleDiscover, indexDoc } = rt;
  const webDeps = () => ({
    documents,
    readResource,
    indexDoc,
    scheduleDiscover,
    defaultArxivFormat: database.settings().arxivFormat,
    readArxivFormat
  });

  return {
    'library.list': async () => ({ docs: await documents.list() }),
    'library.get': async (input: Input) => ({ doc: await documents.get(input.id) }),
    'library.abstract': (input: Input) =>
      resolveDocAbstract(input, { store: database, library: documents }),
    'library.rename': async (input: Input) => ({
      doc: await documents.rename(input.id, input.title)
    }),
    'library.updateMeta': async (input: Input) => ({ doc: await documents.updateMeta(input) }),
    ...createTrashHandlers(resourceDeps),
    'library.bulkDelete': (input: Input) =>
      bulkDeleteDocuments(
        {
          hasSync: id => documents.hasSync(id),
          isSampleSync: id => documents.isSampleSync(id),
          delete: id => deleteDocumentWithTrash(resourceDeps, { docId: id })
        },
        input.docIds
      ),
    'library.createAbstract': async (input: Input) => {
      const doc = await documents.createAbstract(input);
      await indexDoc(doc, doc.kind === 'abstract').catch(() => 0);
      scheduleDiscover(doc);
      return { doc };
    },
    'library.importRefs': validated(importRefsSchema, async ({ text, format, tag }) => {
      const parsed = parseBulkRefs(text, format);
      if (parsed.length > 500) {
        throw new ServiceError(400, 'Import at most 500 references at once.', 'INVALID_INPUT');
      }
      const before = new Set((await documents.list()).map(d => d.id));
      const seen = new Set<string>();
      const docs: DocumentInfo[] = [];
      const items: BulkImportItem[] = [];
      let created = 0;
      let existing = 0;
      let skipped = 0;
      for (const entry of parsed) {
        try {
          const outcome = await importSingleRef(rt, entry, tag, before, seen);
          if (outcome.dup) {
            existing++;
          } else {
            created++;
          }
          if (outcome.doc) {
            docs.push(outcome.doc);
          }
          items.push(outcome.item);
        } catch (error) {
          skipped++;
          items.push({
            label: entry.title,
            status: 'failed',
            reason: error instanceof Error ? error.message : 'Import failed.',
            entry
          });
        }
      }
      return { created, existing, skipped, docs, items };
    }),
    'library.exportRefs': validated(exportRefsSchema, async ({ format, docIds }) => {
      const filter = docIds === undefined ? undefined : new Set(readBulkDocIds(docIds, false));
      const listed = (await documents.list()).filter(d => !filter || filter.has(d.id));
      const fullDocs = await Promise.all(listed.map(d => documents.get(d.id).catch(() => d)));
      const incompleteAuthorIds = fullDocs
        .filter(d => buildCitationMetadata(d).incompleteAuthors)
        .map(d => d.id);
      return {
        format,
        filename: `paper-reader-library.${format === 'bibtex' ? 'bib' : format}`,
        content: exportBulkRefs(fullDocs, format),
        count: fullDocs.length,
        ...(incompleteAuthorIds.length ? { incompleteAuthorIds } : {})
      };
    }),
    'library.progress.save': (input: Input) => ({ meta: database.saveDocProgress(input) }),
    'library.triage': (input: Input) => ({ meta: database.updateDocTriage(input) }),
    'library.bulkTriage': (input: Input) =>
      database.withDb(true, db => bulkUpdateDocTriage(db, input)),
    'library.suggestTags': (input: Input, options?: StreamOptions) =>
      suggestDocTags(input, { store: database, library: documents, model }, options),
    'library.search': async (input: Input) => {
      const query = single(input.query, 'search query', 256);
      return { hits: query ? database.searchLibrary(query, await documents.list()) : [] };
    },
    'pages.index': async (input: Input) => {
      const force = parseRpcInput(forceOptionSchema, input.force);
      if (input.docId !== undefined) {
        const pages = await indexDoc(await documents.get(input.docId), force);
        return { indexed: pages > 0 ? 1 : 0, pages };
      }
      let indexed = 0;
      let pages = 0;
      for (const doc of await documents.list()) {
        const count = await indexDoc(doc, force).catch(() => 0);
        if (count > 0) {
          indexed++;
          pages += count;
        }
      }
      return { indexed, pages };
    },
    'pages.search': validated(pagesSearchSchema, async ({ query, docIds: rawDocIds, limit }) => {
      if (!query) {
        return { hits: [] };
      }
      const docIds = rawDocIds === undefined ? undefined : readBulkDocIds(rawDocIds, false);
      const docs = await documents.list();
      const docMap = new Map(docs.map(d => [d.id, d]));
      for (const target of docIds
        ? docIds.map(id => docMap.get(id)).filter((d): d is DocumentInfo => Boolean(d))
        : docs) {
        await indexDoc(target, false).catch(() => 0);
      }
      const hits: DocPageHit[] = [];
      for (const hit of database.withDb(false, db =>
        searchDocPagesFts(db, query, { docIds, limit })
      )) {
        const doc = docMap.get(hit.docId);
        if (doc) {
          hits.push({ ...hit, docTitle: doc.title, docKind: doc.kind });
        }
      }
      return { hits };
    }),
    'doc.resources.list': (input: Input) => {
      const includeDismissed = parseRpcInput(
        zBoolFlag('Invalid includeDismissed option.'),
        input.includeDismissed
      );
      if (input.docId === undefined) {
        return {
          resources: [],
          backlinks: [],
          pendingCounts: database.withDb(false, pendingResourceCounts)
        };
      }
      return database.withDb(false, db =>
        listDocResources(db, single(input.docId, 'document ID', 512, true), includeDismissed)
      );
    },
    'doc.resources.add': validated(
      docResourcesAddSchema,
      async ({ docId, url, targetDocId, kind: requestedKind, title: rawTitle }) => {
        await documents.get(docId);
        const rawUrl = url === undefined ? '' : stringValue(url, 'resource URL', 4096);
        const cleanUrl = rawUrl ? (sanitizeResourceUrl(rawUrl) ?? undefined) : undefined;
        if (rawUrl && !cleanUrl) {
          throw new ServiceError(
            400,
            'Enter a valid HTTP(S) URL without embedded credentials.',
            'RESOURCE_INVALID_URL'
          );
        }
        if (!cleanUrl && !targetDocId) {
          throw new ServiceError(
            400,
            'Provide a resource URL or a local library document.',
            'RESOURCE_TARGET_REQUIRED'
          );
        }
        if (targetDocId === docId) {
          throw new ServiceError(400, 'Cannot link a document to itself.', 'INVALID_INPUT');
        }
        const targetDoc = targetDocId ? await documents.get(targetDocId) : undefined;
        const kind = inferResourceKind(requestedKind, cleanUrl, rawTitle, targetDoc);
        const title =
          rawTitle ||
          (targetDoc
            ? (targetDoc.paperTitle || targetDoc.title).slice(0, 200)
            : defaultResourceTitle(cleanUrl!, kind));
        if (!documents.hasSync(docId)) {
          throw new ServiceError(404, 'Document not found.', 'DOC_NOT_FOUND');
        }
        return {
          resource: database.withDb(
            true,
            db =>
              addDocResource(db, {
                docId,
                kind,
                title,
                url: cleanUrl,
                targetDocId,
                status: 'linked',
                source: 'manual'
              }).resource
          )
        };
      }
    ),
    'doc.resources.remove': (input: Input) => ({
      removed: database.withDb(true, db =>
        removeDocResource(db, single(input.id, 'resource ID', 128, true))
      )
    }),
    'doc.resources.update': validated(
      z.object({
        id: zSingleLine('resource ID', 128),
        status: z.enum(['linked', 'dismissed'], { error: 'Choose linked or dismissed status.' })
      }),
      ({ id, status }) => {
        const resource = database.withDb(true, db => updateDocResourceStatus(db, id, status));
        if (!resource) {
          throw new ServiceError(404, 'Linked resource not found.');
        }
        return { resource };
      }
    ),
    'doc.resources.discover': async (input: Input, options?: StreamOptions) =>
      discoverDocResources(resourceDeps, await documents.get(input.docId), {
        includeRemote: true,
        signal: options?.signal
      }),
    'web.import': (input: Input) => captureWebImport(webDeps(), input),
    'web.open': (input: Input) => captureWebOpen(webDeps(), input),
    'book.section': async (input: Input) => ({
      doc: await documents.bookSection(input.docId, input.page)
    }),
    'book.pages': async (input: Input) => {
      const doc = await documents.get(input.docId);
      if (!doc.book) {
        return { pages: [] };
      }
      let pages = database.withDb(false, db => getDocPages(db, doc.id));
      if (pages.length < doc.book.sections.length) {
        await indexDoc(doc, true).catch(() => 0);
        pages = database.withDb(false, db => getDocPages(db, doc.id));
      }
      return { pages };
    },
    'translation.get': async (input: Input) => {
      const { settings, target } = rt.translationTarget(input);
      const scope = await model.cacheScope(settings, target);
      const active = documents.hasSync(input.docId);
      const sources: Record<string, string> = Object.create(null);
      const translations = await documents.translations(
        input.docId,
        input.page,
        target,
        scope,
        sources
      );
      return {
        translations,
        modelLabel: pageModel(translations, sources),
        engine: scope ? ('local' as const) : ('online' as const),
        cachedPages: active
          ? await cachedTranslationPages(documents.root, input.docId, target, scope)
          : 0
      };
    },
    'translation.page': async (input: Input, options?: StreamOptions) => {
      const force = parseRpcInput(forceOptionSchema, input.force);
      const { settings, target } = rt.translationTarget(input);
      const scope = await model.cacheScope(settings, target);
      const sources: Record<string, string> = Object.create(null);
      let batchModel = 'unknown';
      let engine: 'local' | 'online' = scope ? 'local' : 'online';
      const translations = await documents.translate(
        input.docId,
        input.page,
        input.blocks,
        async (blocks, documentKind, literals) => {
          const out = await model.blocks(
            settings,
            { blocks, documentKind, targetLanguage: target },
            options,
            literals
          );
          engine = out.provider === 'local' ? 'local' : 'online';
          batchModel = engine + ':' + (out.actualModel || 'unknown');
          return out.translations;
        },
        target,
        force,
        options?.signal,
        scope,
        sources,
        () => batchModel
      );
      return {
        translations,
        modelLabel: pageModel(translations, sources),
        engine,
        cachedPages: await cachedTranslationPages(documents.root, input.docId, target, scope)
      };
    }
  };
}
