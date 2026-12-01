import { z } from 'zod';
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
import { ensurePaperCards, runLibraryChat, type LibraryChatScopeState } from './library-chat.js';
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
  ServiceError,
  validated,
  zArxivFormat,
  zFiniteNumber,
  zOptionalSingleLine,
  zSingleLine,
  type Input
} from './rpc-schema.js';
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
  graphCtx(docs: DocumentInfo[], signal?: AbortSignal): GraphContext;
}

const GRAPH_DIRECTIONS = [
  'earlier',
  'later',
  'similar'
] as const satisfies readonly GraphDirection[];

const SEEDS_ERR = 'Provide 1 to 10 seed papers.';
const graphExploreSchema = z.object({
  seeds: z
    .array(zSingleLine('seed paper', 500), { error: SEEDS_ERR })
    .min(1, SEEDS_ERR)
    .max(10, SEEDS_ERR),
  direction: z.enum(GRAPH_DIRECTIONS, { error: 'Choose earlier, later, or similar.' }),
  negativeSeeds: z
    .array(zSingleLine('negative seed', 500), { error: 'Invalid negative seeds.' })
    .max(10, 'Invalid negative seeds.')
    .optional(),
  limit: zFiniteNumber('Invalid graph limit.').optional()
});

const graphSavePaperSchema = z.object({
  mode: z
    .enum(['auto', 'abstract', 'oa-pdf', 'oa_pdf'], { error: 'Choose auto, abstract, or oa-pdf.' })
    .default('auto')
    .transform((mode): 'auto' | 'abstract' | 'oa-pdf' => (mode === 'oa_pdf' ? 'oa-pdf' : mode)),
  paper: z.record(z.string(), z.unknown(), { error: 'Invalid paper payload.' }),
  topicTag: zSingleLine('topic tag', 40, false).optional(),
  arxivFormat: zArxivFormat.optional()
});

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
  const chatScopeState: LibraryChatScopeState = {};
  const chatDeps = { ...reviewDeps, scopeState: chatScopeState };
  const watchDeps = { store: database, library: documents, fetchFn: fetchImpl };
  const deepDeps = { ...watchDeps, model };

  return {
    'topics.list': () => ({ topics: database.withDb(false, listTopics) }),
    'topics.save': (input: Input) => ({ topic: database.withDb(true, db => saveTopic(db, input)) }),
    'topics.delete': (input: Input) => database.withDb(true, db => deleteTopic(db, input.id)),
    'graph.resolve': validated(
      z.object({ query: zOptionalSingleLine('query', 500), docId: z.unknown().optional() }),
      async ({ query: rawQuery, docId }, options?: StreamOptions) => {
        const doc = !rawQuery && docId !== undefined ? await documents.get(docId) : undefined;
        const query = rawQuery || (doc ? doc.doi || doc.url || doc.paperTitle || doc.title : '');
        if (!query) {
          throw new ServiceError(400, 'Enter a DOI, arXiv ID, or paper title.');
        }
        return resolveAcademicPaper(query, graphCtx(await documents.list(), options?.signal));
      }
    ),
    'graph.search': validated(
      z.object({
        query: zOptionalSingleLine('search query', 500),
        limit: zFiniteNumber('Invalid search limit.').optional()
      }),
      async ({ query, limit }, options?: StreamOptions) =>
        searchAcademicPapers(query, limit, graphCtx(await documents.list(), options?.signal))
    ),
    'graph.explore': validated(
      graphExploreSchema,
      async ({ seeds, direction, negativeSeeds, limit }, options?: StreamOptions) =>
        exploreCitationGraph(
          { seeds, direction, negativeSeeds, limit },
          graphCtx(await documents.list(), options?.signal)
        )
    ),
    'graph.savePaper': validated(
      graphSavePaperSchema,
      async ({ mode, paper, topicTag, arxivFormat }) => {
        const saved = await saveGraphPaper(
          { paper: readGraphPaperInput(paper), mode, arxivFormat, topicTag },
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
      }
    ),
    'trends.query': async (input: Input, options?: StreamOptions) =>
      queryFieldTrends(
        readTrendQueryInput(input),
        graphCtx(await documents.list(), options?.signal)
      ),
    'trends.papers': async (input: Input, options?: StreamOptions) =>
      queryTrendPapers(
        readTrendPapersInput(input),
        graphCtx(await documents.list(), options?.signal)
      ),
    'library.cards': (input: Input, options?: StreamOptions) =>
      ensurePaperCards(input, chatDeps, options),
    'library.chat': (input: Input, options?: StreamOptions) =>
      runLibraryChat(input, chatDeps, options),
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
