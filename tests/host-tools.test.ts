import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import type { CitationCoverage } from '../src/shared/citation-stance-types.js';
import {
  registerPaperReaderTools,
  ToolArgsError,
  type HostToolDefinition,
  type HostToolsRegistry
} from '../src/server/host-tools.js';
import type { SearchIndexCoverage, TopicSummaryCoverage } from '../src/server/index-coverage.js';
import { Library } from '../src/server/library.js';
import { publicResource } from '../src/server/public-resource.js';
import { ReaderStore } from '../src/server/reader-store.js';
import {
  replaceDocPages,
  saveTopic,
  setPaperCard,
  upsertCitationStances
} from '../src/server/research-store.js';
import { createServices } from '../src/server/services.js';
import { seedExtractionCells } from './helpers/fixtures.js';

const EXPECTED_TOOLS = [
  'paper_reader_search',
  'paper_reader_topic_summary',
  'paper_reader_citation_stance',
  'paper_reader_field_trends'
];

function mockTrendFetch(): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const jsonRes = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    if (url.includes('api.openalex.org/works') && url.includes('group_by=primary_topic.id')) {
      return jsonRes({
        group_by: [
          { key: 'https://openalex.org/T1001', key_display_name: 'LLM Serving', count: 120 }
        ]
      });
    }
    if (url.includes('api.openalex.org/works') && url.includes('group_by=publication_year')) {
      const rows = url.includes('gap')
        ? [
            { key: '2022', count: 10 },
            { key: '2024', count: 40 },
            { key: '2025', count: 80 }
          ]
        : [
            { key: '2022', count: 10 },
            { key: '2023', count: 20 },
            { key: '2024', count: 40 },
            { key: '2025', count: 80 },
            { key: '2026', count: 25 }
          ];
      return jsonRes({ group_by: rows });
    }
    if (url.includes('api.openalex.org/works') && url.includes('cited_by_count')) {
      return jsonRes({
        results: [
          { publication_year: 2024, cited_by_count: 50 },
          { publication_year: 2025, cited_by_count: 70 }
        ]
      });
    }
    if (url.includes('europepmc/webservices/rest/search')) {
      return jsonRes({
        hitCount: 15,
        resultList: { result: [{ pubYear: '2024', citedByCount: 12 }] }
      });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

function tableCounts(db: DatabaseSync): Record<string, number> {
  const rows = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'doc_pages_fts_%' ORDER BY name"
    )
    .all();
  return Object.fromEntries(
    rows.map(r => {
      const n = String(r.name);
      return [n, Number(db.prepare(`SELECT count(*) AS n FROM "${n}"`).get()?.n ?? 0)];
    })
  );
}

async function assertToolArgsError(fn: () => Promise<unknown>): Promise<void> {
  await assert.rejects(fn, (err: unknown) => {
    assert.ok(err instanceof ToolArgsError, `expected ToolArgsError, got ${String(err)}`);
    assert.equal(err.name, 'ToolArgsError');
    assert.equal(err.status, 400);
    assert.equal(err.code, 'INVALID_ARGS');
    return true;
  });
}

function bindTools(
  root: string,
  library: Library,
  fetchFn?: typeof fetch
): Map<string, HostToolDefinition> {
  const tools = new Map<string, HostToolDefinition>();
  registerPaperReaderTools(
    {
      inject(_s, setup) {
        setup({
          tools: {
            register(d) {
              tools.set(d.name, d);
              return () => {};
            }
          }
        });
      }
    },
    { root, library, fetchFn }
  );
  return tools;
}

describe('DSH host read-only tools', () => {
  test('registers 4 read-only tools, returns accurate seeded data, rejects bad args, and never mutates SQLite', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'paper-reader-tools-'));
    try {
      const store = new ReaderStore(root);
      const library = new Library(root, publicResource, id => store.deleteDocument(id));
      store.updateDocTriage({
        docId: 'pagedattention',
        status: 'reading',
        starred: true,
        tags: ['llm-serving']
      });
      store.save('note', {
        docId: 'pagedattention',
        title: 'PagedAttention',
        page: 6,
        text: 'Block table maps logical KV blocks to physical blocks.',
        quote: 'block table'
      });
      store.saveAnnotation({
        id: randomUUID(),
        docId: 'pagedattention',
        kind: 'highlight',
        page: 6,
        color: 'green',
        text: 'KV cache paging highlight',
        quote: 'virtual memory paging'
      });
      const citing = await library.createAbstract({
        title: 'FlashDecoding++: Faster LLM Inference',
        authors: 'Hong et al.',
        venue: 'MLSys',
        year: '2024',
        doi: '10.1000/flash-dec',
        abstract:
          'Unlike PagedAttention (arXiv:2309.06180), which relies on virtual memory block tables for KV cache allocation, our kernel overlaps softmax synchronization.'
      });
      store.withDb(true, db => {
        replaceDocPages(db, 'pagedattention', [
          { page: 1, text: 'PagedAttention manages KV cache memory efficiently in LLM serving.' },
          {
            page: 6,
            text: 'The block table translates logical KV cache blocks to non-contiguous physical blocks.'
          }
        ]);
        replaceDocPages(db, citing.id, [{ page: 1, text: citing.abstract ?? '' }]);
        saveTopic(db, {
          id: 'topic-llm',
          name: 'LLM Serving',
          tag: 'llm-serving',
          description: 'Inference engines'
        });
        setPaperCard(db, {
          docId: 'pagedattention',
          sourceKind: 'pdf',
          problem: 'KV cache fragmentation',
          method: 'Virtual memory block table',
          findings: '2-4x throughput gain',
          limitations: 'Block-level copy-on-write overhead on small beams',
          futureWork: 'Extend paging to disaggregated prefill/decode',
          sourceHash: 'abc123',
          updatedAt: 1700000000000
        });
        db.prepare(
          'INSERT INTO extraction_tables(id,name,preset,criteria_json,columns_json,strict_criterion,threshold,updated_at) VALUES(?,?,?,?,?,?,?,?)'
        ).run(
          't1',
          'CS/AI Matrix',
          'cs_ai',
          '[]',
          JSON.stringify([{ id: 'method', name: 'Method', type: 'text' }]),
          0,
          0.6,
          1700000000000
        );
        db.prepare(
          'INSERT INTO extraction_cells(table_id,doc_id,col_id,value,quote,page,reasoning,verified,manual_override,source_kind,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
        ).run(
          't1',
          'pagedattention',
          'method',
          'PagedAttention block table',
          'block table translates',
          6,
          'Grounded',
          1,
          0,
          'pdf',
          'done',
          1700000000000
        );
        upsertCitationStances(db, [
          {
            targetKey: 'doi:10.1145/3600006.3613165',
            direction: 'cited_by',
            citingKey: 's2:ext-1',
            docId: 'pagedattention',
            source: 's2',
            citingTitle: 'SGLang RadixAttention',
            citingAuthors: ['Zheng et al.'],
            citingYear: 2024,
            section: 'Methods',
            context:
              'Building upon PagedAttention, RadixAttention shares KV prefixes via a radix tree.',
            stance: 'extending',
            rationale: 'Extends KV cache sharing with prefix trees.',
            isInfluential: true,
            isSelfCitation: false,
            manualOverride: false,
            updatedAt: '2025-01-01T00:00:00Z'
          }
        ]);
      });

      const registered = new Map<string, HostToolDefinition>();
      let disposed = 0;
      let teardown: (() => void) | undefined;
      const registry: HostToolsRegistry = {
        register(def) {
          registered.set(def.name, def);
          return () => {
            disposed++;
            registered.delete(def.name);
          };
        }
      };
      registerPaperReaderTools(
        {
          inject(services, setup) {
            assert.deepEqual(services, ['tools']);
            teardown = setup({ tools: registry });
          }
        },
        { root, library, fetchFn: mockTrendFetch(), nowYear: 2026 }
      );
      assert.deepEqual([...registered.keys()], EXPECTED_TOOLS);
      for (const tool of registered.values()) {
        assert.equal(tool.parameters.type, 'object');
        assert.equal(tool.parameters.additionalProperties, false);
        assert.equal(tool.isConcurrencySafe(), true);
      }

      const dbPath = path.join(root, 'reader.sqlite');
      const observer = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const beforeVersion = Number(
          observer.prepare('PRAGMA data_version').get()?.data_version ?? 0
        );
        const beforeCounts = tableCounts(observer);
        const beforeBytes = await readFile(dbPath);
        const searchTool = registered.get('paper_reader_search')!;
        assert.match(searchTool.description, /indexCoverage.*complete/s);
        const searchRes = (await searchTool.execute({
          query: 'block table',
          topic: 'LLM Serving',
          limit: 5
        })) as {
          pageHits: { docId: string; page: number }[];
          noteHits: { docId: string }[];
          indexCoverage: SearchIndexCoverage;
        };
        assert.ok(searchRes.pageHits.some(h => h.docId === 'pagedattention' && h.page === 6));
        assert.ok(searchRes.noteHits.some(h => h.docId === 'pagedattention'));
        assert.deepEqual(searchRes.indexCoverage, {
          totalDocuments: 1,
          searchableDocuments: 1,
          indexedDocuments: 1,
          indexedPages: 2,
          unindexedDocIds: [],
          abstractOnlyDocIds: [],
          status: 'complete'
        });
        const markRes = (await searchTool.execute({
          query: 'virtual memory paging',
          limit: 5
        })) as {
          highlightHits: { docId: string }[];
        };
        assert.ok(markRes.highlightHits.some(h => h.docId === 'pagedattention'));
        assert.match(searchTool.output.render({}, searchRes)[0].text, /pagedattention/);

        const topicTool = registered.get('paper_reader_topic_summary')!;
        assert.match(topicTool.description, /coverage.*unmatched.*not analyzed yet/s);
        const topicRes = (await topicTool.execute({ topic: 'LLM Serving' })) as {
          documentCount: number;
          coverage: TopicSummaryCoverage;
          paperCards: { docId: string }[];
          extractionTables: { rows: { docId: string }[] }[];
          limitations: unknown[];
          openProblems: unknown[];
        };
        assert.equal(topicRes.documentCount, 1);
        assert.equal(topicRes.paperCards[0].docId, 'pagedattention');
        assert.equal(topicRes.extractionTables[0].rows[0].docId, 'pagedattention');
        assert.equal(topicRes.limitations.length, 1);
        assert.equal(topicRes.openProblems.length, 1);
        assert.deepEqual(topicRes.coverage, {
          matchedBy: 'topic_name',
          totalDocuments: 1,
          cardsReady: 1,
          missingCardDocIds: [],
          extractedDocuments: 1,
          extractionCellCount: 1,
          status: 'complete'
        });
        const allRes = (await topicTool.execute({})) as {
          scope: string;
          documentCount: number;
          coverage: TopicSummaryCoverage;
        };
        assert.equal(allRes.scope, 'library');
        assert.equal(allRes.documentCount, 2);
        assert.deepEqual(allRes.coverage, {
          matchedBy: 'library',
          totalDocuments: 2,
          cardsReady: 1,
          missingCardDocIds: [citing.id],
          extractedDocuments: 1,
          extractionCellCount: 1,
          status: 'partial'
        });

        const stanceTool = registered.get('paper_reader_citation_stance')!;
        assert.match(
          stanceTool.description,
          /coverage.*citingPapers.*totalStatements.*classifiedCount\/totalStatements.*NEVER.*0 supporting/s
        );
        const stanceRes = (await stanceTool.execute({
          docId: 'pagedattention',
          direction: 'cited_by'
        })) as {
          sciteUrl: string;
          tallies: { extending: number; localBackCitations: number };
          coverage: CitationCoverage;
          statements: { source: string; citingDocId?: string }[];
        };
        assert.ok(stanceRes.sciteUrl.startsWith('https://scite.ai/'));
        assert.equal(stanceRes.tallies.extending, 1);
        assert.equal(stanceRes.tallies.localBackCitations, 1);
        assert.ok(
          stanceRes.statements.some(s => s.source === 'local' && s.citingDocId === citing.id)
        );
        assert.deepEqual(stanceRes.coverage, {
          citingPapers: 2,
          totalStatements: 2,
          readableContexts: 2,
          missingContexts: 0,
          classifiedCount: 1,
          unclassifiedCount: 1,
          coverageState: 'partial',
          scope: 'cached_external'
        });

        const trendsTool = registered.get('paper_reader_field_trends')!;
        assert.match(
          trendsTool.description,
          /startYear.*endYear.*requestedWindow.*actualWindow.*missingRequestedYears/
        );
        const trendsRes = (await trendsTool.execute({
          query: 'LLM inference',
          windowYears: 3,
          metric: 'volume',
          sources: ['openalex', 'europepmc']
        })) as {
          source: string;
          years: number[];
          ytdYear: number | null;
          requestedWindow: { startYear: number; endYear: number };
          actualWindow: { startYear: number; endYear: number } | null;
          missingRequestedYears: number[];
          topics: {
            topicId: string;
            localCount: number;
            totalVolume: number;
            citationHeat: number;
            cells: { year: number; volume: number }[];
          }[];
        };
        assert.equal(trendsRes.source, 'all');
        assert.ok(trendsRes.topics.some(t => t.topicId === 'T1001' && t.localCount === 1));
        assert.deepEqual(trendsRes.years, [2024, 2025, 2026]);
        assert.equal(trendsRes.ytdYear, 2026);
        assert.deepEqual(trendsRes.requestedWindow, { startYear: 2024, endYear: 2026 });
        assert.deepEqual(trendsRes.missingRequestedYears, []);

        const fixedRes = (await trendsTool.execute({
          query: 'LLM inference',
          startYear: 2022,
          endYear: 2024,
          sources: ['openalex']
        })) as typeof trendsRes;
        assert.deepEqual(fixedRes.years, [2022, 2023, 2024]);
        assert.equal(fixedRes.ytdYear, null);
        assert.deepEqual(fixedRes.requestedWindow, { startYear: 2022, endYear: 2024 });
        assert.deepEqual(fixedRes.actualWindow, { startYear: 2022, endYear: 2024 });
        assert.deepEqual(fixedRes.missingRequestedYears, []);
        assert.deepEqual(
          fixedRes.topics[0].cells.map(c => c.year),
          [2022, 2023, 2024]
        );
        assert.equal(fixedRes.topics[0].totalVolume, 70);
        assert.equal(fixedRes.topics[0].citationHeat, 50);

        const gapRes = (await trendsTool.execute({
          query: 'LLM gap',
          startYear: 2022,
          endYear: 2024,
          sources: ['openalex']
        })) as typeof trendsRes;
        assert.deepEqual(gapRes.years, [2022, 2024]);
        assert.deepEqual(gapRes.missingRequestedYears, [2023]);
        assert.equal(gapRes.ytdYear, null);

        assert.equal(
          Number(observer.prepare('PRAGMA data_version').get()?.data_version ?? 0),
          beforeVersion
        );
        assert.deepEqual(tableCounts(observer), beforeCounts);
        assert.equal(Buffer.compare(beforeBytes, await readFile(dbPath)), 0);
      } finally {
        observer.close();
      }

      const invalidCases: [string, unknown][] = [
        ['paper_reader_search', {}],
        ['paper_reader_search', { query: '   ' }],
        ['paper_reader_search', { query: 'kv', extra: true }],
        ['paper_reader_search', { query: 'kv', limit: 0 }],
        ['paper_reader_search', { query: 'kv', limit: 51 }],
        ['paper_reader_search', { query: 'kv', limit: 2.5 }],
        ['paper_reader_topic_summary', { topic: 42 }],
        ['paper_reader_topic_summary', { unknownKey: 'x' }],
        ['paper_reader_citation_stance', {}],
        ['paper_reader_citation_stance', { docId: 'pagedattention', direction: 'invalid' }],
        ['paper_reader_field_trends', { query: 'llm', windowYears: 4 }],
        ['paper_reader_field_trends', { query: 'llm', metric: 'invalid' }],
        ['paper_reader_field_trends', { query: 'llm', startYear: 2024, endYear: 2022 }],
        ['paper_reader_field_trends', { query: 'llm', startYear: 2022 }],
        ['paper_reader_field_trends', { query: 'llm', endYear: 2024 }],
        ['paper_reader_field_trends', { query: 'llm', startYear: 1949, endYear: 1955 }],
        ['paper_reader_field_trends', { query: 'llm', startYear: 2022, endYear: 2027 }],
        ['paper_reader_field_trends', { query: 'llm', startYear: 2010, endYear: 2025 }],
        ['paper_reader_field_trends', { query: 'llm', startYear: 2022.5, endYear: 2024 }],
        ['paper_reader_field_trends', { query: 'llm', sources: ['arxiv'] }],
        ['paper_reader_field_trends', { query: 'llm', sources: [] }],
        ['paper_reader_field_trends', { query: '((()))', sources: ['europepmc'] }],
        ['paper_reader_search', Object.create({ query: 'kv' })]
      ];
      for (const [name, badArgs] of invalidCases) {
        await assertToolArgsError(() => registered.get(name)!.execute(badArgs));
      }

      teardown?.();
      assert.equal(disposed, 4);
      assert.equal(registered.size, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('creates zero files on empty root and never mutates chmod 0444 legacy v2 reader.sqlite', async () => {
    const emptyRoot = await mkdtemp(path.join(tmpdir(), 'paper-reader-empty-'));
    const legacyRoot = await mkdtemp(path.join(tmpdir(), 'paper-reader-legacy-'));
    const runAll = async (root: string) => {
      const tools = bindTools(root, new Library(root, publicResource), mockTrendFetch());
      const search = (await tools
        .get('paper_reader_search')!
        .execute({ query: 'PagedAttention' })) as {
        metadataHits: { docId: string }[];
        noteHits: { docId: string }[];
        indexCoverage: SearchIndexCoverage;
      };
      await tools.get('paper_reader_topic_summary')!.execute({});
      await tools
        .get('paper_reader_citation_stance')!
        .execute({ docId: 'pagedattention', direction: 'cited_by' });
      await tools
        .get('paper_reader_field_trends')!
        .execute({ query: 'LLM inference', windowYears: 3, sources: ['openalex', 'europepmc'] });
      return search;
    };
    const dbPath = path.join(legacyRoot, 'reader.sqlite');
    try {
      const searchEmpty = await runAll(emptyRoot);
      assert.ok(searchEmpty.metadataHits.some(h => h.docId === 'pagedattention'));
      assert.deepEqual(searchEmpty.indexCoverage, {
        totalDocuments: 1,
        searchableDocuments: 1,
        indexedDocuments: 0,
        indexedPages: 0,
        unindexedDocIds: ['pagedattention'],
        abstractOnlyDocIds: [],
        status: 'unindexed'
      });
      assert.deepEqual(readdirSync(emptyRoot), []);

      const legacyDb = new DatabaseSync(dbPath);
      try {
        legacyDb.exec(
          "CREATE TABLE prefs(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL) STRICT; CREATE TABLE entries(id TEXT PRIMARY KEY, kind TEXT NOT NULL, docId TEXT NOT NULL, page INTEGER NOT NULL, anchor TEXT NOT NULL, text TEXT NOT NULL, label TEXT NOT NULL, quote TEXT NOT NULL, updatedAt TEXT NOT NULL) STRICT; CREATE TABLE annotations(id TEXT PRIMARY KEY, docId TEXT NOT NULL, content TEXT, updatedAt TEXT NOT NULL) STRICT; CREATE TABLE doc_meta(docId TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'unread', starred INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]', lastOpenedAt INTEGER, lastPage INTEGER, pageCount INTEGER, scrollFraction REAL) STRICT;"
        );
        for (const t of [
          'citations',
          'notebooks',
          'notebook_documents',
          'notebook_vaults',
          'chat_exchanges',
          'zotero_authorizations',
          'zotero_sources',
          'book_positions',
          'pdf_outlines',
          'article_captures'
        ]) {
          legacyDb.exec(`CREATE TABLE ${t}(id TEXT PRIMARY KEY) STRICT`);
        }
        legacyDb
          .prepare(
            "INSERT INTO entries(id,kind,docId,page,anchor,text,label,quote,updatedAt) VALUES('n1','note','pagedattention',6,'','PagedAttention legacy note','','','2025-01-01T00:00:00Z')"
          )
          .run();
        legacyDb.exec('PRAGMA user_version=2');
      } finally {
        legacyDb.close();
      }
      await chmod(dbPath, 0o444);
      const beforeBytes = await readFile(dbPath);
      const beforeMtime = statSync(dbPath).mtimeMs;
      const searchLegacy = await runAll(legacyRoot);
      assert.equal(searchLegacy.noteHits.length, 1);
      assert.equal(searchLegacy.indexCoverage.status, 'unindexed');
      assert.deepEqual(searchLegacy.indexCoverage.unindexedDocIds, ['pagedattention']);
      assert.equal(Buffer.compare(beforeBytes, await readFile(dbPath)), 0);
      assert.equal(statSync(dbPath).mtimeMs, beforeMtime);
      assert.deepEqual(readdirSync(legacyRoot), ['reader.sqlite']);
      const obs = new DatabaseSync(dbPath, { readOnly: true });
      try {
        assert.equal(Object.keys(tableCounts(obs)).length, 14);
      } finally {
        obs.close();
      }
    } finally {
      await chmod(dbPath, 0o600).catch(() => {});
      await rm(emptyRoot, { recursive: true, force: true });
      await rm(legacyRoot, { recursive: true, force: true });
    }
  });

  test('reports cold, partial, complete, and no_searchable_docs FTS coverage across read-only search and pages.index', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'paper-reader-index-cov-'));
    try {
      const store = new ReaderStore(root);
      const library = new Library(root, publicResource, id => store.deleteDocument(id));
      const act = createServices({ root, library, store });
      const search = bindTools(root, library).get('paper_reader_search')!;

      const cold = (await search.execute({ query: 'block table' })) as {
        pageHits: { docId: string; page: number }[];
        indexCoverage: SearchIndexCoverage;
      };
      assert.deepEqual(cold.pageHits, []);
      assert.deepEqual(cold.indexCoverage, {
        totalDocuments: 1,
        searchableDocuments: 1,
        indexedDocuments: 0,
        indexedPages: 0,
        unindexedDocIds: ['pagedattention'],
        abstractOnlyDocIds: [],
        status: 'unindexed'
      });
      assert.deepEqual(readdirSync(root), []);

      const [idxA, idxB] = await Promise.all([
        act('pages.index', { docId: 'pagedattention' }),
        act('pages.index', { docId: 'pagedattention' })
      ]);
      assert.equal(idxA.pages, 16);
      assert.equal(idxB.pages, 16);
      const ready = (await search.execute({ query: 'block table' })) as {
        pageHits: { docId: string; page: number; snippet: string }[];
        indexCoverage: SearchIndexCoverage;
      };
      assert.deepEqual(ready.indexCoverage, {
        totalDocuments: 1,
        searchableDocuments: 1,
        indexedDocuments: 1,
        indexedPages: 16,
        unindexedDocIds: [],
        abstractOnlyDocIds: [],
        status: 'complete'
      });
      const hitPages = new Set(
        ready.pageHits.filter(h => h.docId === 'pagedattention').map(h => h.page)
      );
      assert.ok(
        hitPages.has(6) && hitPages.has(9) && hitPages.has(12),
        `expected pages 6, 9, 12 in ${[...hitPages].join(',')}`
      );
      const validZero = (await search.execute({ query: 'ZzAbsentQuartz' })) as {
        pageHits: unknown[];
        indexCoverage: SearchIndexCoverage;
      };
      assert.deepEqual(validZero.pageHits, []);
      assert.equal(validZero.indexCoverage.status, 'complete');

      const unindexedWeb = (
        await library.importWebDocument({
          url: 'https://example.org/unindexed',
          title: 'Unindexed Web',
          paragraphs: ['Fresh unindexed paragraph.']
        })
      ).doc;
      const absDoc = await library.createAbstract({
        title: 'Abstract Only Study',
        abstract: 'Summary without full PDF.'
      });
      store.updateDocTriage({ docId: absDoc.id, tags: ['abs-only'] });
      assert.deepEqual(
        ((await search.execute({ query: 'block table' })) as { indexCoverage: SearchIndexCoverage })
          .indexCoverage,
        {
          totalDocuments: 3,
          searchableDocuments: 2,
          indexedDocuments: 1,
          indexedPages: 16,
          unindexedDocIds: [unindexedWeb.id],
          abstractOnlyDocIds: [absDoc.id],
          status: 'partial'
        }
      );
      assert.deepEqual(
        (
          (await search.execute({ query: 'block table', topic: 'abs-only' })) as {
            indexCoverage: SearchIndexCoverage;
          }
        ).indexCoverage,
        {
          totalDocuments: 1,
          searchableDocuments: 0,
          indexedDocuments: 0,
          indexedPages: 0,
          unindexedDocIds: [],
          abstractOnlyDocIds: [absDoc.id],
          status: 'no_searchable_docs'
        }
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('reports explicit topic summary coverage for partial, unanalyzed, matchedBy modes, and unmatched scopes', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'paper-reader-topic-cov-'));
    try {
      const store = new ReaderStore(root);
      const library = new Library(root, publicResource, id => store.deleteDocument(id));
      const docB = await library.createAbstract({
        title: 'KV Cache Compression',
        abstract: 'Compresses KV caches.'
      });
      const docC = await library.createAbstract({
        title: 'Fresh Unanalyzed Paper',
        abstract: 'Not yet summarized.'
      });
      const docTag = await library.createAbstract({
        title: 'Tag-Only Paper',
        abstract: 'Tagged without topic row.'
      });
      store.updateDocTriage({ docId: 'pagedattention', tags: ['kv-cache'] });
      store.updateDocTriage({ docId: docB.id, tags: ['kv-cache'] });
      store.updateDocTriage({ docId: docC.id, tags: ['fresh-topic'] });
      store.updateDocTriage({ docId: docTag.id, tags: ['ad-hoc'] });
      store.withDb(true, db => {
        saveTopic(db, {
          id: 'topic-kv',
          name: 'KV Caching',
          tag: 'kv-cache',
          zoteroCollection: 'KV Col'
        });
        saveTopic(db, { id: 'topic-fresh', name: 'Fresh Topic', tag: 'fresh-topic' });
        setPaperCard(db, {
          docId: 'pagedattention',
          sourceKind: 'pdf',
          problem: 'Fragmentation',
          method: 'Block table',
          findings: 'Higher throughput',
          limitations: 'Copy overhead',
          futureWork: 'Disaggregation',
          sourceHash: 'h1',
          updatedAt: 1700000000000
        });
        db.prepare(
          'INSERT INTO extraction_tables(id,name,preset,criteria_json,columns_json,strict_criterion,threshold,updated_at) VALUES(?,?,?,?,?,?,?,?)'
        ).run(
          't1',
          'Matrix',
          'cs_ai',
          '[]',
          JSON.stringify([{ id: 'method', name: 'Method', type: 'text' }]),
          0,
          0.6,
          1700000000000
        );
        seedExtractionCells(db, 't1', 'pagedattention', docB.id, 'abstract');
      });
      const summarize = (args: Record<string, unknown>) =>
        bindTools(root, library).get('paper_reader_topic_summary')!.execute(args) as Promise<{
          coverage: TopicSummaryCoverage;
        }>;
      assert.deepEqual((await summarize({ topic: 'KV Caching' })).coverage, {
        matchedBy: 'topic_name',
        totalDocuments: 2,
        cardsReady: 1,
        missingCardDocIds: [docB.id],
        extractedDocuments: 1,
        extractionCellCount: 1,
        status: 'partial'
      });
      assert.equal((await summarize({ topic: 'topic-kv' })).coverage.matchedBy, 'topic_id');
      assert.equal((await summarize({ topic: 'kv-cache' })).coverage.matchedBy, 'tag');
      assert.equal((await summarize({ topic: 'KV Col' })).coverage.matchedBy, 'zotero_collection');
      assert.deepEqual((await summarize({ topic: 'Fresh Topic' })).coverage, {
        matchedBy: 'topic_name',
        totalDocuments: 1,
        cardsReady: 0,
        missingCardDocIds: [docC.id],
        extractedDocuments: 0,
        extractionCellCount: 0,
        status: 'unanalyzed'
      });
      assert.deepEqual((await summarize({ topic: 'ad-hoc' })).coverage, {
        matchedBy: 'tag',
        totalDocuments: 1,
        cardsReady: 0,
        missingCardDocIds: [docTag.id],
        extractedDocuments: 0,
        extractionCellCount: 0,
        status: 'unanalyzed'
      });
      assert.deepEqual((await summarize({ topic: 'No Such Topic' })).coverage, {
        matchedBy: 'unmatched',
        totalDocuments: 0,
        cardsReady: 0,
        missingCardDocIds: [],
        extractedDocuments: 0,
        extractionCellCount: 0,
        status: 'unmatched'
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('paper_reader_citation_stance reports identical coverage across unclassified, partial override, and complete states', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'paper-reader-cit-host-'));
    try {
      const store = new ReaderStore(root);
      const library = new Library(root, publicResource, id => store.deleteDocument(id));
      const act = createServices({ root, library, store });
      const targetDoc = await library.createAbstract({
        title: 'Coverage Host Target',
        authors: 'Ada',
        year: '2024',
        doi: '10.1000/cov-host',
        abstract: 'Target.'
      });
      const rows = Array.from({ length: 25 }, (_, i) => ({
        targetKey: 'doi:10.1000/cov-host',
        direction: 'cited_by' as const,
        citingKey: `s2:p${i < 19 ? i : i - 19}${i < 19 ? '' : `#${i}`}`,
        docId: targetDoc.id,
        source: 's2' as const,
        citingTitle: `Paper ${i < 19 ? i : i - 19}`,
        citingAuthors: ['Lee'],
        citingYear: 2025,
        citingDoi: `10.1000/ch-${i < 19 ? i : i - 19}`,
        section: 'Results' as const,
        context: i < 20 ? `Snippet ${i} discussing target.` : '',
        stance: 'unclassified' as const,
        rationale: '',
        isInfluential: false,
        isSelfCitation: false,
        manualOverride: false,
        updatedAt: '2026-01-01T00:00:00Z'
      }));
      store.withDb(true, db => upsertCitationStances(db, rows));
      const stanceTool = bindTools(root, library).get('paper_reader_citation_stance')!;
      const r0 = (await stanceTool.execute({ docId: targetDoc.id })) as {
        coverage: CitationCoverage;
      };
      assert.deepEqual(
        r0.coverage,
        (await act('citations.summary', { docId: targetDoc.id })).coverage
      );
      assert.deepEqual(r0.coverage, {
        citingPapers: 19,
        totalStatements: 25,
        readableContexts: 20,
        missingContexts: 5,
        classifiedCount: 0,
        unclassifiedCount: 25,
        coverageState: 'unclassified',
        scope: 'cached_external'
      });
      const over = await act('citations.reclassify', {
        targetKey: 'doi:10.1000/cov-host',
        direction: 'cited_by',
        citingKey: 's2:p0',
        stance: 'supporting'
      });
      const r1 = (await stanceTool.execute({ docId: targetDoc.id })) as {
        coverage: CitationCoverage;
      };
      assert.deepEqual(r1.coverage, over.coverage);
      assert.equal(r1.coverage.coverageState, 'partial');
      assert.equal(r1.coverage.classifiedCount, 1);
      assert.equal(r1.coverage.unclassifiedCount, 24);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('degrades gracefully when ctx.inject or tools service is unavailable', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'paper-reader-tools-graceful-'));
    try {
      const library = new Library(root, publicResource);
      assert.doesNotThrow(() => registerPaperReaderTools(undefined, { root, library }));
      assert.doesNotThrow(() => registerPaperReaderTools({}, { root, library }));
      assert.doesNotThrow(() =>
        registerPaperReaderTools({ inject: (_s, setup) => setup({}) }, { root, library })
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
