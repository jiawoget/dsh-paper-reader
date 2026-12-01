import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import type {
  CitationCoverage,
  CitationStatement
} from '../../src/shared/citation-stance-types.js';
import type { GraphNode } from '../../src/shared/types.js';
import { apply } from '../../src/server/index.js';
import { withEnv } from './test-env.js';

export const DEFAULT_PAPER_CARD_JSON = JSON.stringify({
  problem: 'P',
  method: 'M',
  findings: 'F',
  limitations: 'L',
  futureWork: 'FW'
});

export function makeGraphNode(
  id: string,
  isSeed = false,
  extra: Partial<GraphNode> = {}
): GraphNode {
  return {
    id,
    openAlexId: id.startsWith('W') ? id : undefined,
    title: `Paper ${id}`,
    authors: [`Author ${id}`],
    firstAuthor: `Author ${id}`,
    lastAuthor: `Author ${id}`,
    year: 2023,
    citationCount: 50,
    source: 'openalex',
    isSeed,
    ...extra
  };
}

export const PAGED_ATTENTION_AUTHORS =
  'Woosuk Kwon,Zhuohan Li,Siyuan Zhuang,Ying Sheng,Lianmin Zheng,Cody Hao Yu,Joseph E. Gonzalez,Hao Zhang,Ion Stoica'.split(
    ','
  );
export const makeOaWork = <T extends Record<string, unknown> = Record<string, never>>(
  id: string,
  title: string,
  year: number,
  citations: number,
  refs: string[] = [],
  authors = ['Alice Smith'],
  extra?: T
) => ({
  id: `https://openalex.org/${id}`,
  title,
  publication_year: year,
  cited_by_count: citations,
  authorships: authors.map(display_name => ({ author: { display_name } })),
  referenced_works: refs.map(r => `https://openalex.org/${r}`),
  related_works: [],
  ...(extra as T)
});
type StreamReq = {
  system: string;
  messages: { content: { text?: string }[] }[];
  signal: AbortSignal;
};
type MockReply = (
  sys: string,
  data: Record<string, unknown>,
  sig?: AbortSignal
) => Promise<string> | string;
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
  withEnv(t, 'PAPER_READER_HOME', root);
  const routes = new Map<string, (req: Request) => Promise<Response>>();
  apply({
    connection: { fetch: { register: r => routes.set(r.path, r.fetch) } },
    inject: (svcs, setup) => {
      if (llm && svcs[0] === 'llm') {
        setup({ llm } as never);
      }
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
export function createLegacyResearchDb(
  t: TestContext,
  extraSql: readonly string[] = []
): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  t.after(() => {
    if (db.isOpen) {
      db.close();
    }
  });
  db.exec([LEGACY_DDL, ...extraSql].join(';'));
  return db;
}
export function seedExtractionCells(
  db: DatabaseSync,
  tid: string,
  mDoc: string,
  sDoc: string,
  kind: string
): void {
  const ins = db.prepare(
    'INSERT INTO extraction_cells(table_id,doc_id,col_id,value,quote,page,reasoning,verified,manual_override,source_kind,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
  );
  ins.run(
    tid,
    mDoc,
    'method',
    'PagedAttention',
    'block table',
    6,
    'Grounded',
    1,
    0,
    'pdf',
    'done',
    1700000000000
  );
  ins.run(tid, sDoc, '__screen__', 'yes', '', null, 'Included', 0, 1, kind, 'done', 1700000000000);
}
export function seedExtractionTable(
  db: DatabaseSync,
  id: string,
  name: string,
  columns: { id: string; name: string; type: string }[] = [
    { id: 'method', name: 'Method', type: 'text' }
  ]
): void {
  db.prepare(
    'INSERT INTO extraction_tables(id,name,preset,criteria_json,columns_json,strict_criterion,threshold,updated_at) VALUES(?,?,?,?,?,?,?,?)'
  ).run(id, name, 'cs_ai', '[]', JSON.stringify(columns), 0, 0.6, 1700000000000);
}

export function makeCitationStatement(extra: Partial<CitationStatement> = {}): CitationStatement {
  return {
    targetKey: 'doi:10.1000/target',
    direction: 'cited_by',
    citingKey: 's2:p0',
    source: 's2',
    citingTitle: 'Citing Paper 0',
    citingAuthors: ['Alice Kim'],
    citingYear: 2025,
    citingDoi: '10.1000/citing-0',
    section: 'Results',
    context: '',
    stance: 'unclassified',
    rationale: '',
    isInfluential: false,
    isSelfCitation: false,
    manualOverride: false,
    updatedAt: '2026-01-01T00:00:00Z',
    ...extra
  };
}

export const citationCoverage = (
  classifiedCount = 0,
  coverageState: CitationCoverage['coverageState'] = 'unclassified',
  extra: Partial<CitationCoverage> = {}
): CitationCoverage => ({
  citingPapers: 19,
  totalStatements: 25,
  readableContexts: 25,
  missingContexts: 0,
  classifiedCount,
  unclassifiedCount: 25 - classifiedCount,
  coverageState,
  scope: 'cached_external',
  ...extra
});

export interface ZipEntry {
  name: string;
  data: Buffer | string;
  store?: boolean;
  fakeUncompressed?: number;
}
export function buildZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const cds: Buffer[] = [];
  let offset = 0;
  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const raw = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data, 'utf8');
    const method = item.store ? 0 : 8;
    const payload = method === 0 ? raw : deflateRawSync(raw);
    const uncompressed = item.fakeUncompressed ?? raw.length;
    const lfh = Buffer.alloc(30);
    const cd = Buffer.alloc(46);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(uncompressed, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(uncompressed, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    locals.push(lfh, nameBuf, payload);
    cds.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }
  const cdBuf = Buffer.concat(cds);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

export async function withSessionStorage<T>(
  run: (store: Map<string, string>) => T | Promise<T>
): Promise<T> {
  const store = new Map<string, string>();
  const prevStorage = globalThis.sessionStorage;
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      }
    }
  });
  try {
    return await run(store);
  } finally {
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: prevStorage });
  }
}
