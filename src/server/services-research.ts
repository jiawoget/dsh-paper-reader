import type { DocumentInfo, GraphDirection } from '../shared/types.js';
import {
  exploreCitationGraph,
  readGraphPaperInput,
  resolveAcademicPaper,
  searchAcademicPapers,
  type GraphContext
} from './academic-graph.js';
import type { ResourceReader } from './academic-intake.js';
import { analyzeCitations, reclassifyCitation, summarizeCitations } from './citation-stance.js';
import { clarifyDeepSearch, runDeepSearch } from './deep-search.js';
import {
  queryFieldTrends,
  queryTrendPapers,
  readTrendPapersInput,
  readTrendQueryInput
} from './field-trends.js';
import type { Library } from './library.js';
import { ensurePaperCards, runLibraryChat } from './library-chat.js';
import { saveGraphPaper } from './paper-save.js';
import type { ReaderModel, StreamOptions } from './reader-model.js';
import type { ReaderStore } from './reader-store.js';
import { deleteTopic, listTopics, saveTopic } from './research-store.js';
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
import {
  isObject,
  optionalNumber,
  readArxivFormat,
  readEnum,
  ServiceError,
  single,
  type Input
} from './service-types.js';
import {
  checkWatchlist,
  deleteWatchlist,
  listWatchlist,
  markWatchlistRead,
  saveWatchlist
} from './watchlist.js';

export interface ResearchServiceRuntime {
  readonly database: ReaderStore;
  readonly documents: Library;
  readonly model: ReaderModel;
  readonly fetchImpl: typeof fetch;
  readonly readResource: ResourceReader;
  scheduleDiscover(doc: DocumentInfo): void;
  indexDoc(doc: DocumentInfo, force?: boolean): Promise<number>;
  listDocsWithMeta(): Promise<DocumentInfo[]>;
  graphCtx(docs: DocumentInfo[], signal?: AbortSignal): GraphContext;
}

const GRAPH_DIRECTIONS: readonly GraphDirection[] = ['earlier', 'later', 'similar'];
const SAVE_MODES = ['auto', 'abstract', 'oa-pdf'] as const;

export function createResearchHandlers(rt: ResearchServiceRuntime) {
  const {
    database,
    documents,
    model,
    fetchImpl,
    readResource,
    scheduleDiscover,
    indexDoc,
    graphCtx
  } = rt;
  const reviewDeps = { store: database, library: documents, model, indexDoc };
  const watchDeps = { store: database, library: documents, fetchFn: fetchImpl };
  const deepDeps = { ...watchDeps, model };

  return {
    'topics.list': () => ({ topics: database.withDb(false, listTopics) }),
    'topics.save': (input: Input) => ({ topic: database.withDb(true, db => saveTopic(db, input)) }),
    'topics.delete': (input: Input) => database.withDb(true, db => deleteTopic(db, input.id)),
    'graph.resolve': async (input: Input, options?: StreamOptions) => {
      const doc =
        !single(input.query, 'query', 500) && input.docId !== undefined
          ? await documents.get(input.docId)
          : undefined;
      const query =
        single(input.query, 'query', 500) ||
        (doc ? doc.doi || doc.url || doc.paperTitle || doc.title : '');
      if (!query) {
        throw new ServiceError(400, 'Enter a DOI, arXiv ID, or paper title.');
      }
      return resolveAcademicPaper(query, graphCtx(await documents.list(), options?.signal));
    },
    'graph.search': async (input: Input, options?: StreamOptions) => {
      const limit = optionalNumber(input.limit, 'Invalid search limit.');
      return searchAcademicPapers(
        single(input.query, 'search query', 500),
        limit,
        graphCtx(await documents.list(), options?.signal)
      );
    },
    'graph.explore': async (input: Input, options?: StreamOptions) => {
      if (!Array.isArray(input.seeds) || !input.seeds.length || input.seeds.length > 10) {
        throw new ServiceError(400, 'Provide 1 to 10 seed papers.');
      }
      const direction = readEnum(
        input.direction,
        GRAPH_DIRECTIONS,
        'Choose earlier, later, or similar.'
      );
      if (
        input.negativeSeeds !== undefined &&
        (!Array.isArray(input.negativeSeeds) || input.negativeSeeds.length > 10)
      ) {
        throw new ServiceError(400, 'Invalid negative seeds.');
      }
      const limit = optionalNumber(input.limit, 'Invalid graph limit.');
      return exploreCitationGraph(
        {
          seeds: input.seeds.map(s => single(s, 'seed paper', 500, true)),
          direction,
          negativeSeeds: input.negativeSeeds?.map(s => single(s, 'negative seed', 500, true)),
          limit
        },
        graphCtx(await documents.list(), options?.signal)
      );
    },
    'graph.savePaper': async (input: Input) => {
      const rawMode =
        input.mode === undefined ? 'auto' : input.mode === 'oa_pdf' ? 'oa-pdf' : input.mode;
      const mode = readEnum(rawMode, SAVE_MODES, 'Choose auto, abstract, or oa-pdf.');
      if (!isObject(input.paper)) {
        throw new ServiceError(400, 'Invalid paper payload.');
      }
      const topicTag =
        input.topicTag === undefined ? undefined : single(input.topicTag, 'topic tag', 40);
      const arxivFormat =
        input.arxivFormat === undefined ? undefined : readArxivFormat(input.arxivFormat);
      const saved = await saveGraphPaper(
        { paper: readGraphPaperInput(input.paper), mode, arxivFormat, topicTag },
        {
          library: documents,
          store: database,
          readResource,
          indexDoc,
          settings: database.settings()
        }
      );
      scheduleDiscover(saved.doc);
      return saved;
    },
    'trends.query': async (input: Input, options?: StreamOptions) =>
      queryFieldTrends(
        readTrendQueryInput(input),
        graphCtx(await rt.listDocsWithMeta(), options?.signal)
      ),
    'trends.papers': async (input: Input, options?: StreamOptions) =>
      queryTrendPapers(
        readTrendPapersInput(input),
        graphCtx(await rt.listDocsWithMeta(), options?.signal)
      ),
    'library.cards': (input: Input, options?: StreamOptions) =>
      ensurePaperCards(input, reviewDeps, options),
    'library.chat': (input: Input, options?: StreamOptions) =>
      runLibraryChat(input, reviewDeps, options),
    'review.get': (input: Input) => getReviewTable(input, reviewDeps),
    'review.saveTable': (input: Input) => saveReviewTable(input, reviewDeps),
    'review.screen': (input: Input, options?: StreamOptions) =>
      runReviewScreening(input, reviewDeps, options),
    'review.extract': (input: Input, options?: StreamOptions) =>
      runReviewExtraction(input, reviewDeps, options),
    'review.setCell': (input: Input) => setReviewCell(input, reviewDeps),
    'review.bulkSetCell': (input: Input) => bulkSetReviewCell(input, reviewDeps),
    'review.rerank': (input: Input, options?: StreamOptions) =>
      rerankReviewDocs(input, reviewDeps, options),
    'review.export': (input: Input) => exportReviewTable(input, reviewDeps),
    'deepSearch.clarify': (input: Input, options?: StreamOptions) =>
      clarifyDeepSearch(deepDeps, input, options),
    'deepSearch.run': (input: Input, options?: StreamOptions) =>
      runDeepSearch(deepDeps, input, undefined, options),
    'watchlist.list': () => listWatchlist(watchDeps),
    'watchlist.save': (input: Input) => saveWatchlist(input, watchDeps),
    'watchlist.delete': (input: Input) => deleteWatchlist(input, watchDeps),
    'watchlist.check': (input: Input, options?: StreamOptions) =>
      checkWatchlist(input, watchDeps, options?.signal),
    'watchlist.markRead': (input: Input) => markWatchlistRead(input, watchDeps),
    'citations.analyze': (input: Input, options?: StreamOptions) =>
      analyzeCitations(deepDeps, input, options),
    'citations.summary': (input: Input) =>
      summarizeCitations({ store: database, library: documents }, input),
    'citations.reclassify': (input: Input) => reclassifyCitation({ store: database }, input)
  };
}
