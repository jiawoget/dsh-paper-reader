import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  computeCitationCoverage,
  formatCitationCoverageNote,
  formatCitationCoverageSummary,
  formatStanceCount
} from '../src/shared/citation-coverage.js';
import type { CitationStatement } from '../src/shared/citation-stance-types.js';
import {
  buildSciteUrl,
  classifyCitationContexts,
  scanLocalBackCitations
} from '../src/server/citation-stance.js';
import { Library } from '../src/server/library.js';
import { ReaderModel } from '../src/server/reader-model.js';
import { ReaderStore } from '../src/server/reader-store.js';
import {
  ensureResearchSchema,
  hasResearchSchema,
  replaceDocPages
} from '../src/server/research-store.js';
import { createServices } from '../src/server/services.js';
import { citationCoverage } from './helpers/fixtures.js';

const okJson = (payload: unknown) =>
  new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
const hasStatus = (status: number) => (err: unknown) =>
  err instanceof Error && 'status' in err && (err as { status: number }).status === status;
const stubLlm = (onCall: (items: { idx: number; context: string }[]) => string) => ({
  llm: {
    listProviders: () => [{ id: 'test' }],
    listModels: async () => [{ id: 'test-model', name: 'Test', inputModalities: ['text'] }],
    stream: async function* (req: { messages: { content: { text?: string }[] }[] }) {
      const body = JSON.parse(req.messages[0]?.content[0]?.text || '{}') as {
        items?: { idx: number; context: string }[];
      };
      yield { type: 'text-delta', text: onCall(body.items ?? []) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
});

test('buildSciteUrl, unclassified guard, offline local back-citations, cache/reclassify persistence, and dual-doc cascade delete', async t => {
  assert.equal(
    buildSciteUrl('https://doi.org/10.1056/NEJMoa2032183', 'Semaglutide'),
    'https://scite.ai/reports/10.1056%2FNEJMoa2032183'
  );
  assert.equal(
    buildSciteUrl('', 'PagedAttention KV Cache'),
    'https://scite.ai/search?q=PagedAttention%20KV%20Cache'
  );

  const mem = new DatabaseSync(':memory:');
  t.after(() => mem.close());
  for (const ddl of [
    'CREATE TABLE doc_pages(docId TEXT, page INTEGER, text TEXT, updatedAt INTEGER)',
    'CREATE VIRTUAL TABLE doc_pages_fts USING fts5(docId, page, text)',
    'CREATE TABLE topics(id TEXT PRIMARY KEY)',
    'CREATE TABLE graph_cache(cacheKey TEXT PRIMARY KEY)',
    'CREATE TABLE paper_cards(doc_id TEXT PRIMARY KEY)',
    'CREATE TABLE extraction_tables(id TEXT PRIMARY KEY)',
    'CREATE TABLE extraction_cells(table_id TEXT, doc_id TEXT, col_id TEXT)',
    'CREATE TABLE watchlist(id TEXT PRIMARY KEY)'
  ]) {
    mem.exec(ddl);
  }
  assert.equal(hasResearchSchema(mem), false);
  ensureResearchSchema(mem);
  assert.equal(hasResearchSchema(mem), true);
  const root = await mkdtemp(path.join(tmpdir(), 'reader-citations-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));

  let offlineMode = true;
  let s2Mode: 'initial' | 'refresh' | 'empty' = 'initial';
  let failLlm = false;
  const counts = { s2: 0, llm: 0 };
  const seenContexts: string[] = [];
  const host = stubLlm(items => {
    counts.llm++;
    if (failLlm) {
      throw new Error('LLM provider unavailable');
    }
    for (const it of items) {
      seenContexts.push(it.context);
    }
    return JSON.stringify({
      results: items.map(it => ({
        idx: it.idx,
        stance: /limitation|overhead|fail/i.test(it.context)
          ? 'contrasting'
          : /build|extend/i.test(it.context)
            ? 'extending'
            : 'supporting',
        rationale: 'Grounded classification from snippet.',
        section: 'Results'
      }))
    });
  });
  const EPMC_XML =
    '<article><body><sec><title>Introduction</title><p>Background text on obesity trials.</p></sec><sec><title>Results</title><p>First results paragraph cites <xref rid="b1-2">2</xref> showing no effect.</p><p>Second paragraph <xref rid="b1">1</xref> corroborates 14.9% weight reduction.</p></sec></body><back><ref-list><ref id="b1"><pub-id pub-id-type="pmid">33567185</pub-id></ref></ref-list></back></article>';
  const fetchImpl: typeof fetch = async input => {
    if (offlineMode) {
      throw Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' });
    }
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    if (url.hostname === 'api.openalex.org' && url.pathname.includes('2401.99999')) {
      return okJson({
        id: 'https://openalex.org/W1',
        doi: 'https://doi.org/10.1000/paged-test',
        title: 'Virtual Block Caching for High-Throughput Language Model Serving',
        publication_year: 2023,
        authorships: [{ author: { display_name: 'Woosuk Kwon' } }]
      });
    }
    if (url.hostname === 'api.semanticscholar.org' && url.pathname.includes('/citations')) {
      counts.s2++;
      if (s2Mode === 'empty' || url.pathname.includes('NEJMoa2032183')) {
        return okJson({ data: [] });
      }
      if (s2Mode === 'refresh') {
        return okJson({
          data: [
            {
              isInfluential: false,
              intents: ['result'],
              contexts: [
                'We extend PagedAttention with adaptive paging for multi-tenant serving clusters.'
              ],
              citingPaper: {
                paperId: 's2-c3',
                title: 'Adaptive Paging Followup',
                year: 2025,
                authors: [{ name: 'Dan Xu' }],
                externalIds: { DOI: '10.1000/c3' }
              }
            }
          ]
        });
      }
      return okJson({
        data: [
          {
            isInfluential: true,
            intents: ['result'],
            contexts: [
              'Unlike Kwon et al. (2023), PagedAttention incurs high page-table lookup overhead on long prompts and fails under heterogeneous batch sizes.'
            ],
            citingPaper: {
              paperId: 's2-c1',
              title: 'FastKV Scheduling Analysis',
              year: 2024,
              authors: [{ name: 'Bob Lin' }],
              externalIds: { DOI: '10.1000/fastkv' },
              url: 'https://example.org/fastkv'
            }
          },
          {
            isInfluential: false,
            intents: [],
            contexts: [],
            citingPaper: {
              paperId: 's2-c2',
              title: 'No-Context Survey Paper',
              year: 2025,
              authors: [{ name: 'Cara Wu' }],
              externalIds: { DOI: '10.1000/nocontext' }
            }
          }
        ]
      });
    }
    if (url.hostname === 'www.ebi.ac.uk') {
      if (url.pathname.endsWith('/PMC999999/fullTextXML')) {
        return new Response(EPMC_XML, {
          status: 200,
          headers: { 'content-type': 'application/xml' }
        });
      }
      const q = url.searchParams.get('query') ?? '';
      if (q.includes('10.1056/NEJMoa2032183')) {
        return okJson({
          resultList: {
            result: [
              {
                pmid: '33567185',
                title: 'Once-Weekly Semaglutide in Adults with Overweight or Obesity',
                pubYear: '2021',
                authorString: 'Wilding JPH'
              }
            ]
          }
        });
      }
      if (q.includes('CITES:33567185_MED')) {
        return okJson({
          resultList: {
            result: [
              {
                pmcid: 'PMC999999',
                pmid: '40000001',
                title: 'Clinical Replication Trial',
                pubYear: '2024',
                authorString: 'Eva Chen'
              }
            ]
          }
        });
      }
    }
    return new Response('', { status: 404 });
  };

  const act = createServices({ root, ctx: host, library, store, fetchImpl });
  const docA = (
    await act('library.createAbstract', {
      title: 'Virtual Block Caching for High-Throughput Language Model Serving',
      authors: 'Woosuk Kwon; Zhuohan Li',
      year: '2023',
      doi: '10.1000/paged-test',
      abstract: 'Virtual block caching eliminates KV cache fragmentation via memory blocks.'
    })
  ).doc;
  const docB = (
    await act('library.createAbstract', {
      title: 'Heterogeneous Block Scheduling for Serving Pipelines',
      authors: 'Dana Park; Woosuk Kwon',
      year: '2024',
      doi: '10.1000/local-b',
      abstract: 'Local citing document.'
    })
  ).doc;
  store.withDb(true, db => {
    replaceDocPages(db, docA.id, [
      {
        page: 1,
        text: 'Virtual Block Caching for High-Throughput Language Model Serving (10.1000/paged-test) by Woosuk Kwon 2023.'
      }
    ]);
    replaceDocPages(db, docB.id, [
      {
        page: 1,
        text: '1 Introduction. Serving large models efficiently requires careful memory layout.'
      },
      { page: 2, text: '2 Methods. We design a two-tier block allocator for inference servers.' },
      {
        page: 3,
        text: '3 Results. Building upon Kwon et al. (2023) and 10.1000/paged-test, we extend virtual block caching with adaptive block sizes to cut tail latency by 28%.'
      }
    ]);
  });
  const emptyGuard = await classifyCitationContexts(
    { store, model: new ReaderModel(host, fetchImpl) },
    [{ id: 'empty-1', targetTitle: docA.title, citingTitle: 'Empty', context: '   ' }]
  );
  assert.equal(emptyGuard.get('empty-1')?.stance, 'unclassified');
  assert.equal(counts.llm, 0);
  const offlineRes = await createServices({ root, library, store, fetchImpl })(
    'citations.analyze',
    { docId: docA.id }
  );
  assert.ok(
    offlineRes.offline &&
      offlineRes.tallies.localBackCitations === 1 &&
      offlineRes.statements.length === 1
  );
  assert.ok(
    offlineRes.statements[0].citingDocId === docB.id &&
      offlineRes.statements[0].citingPage === 3 &&
      offlineRes.statements[0].section === 'Results' &&
      offlineRes.statements[0].isSelfCitation &&
      offlineRes.statements[0].context.includes('10.1000/paged-test')
  );
  const summaryBefore = await act('citations.summary', { doi: '10.1000/paged-test' });
  assert.ok(
    summaryBefore.tallies.localBackCitations === 1 &&
      !summaryBefore.hasCachedExternal &&
      summaryBefore.sciteUrl === 'https://scite.ai/reports/10.1000%2Fpaged-test'
  );
  const localRefs = scanLocalBackCitations(
    {
      targetKey: offlineRes.target.targetKey,
      docId: docB.id,
      title: docB.title,
      authors: ['Dana Park'],
      year: 2024
    },
    [docA, docB],
    id =>
      store.withDb(false, db =>
        db
          .prepare('SELECT page, text FROM doc_pages WHERE docId=? ORDER BY page')
          .all(id)
          .map(r => ({ page: Number(r.page), text: String(r.text) }))
      ),
    'references'
  );
  assert.ok(
    localRefs.length === 1 &&
      localRefs[0].docId === docB.id &&
      localRefs[0].citingDocId === docA.id &&
      localRefs[0].citingPage === 3
  );

  offlineMode = false;
  const firstOnline = await act('citations.analyze', { docId: docA.id });
  assert.equal(firstOnline.offline, false);
  assert.equal(firstOnline.fromCache, false);
  assert.equal(counts.s2, 1);
  assert.equal(counts.llm, 1);
  assert.equal(seenContexts.length, 2);
  assert.deepEqual(firstOnline.tallies, {
    citingPapers: 3,
    citationStatements: 3,
    supporting: 0,
    extending: 1,
    contrasting: 1,
    mentioning: 0,
    unclassified: 1,
    localBackCitations: 1
  });
  const noCtxRow = firstOnline.statements.find(s => s.citingTitle === 'No-Context Survey Paper')!;
  assert.ok(noCtxRow.context === '' && noCtxRow.stance === 'unclassified');
  const cachedRun = await act('citations.analyze', { docId: docA.id });
  assert.equal(cachedRun.fromCache, true);
  assert.equal(counts.s2, 1);
  assert.equal(counts.llm, 1);
  const byArxiv = await act('citations.analyze', { query: 'arXiv:2401.99999' });
  assert.ok(
    byArxiv.target.docId === docA.id &&
      byArxiv.statements.some(s => s.citingDocId === docB.id && s.isSelfCitation) &&
      !byArxiv.statements.some(s => s.citingDocId === docA.id)
  );

  await assert.rejects(
    () =>
      Promise.resolve(
        act('citations.reclassify', {
          targetKey: firstOnline.target.targetKey,
          direction: 'cited_by',
          citingKey: 's2:s2-c1',
          stance: 'bogus' as 'supporting'
        })
      ),
    hasStatus(400)
  );
  const reclassed = await act('citations.reclassify', {
    targetKey: firstOnline.target.targetKey,
    direction: 'cited_by',
    citingKey: 's2:s2-c1',
    stance: 'supporting',
    rationale: 'Manual expert review'
  });
  assert.ok(
    reclassed.statement.stance === 'supporting' &&
      reclassed.statement.manualOverride &&
      reclassed.tallies.supporting === 1 &&
      reclassed.tallies.contrasting === 0
  );
  store.withDb(true, db =>
    replaceDocPages(db, docB.id, [
      {
        page: 4,
        text: '3 Results. Building upon Kwon et al. (2023) and 10.1000/paged-test, we extend virtual block caching with adaptive block sizes.'
      }
    ])
  );
  assert.equal((await act('citations.summary', { docId: docA.id })).tallies.localBackCitations, 1);
  s2Mode = 'refresh';
  const refreshed = await act('citations.analyze', { docId: docA.id, forceRefresh: true });
  const refKeys = new Set(refreshed.statements.map(s => s.citingKey));
  const kept = refreshed.statements.find(s => s.citingKey === 's2:s2-c1')!;
  assert.ok(
    refKeys.has(`local:${docB.id}:p4`) &&
      !refKeys.has(`local:${docB.id}:p3`) &&
      refKeys.has('s2:s2-c3') &&
      !refKeys.has('s2:s2-c2') &&
      kept.stance === 'supporting' &&
      kept.manualOverride &&
      kept.rationale === 'Manual expert review'
  );

  const epmcStmt = (
    await act('citations.analyze', { doi: '10.1056/NEJMoa2032183' })
  ).statements.find(s => s.source === 'europepmc')!;
  assert.ok(
    epmcStmt.section === 'Results' &&
      epmcStmt.context.includes('corroborates 14.9% weight reduction') &&
      !epmcStmt.context.includes('no effect')
  );
  s2Mode = 'empty';
  failLlm = true;
  const llmFailRes = await act('citations.analyze', { docId: docA.id, forceRefresh: true });
  assert.ok(llmFailRes.offline === false && llmFailRes.degraded.includes('llm'));

  const roDb = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  t.after(() => roDb.close());
  assert.equal(
    Number(
      (
        roDb
          .prepare(
            "SELECT COUNT(*) AS n FROM graph_cache WHERE payload LIKE '%<sec%' OR payload LIKE '%<ref%'"
          )
          .get() as { n: number }
      ).n
    ),
    0
  );
  await act('library.delete', { id: docB.id });
  assert.equal((await act('citations.summary', { docId: docA.id })).tallies.localBackCitations, 0);
  await act('library.purgeTrash', { docId: docB.id });
  assert.equal(
    Number(
      (
        roDb
          .prepare('SELECT COUNT(*) AS n FROM citation_stances WHERE citing_doc_id=?')
          .get(docB.id) as { n: number }
      ).n
    ),
    0
  );
  await act('library.delete', { id: docA.id, permanent: true });
  assert.equal(
    Number(
      (
        roDb
          .prepare('SELECT COUNT(*) AS n FROM citation_stances WHERE doc_id=? OR citing_doc_id=?')
          .get(docA.id, docA.id) as { n: number }
      ).n
    ),
    0
  );
});

test('citation coverage distinguishes unclassified pending, partial after manual override, complete zero, and 3 distinct causes', async t => {
  const mkRow = (
    idx: number,
    paperIdx: number,
    stance: CitationStatement['stance'],
    context: string
  ): CitationStatement => ({
    targetKey: 'doi:10.1000/m39-target',
    direction: 'cited_by',
    citingKey: `s2:p${paperIdx}${idx === paperIdx ? '' : `#${idx}`}`,
    source: 's2',
    citingTitle: `Citing Paper ${paperIdx}`,
    citingAuthors: ['Alice Kim'],
    citingYear: 2025,
    citingDoi: `10.1000/citing-${paperIdx}`,
    section: 'Results',
    context,
    stance,
    rationale: '',
    isInfluential: false,
    isSelfCitation: false,
    manualOverride: false,
    updatedAt: '2026-01-01T00:00:00Z'
  });

  const make25 = (
    stanceOf: (i: number) => CitationStatement['stance'],
    ctxOf: (i: number) => string
  ): CitationStatement[] =>
    Array.from({ length: 25 }, (_, i) => mkRow(i, i < 19 ? i : i - 19, stanceOf(i), ctxOf(i)));

  const unclass25 = make25(
    () => 'unclassified',
    i => (i < 15 ? `Readable citation snippet ${i} discussing the benchmark method.` : '')
  );
  const covUnclass = computeCitationCoverage(unclass25, { offline: false, fromCache: false });
  assert.deepEqual(covUnclass, {
    citingPapers: 19,
    totalStatements: 25,
    readableContexts: 15,
    missingContexts: 10,
    classifiedCount: 0,
    unclassifiedCount: 25,
    coverageState: 'unclassified',
    scope: 'external_and_local'
  });
  assert.equal(
    formatCitationCoverageSummary(covUnclass, false),
    '19 citing papers · 25 statements · 0/25 classified'
  );
  assert.equal(
    formatCitationCoverageSummary(covUnclass, true),
    '19 篇施引论文 · 25 条记录 · 已分类 0/25'
  );
  assert.deepEqual(formatStanceCount('supporting', 0, covUnclass, false), {
    text: 'Pending',
    detail: 'Pending (0/25 classified)',
    pending: true
  });
  assert.deepEqual(formatStanceCount('supporting', 0, covUnclass, true), {
    text: '待判断',
    detail: '待判断（已分类 0/25）',
    pending: true
  });
  assert.equal(formatStanceCount('unclassified', 25, covUnclass, false).text, '25');
  assert.equal(
    formatCitationCoverageNote(covUnclass, ['llm'], false),
    '10 missing upstream context · 15 pending (AI classifier unavailable)'
  );
  assert.equal(
    formatCitationCoverageNote({ ...covUnclass, scope: 'local_only' }, [], true),
    '10 条缺少上游语境 · 15 条待判断 · 仅本地文献库范围'
  );

  const completeZeroSup = make25(
    () => 'mentioning',
    i => `Classified context ${i} citing background work.`
  );
  const covComplete = computeCitationCoverage(completeZeroSup, {
    offline: false,
    fromCache: false
  });
  assert.deepEqual(covComplete, {
    citingPapers: 19,
    totalStatements: 25,
    readableContexts: 25,
    missingContexts: 0,
    classifiedCount: 25,
    unclassifiedCount: 0,
    coverageState: 'complete',
    scope: 'external_and_local'
  });
  assert.deepEqual(formatStanceCount('supporting', 0, covComplete, false), {
    text: '0',
    detail: '0 of 25 classified',
    pending: false
  });
  assert.equal(formatCitationCoverageNote(covComplete, [], false), '');
  const covOnlineZero = computeCitationCoverage([], { offline: false, fromCache: false });
  assert.equal(covOnlineZero.scope, 'external_and_local');
  assert.equal(formatCitationCoverageNote(covOnlineZero, [], false), '');
  assert.equal(
    computeCitationCoverage(
      [mkRow(0, 0, 'unclassified', '')].map(r => ({
        ...r,
        citingDoi: '  ',
        citingTitle: '---',
        citingKey: 's2:k1'
      })),
      { offline: false }
    ).citingPapers,
    1
  );
  assert.equal(
    formatStanceCount(
      'unclassified',
      1,
      {
        ...covUnclass,
        missingContexts: 5,
        unclassifiedCount: 1,
        classifiedCount: 24,
        coverageState: 'partial'
      },
      false
    ).detail,
    '1 unclassified (missing upstream context)'
  );

  const root = await mkdtemp(path.join(tmpdir(), 'reader-cit-cov-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const s2Rows = Array.from({ length: 19 }, (_, p) => ({
    isInfluential: false,
    intents: ['result'],
    contexts:
      p < 6
        ? [
            `First readable citation context for paper ${p} evaluating the target method.`,
            `Second readable citation context for paper ${p} analyzing throughput.`
          ]
        : [`Readable citation context for paper ${p} discussing the target benchmark.`],
    citingPaper: {
      paperId: `s2-m39-${p}`,
      title: `M39 Citing Paper ${p}`,
      year: 2025,
      authors: [{ name: 'Bob Lin' }],
      externalIds: { DOI: `10.1000/m39-${p}` }
    }
  }));
  const fetchImpl: typeof fetch = async input => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    if (url.hostname === 'api.semanticscholar.org' && url.pathname.includes('/citations')) {
      return okJson({ data: s2Rows });
    }
    return new Response('', { status: 404 });
  };
  const act = createServices({
    root,
    ctx: stubLlm(() => {
      throw new Error('LLM offline');
    }),
    library,
    store,
    fetchImpl
  });
  const targetDoc = (
    await act('library.createAbstract', {
      title: 'M39 Target Benchmark Study',
      authors: 'Ada Lovelace',
      year: '2024',
      doi: '10.1000/m39-target',
      abstract: 'Target paper.'
    })
  ).doc;
  const analyzed = await act('citations.analyze', { docId: targetDoc.id });
  assert.ok(analyzed.degraded.includes('llm'));
  assert.deepEqual(analyzed.coverage, {
    citingPapers: 19,
    totalStatements: 25,
    readableContexts: 25,
    missingContexts: 0,
    classifiedCount: 0,
    unclassifiedCount: 25,
    coverageState: 'unclassified',
    scope: 'external_and_local'
  });

  const firstKey = analyzed.statements[0].citingKey;
  const overridden = await act('citations.reclassify', {
    targetKey: analyzed.target.targetKey,
    direction: 'cited_by',
    citingKey: firstKey,
    stance: 'supporting',
    rationale: 'Verified by researcher'
  });
  assert.deepEqual(overridden.coverage, citationCoverage(1, 'partial'));
  assert.deepEqual(
    formatStanceCount('supporting', overridden.tallies.supporting, overridden.coverage, false),
    {
      text: '1',
      detail: '1 of 1 classified (24 pending)',
      pending: false
    }
  );
  assert.deepEqual(
    formatStanceCount('supporting', overridden.tallies.supporting, overridden.coverage, true),
    {
      text: '1',
      detail: '已分类 1 条中支持 1 条（24 条待判）',
      pending: false
    }
  );
  const summary = await act('citations.summary', { docId: targetDoc.id });
  assert.deepEqual(summary.coverage, overridden.coverage);
});
