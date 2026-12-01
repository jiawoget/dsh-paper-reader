import type { DocumentInfo } from '../shared/types.js';
import type { GraphContext } from './academic-graph.js';
import type { ResourceReader } from './academic-intake.js';
import { buildDiagnosticsSummary } from './diagnostics.js';
import { scheduleResourceDiscovery } from './doc-resources-discover.js';
import { Library } from './library.js';
import { PaperNotebooks } from './notebook.js';
import { installedObsidian, type ObsidianLauncher } from './obsidian-desktop.js';
import { PaperDiscussions } from './paper-discussion.js';
import { PdfOutlines } from './pdf-outline.js';
import { extractDocumentPages } from './pdf-text.js';
import { publicResource } from './public-resource.js';
import { ReaderModel, type StreamOptions } from './reader-model.js';
import { ReaderStore } from './reader-store.js';
import { hostAttachments } from './region-image.js';
import { hasDocPages, replaceDocPages } from './research-store.js';
import {
  inputObject,
  mergeSettings,
  readQuestionModel,
  readTargetLanguage,
  ServiceError,
  type Input,
  type ServiceResults
} from './service-types.js';
import { createLibraryHandlers, type LibraryServiceRuntime } from './services-library.js';
import { createResearchHandlers, type ResearchServiceRuntime } from './services-research.js';
import { ZoteroLibrary } from './zotero.js';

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
  [K in Operation]: (
    input: Input,
    options?: StreamOptions
  ) => ServiceResults[K] | Promise<ServiceResults[K]>;
};
type ServiceRuntime = LibraryServiceRuntime & ResearchServiceRuntime;
interface ServiceAction {
  <K extends Operation>(
    operation: K,
    payload?: unknown,
    options?: StreamOptions
  ): Promise<ServiceResults[K]>;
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
  const notebooks = new PaperNotebooks(database, documents, openObsidian);
  const model = new ReaderModel(ctx, fetchImpl);
  const discussions = new PaperDiscussions(database, model);
  const outlines = new PdfOutlines(documents, database, model);
  const zotero = () => new ZoteroLibrary(database.settings(), fetchImpl, database);
  const indexJobs = new Map<string, Promise<number>>();

  const runtime: ServiceRuntime = {
    database,
    documents,
    model,
    fetchImpl,
    readResource,
    resourceDeps,
    scheduleDiscover(doc: DocumentInfo) {
      if (autoDiscover) {
        scheduleResourceDiscovery(resourceDeps, doc, true);
      }
    },
    async withDoc<T>(id: unknown, write: () => T): Promise<T> {
      await documents.get(id);
      if (!documents.hasSync(id)) {
        throw new ServiceError(404, 'Document not found.');
      }
      return write();
    },
    indexDoc(doc: DocumentInfo, force = false): Promise<number> {
      const prior = indexJobs.get(doc.id);
      if (prior && !force) {
        return prior;
      }
      const job = (async () => {
        if (prior) {
          await prior.catch(() => 0);
        }
        if (!force && database.withDb(false, db => hasDocPages(db, doc.id))) {
          return 0;
        }
        const full =
          doc.kind === 'pdf' || doc.paragraphs || doc.abstract || doc.book
            ? doc
            : await documents.get(doc.id);
        const pdfBytes = full.kind === 'pdf' ? await documents.bytes(full.id) : undefined;
        const pages = await extractDocumentPages(
          full,
          pdfBytes,
          full.book ? page => documents.cachedSection(full, page) : undefined
        );
        if (!pages.length || !documents.hasSync(full.id)) {
          return 0;
        }
        return database.withDb(true, db => replaceDocPages(db, full.id, pages));
      })();
      indexJobs.set(doc.id, job);
      const clear = () => {
        if (indexJobs.get(doc.id) === job) {
          indexJobs.delete(doc.id);
        }
      };
      job.then(clear, clear);
      return job;
    },
    async listDocsWithMeta(): Promise<DocumentInfo[]> {
      const docs = await documents.list();
      const metas = database.listDocMeta();
      return docs.map(doc => {
        const meta = metas.get(doc.id);
        return meta ? { ...doc, meta } : doc;
      });
    },
    graphCtx(docs: DocumentInfo[], signal?: AbortSignal): GraphContext {
      return {
        withDb: (w, run) => database.withDb(w, run),
        settings: database.settings(),
        fetchFn: fetchImpl,
        docs,
        signal
      };
    },
    translationTarget(input: Input) {
      const settings = database.settings();
      return {
        settings,
        target:
          input.targetLanguage === undefined
            ? settings.targetLanguage
            : readTargetLanguage(input.targetLanguage)
      };
    }
  };

  const handlers = {
    ...createLibraryHandlers(runtime),
    ...createResearchHandlers(runtime),
    'article.capture.save': input => database.saveArticleCapture(input, hostAttachments(ctx)),
    'article.capture.get': input => database.articleCapture(input),
    'outline.get': input => outlines.get(input),
    'outline.generate': input => outlines.generate(input),
    'book.progress.get': input => ({ place: database.bookPosition(input.docId) }),
    'book.progress.save': input =>
      runtime.withDoc(input.docId, () => ({
        place: database.saveBookPosition(input.docId, input.place)
      })),
    state: async () => {
      const { settings, ...entries } = database.state();
      return { ...entries, settings: await model.publicSettings(settings) };
    },
    'diagnostics.summary': () => buildDiagnosticsSummary({ store: database, library: documents }),
    'ai.selectModel': async input => {
      if (input.questionModel === undefined) {
        throw new ServiceError(400, 'Choose a question model.');
      }
      const selection = readQuestionModel(input.questionModel);
      if (selection) {
        await model.selectedRoute(selection);
      }
      return {
        questionModel: database.configure({ questionModel: selection ?? null }).questionModel
      };
    },
    'settings.save': async input => ({
      settings: await model.publicSettings(
        database.configure({ ...input, questionModel: undefined })
      )
    }),
    'ai.models': async () => ({
      ...(await model.catalog()),
      selected: database.settings().questionModel
    }),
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
      const { zoteroMode, zoteroLibraryType, zoteroLibraryId, zoteroApiKey, clearZoteroKey } =
        input;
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
  async function run(
    operation: string,
    payload: unknown = {},
    options?: StreamOptions
  ): Promise<Result> {
    if (!supported(operation)) {
      throw new ServiceError(404, 'Unknown Paper Reader operation.');
    }
    return handlers[operation](inputObject(payload), options);
  }
  return run;
}
