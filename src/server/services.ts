import type { BulkImportItem, DocPageHit, DocumentInfo, GraphDirection } from '../shared/types.js';
import {
  classifyResourceKind,
  defaultResourceTitle,
  DOC_RESOURCE_KINDS,
  sanitizeResourceUrl,
  type DocResourceKind
} from '../shared/doc-resources.js';
import { resolveDocAbstract } from './doc-abstract.js';
import { buildCitationMetadata } from '../shared/citation-export.js';
import { exportBulkRefs, parseBulkRefs, type BulkRefFormat } from '../shared/citation-bulk.js';
import type { ResourceReader } from './academic-intake.js';
import { discoverDocResources, scheduleResourceDiscovery } from './doc-resources-discover.js';
import { bulkDeleteDocuments, bulkUpdateDocTriage, readBulkDocIds, suggestDocTags } from './doc-meta.js';
import { createTrashHandlers, deleteDocumentWithTrash } from './doc-trash.js';
import {
  addDocResource,
  listDocResources,
  pendingResourceCounts,
  removeDocResource,
  updateDocResourceStatus
} from './doc-resources-store.js';
import {
  exploreCitationGraph,
  readGraphPaperInput,
  resolveAcademicPaper,
  searchAcademicPapers,
  type GraphContext
} from './academic-graph.js';
import { saveGraphPaper } from './paper-save.js';
import { queryFieldTrends, queryTrendPapers, readTrendPapersInput, readTrendQueryInput } from './field-trends.js';
import { ensurePaperCards, runLibraryChat } from './library-chat.js';
import {
  bulkSetReviewCell,
  exportReviewTable,
  getReviewTable,
  rerankReviewDocs,
  runReviewExtraction,
  runReviewScreening,
  saveReviewTable,
  setReviewCell
} from './review-table.js';
import { clarifyDeepSearch, runDeepSearch } from './deep-search.js';
import { checkWatchlist, deleteWatchlist, listWatchlist, markWatchlistRead, saveWatchlist } from './watchlist.js';
import { analyzeCitations, reclassifyCitation, summarizeCitations } from './citation-stance.js';
import { PaperNotebooks } from './notebook.js';
import { installedObsidian, type ObsidianLauncher } from './obsidian-desktop.js';
import { publicResource } from './public-resource.js';
import { extractDocumentPages } from './pdf-text.js';
import { ReaderModel, type StreamOptions } from './reader-model.js';
import { PaperDiscussions } from './paper-discussion.js';
import { PdfOutlines } from './pdf-outline.js';
import { ReaderStore } from './reader-store.js';
import {
  deleteTopic,
  getDocPages,
  hasDocPages,
  listTopics,
  replaceDocPages,
  saveTopic,
  searchDocPagesFts
} from './research-store.js';
import { hostAttachments } from './region-image.js';
import {
  inputObject,
  isObject,
  mergeSettings,
  readArxivFormat,
  readQuestionModel,
  readTargetLanguage,
  ServiceError,
  single,
  stringValue,
  type Input,
  type ServiceResults
} from './service-types.js';
import { captureWebImport, captureWebOpen } from './capture-receipt.js';
import { cachedTranslationPages } from './translation-meta.js';
import { ZoteroLibrary } from './zotero.js';
import { Library } from './library.js';

export interface ServiceOptions {
  root: string;
  ctx?: unknown;
  fetchImpl?: typeof fetch;
  openObsidian?: ObsidianLauncher;
  library?: Library;
  store?: ReaderStore;
  readResource?: ResourceReader;
  autoDiscover?: boolean;
}
type Operation = keyof ServiceResults;
type Result = ServiceResults[Operation];
type Handlers = {
  [K in Operation]: (input: Input, options?: StreamOptions) => ServiceResults[K] | Promise<ServiceResults[K]>;
};
interface ServiceAction {
  <K extends Operation>(operation: K, payload?: unknown, options?: StreamOptions): Promise<ServiceResults[K]>;
  (operation: string, payload?: unknown, options?: StreamOptions): Promise<Result>;
}

export function createServices({
  root,
  ctx,
  fetchImpl = globalThis.fetch,
  openObsidian = installedObsidian(),
  library,
  store,
  readResource = publicResource,
  autoDiscover = false
}: ServiceOptions): ServiceAction {
  const database = store ?? new ReaderStore(root);
  const documents = library ?? new Library(root, readResource, id => database.deleteDocument(id));
  const resourceDeps = { root, library: documents, store: database, readResource };
  const scheduleDiscover = (doc: DocumentInfo) => {
    if (autoDiscover) scheduleResourceDiscovery(resourceDeps, doc, true);
  };
  const notebooks = new PaperNotebooks(database, documents, openObsidian);
  const model = new ReaderModel(ctx, fetchImpl);
  const discussions = new PaperDiscussions(database, model);
  const outlines = new PdfOutlines(documents, database, model);
  const zotero = () => new ZoteroLibrary(database.settings(), fetchImpl, database);
  const withDoc = async <T>(id: unknown, write: () => T): Promise<T> => {
    await documents.get(id);
    if (!documents.hasSync(id)) throw new ServiceError(404, 'Document not found.');
    return write();
  };
  const indexJobs = new Map<string, Promise<number>>();
  const indexDoc = (doc: DocumentInfo, force = false): Promise<number> => {
    const prior = indexJobs.get(doc.id);
    if (prior && !force) return prior;
    const job = (async () => {
      if (prior) await prior.catch(() => 0);
      if (!force && database.withDb(false, db => hasDocPages(db, doc.id))) return 0;
      const full = doc.kind === 'pdf' || doc.paragraphs || doc.abstract || doc.book ? doc : await documents.get(doc.id);
      const pdfBytes = full.kind === 'pdf' ? await documents.bytes(full.id) : undefined;
      const pages = await extractDocumentPages(
        full,
        pdfBytes,
        full.book ? page => documents.cachedSection(full, page) : undefined
      );
      if (!pages.length || !documents.hasSync(full.id)) return 0;
      return database.withDb(true, db => replaceDocPages(db, full.id, pages));
    })();
    indexJobs.set(doc.id, job);
    const clear = () => {
      if (indexJobs.get(doc.id) === job) indexJobs.delete(doc.id);
    };
    job.then(clear, clear);
    return job;
  };
  const listDocsWithMeta = async (): Promise<DocumentInfo[]> => {
    const docs = await documents.list(),
      metas = database.listDocMeta();
    return docs.map(doc => {
      const meta = metas.get(doc.id);
      return meta ? { ...doc, meta } : doc;
    });
  };
  const graphCtx = (docs: DocumentInfo[], signal?: AbortSignal): GraphContext => ({
    withDb: (w, run) => database.withDb(w, run),
    settings: database.settings(),
    fetchFn: fetchImpl,
    docs,
    signal
  });
  const translationTarget = (input: Input) => {
    const settings = database.settings();
    return {
      settings,
      target: input.targetLanguage === undefined ? settings.targetLanguage : readTargetLanguage(input.targetLanguage)
    };
  };
  const handlers = {
    'library.list': async () => ({ docs: await listDocsWithMeta() }),
    'library.get': async input => {
      const doc = await documents.get(input.id),
        meta = database.listDocMeta(doc.id).get(doc.id);
      return { doc: meta ? { ...doc, meta } : doc };
    },
    'library.abstract': input => resolveDocAbstract(input, { store: database, library: documents }),
    'library.rename': async input => ({ doc: await documents.rename(input.id, input.title) }),
    'library.updateMeta': async input => ({ doc: await documents.updateMeta(input) }),
    ...createTrashHandlers(resourceDeps),
    'library.bulkDelete': input =>
      bulkDeleteDocuments(
        { hasSync: id => documents.hasSync(id), delete: id => deleteDocumentWithTrash(resourceDeps, { docId: id }) },
        input.docIds
      ),
    'library.createAbstract': async input => {
      const doc = await documents.createAbstract(input);
      await indexDoc(doc, doc.kind === 'abstract').catch(() => 0);
      scheduleDiscover(doc);
      return { doc };
    },
    'library.importRefs': async input => {
      const text = stringValue(input.text, 'references text', 4 * 1024 * 1024, true, true);
      const format = input.format === undefined ? 'auto' : input.format;
      if (format !== 'auto' && format !== 'bibtex' && format !== 'ris' && format !== 'csv')
        throw new ServiceError(400, 'Choose BibTeX, RIS, CSV, or auto.');
      const tag = single(input.tag, 'tag', 40),
        parsed = parseBulkRefs(text, format);
      if (parsed.length > 500) throw new ServiceError(400, 'Import at most 500 references at once.');
      const before = new Set((await documents.list()).map(d => d.id)),
        seen = new Set<string>(),
        docs: DocumentInfo[] = [],
        items: BulkImportItem[] = [];
      let created = 0,
        existing = 0,
        skipped = 0;
      for (const entry of parsed) {
        try {
          const doc = await documents.createAbstract(entry),
            dup = before.has(doc.id) || seen.has(doc.id);
          if (dup) existing++;
          else created++;
          const extra = [...(entry.tags ?? []), ...(tag ? [tag] : [])];
          let meta = database.listDocMeta(doc.id).get(doc.id);
          if (extra.length)
            meta = database.updateDocTriage({
              docId: doc.id,
              tags: [...new Set([...(meta?.tags ?? []), ...extra])].slice(0, 50)
            });
          await indexDoc(doc, doc.kind === 'abstract').catch(() => 0);
          if (!seen.has(doc.id)) {
            seen.add(doc.id);
            docs.push(meta ? { ...doc, meta } : doc);
          }
          items.push({ label: entry.title, status: dup ? 'duplicate' : 'imported', docId: doc.id });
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
    },
    'library.exportRefs': async input => {
      const format = input.format;
      if (format !== 'bibtex' && format !== 'ris' && format !== 'csv')
        throw new ServiceError(400, 'Choose BibTeX, RIS, or CSV.');
      const filter = input.docIds === undefined ? undefined : new Set(readBulkDocIds(input.docIds, false));
      const listed = (await documents.list()).filter(d => !filter || filter.has(d.id)),
        metas = database.listDocMeta();
      const fullDocs = await Promise.all(
        listed.map(async d => {
          const full = d.id === 'pagedattention' ? d : await documents.get(d.id).catch(() => d),
            meta = metas.get(full.id);
          return meta ? { ...full, meta } : full;
        })
      );
      const incompleteAuthorIds = fullDocs.filter(d => buildCitationMetadata(d).incompleteAuthors).map(d => d.id);
      return {
        format: format as BulkRefFormat,
        filename: `paper-reader-library.${format === 'bibtex' ? 'bib' : format}`,
        content: exportBulkRefs(fullDocs, format),
        count: fullDocs.length,
        ...(incompleteAuthorIds.length ? { incompleteAuthorIds } : {})
      };
    },
    'library.progress.save': input => withDoc(input.docId, () => ({ meta: database.saveDocProgress(input) })),
    'library.triage': input => withDoc(input.docId, () => ({ meta: database.updateDocTriage(input) })),
    'library.bulkTriage': async input => {
      const validIds = new Set((await documents.list()).map(d => d.id));
      return database.withDb(true, db => bulkUpdateDocTriage(db, input, validIds));
    },
    'library.suggestTags': (input, options) =>
      suggestDocTags(input, { store: database, library: documents, model }, options),
    'library.search': async input => {
      const query = single(input.query, 'search query', 256);
      return { hits: query ? database.searchLibrary(query, await documents.list()) : [] };
    },
    'pages.index': async input => {
      if (input.force !== undefined && typeof input.force !== 'boolean')
        throw new ServiceError(400, 'Invalid force option.');
      const force = input.force === true;
      if (input.docId !== undefined) {
        const pages = await indexDoc(await documents.get(input.docId), force);
        return { indexed: pages > 0 ? 1 : 0, pages };
      }
      let indexed = 0,
        pages = 0;
      for (const doc of await documents.list()) {
        const count = await indexDoc(doc, force).catch(() => 0);
        if (count > 0) {
          indexed++;
          pages += count;
        }
      }
      return { indexed, pages };
    },
    'pages.search': async input => {
      const query = single(input.query, 'search query', 500);
      if (!query) return { hits: [] };
      const docIds = input.docIds === undefined ? undefined : readBulkDocIds(input.docIds, false);
      const limit = input.limit;
      if (
        limit !== undefined &&
        (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      ) {
        throw new ServiceError(400, 'Invalid search limit.');
      }
      const docs = await documents.list(),
        docMap = new Map(docs.map(d => [d.id, d]));
      for (const target of docIds
        ? docIds.map(id => docMap.get(id)).filter((d): d is DocumentInfo => Boolean(d))
        : docs)
        await indexDoc(target, false).catch(() => 0);
      const hits: DocPageHit[] = [];
      for (const hit of database.withDb(false, db => searchDocPagesFts(db, query, { docIds, limit }))) {
        const doc = docMap.get(hit.docId);
        if (doc) hits.push({ ...hit, docTitle: doc.title, docKind: doc.kind });
      }
      return { hits };
    },
    'topics.list': () => ({ topics: database.withDb(false, listTopics) }),
    'topics.save': input => ({ topic: database.withDb(true, db => saveTopic(db, input)) }),
    'topics.delete': input => database.withDb(true, db => deleteTopic(db, input.id)),
    'graph.resolve': async (input, options) => {
      const doc =
        !single(input.query, 'query', 500) && input.docId !== undefined ? await documents.get(input.docId) : undefined;
      const query = single(input.query, 'query', 500) || (doc ? doc.doi || doc.url || doc.paperTitle || doc.title : '');
      if (!query) throw new ServiceError(400, 'Enter a DOI, arXiv ID, or paper title.');
      return resolveAcademicPaper(query, graphCtx(await documents.list(), options?.signal));
    },
    'graph.search': async (input, options) => {
      if (input.limit !== undefined && (typeof input.limit !== 'number' || !Number.isFinite(input.limit)))
        throw new ServiceError(400, 'Invalid search limit.');
      return searchAcademicPapers(
        single(input.query, 'search query', 500),
        input.limit,
        graphCtx(await documents.list(), options?.signal)
      );
    },
    'graph.explore': async (input, options) => {
      if (!Array.isArray(input.seeds) || !input.seeds.length || input.seeds.length > 10)
        throw new ServiceError(400, 'Provide 1 to 10 seed papers.');
      const direction = input.direction;
      if (direction !== 'earlier' && direction !== 'later' && direction !== 'similar')
        throw new ServiceError(400, 'Choose earlier, later, or similar.');
      if (input.negativeSeeds !== undefined && (!Array.isArray(input.negativeSeeds) || input.negativeSeeds.length > 10))
        throw new ServiceError(400, 'Invalid negative seeds.');
      if (input.limit !== undefined && (typeof input.limit !== 'number' || !Number.isFinite(input.limit)))
        throw new ServiceError(400, 'Invalid graph limit.');
      return exploreCitationGraph(
        {
          seeds: input.seeds.map(s => single(s, 'seed paper', 500, true)),
          direction: direction as GraphDirection,
          negativeSeeds: input.negativeSeeds?.map(s => single(s, 'negative seed', 500, true)),
          limit: input.limit
        },
        graphCtx(await documents.list(), options?.signal)
      );
    },
    'graph.savePaper': async input => {
      const mode = input.mode === undefined ? 'auto' : input.mode === 'oa_pdf' ? 'oa-pdf' : input.mode;
      if (mode !== 'auto' && mode !== 'abstract' && mode !== 'oa-pdf')
        throw new ServiceError(400, 'Choose auto, abstract, or oa-pdf.');
      if (!isObject(input.paper)) throw new ServiceError(400, 'Invalid paper payload.');
      const topicTag = input.topicTag === undefined ? undefined : single(input.topicTag, 'topic tag', 40);
      const arxivFormat = input.arxivFormat === undefined ? undefined : readArxivFormat(input.arxivFormat);
      const saved = await saveGraphPaper(
        { paper: readGraphPaperInput(input.paper), mode, arxivFormat, topicTag },
        { library: documents, store: database, readResource, indexDoc, settings: database.settings() }
      );
      scheduleDiscover(saved.doc);
      return saved;
    },
    'trends.query': async (input, options) =>
      queryFieldTrends(readTrendQueryInput(input), graphCtx(await listDocsWithMeta(), options?.signal)),
    'trends.papers': async (input, options) =>
      queryTrendPapers(readTrendPapersInput(input), graphCtx(await listDocsWithMeta(), options?.signal)),
    'library.cards': (input, options) =>
      ensurePaperCards(input, { store: database, library: documents, model, indexDoc }, options),
    'library.chat': (input, options) =>
      runLibraryChat(input, { store: database, library: documents, model, indexDoc }, options),
    'review.get': input => getReviewTable(input, { store: database, library: documents, model, indexDoc }),
    'review.saveTable': input => saveReviewTable(input, { store: database, library: documents, model, indexDoc }),
    'review.screen': (input, options) =>
      runReviewScreening(input, { store: database, library: documents, model, indexDoc }, options),
    'review.extract': (input, options) =>
      runReviewExtraction(input, { store: database, library: documents, model, indexDoc }, options),
    'review.setCell': input => setReviewCell(input, { store: database, library: documents, model, indexDoc }),
    'review.bulkSetCell': input => bulkSetReviewCell(input, { store: database, library: documents, model, indexDoc }),
    'review.rerank': (input, options) =>
      rerankReviewDocs(input, { store: database, library: documents, model, indexDoc }, options),
    'review.export': input => exportReviewTable(input, { store: database, library: documents, model, indexDoc }),
    'deepSearch.clarify': (input, options) =>
      clarifyDeepSearch({ store: database, library: documents, model, fetchFn: fetchImpl }, input, options),
    'deepSearch.run': (input, options) =>
      runDeepSearch({ store: database, library: documents, model, fetchFn: fetchImpl }, input, undefined, options),
    'watchlist.list': () => listWatchlist({ store: database, library: documents, fetchFn: fetchImpl }),
    'watchlist.save': input => saveWatchlist(input, { store: database, library: documents, fetchFn: fetchImpl }),
    'watchlist.delete': input => deleteWatchlist(input, { store: database, library: documents, fetchFn: fetchImpl }),
    'watchlist.check': (input, options) =>
      checkWatchlist(input, { store: database, library: documents, fetchFn: fetchImpl }, options?.signal),
    'watchlist.markRead': input =>
      markWatchlistRead(input, { store: database, library: documents, fetchFn: fetchImpl }),
    'citations.analyze': (input, options) =>
      analyzeCitations({ store: database, library: documents, model, fetchFn: fetchImpl }, input, options),
    'citations.summary': input => summarizeCitations({ store: database, library: documents }, input),
    'citations.reclassify': input => reclassifyCitation({ store: database }, input),
    'doc.resources.list': input => {
      if (input.includeDismissed !== undefined && typeof input.includeDismissed !== 'boolean')
        throw new ServiceError(400, 'Invalid includeDismissed option.');
      if (input.docId === undefined)
        return { resources: [], backlinks: [], pendingCounts: database.withDb(false, pendingResourceCounts) };
      return database.withDb(false, db =>
        listDocResources(db, single(input.docId, 'document ID', 512, true), input.includeDismissed === true)
      );
    },
    'doc.resources.add': async input => {
      const docId = single(input.docId, 'document ID', 512, true);
      await documents.get(docId);
      const rawUrl = input.url === undefined ? '' : stringValue(input.url, 'resource URL', 4096);
      const cleanUrl = rawUrl ? (sanitizeResourceUrl(rawUrl) ?? undefined) : undefined;
      if (rawUrl && !cleanUrl) throw new ServiceError(400, 'Enter a valid HTTP(S) URL without embedded credentials.');
      const targetDocId =
        input.targetDocId === undefined || input.targetDocId === ''
          ? undefined
          : single(input.targetDocId, 'target document ID', 512, true);
      if (!cleanUrl && !targetDocId) throw new ServiceError(400, 'Provide a resource URL or a local library document.');
      if (targetDocId === docId) throw new ServiceError(400, 'Cannot link a document to itself.');
      const targetDoc = targetDocId ? await documents.get(targetDocId) : undefined;
      if (
        input.kind !== undefined &&
        (typeof input.kind !== 'string' || !DOC_RESOURCE_KINDS.includes(input.kind as DocResourceKind))
      )
        throw new ServiceError(400, 'Choose a valid resource kind.');
      const rawTitle = single(input.title, 'resource title', 200);
      const kind: DocResourceKind = input.kind
        ? (input.kind as DocResourceKind)
        : cleanUrl
          ? classifyResourceKind(cleanUrl, rawTitle)
          : /\.pptx?$/i.test(targetDoc?.title ?? '')
            ? 'slides'
            : 'other';
      const title =
        rawTitle ||
        (targetDoc ? (targetDoc.paperTitle || targetDoc.title).slice(0, 200) : defaultResourceTitle(cleanUrl!, kind));
      if (!documents.hasSync(docId)) throw new ServiceError(404, 'Document not found.');
      return {
        resource: database.withDb(
          true,
          db =>
            addDocResource(db, { docId, kind, title, url: cleanUrl, targetDocId, status: 'linked', source: 'manual' })
              .resource
        )
      };
    },
    'doc.resources.remove': input => ({
      removed: database.withDb(true, db => removeDocResource(db, single(input.id, 'resource ID', 128, true)))
    }),
    'doc.resources.update': input => {
      const id = single(input.id, 'resource ID', 128, true),
        status = input.status;
      if (status !== 'linked' && status !== 'dismissed')
        throw new ServiceError(400, 'Choose linked or dismissed status.');
      const resource = database.withDb(true, db => updateDocResourceStatus(db, id, status));
      if (!resource) throw new ServiceError(404, 'Linked resource not found.');
      return { resource };
    },
    'doc.resources.discover': async (input, options) =>
      discoverDocResources(resourceDeps, await documents.get(input.docId), {
        includeRemote: true,
        signal: options?.signal
      }),
    'web.import': input =>
      captureWebImport(
        {
          documents,
          readResource,
          indexDoc,
          scheduleDiscover,
          defaultArxivFormat: database.settings().arxivFormat,
          readArxivFormat
        },
        input
      ),
    'web.open': input =>
      captureWebOpen(
        {
          documents,
          readResource,
          indexDoc,
          scheduleDiscover,
          defaultArxivFormat: database.settings().arxivFormat,
          readArxivFormat
        },
        input
      ),
    'book.section': async input => ({ doc: await documents.bookSection(input.docId, input.page) }),
    'book.pages': async input => {
      const doc = await documents.get(input.docId);
      if (!doc.book) return { pages: [] };
      let pages = database.withDb(false, db => getDocPages(db, doc.id));
      if (pages.length < doc.book.sections.length) {
        await indexDoc(doc, true).catch(() => 0);
        pages = database.withDb(false, db => getDocPages(db, doc.id));
      }
      return { pages };
    },
    'translation.get': async input => {
      const { settings, target } = translationTarget(input),
        scope = await model.cacheScope(settings, target);
      return {
        translations: await documents.translations(input.docId, input.page, target, scope),
        engine: scope ? 'local' : 'online',
        cachedPages: await cachedTranslationPages(documents.root, input.docId, target, scope)
      };
    },
    'translation.page': async (input, options) => {
      if (input.force !== undefined && typeof input.force !== 'boolean')
        throw new ServiceError(400, 'Invalid force option.');
      const { settings, target } = translationTarget(input),
        scope = await model.cacheScope(settings, target);
      let engine: 'local' | 'online' = scope ? 'local' : 'online';
      const translations = await documents.translate(
        input.docId,
        input.page,
        input.blocks,
        async (blocks, documentKind) => {
          const out = await model.blocks(settings, { blocks, documentKind, targetLanguage: target }, options);
          engine = out.provider === 'local' ? 'local' : 'online';
          return out.translations;
        },
        target,
        input.force === true,
        options?.signal,
        scope
      );
      return {
        translations,
        engine,
        cachedPages: await cachedTranslationPages(documents.root, input.docId, target, scope)
      };
    },
    'article.capture.save': input => database.saveArticleCapture(input, hostAttachments(ctx)),
    'article.capture.get': input => database.articleCapture(input),
    'outline.get': input => outlines.get(input),
    'outline.generate': input => outlines.generate(input),
    'book.progress.get': input => ({ place: database.bookPosition(input.docId) }),
    'book.progress.save': input =>
      withDoc(input.docId, () => ({ place: database.saveBookPosition(input.docId, input.place) })),
    state: async () => {
      const { settings, ...entries } = database.state();
      return { ...entries, settings: await model.publicSettings(settings) };
    },
    'ai.selectModel': async input => {
      if (input.questionModel === undefined) throw new ServiceError(400, 'Choose a question model.');
      const selection = readQuestionModel(input.questionModel);
      if (selection) await model.selectedRoute(selection);
      return { questionModel: database.configure({ questionModel: selection ?? null }).questionModel };
    },
    'settings.save': async input => ({
      settings: await model.publicSettings(database.configure({ ...input, questionModel: undefined }))
    }),
    'ai.models': async () => ({ ...(await model.catalog()), selected: database.settings().questionModel }),
    'annotation.list': input => ({ annotations: database.listAnnotations(input) }),
    'annotation.save': input => ({ annotation: database.saveAnnotation(input) }),
    'annotation.delete': input => ({ deleted: database.deleteAnnotation(input) }),
    'note.save': input => notebooks.saveNote(input),
    'note.delete': input => notebooks.deleteNote(input),
    'notebook.get': input => notebooks.read(input),
    'notebook.write': input => notebooks.write(input),
    'notebook.open': input => notebooks.openOnDesktop(input),
    'vocab.save': input => ({ word: database.save('word', input) }),
    'vocab.delete': input => database.remove('word', input),
    'history.add': input => ({ entry: database.save('history', input) }),
    ai: (input, options) => discussions.passage(input, options),
    'chat.history': input => discussions.history(input),
    'chat.delete': input => discussions.delete(input),
    'chat.ask': (input, options) => discussions.ask(input, options),
    'chat.searchTerms': input => model.searchTerms(database.settings(), input),
    'ai.blocks': (input, options) => model.blocks(database.settings(), input, options),
    'obsidian.export': input => notebooks.export(input),
    'zotero.collections': input => zotero().collections(input),
    'zotero.browse': input => zotero().browse(input),
    'zotero.open': input => zotero().open(input, documents),
    'zotero.status': input => {
      const { zoteroMode, zoteroLibraryType, zoteroLibraryId, zoteroApiKey, clearZoteroKey } = input;
      const settings = mergeSettings(database.settings(), {
        zoteroMode,
        zoteroLibraryType,
        zoteroLibraryId,
        zoteroApiKey,
        clearZoteroKey
      });
      if (zoteroMode === 'web' && !settings.zoteroLibraryId) {
        return {
          mode: 'web',
          connected: false,
          access: 'none',
          detail: 'Enter a Zotero library ID for this Web connection.'
        };
      }
      return new ZoteroLibrary(settings, fetchImpl, database).status();
    },
    'zotero.link': input => zotero().link(input),
    'zotero.get': input => zotero().get(input),
    'zotero.search': input => zotero().search(input),
    'zotero.save': input => zotero().save(input)
  } satisfies Handlers;
  function supported(action: string): action is Operation {
    return Object.hasOwn(handlers, action);
  }
  function run<K extends Operation>(
    operation: K,
    payload?: unknown,
    options?: StreamOptions
  ): Promise<ServiceResults[K]>;
  function run(operation: string, payload?: unknown, options?: StreamOptions): Promise<Result>;
  async function run(operation: string, payload: unknown = {}, options?: StreamOptions): Promise<Result> {
    if (!supported(operation)) throw new ServiceError(404, 'Unknown Paper Reader operation.');
    return handlers[operation](inputObject(payload), options);
  }
  return run;
}
