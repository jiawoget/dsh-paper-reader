import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import type { CitationDirection } from '../shared/citation-stance-types.js';
import type { TrendMetric, TrendSource, TrendWindow } from '../shared/research-types.js';
import type { DocumentInfo } from '../shared/types.js';
import { readCachedCitations } from './citation-stance.js';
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
import {
  initialSettings,
  isObject,
  mergeSettings,
  ServiceError,
  type PrivateSettings
} from './service-types.js';

type JsonRecord = Record<string, unknown>;
type Row = Record<string, SQLOutputValue>;

export class ToolArgsError extends Error {
  readonly code = 'INVALID_ARGS';
  readonly status = 400;
  readonly violations: string[];
  constructor(violations: string | readonly string[]) {
    const list = typeof violations === 'string' ? [violations] : [...violations];
    super(`invalid arguments: ${list.join('; ')}`);
    this.name = 'ToolArgsError';
    this.violations = list;
  }
}

export interface HostToolDefinition {
  name: string;
  description: string;
  parameters: JsonRecord;
  output: {
    schema: JsonRecord;
    render: (args: unknown, value: unknown) => { type: 'text'; text: string }[];
  };
  isConcurrencySafe: () => boolean;
  presentCall: (args: unknown) => { card: 'generic'; kind: 'read'; title: string };
  execute: (args: unknown, exec?: { signal?: AbortSignal }) => Promise<JsonRecord>;
}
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

const OUTPUT_SPEC = {
  schema: { type: 'object', description: 'Read-only Paper Reader JSON response.' },
  render: (_args: unknown, value: unknown): { type: 'text'; text: string }[] => [
    { type: 'text', text: JSON.stringify(value, null, 2) }
  ]
};
const toJsonObject = (value: unknown): JsonRecord =>
  JSON.parse(JSON.stringify(value)) as JsonRecord;
const own = (obj: JsonRecord, key: string): unknown =>
  Object.hasOwn(obj, key) ? obj[key] : undefined;
const expectObject = (raw: unknown, allowedKeys: readonly string[]): JsonRecord => {
  if (!isObject(raw)) {
    throw new ToolArgsError('arguments must be a JSON object');
  }
  const allowed = new Set(allowedKeys);
  const extra = Object.keys(raw).filter(k => !allowed.has(k));
  if (extra.length) {
    throw new ToolArgsError(
      extra.map(k => `"${k}" is not a declared property (additionalProperties: false)`)
    );
  }
  return raw;
};
const readString = (
  obj: JsonRecord,
  key: string,
  maxLen: number,
  required: boolean
): string | undefined => {
  const val = own(obj, key);
  if (val === undefined) {
    if (required) {
      throw new ToolArgsError(`missing required property "${key}"`);
    }
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new ToolArgsError(`"${key}" must be a string`);
  }
  const trimmed = val
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!trimmed) {
    throw new ToolArgsError(`"${key}" must be a non-empty string`);
  }
  if (trimmed.length > maxLen) {
    throw new ToolArgsError(`"${key}" exceeds maximum length ${maxLen}`);
  }
  return trimmed;
};
const readIntRange = (
  obj: JsonRecord,
  key: string,
  min: number,
  max: number,
  fallback: number
): number => {
  const val = own(obj, key);
  if (val === undefined) {
    return fallback;
  }
  if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < min || val > max) {
    throw new ToolArgsError(`"${key}" must be an integer between ${min} and ${max}`);
  }
  return val;
};
const readEnumValue = <T extends string | number>(
  obj: JsonRecord,
  key: string,
  allowed: readonly T[],
  fallback: T
): T => {
  const val = own(obj, key);
  if (val === undefined) {
    return fallback;
  }
  const hit = allowed.find(item => item === val);
  if (hit === undefined) {
    throw new ToolArgsError(`"${key}" must be one of ${JSON.stringify(allowed)}`);
  }
  return hit;
};
const readTrendSources = (raw: unknown): TrendSource => {
  if (raw === undefined) {
    return 'openalex';
  }
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > 2 ||
    raw.some(x => x !== 'openalex' && x !== 'europepmc')
  ) {
    throw new ToolArgsError('"sources" must be a non-empty array of ["openalex" | "europepmc"]');
  }
  const picked = new Set(raw as ('openalex' | 'europepmc')[]);
  return picked.size === 2 ? 'all' : picked.has('europepmc') ? 'europepmc' : 'openalex';
};

function parseJsonArray<T>(raw: SQLOutputValue | undefined): T[] {
  if (typeof raw !== 'string') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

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

function readSettingsReadOnly(root: string): PrivateSettings {
  return withReadOnlyDb(root, db => {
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
  });
}

async function listDocsWithMeta(root: string, library: Library): Promise<DocumentInfo[]> {
  const docs = existsSync(path.join(root, 'documents')) ? await library.list() : [sample];
  const metas = withReadOnlyDb(root, db =>
    hasSqliteTable(db, 'doc_meta') ? listDocMeta(db) : new Map()
  );
  return docs.map(doc => {
    const meta = metas.get(doc.id);
    return meta ? { ...doc, meta } : doc;
  });
}

function readExtractionData(db: DatabaseSync, docIds: readonly string[]) {
  const tables = db
    .prepare(
      'SELECT id, name, preset, columns_json FROM extraction_tables ORDER BY updated_at DESC, id ASC'
    )
    .all() as Row[];
  const docSet = new Set(docIds);
  return tables.map(tableRow => {
    const id = String(tableRow.id ?? '');
    const columns = parseJsonArray<{ id?: string; name?: string; type?: string }>(
      tableRow.columns_json
    )
      .filter(c => typeof c.id === 'string' && typeof c.name === 'string')
      .map(c => ({ id: c.id!, name: c.name!, type: typeof c.type === 'string' ? c.type : 'text' }));
    const cellRows = docIds.length
      ? (db
          .prepare(
            `SELECT doc_id, col_id, value, quote, page, verified, manual_override FROM extraction_cells WHERE table_id=? AND doc_id IN (${docIds.map(() => '?').join(',')}) ORDER BY updated_at DESC`
          )
          .all(id, ...docIds) as Row[])
      : [];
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
    for (const r of cellRows) {
      const docId = String(r.doc_id ?? '');
      const colId = String(r.col_id ?? '');
      if (!docId || !colId || !docSet.has(docId)) {
        continue;
      }
      const bucket = byDoc.get(docId) ?? {};
      bucket[colId] = {
        value: String(r.value ?? ''),
        quote: String(r.quote ?? ''),
        page: typeof r.page === 'number' ? r.page : null,
        verified: r.verified === 1,
        manualOverride: r.manual_override === 1
      };
      byDoc.set(docId, bucket);
    }
    return {
      id,
      name: String(tableRow.name ?? id),
      preset: String(tableRow.preset ?? 'cs_ai'),
      columns,
      rows: [...byDoc.entries()].map(([docId, cells]) => ({ docId, cells }))
    };
  });
}

const readTool = (
  name: string,
  description: string,
  title: string,
  parameters: JsonRecord,
  execute: HostToolDefinition['execute']
): HostToolDefinition => ({
  name,
  description,
  parameters,
  output: OUTPUT_SPEC,
  isConcurrencySafe: () => true,
  presentCall: () => ({ card: 'generic', kind: 'read', title }),
  execute
});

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
    readTool(
      'paper_reader_search',
      'Read-only search across local Paper Reader full-text PDF/web/book pages (FTS5), document metadata, notes, and highlights. Always check indexCoverage in the response: only treat empty pageHits as a valid zero full-text match when indexCoverage.status is "complete". When indexCoverage.status is "unindexed", "partial", or "no_searchable_docs", report the exact indexedDocuments/searchableDocuments, indexedPages, and unindexedDocIds or abstractOnlyDocIds, and guide the user to open the paper or run full-text indexing in Paper Reader rather than claiming the term was not found in the paper.',
      'Search Paper Reader library',
      {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query text.' },
          topic: {
            type: 'string',
            description: 'Optional topic name, topic ID, tag, or Zotero collection filter.'
          },
          limit: {
            type: 'integer',
            description: 'Maximum hits per category (1 to 50, default 20).'
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      async rawArgs => {
        const obj = expectObject(rawArgs, ['query', 'topic', 'limit']);
        const query = readString(obj, 'query', 500, true)!;
        const topic = readString(obj, 'topic', 120, false);
        const limit = readIntRange(obj, 'limit', 1, 50, 20);
        const allDocs = await listDocsWithMeta(root, library);
        return toJsonObject(
          withReadOnlyDb(root, db => {
            const { docs: scopedDocs, matchedTopic } = matchTopicScope(
              allDocs,
              hasSqliteTable(db, 'topics') ? listTopics(db) : [],
              topic
            );
            const docMap = new Map(scopedDocs.map(d => [d.id, d]));
            const docIds = scopedDocs.map(d => d.id);
            const indexCoverage = readSearchIndexCoverage(db, scopedDocs);
            const ftsHits =
              docIds.length &&
              hasSqliteTable(db, 'doc_pages_fts') &&
              hasSqliteTable(db, 'doc_pages')
                ? searchDocPagesFts(db, query, { docIds, limit })
                : [];
            const libHits =
              scopedDocs.length &&
              hasSqliteTable(db, 'doc_meta') &&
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
          })
        );
      }
    ),
    readTool(
      'paper_reader_topic_summary',
      'Read-only summary of a local research topic (or entire library when topic is omitted): documents, cached paper cards, saved review tables, aggregated limitations/open problems, and explicit coverage. Always state exact coverage (matchedBy, cardsReady/totalDocuments paper cards ready, extractedDocuments/totalDocuments extracted, and missingCardDocIds). When coverage.status is "unmatched", state that no matching topic/scope was found. When coverage.cardsReady is 0 (or coverage.status is "unanalyzed"), state explicitly that the papers are not analyzed yet rather than claiming there are no findings or limitations.',
      'Summarize Paper Reader topic',
      {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            description: 'Optional topic name, topic ID, tag, or Zotero collection.'
          }
        },
        additionalProperties: false
      },
      async rawArgs => {
        const obj = expectObject(rawArgs === undefined ? {} : rawArgs, ['topic']);
        const topic = readString(obj, 'topic', 120, false);
        const allDocs = await listDocsWithMeta(root, library);
        return toJsonObject(
          withReadOnlyDb(root, db => {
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
          })
        );
      }
    ),
    readTool(
      'paper_reader_citation_stance',
      'Read-only citation stance tallies, explicit coverage denominators, cached external citation stances, Scite report link, and live offline local-library back-citations for a paper. Always report coverage denominators (citingPapers, totalStatements, classifiedCount/totalStatements, readableContexts, missingContexts, coverageState, and scope). NEVER describe 0 classified statements (coverageState "unclassified" or classifiedCount === 0 with unclassifiedCount > 0) as "0 supporting", "0 contrasting", or verified zero stances — state explicitly that 0 of totalStatements are classified (pending) and distinguish missing upstream contexts, local_only scope, and pending classification. Only treat a 0 stance count as a verified zero among classified statements when classifiedCount > 0 (and note remaining unclassifiedCount when coverageState is "partial").',
      'Read Paper Reader citation stances',
      {
        type: 'object',
        properties: {
          docId: { type: 'string', description: 'Local Paper Reader document ID.' },
          doi: { type: 'string', description: 'Paper DOI.' },
          arxivId: { type: 'string', description: 'arXiv identifier.' },
          query: { type: 'string', description: 'Paper title, DOI, or arXiv query.' },
          direction: {
            type: 'string',
            enum: ['cited_by', 'references'],
            description: 'Citation direction (default cited_by).'
          }
        },
        additionalProperties: false
      },
      async rawArgs => {
        const obj = expectObject(rawArgs, ['docId', 'doi', 'arxivId', 'query', 'direction']);
        const docId = readString(obj, 'docId', 512, false);
        const doi = readString(obj, 'doi', 250, false);
        const arxivId = readString(obj, 'arxivId', 64, false);
        const query = readString(obj, 'query', 500, false);
        const direction = readEnumValue<CitationDirection>(
          obj,
          'direction',
          ['cited_by', 'references'],
          'cited_by'
        );
        if (!docId && !doi && !arxivId && !query) {
          throw new ToolArgsError('provide at least one of "docId", "doi", "arxivId", or "query"');
        }
        const docs = await listDocsWithMeta(root, library);
        return toJsonObject(
          await readCachedCitations(
            { library, docs, withDb: run => withReadOnlyDb(root, run) },
            { docId, doi, arxivId, query, direction }
          )
        );
      }
    ),
    readTool(
      'paper_reader_field_trends',
      'Read-only macro field trends query across OpenAlex and/or Europe PMC with local library coverage counts. Whenever the user specifies a year range (e.g. 2022-2024), pass both startYear and endYear instead of rolling windowYears. Respect requestedWindow, actualWindow, and missingRequestedYears in the response and never cite years outside actualWindow.',
      'Query research field trends',
      {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Research field or topic query.' },
          windowYears: {
            type: 'integer',
            enum: [3, 5, 8],
            description:
              'Rolling trend window ending in the current year: 3, 5, or 8 (default 5). Ignored when startYear and endYear are provided.'
          },
          startYear: {
            type: 'integer',
            description:
              'Optional inclusive start year (1950 to current year). Must be passed together with endYear; max span 15 years.'
          },
          endYear: {
            type: 'integer',
            description:
              'Optional inclusive end year (startYear to current year). Must be passed together with startYear; max span 15 years.'
          },
          metric: {
            type: 'string',
            enum: ['volume', 'growth', 'citations'],
            description: 'Primary trend metric (default volume).'
          },
          sources: {
            type: 'array',
            items: { type: 'string', enum: ['openalex', 'europepmc'] },
            description: 'Upstream trend sources (default ["openalex"]).'
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      async (rawArgs, exec) => {
        const obj = expectObject(rawArgs, [
          'query',
          'windowYears',
          'startYear',
          'endYear',
          'metric',
          'sources'
        ]);
        const query = readString(obj, 'query', 250, true)!;
        const windowYears = readEnumValue<TrendWindow>(obj, 'windowYears', [3, 5, 8], 5);
        const rawStart = own(obj, 'startYear');
        const rawEnd = own(obj, 'endYear');
        const metric = readEnumValue<TrendMetric>(
          obj,
          'metric',
          ['volume', 'growth', 'citations'],
          'volume'
        );
        const source = readTrendSources(own(obj, 'sources'));
        if (!/[\p{L}\p{N}]/u.test(query)) {
          throw new ToolArgsError('"query" must contain searchable terms');
        }
        let resolved: ReturnType<typeof resolveTrendYearWindow>;
        try {
          resolved = resolveTrendYearWindow(
            { windowYears, startYear: rawStart, endYear: rawEnd },
            nowYear
          );
        } catch (err) {
          if (err instanceof ServiceError && err.status === 400) {
            throw new ToolArgsError(err.message);
          }
          throw err;
        }
        const docs = await listDocsWithMeta(root, library);
        const rangeArgs = resolved.explicit
          ? {
              startYear: resolved.requestedWindow.startYear,
              endYear: resolved.requestedWindow.endYear
            }
          : { windowYears };
        try {
          return toJsonObject(
            await queryFieldTrends(
              { query, source, ...rangeArgs, metric },
              {
                withDb: trendWithDb,
                settings: readSettingsReadOnly(root),
                fetchFn,
                docs,
                signal: exec?.signal,
                readOnly: true,
                nowYear
              }
            )
          );
        } catch (err) {
          if (err instanceof ServiceError && err.status === 400) {
            throw new ToolArgsError(err.message);
          }
          throw err;
        }
      }
    )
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
