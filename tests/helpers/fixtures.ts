import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { CitationCoverage } from '../../src/shared/citation-stance-types.js';
import { apply } from '../../src/server/index.js';

export const PAGED_ATTENTION_AUTHORS =
  'Woosuk Kwon,Zhuohan Li,Siyuan Zhuang,Ying Sheng,Lianmin Zheng,Cody Hao Yu,Joseph E. Gonzalez,Hao Zhang,Ion Stoica'.split(
    ','
  );
export const makeOaWork = (
  id: string,
  title: string,
  year: number,
  citations: number,
  refs: string[] = [],
  authors = ['Alice Smith'],
  extra?: Record<string, unknown>
) => ({
  id: `https://openalex.org/${id}`,
  title,
  publication_year: year,
  cited_by_count: citations,
  authorships: authors.map(display_name => ({ author: { display_name } })),
  referenced_works: refs.map(r => `https://openalex.org/${r}`),
  related_works: [],
  ...extra
});
type StreamReq = { system: string; messages: { content: { text?: string }[] }[]; signal: AbortSignal };
type MockReply = (sys: string, data: Record<string, unknown>, sig?: AbortSignal) => Promise<string> | string;
export const makeMockLlmHost = (reply: MockReply) => ({
  llm: {
    listProviders: () => [{ id: 'mock' }],
    listModels: async () => [{ id: 'mock-m', name: 'Mock', inputModalities: ['text'] }],
    stream: async function* (req: StreamReq) {
      const data = JSON.parse(req.messages[0]?.content[0]?.text || '{}') as Record<string, unknown>;
      yield { type: 'text-delta', text: await reply(req.system, data, req.signal) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
});
export function mountPluginRoutes(t: TestContext, root: string, llm?: unknown) {
  const prev = process.env.PAPER_READER_HOME;
  process.env.PAPER_READER_HOME = root;
  t.after(() => (prev === undefined ? delete process.env.PAPER_READER_HOME : (process.env.PAPER_READER_HOME = prev)));
  const routes = new Map<string, (req: Request) => Promise<Response>>();
  apply({
    connection: { fetch: { register: r => routes.set(r.path, r.fetch) } },
    inject: (svcs, setup) => {
      if (llm && svcs[0] === 'llm') setup({ llm } as never);
      return () => {};
    }
  });
  return routes;
}
const LEGACY_DDL =
  'CREATE TABLE doc_pages(docId TEXT, page INTEGER, text TEXT, updatedAt INTEGER);' +
  'CREATE VIRTUAL TABLE doc_pages_fts USING fts5(docId, page, text);' +
  'CREATE TABLE topics(id TEXT PRIMARY KEY);CREATE TABLE graph_cache(cacheKey TEXT PRIMARY KEY);' +
  'CREATE TABLE paper_cards(doc_id TEXT PRIMARY KEY);';
export function createLegacyResearchDb(t: TestContext, extraSql: readonly string[] = []): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec([LEGACY_DDL, ...extraSql].join(';'));
  return db;
}
export function seedExtractionCells(db: DatabaseSync, tid: string, mDoc: string, sDoc: string, kind: string): void {
  const ins = db.prepare(
    'INSERT INTO extraction_cells(table_id,doc_id,col_id,value,quote,page,reasoning,verified,manual_override,source_kind,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
  );
  ins.run(tid, mDoc, 'method', 'PagedAttention', 'block table', 6, 'Grounded', 1, 0, 'pdf', 'done', 1700000000000);
  ins.run(tid, sDoc, '__screen__', 'yes', '', null, 'Included', 0, 1, kind, 'done', 1700000000000);
}
export const citationCoverage = (
  classifiedCount = 0,
  coverageState: CitationCoverage['coverageState'] = 'unclassified'
): CitationCoverage => ({
  citingPapers: 19,
  totalStatements: 25,
  readableContexts: 25,
  missingContexts: 0,
  classifiedCount,
  unclassifiedCount: 25 - classifiedCount,
  coverageState,
  scope: 'cached_external'
});
