import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { formatCitationCoverageSummary, formatStanceCount } from '../src/shared/citation-coverage.js';
import type { CitationCoverage, CitationStatement, CitationTallies } from '../src/shared/citation-stance-types.js';
import {
  buildScopedHistory,
  canonicalScopeDocIds,
  LibraryChatBranchStore
} from '../src/shared/library-chat-branches.js';
import type { TrendCell, TrendTopicRow, TrendYearRange } from '../src/shared/research-types.js';
import { registerPaperReaderTools, type HostToolDefinition } from '../src/server/host-tools.js';
import type { SearchIndexCoverage, TopicSummaryCoverage } from '../src/server/index-coverage.js';
import { Library } from '../src/server/library.js';
import { publicResource } from '../src/server/public-resource.js';
import { ReaderStore } from '../src/server/reader-store.js';
import { saveTopic, setPaperCard, upsertCitationStances } from '../src/server/research-store.js';
import { createServices } from '../src/server/services.js';

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type TrendsRes = {
  years: number[];
  ytdYear: number | null;
  requestedWindow: TrendYearRange;
  actualWindow: TrendYearRange | null;
  missingRequestedYears: number[];
  topics: (Pick<TrendTopicRow, 'totalVolume' | 'growth' | 'citationHeat'> & { cells: TrendCell[] })[];
};

async function buildRefLibrary(
  t: TestContext,
  opts?: { fetchFn?: typeof fetch; ctx?: Parameters<typeof createServices>[0]['ctx'] }
) {
  const root = await mkdtemp(path.join(tmpdir(), 'ref-tool-denom-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ReaderStore(root),
    library = new Library(root, publicResource, id => store.deleteDocument(id));
  const docA = (
    await library.importWebDocument({
      url: 'https://ref.example/alpha',
      title: 'Alpha Serving Runtime',
      authors: 'Alpha et al.',
      year: '2024',
      paragraphs: ['Alpha Serving Runtime measured 7319 tokens per second on a single GPU.']
    })
  ).doc;
  const docB = await library.createAbstract({
    title: 'Beta Clinical Trial',
    authors: 'Beta et al.',
    year: '2021',
    doi: '10.1000/ref-beta-2021',
    abstract: 'Once-weekly treatment achieved 14.9% mean body weight reduction.'
  });
  const tools = new Map<string, HostToolDefinition>();
  registerPaperReaderTools(
    {
      inject(_s, setup) {
        setup({
          tools: {
            register(def) {
              tools.set(def.name, def);
              return () => {};
            }
          }
        });
      }
    },
    { root, library, fetchFn: opts?.fetchFn, nowYear: 2026 }
  );
  return {
    store,
    act: createServices({ root, library, store, ctx: opts?.ctx, fetchImpl: opts?.fetchFn }),
    tools,
    docA,
    docB,
    docC: 'pagedattention' as const
  };
}

describe('RFC-001 H08-H11 deterministic reference-library tool denominators', () => {
  test('H11/M40 paper_reader_search distinguishes cold unindexed, partial, complete hits, and verified zero', async t => {
    const { act, tools, docA, docB, docC } = await buildRefLibrary(t);
    const runSearch = (query: string) =>
      tools.get('paper_reader_search')!.execute({ query }) as Promise<{
        pageHits: { docId: string; page: number }[];
        indexCoverage: SearchIndexCoverage;
      }>;

    const cold = await runSearch('block table');
    assert.deepEqual(cold.pageHits, []);
    assert.deepEqual(cold.indexCoverage, {
      totalDocuments: 3,
      searchableDocuments: 2,
      indexedDocuments: 0,
      indexedPages: 0,
      unindexedDocIds: [docC, docA.id],
      abstractOnlyDocIds: [docB.id],
      status: 'unindexed'
    });

    await act('pages.index', { docId: docA.id });
    const partial = await runSearch('block table');
    assert.deepEqual(partial.pageHits, []);
    assert.deepEqual(partial.indexCoverage, {
      totalDocuments: 3,
      searchableDocuments: 2,
      indexedDocuments: 1,
      indexedPages: 1,
      unindexedDocIds: [docC],
      abstractOnlyDocIds: [docB.id],
      status: 'partial'
    });

    await act('pages.index', { docId: docC });
    const complete = await runSearch('block table');
    assert.deepEqual(complete.indexCoverage, {
      totalDocuments: 3,
      searchableDocuments: 2,
      indexedDocuments: 2,
      indexedPages: 17,
      unindexedDocIds: [],
      abstractOnlyDocIds: [docB.id],
      status: 'complete'
    });
    const hitPages = new Set(complete.pageHits.filter(h => h.docId === docC).map(h => h.page));
    assert.ok(
      hitPages.has(6) && hitPages.has(9) && hitPages.has(12),
      `expected pages 6, 9, 12 in ${[...hitPages].join(',')}`
    );
    assert.equal(
      complete.pageHits.some(h => h.docId === docA.id),
      false
    );

    const factHit = await runSearch('7319');
    assert.ok(
      factHit.indexCoverage.status === 'complete' && factHit.pageHits.some(h => h.docId === docA.id && h.page === 1)
    );
    const verifiedZero = await runSearch('ZzAbsentQuartz');
    assert.deepEqual(
      [verifiedZero.pageHits, verifiedZero.indexCoverage.status, verifiedZero.indexCoverage.indexedDocuments],
      [[], 'complete', 2]
    );
  });

  test('H11/M45 paper_reader_topic_summary reports exact partial coverage and explicit unmatched scope', async t => {
    const { store, tools, docA, docC } = await buildRefLibrary(t);
    for (const docId of [docC, docA.id]) store.updateDocTriage({ docId, tags: ['ref-serving'] });
    store.withDb(true, db => {
      saveTopic(db, { id: 'topic-ref', name: 'Reference Serving', tag: 'ref-serving', description: 'Benchmark scope' });
      setPaperCard(db, {
        docId: docC,
        sourceKind: 'pdf',
        problem: 'KV fragmentation',
        method: 'Block table',
        findings: 'Higher throughput',
        limitations: 'Copy-on-write overhead',
        futureWork: 'Disaggregated serving',
        sourceHash: 'ref-card-1',
        updatedAt: 1700000000000
      });
      db.prepare(
        'INSERT INTO extraction_tables(id,name,preset,criteria_json,columns_json,strict_criterion,threshold,updated_at) VALUES(?,?,?,?,?,?,?,?)'
      ).run(
        'ref-t1',
        'Ref Matrix',
        'cs_ai',
        '[]',
        JSON.stringify([{ id: 'method', name: 'Method', type: 'text' }]),
        0,
        0.6,
        1700000000000
      );
      const ins = db.prepare(
        'INSERT INTO extraction_cells(table_id,doc_id,col_id,value,quote,page,reasoning,verified,manual_override,source_kind,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
      );
      ins.run(
        'ref-t1',
        docC,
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
      ins.run('ref-t1', docA.id, '__screen__', 'yes', '', null, 'Included', 0, 1, 'web', 'done', 1700000000000);
    });
    const summarize = (topic: string) =>
      tools.get('paper_reader_topic_summary')!.execute({ topic }) as Promise<{
        documentCount: number;
        matchedTopic: unknown;
        documents: unknown[];
        paperCards: { docId: string }[];
        limitations: unknown[];
        openProblems: unknown[];
        coverage: TopicSummaryCoverage;
      }>;

    const partial = await summarize('Reference Serving');
    assert.deepEqual(partial.coverage, {
      matchedBy: 'topic_name',
      totalDocuments: 2,
      cardsReady: 1,
      missingCardDocIds: [docA.id],
      extractedDocuments: 1,
      extractionCellCount: 1,
      status: 'partial'
    });
    assert.deepEqual(
      [partial.documentCount, partial.paperCards.length, partial.limitations.length, partial.openProblems.length],
      [2, 1, 1, 1]
    );
    const byId = await summarize('topic-ref');
    assert.deepEqual(
      [byId.coverage.matchedBy, byId.coverage.totalDocuments, byId.coverage.cardsReady],
      ['topic_id', 2, 1]
    );

    const unmatched = await summarize('NoSuchReferenceTopic');
    assert.deepEqual([unmatched.matchedTopic, unmatched.documentCount, unmatched.documents], [null, 0, []]);
    assert.deepEqual(unmatched.coverage, {
      matchedBy: 'unmatched',
      totalDocuments: 0,
      cardsReady: 0,
      missingCardDocIds: [],
      extractedDocuments: 0,
      extractionCellCount: 0,
      status: 'unmatched'
    });
  });

  test('H10/M39 paper_reader_citation_stance replays 0/25 unclassified, 1/25 partial, and 25/25 verified-zero states', async t => {
    const { store, act, tools, docB } = await buildRefLibrary(t);
    const targetKey = 'doi:10.1000/ref-beta-2021';
    const buildRows = (stanceAt: (i: number) => CitationStatement['stance']): CitationStatement[] =>
      Array.from({ length: 25 }, (_, i) => {
        const p = i < 19 ? i : i - 19;
        return {
          targetKey,
          direction: 'cited_by',
          citingKey: `s2:ref-p${p}${i < 19 ? '' : `#${i}`}`,
          docId: docB.id,
          source: 's2',
          citingTitle: `Ref Citing Paper ${p}`,
          citingAuthors: ['Chen'],
          citingYear: 2025,
          citingDoi: `10.1000/ref-c-${p}`,
          section: 'Results',
          context: `Context ${i} evaluating the Beta Clinical Trial findings.`,
          stance: stanceAt(i),
          rationale: '',
          isInfluential: false,
          isSelfCitation: false,
          manualOverride: false,
          updatedAt: '2026-01-01T00:00:00Z'
        };
      });
    const readStance = () =>
      tools.get('paper_reader_citation_stance')!.execute({ docId: docB.id, direction: 'cited_by' }) as Promise<{
        tallies: CitationTallies;
        coverage: CitationCoverage;
      }>;

    store.withDb(true, db =>
      upsertCitationStances(
        db,
        buildRows(() => 'unclassified')
      )
    );
    const s1 = await readStance();
    assert.deepEqual(s1.coverage, {
      citingPapers: 19,
      totalStatements: 25,
      readableContexts: 25,
      missingContexts: 0,
      classifiedCount: 0,
      unclassifiedCount: 25,
      coverageState: 'unclassified',
      scope: 'cached_external'
    });
    assert.equal(
      formatCitationCoverageSummary(s1.coverage, false),
      '19 citing papers · 25 statements · 0/25 classified'
    );
    for (const st of ['supporting', 'contrasting', 'mentioning'] as const) {
      assert.deepEqual(formatStanceCount(st, s1.tallies[st], s1.coverage, false), {
        text: 'Pending',
        detail: 'Pending (0/25 classified)',
        pending: true
      });
      assert.equal(formatStanceCount(st, s1.tallies[st], s1.coverage, true).text, '待判断');
    }

    const over = await act('citations.reclassify', {
      targetKey,
      direction: 'cited_by',
      citingKey: 's2:ref-p0',
      stance: 'supporting',
      rationale: 'Verified.'
    });
    const s2 = await readStance();
    assert.deepEqual(s2.coverage, over.coverage);
    assert.deepEqual(s2.coverage, {
      citingPapers: 19,
      totalStatements: 25,
      readableContexts: 25,
      missingContexts: 0,
      classifiedCount: 1,
      unclassifiedCount: 24,
      coverageState: 'partial',
      scope: 'cached_external'
    });
    assert.deepEqual([s2.tallies.supporting, s2.tallies.unclassified], [1, 24]);
    assert.deepEqual(formatStanceCount('supporting', s2.tallies.supporting, s2.coverage, false), {
      text: '1',
      detail: '1 of 1 classified (24 pending)',
      pending: false
    });

    await act('citations.reclassify', {
      targetKey,
      direction: 'cited_by',
      citingKey: 's2:ref-p0',
      stance: 'contrasting',
      rationale: 'Re-evaluated.'
    });
    store.withDb(true, db =>
      upsertCitationStances(
        db,
        buildRows(i => (i < 5 ? 'contrasting' : 'mentioning'))
      )
    );
    const s3 = await readStance();
    assert.deepEqual(s3.coverage, {
      citingPapers: 19,
      totalStatements: 25,
      readableContexts: 25,
      missingContexts: 0,
      classifiedCount: 25,
      unclassifiedCount: 0,
      coverageState: 'complete',
      scope: 'cached_external'
    });
    assert.deepEqual(
      [s3.tallies.supporting, s3.tallies.contrasting, s3.tallies.mentioning, s3.tallies.unclassified],
      [0, 5, 20, 0]
    );
    assert.deepEqual(formatStanceCount('supporting', s3.tallies.supporting, s3.coverage, false), {
      text: '0',
      detail: '0 of 25 classified',
      pending: false
    });
  });

  test('H09a/H09b paper_reader_field_trends crops historical window cleanly and separates confirmed zero from missing years', async t => {
    const fetchFn: typeof fetch = async input => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.hostname === 'api.openalex.org') {
        const gb = url.searchParams.get('group_by') ?? '';
        if (gb === 'primary_topic.id')
          return jsonRes({
            group_by: [{ key: 'https://openalex.org/T9001', key_display_name: 'KV Cache Serving', count: 60 }]
          });
        if (gb === 'publication_year')
          return jsonRes({
            group_by: [
              { key: '2021', count: 4 },
              { key: '2022', count: 12 },
              { key: '2023', count: 18 },
              { key: '2024', count: 30 },
              { key: '2025', count: 55 },
              { key: '2026', count: 19 }
            ]
          });
        return jsonRes({
          results: [
            { publication_year: 2023, cited_by_count: 20 },
            { publication_year: 2024, cited_by_count: 40 },
            { publication_year: 2025, cited_by_count: 900 },
            { publication_year: 2026, cited_by_count: 1200 }
          ]
        });
      }
      if (url.hostname === 'www.ebi.ac.uk') {
        if (url.searchParams.get('resultType') === 'core') return jsonRes({ resultList: { result: [] } });
        const yr = /PUB_YEAR:(\d{4})/.exec(url.searchParams.get('query') ?? '')?.[1];
        if (yr === '2024') return jsonRes({}, 500);
        if (yr === '2023' || yr === '2025') return jsonRes({ hitCount: yr === '2023' ? 0 : 7 });
        return jsonRes({ resultList: { result: [{ pubYear: '2025', citedByCount: 14 }] } });
      }
      return jsonRes({}, 404);
    };
    const { tools } = await buildRefLibrary(t, { fetchFn });
    const trendsTool = tools.get('paper_reader_field_trends')!;

    const hist = (await trendsTool.execute({
      query: 'KV serving',
      startYear: 2022,
      endYear: 2024,
      sources: ['openalex']
    })) as TrendsRes;
    assert.deepEqual(
      [hist.years, hist.requestedWindow, hist.actualWindow, hist.missingRequestedYears, hist.ytdYear],
      [[2022, 2023, 2024], { startYear: 2022, endYear: 2024 }, { startYear: 2022, endYear: 2024 }, [], null]
    );
    assert.deepEqual(
      hist.topics[0].cells.map(c => [c.year, c.volume]),
      [
        [2022, 12],
        [2023, 18],
        [2024, 30]
      ]
    );
    assert.deepEqual([hist.topics[0].totalVolume, hist.topics[0].citationHeat], [60, 30]);
    assert.equal(/\b202[56]\b/.test(trendsTool.output.render({}, hist)[0].text), false);

    const gap = (await trendsTool.execute({
      query: 'rare-enzyme',
      startYear: 2023,
      endYear: 2025,
      sources: ['europepmc']
    })) as TrendsRes;
    assert.deepEqual([gap.years, gap.missingRequestedYears, gap.ytdYear], [[2023, 2024, 2025], [2024], null]);
    const row = gap.topics[0];
    assert.deepEqual(
      row.cells.map(c => [c.year, c.status, c.volume, c.yoyGrowth]),
      [
        [2023, 'ok', 0, null],
        [2024, 'missing', null, null],
        [2025, 'ok', 7, null]
      ]
    );
    assert.deepEqual([row.cells[1].error, row.growth, row.totalVolume], ['HTTP 500', null, 7]);
  });

  test('H08/M37 library.chat isolates A+B -> B+C scope without leaking Doc A fact 7319 or fabricating Doc B page', async t => {
    let lastPayload: Record<string, unknown> | undefined,
      docAId = '';
    const ctx = {
      llm: {
        listProviders: () => [{ id: 'ref-provider' }],
        listModels: async () => [{ id: 'ref-model', name: 'Ref Model', inputModalities: ['text'] }],
        stream: async function* (req: { system: string; messages: { content: { text?: string }[] }[] }) {
          const body = JSON.parse(req.messages[0]?.content[0]?.text || '{}') as Record<string, unknown>;
          if (req.system.includes('structured research paper card')) {
            yield {
              type: 'text-delta',
              text: JSON.stringify({ problem: 'P', method: 'M', findings: 'F', limitations: 'L', futureWork: 'FW' })
            };
            yield { type: 'finish', reason: { kind: 'stop' } };
            return;
          }
          lastPayload = body;
          const hasA = ((body.papers ?? []) as { docId: string }[]).some(p => p.docId === docAId);
          yield {
            type: 'text-delta',
            text: hasA
              ? 'Alpha measured 7319 tokens/s (Alpha et al., 2024, p. 1). Beta achieved 14.9% loss (Beta et al., 2021, Abstract; Beta et al., 2021, p. 4) (Abstract only).'
              : 'PagedAttention maps KV blocks via block table (Kwon et al., 2023, p. 6). Beta achieved 14.9% loss (Beta et al., 2021, Abstract; Beta et al., 2021, p. 2) (Abstract only).'
          };
          yield { type: 'finish', reason: { kind: 'stop' } };
        }
      }
    };
    const { act, docA, docB, docC } = await buildRefLibrary(t, { ctx });
    docAId = docA.id;
    await Promise.all([act('pages.index', { docId: docA.id }), act('pages.index', { docId: docC })]);

    const branches = new LibraryChatBranchStore();
    branches.setActiveScope([docA.id, docB.id]);
    const resAB = await act('library.chat', {
      docIds: [docA.id, docB.id],
      question: 'Summarize throughput and weight loss'
    });
    assert.deepEqual(resAB.scopeDocIds, canonicalScopeDocIds([docA.id, docB.id]));
    assert.equal(resAB.citations.find(c => c.docId === docA.id)?.page, 1);
    assert.deepEqual(
      resAB.citations.filter(c => c.docId === docB.id).map(c => [c.kind, c.page]),
      [['abstract', undefined]]
    );

    branches.recordTurn([docA.id, docB.id], {
      id: 'turn-ab',
      question: 'Summarize throughput and weight loss',
      answer: resAB.answer,
      citations: resAB.citations,
      usedDocIds: resAB.usedDocIds,
      usedAbstractOnlyIds: resAB.usedAbstractOnlyIds,
      scopeDocIds: resAB.scopeDocIds!,
      sources: resAB.sources!,
      truncatedCount: 0
    });
    assert.equal(branches.setActiveScope([docB.id, docC]), true);
    assert.deepEqual(
      [branches.getActiveTurns(), buildScopedHistory(branches.getActiveTurns(), [docB.id, docC])],
      [[], []]
    );

    const resBC = await act('library.chat', {
      docIds: [docB.id, docC],
      question: 'Compare block table with Beta findings',
      history: [
        { role: 'user', content: 'What was 7319?', scopeDocIds: resAB.scopeDocIds },
        { role: 'assistant', content: resAB.answer, scopeDocIds: resAB.scopeDocIds }
      ]
    });
    const payloadBC = JSON.stringify(lastPayload);
    assert.deepEqual(lastPayload?.history, []);
    assert.equal(
      payloadBC.includes('7319') || payloadBC.includes(docA.id) || payloadBC.includes('Alpha Serving Runtime'),
      false
    );
    assert.deepEqual(
      ((lastPayload?.papers ?? []) as { docId: string }[]).map(p => p.docId),
      [docB.id, docC]
    );
    assert.equal(resBC.citations.find(c => c.docId === docC)?.page, 6);
    assert.deepEqual(
      resBC.citations.filter(c => c.docId === docB.id).map(c => [c.kind, c.page]),
      [['abstract', undefined]]
    );

    await act('library.chat', { docIds: [docA.id, docB.id], question: 'Re-enter A+B' });
    await act('library.chat', {
      docIds: [docB.id, docC],
      question: 'Stale untagged client after scope switch',
      history: [
        { role: 'user', content: 'Old Q' },
        { role: 'assistant', content: '7319 from Alpha Serving Runtime' }
      ]
    });
    const stalePayload = JSON.stringify(lastPayload);
    assert.deepEqual(lastPayload?.history, []);
    assert.equal(stalePayload.includes('7319') || stalePayload.includes(docA.id), false);
  });
});
