import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { CitationDirection } from '../shared/citation-stance-types.js';
import type { TrendMetric, TrendSource, TrendWindow } from '../shared/research-types.js';
import type { DocumentInfo } from '../shared/types.js';
import { readCachedCitations } from './citation-stance.js';
import { listActiveDocuments, parseBookInfo } from './doc-catalog.js';
import { listDocMeta, searchLibrary } from './doc-meta.js';
import { queryFieldTrends, resolveTrendYearWindow } from './field-trends.js';
import {
  buildTopicSummaryCoverage,
  hasSqliteTable,
  matchTopicScope,
  readSearchIndexCoverage
} from './index-coverage.js';
import { sample, type Library } from './library.js';
import { listPaperCards, listTopics, searchDocPagesFts } from './research-store.js';
import { listReviewCells, listReviewTables } from './review-store.js';
import {
  defineReadTool,
  isObject,
  ServiceError,
  ToolArgsError,
  zSingleLine,
  type HostToolDefinition
} from './rpc-schema.js';
import { initialSettings, mergeSettings, type PrivateSettings } from './service-types.js';

export { ToolArgsError, type HostToolDefinition };

export interface HostToolsRegistry {
  register(definition: HostToolDefinition): unknown;
}
interface HostToolsDeps {
  root: string;
  library: Library;
  fetchFn?: typeof fetch;
  nowYear?: number;
}
interface ToolsHostLike {
  inject?: (
    services: ['tools'],
    setup: (child: { tools?: HostToolsRegistry }) => () => void
  ) => unknown;
}

const searchArgsSchema = z.strictObject({
  query: zSingleLine('query', 500).describe('Search query text.'),
  topic: zSingleLine('topic', 120)
    .optional()
    .describe('Optional topic name, topic ID, tag, or Zotero collection filter.'),
  limit: z
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe('Maximum hits per category (1 to 50, default 20).')
});

const topicSummaryArgsSchema = z.strictObject({
  topic: zSingleLine('topic', 120)
    .optional()
    .describe('Optional topic name, topic ID, tag, or Zotero collection.')
});

const citationStanceArgsSchema = z
  .strictObject({
    docId: zSingleLine('docId', 512).optional().describe('Local Paper Reader document ID.'),
    doi: zSingleLine('doi', 250).optional().describe('Paper DOI.'),
    arxivId: zSingleLine('arxivId', 64).optional().describe('arXiv identifier.'),
    query: zSingleLine('query', 500).optional().describe('Paper title, DOI, or arXiv query.'),
    direction: z
      .enum(['cited_by', 'references'] as const satisfies readonly CitationDirection[])
      .default('cited_by')
      .describe('Citation direction (default cited_by).')
  })
  .refine(v => Boolean(v.docId || v.doi || v.arxivId || v.query), {
    error: 'provide at least one of "docId", "doi", "arxivId", or "query"'
  });

const trendSourcesSchema = z
  .array(z.enum(['openalex', 'europepmc']))
  .min(1)
  .max(2)
  .optional()
  .transform((raw): TrendSource => {
    if (!raw) {
      return 'openalex';
    }
    const picked = new Set(raw);
    if (picked.size === 2) {
      return 'all';
    }
    return picked.has('europepmc') ? 'europepmc' : 'openalex';
  })
  .describe('Upstream trend sources (default ["openalex"]).');

const fieldTrendsArgsSchema = z.strictObject({
  query: zSingleLine('query', 250)
    .refine(v => /[\p{L}\p{N}]/u.test(v), '"query" must contain searchable terms')
    .describe('Research field or topic query.'),
  windowYears: z
    .literal([3, 5, 8] as const satisfies readonly TrendWindow[])
    .default(5)
    .describe(
      'Rolling trend window ending in the current year: 3, 5, or 8 (default 5). Ignored when startYear and endYear are provided.'
    ),
  startYear: z
    .int()
    .optional()
    .describe(
      'Optional inclusive start year (1950 to current year). Must be passed together with endYear; max span 15 years.'
    ),
  endYear: z
    .int()
    .optional()
    .describe(
      'Optional inclusive end year (startYear to current year). Must be passed together with startYear; max span 15 years.'
    ),
  metric: z
    .enum(['volume', 'growth', 'citations'] as const satisfies readonly TrendMetric[])
    .default('volume')
    .describe('Primary trend metric (default volume).'),
  sources: trendSourcesSchema
});

function withReadOnlyDb<T>(root: string, run: (db?: DatabaseSync) => T): T {
  const dbPath = path.join(root, 'reader.sqlite');
  if (!existsSync(dbPath)) {
    return run(undefined);
  }
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function readSettingsFromDb(db: DatabaseSync | undefined): PrivateSettings {
  const row = hasSqliteTable(db, 'prefs')
    ? db.prepare('SELECT data FROM prefs WHERE id=1').get()
    : undefined;
  if (!row || typeof row.data !== 'string') {
    return { ...initialSettings };
  }
  try {
    const parsed: unknown = JSON.parse(row.data);
    return isObject(parsed)
      ? mergeSettings({ ...initialSettings }, parsed)
      : { ...initialSettings };
  } catch {
    return { ...initialSettings };
  }
}

const LEGACY_DOC_RE = /^(pdf|web|book|abs)-[a-f0-9]{64}\.json$/;
const LEGACY_KINDS = new Set(['pdf', 'web', 'abstract']);

const LEGACY_STR_KEYS = [
  'url',
  'paperTitle',
  'authors',
  'venue',
  'year',
  'doi',
  'publisher',
  'createdAt'
] as const;

function parseLegacyFsDoc(file: string, id: string): DocumentInfo | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
  if (
    !isObject(parsed) ||
    parsed.id !== id ||
    typeof parsed.title !== 'string' ||
    !LEGACY_KINDS.has(String(parsed.kind))
  ) {
    return undefined;
  }
  const doc: DocumentInfo = {
    id,
    kind: parsed.kind as DocumentInfo['kind'],
    title: parsed.title,
    ...(typeof parsed.defaultPage === 'number' ? { defaultPage: parsed.defaultPage } : {})
  };
  for (const k of LEGACY_STR_KEYS) {
    if (typeof parsed[k] === 'string' && parsed[k]) {
      doc[k] = parsed[k];
    }
  }
  if (Array.isArray(parsed.authorList)) {
    doc.authorList = parsed.authorList.filter((v): v is string => typeof v === 'string');
  }
  if (isObject(parsed.book)) {
    try {
      doc.book = parseBookInfo(parsed.book);
    } catch {
      return undefined;
    }
  }
  return doc;
}

function readLegacyFsDocs(root: string): DocumentInfo[] {
  const docsDir = path.join(root, 'documents');
  if (!existsSync(docsDir)) {
    return [];
  }
  const docs: DocumentInfo[] = [];
  for (const file of readdirSync(docsDir)) {
    if (!LEGACY_DOC_RE.test(file)) {
      continue;
    }
    const doc = parseLegacyFsDoc(path.join(docsDir, file), file.slice(0, -5));
    if (doc) {
      docs.push(doc);
    }
  }
  return docs.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

function listDocsFromReadOnlyDb(root: string, db: DatabaseSync | undefined): DocumentInfo[] {
  if (hasSqliteTable(db, 'documents')) {
    return listActiveDocuments(db);
  }
  const docs = [sample, ...readLegacyFsDocs(root)];
  const metas = hasSqliteTable(db, 'doc_meta') ? listDocMeta(db) : new Map();
  return docs.map(doc => {
    const meta = metas.get(doc.id);
    return meta ? { ...doc, meta } : doc;
  });
}

function listDocsReadOnly(root: string): DocumentInfo[] {
  return withReadOnlyDb(root, db => listDocsFromReadOnlyDb(root, db));
}

function readExtractionData(db: DatabaseSync, docIds: readonly string[]) {
  const docSet = new Set(docIds);
  return listReviewTables(db).map(table => {
    const byDoc = new Map<
      string,
      Record<
        string,
        {
          value: string;
          quote: string;
          page: number | null;
          verified: boolean;
          manualOverride: boolean;
        }
      >
    >();
    for (const cell of listReviewCells(db, table.id, docIds)) {
      if (!cell.docId || !cell.colId || !docSet.has(cell.docId)) {
        continue;
      }
      const bucket = byDoc.get(cell.docId) ?? {};
      bucket[cell.colId] = {
        value: cell.value,
        quote: cell.quote,
        page: cell.page,
        verified: cell.verified,
        manualOverride: cell.manualOverride
      };
      byDoc.set(cell.docId, bucket);
    }
    return {
      id: table.id,
      name: table.name,
      preset: table.preset,
      columns: table.columns.map(c => ({ id: c.id, name: c.name, type: c.type })),
      rows: [...byDoc.entries()].map(([docId, cells]) => ({ docId, cells }))
    };
  });
}

function buildPaperReaderTools(deps: HostToolsDeps): HostToolDefinition[] {
  const { root, library, fetchFn, nowYear } = deps;
  const trendWithDb = <T>(writer: boolean, run: (db: DatabaseSync) => T): T => {
    if (writer) {
      throw new Error('Read-only Paper Reader host tool attempted a SQLite write.');
    }
    return withReadOnlyDb(root, db => {
      if (!db) {
        throw new Error('Database absent');
      }
      return run(db);
    });
  };
  return [
    defineReadTool({
      name: 'paper_reader_search',
      description:
        'Read-only search across local Paper Reader full-text PDF/web/book pages (FTS5), document metadata, notes, and highlights. Always check indexCoverage in the response: only treat empty pageHits as a valid zero full-text match when indexCoverage.status is "complete". When indexCoverage.status is "unindexed", "partial", or "no_searchable_docs", report the exact indexedDocuments/searchableDocuments, indexedPages, and unindexedDocIds or abstractOnlyDocIds, and guide the user to open the paper or run full-text indexing in Paper Reader rather than claiming the term was not found in the paper.',
      title: 'Search Paper Reader library',
      schema: searchArgsSchema,
      execute: async ({ query, topic, limit }) => {
        return withReadOnlyDb(root, db => {
          const allDocs = listDocsFromReadOnlyDb(root, db);
          const { docs: scopedDocs, matchedTopic } = matchTopicScope(
            allDocs,
            hasSqliteTable(db, 'topics') ? listTopics(db) : [],
            topic
          );
          const docMap = new Map(scopedDocs.map(d => [d.id, d]));
          const docIds = scopedDocs.map(d => d.id);
          const indexCoverage = readSearchIndexCoverage(db, scopedDocs);
          const ftsHits =
            docIds.length && hasSqliteTable(db, 'doc_pages_fts') && hasSqliteTable(db, 'doc_pages')
              ? searchDocPagesFts(db, query, { docIds, limit })
              : [];
          const libHits =
            scopedDocs.length &&
            (hasSqliteTable(db, 'documents') || hasSqliteTable(db, 'doc_meta')) &&
            hasSqliteTable(db, 'entries') &&
            hasSqliteTable(db, 'annotations')
              ? searchLibrary(db, query, scopedDocs)
              : scopedDocs
                  .filter(d =>
                    [d.title, d.paperTitle, d.authors, d.venue, d.year, d.doi, d.url, d.id].some(
                      f => f?.toLocaleLowerCase().includes(query.toLocaleLowerCase())
                    )
                  )
                  .map(d => ({
                    docId: d.id,
                    docTitle: d.title,
                    docKind: d.book ? ('book' as const) : d.kind,
                    kind: 'doc' as const,
                    snippet: d.paperTitle || d.title,
                    page: d.defaultPage
                  }));
          return {
            query,
            ...(topic ? { topic, matchedTopic: matchedTopic ?? null } : {}),
            limit,
            totalDocumentsSearched: scopedDocs.length,
            indexCoverage,
            pageHits: ftsHits.map(h => {
              const d = docMap.get(h.docId);
              return {
                docId: h.docId,
                docTitle: d?.paperTitle || d?.title || h.docId,
                docKind: d?.kind ?? 'pdf',
                page: h.page,
                snippet: h.snippet,
                score: h.score
              };
            }),
            metadataHits: libHits.filter(h => h.kind === 'doc').slice(0, limit),
            noteHits: libHits.filter(h => h.kind === 'note').slice(0, limit),
            highlightHits: libHits.filter(h => h.kind === 'mark').slice(0, limit)
          };
        });
      }
    }),
    defineReadTool({
      name: 'paper_reader_topic_summary',
      description:
        'Read-only summary of a local research topic (or entire library when topic is omitted): documents, cached paper cards, saved review tables, aggregated limitations/open problems, and explicit coverage. Always state exact coverage (matchedBy, cardsReady/totalDocuments paper cards ready, extractedDocuments/totalDocuments extracted, and missingCardDocIds). When coverage.status is "unmatched", state that no matching topic/scope was found. When coverage.cardsReady is 0 (or coverage.status is "unanalyzed"), state explicitly that the papers are not analyzed yet rather than claiming there are no findings or limitations.',
      title: 'Summarize Paper Reader topic',
      schema: topicSummaryArgsSchema,
      allowEmpty: true,
      execute: async ({ topic }) => {
        return withReadOnlyDb(root, db => {
          const allDocs = listDocsFromReadOnlyDb(root, db);
          const topics = hasSqliteTable(db, 'topics') ? listTopics(db) : [];
          const {
            docs: scopedDocs,
            matchedTopic,
            matchedBy
          } = matchTopicScope(allDocs, topics, topic);
          const docIds = scopedDocs.map(d => d.id);
          const titleOf = new Map(scopedDocs.map(d => [d.id, d.paperTitle || d.title]));
          const paperCards = hasSqliteTable(db, 'paper_cards') ? listPaperCards(db, docIds) : [];
          const extractionTables =
            hasSqliteTable(db, 'extraction_tables') && hasSqliteTable(db, 'extraction_cells')
              ? readExtractionData(db, docIds)
              : [];
          const coverage = buildTopicSummaryCoverage(
            matchedBy,
            scopedDocs,
            paperCards,
            extractionTables
          );
          return {
            scope: topic ? 'topic' : 'library',
            ...(topic ? { topic, matchedTopic: matchedTopic ?? null } : {}),
            coverage,
            topics,
            documentCount: scopedDocs.length,
            documents: scopedDocs.map(d => ({
              id: d.id,
              title: d.paperTitle || d.title,
              authors: d.authors ?? '',
              year: d.year ?? '',
              venue: d.venue ?? '',
              doi: d.doi ?? '',
              kind: d.kind,
              status: d.meta?.status ?? 'unread',
              starred: d.meta?.starred ?? false,
              tags: d.meta?.tags ?? []
            })),
            paperCards,
            extractionTables,
            limitations: paperCards
              .filter(c => c.limitations.trim())
              .map(c => ({
                docId: c.docId,
                title: titleOf.get(c.docId) ?? c.docId,
                limitations: c.limitations
              })),
            openProblems: paperCards
              .filter(c => c.futureWork.trim())
              .map(c => ({
                docId: c.docId,
                title: titleOf.get(c.docId) ?? c.docId,
                futureWork: c.futureWork
              }))
          };
        });
      }
    }),
    defineReadTool({
      name: 'paper_reader_citation_stance',
      description:
        'Read-only citation stance tallies, explicit coverage denominators, cached external citation stances, Scite report link, and live offline local-library back-citations for a paper. Always report coverage denominators (citingPapers, totalStatements, classifiedCount/totalStatements, readableContexts, missingContexts, coverageState, and scope). NEVER describe 0 classified statements (coverageState "unclassified" or classifiedCount === 0 with unclassifiedCount > 0) as "0 supporting", "0 contrasting", or verified zero stances — state explicitly that 0 of totalStatements are classified (pending) and distinguish missing upstream contexts, local_only scope, and pending classification. Only treat a 0 stance count as a verified zero among classified statements when classifiedCount > 0 (and note remaining unclassifiedCount when coverageState is "partial").',
      title: 'Read Paper Reader citation stances',
      schema: citationStanceArgsSchema,
      execute: async ({ docId, doi, arxivId, query, direction }) => {
        const docs = listDocsReadOnly(root);
        return readCachedCitations(
          { library, docs, withDb: run => withReadOnlyDb(root, run) },
          { docId, doi, arxivId, query, direction }
        );
      }
    }),
    defineReadTool({
      name: 'paper_reader_field_trends',
      description:
        'Read-only macro field trends query across OpenAlex and/or Europe PMC with local library coverage counts. Whenever the user specifies a year range (e.g. 2022-2024), pass both startYear and endYear instead of rolling windowYears. Respect requestedWindow, actualWindow, and missingRequestedYears in the response and never cite years outside actualWindow.',
      title: 'Query research field trends',
      schema: fieldTrendsArgsSchema,
      execute: async (
        { query, windowYears, startYear, endYear, metric, sources: source },
        exec
      ) => {
        try {
          const resolved = resolveTrendYearWindow({ windowYears, startYear, endYear }, nowYear);
          const { docs, settings } = withReadOnlyDb(root, db => ({
            docs: listDocsFromReadOnlyDb(root, db),
            settings: readSettingsFromDb(db)
          }));
          const rangeArgs = resolved.explicit
            ? {
                startYear: resolved.requestedWindow.startYear,
                endYear: resolved.requestedWindow.endYear
              }
            : { windowYears };
          return await queryFieldTrends(
            { query, source, ...rangeArgs, metric },
            {
              withDb: trendWithDb,
              settings,
              fetchFn,
              docs,
              signal: exec?.signal,
              readOnly: true,
              nowYear
            }
          );
        } catch (err) {
          if (err instanceof ServiceError && err.status === 400) {
            throw new ToolArgsError(err.message);
          }
          throw err;
        }
      }
    })
  ];
}

export function registerPaperReaderTools(
  ctx: ToolsHostLike | undefined,
  deps: HostToolsDeps
): void {
  if (!ctx || typeof ctx.inject !== 'function') {
    return;
  }
  ctx.inject(['tools'], child => {
    const registry = child?.tools;
    if (!registry || typeof registry.register !== 'function') {
      return () => {};
    }
    const disposers = buildPaperReaderTools(deps).map(tool => registry.register(tool));
    return () => {
      for (const dispose of disposers) {
        if (typeof dispose === 'function') {
          dispose();
        }
      }
    };
  });
}
