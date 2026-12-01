import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildWatchlistScope } from '../src/shared/deep-search-filters.js';
import { Library } from '../src/server/library.js';
import { ReaderStore } from '../src/server/reader-store.js';
import { ensureResearchSchema, hasResearchSchema } from '../src/server/research-store.js';
import { createServices } from '../src/server/services.js';
import { createLegacyResearchDb, makeMockLlmHost, mountPluginRoutes } from './helpers/fixtures.js';

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const statusIs = (code: number) => (e: unknown) =>
  e instanceof Error && 'status' in e && (e as { status: number }).status === code;
const oaWork = (
  id: string,
  title: string,
  year: number,
  pubDate: string,
  doi: string,
  words: string[],
  refs: string[] = []
) => ({
  id: `https://openalex.org/${id}`,
  title,
  publication_year: year,
  publication_date: pubDate,
  doi: `https://doi.org/${doi}`,
  cited_by_count: 40,
  authorships: [{ author: { display_name: 'Alice Researcher' } }],
  referenced_works: refs.map(r => `https://openalex.org/${r}`),
  related_works: [],
  abstract_inverted_index: Object.fromEntries(words.map((w, i) => [w, [i]]))
});
const makeHost = makeMockLlmHost;

test('deep search holdout multi-round gain finds zero-keyword target B in round 2, supports clarify, degradation, abort, and NDJSON streaming', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-deep-search-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paperA = oaWork(
    'W100',
    'Mitigating memory fragmentation in autoregressive inference via block tables',
    2023,
    '2023-09-12',
    '10.1000/pa',
    ['We', 'eliminate', 'memory', 'fragmentation', 'using', 'virtual', 'block', 'table', 'paging'],
    ['W200']
  );
  const paperB = oaWork(
    'W200',
    'Non-Contiguous Virtual Block Table Paging for Tensor Stores',
    2024,
    '2024-03-01',
    '10.1000/pb',
    [
      'A',
      'slab',
      'allocator',
      'using',
      'virtual',
      'block',
      'table',
      'paging',
      'across',
      'GPU',
      'heaps'
    ]
  );
  const paperNoise = oaWork(
    'W300',
    'Unrelated agricultural soil moisture survey',
    2022,
    '2022-05-01',
    '10.1000/pn',
    ['Seasonal', 'soil', 'moisture', 'data']
  );
  const userQuery = 'memory fragmentation in autoregressive inference';
  const queryWords = new Set(['memory', 'fragmentation', 'autoregressive', 'inference']);
  assert.equal(
    (paperB.title + ' ' + Object.keys(paperB.abstract_inverted_index).join(' '))
      .toLowerCase()
      .split(/\W+/)
      .some(w => queryWords.has(w)),
    false
  );

  let s2Fail = true;
  let round2Called = false;
  let rewriteCalled = false;
  let clarifyBroken = false;
  const fetchImpl: typeof fetch = async input => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    if (url.hostname === 'api.semanticscholar.org') {
      return s2Fail
        ? new Response('rate limit', { status: 429, headers: { 'retry-after': '0' } })
        : jsonRes({ data: [], recommendedPapers: [] });
    }
    if (url.hostname === 'www.ebi.ac.uk') {
      return jsonRes({ resultList: { result: [] } });
    }
    if (url.hostname === 'export.arxiv.org') {
      return new Response('<feed></feed>', { status: 200 });
    }
    if (url.hostname === 'api.openalex.org') {
      if (url.pathname === '/works/W100') {
        return jsonRes(paperA);
      }
      const filter = url.searchParams.get('filter') ?? '';
      const search = (url.searchParams.get('search') ?? '').toLowerCase();
      if (filter.includes('openalex:W200') || search.includes('virtual block table')) {
        round2Called = true;
        return jsonRes({ results: [paperB] });
      }
      if (filter.includes('cites:W100')) {
        round2Called = true;
        return jsonRes({ results: [] });
      }
      return jsonRes({ results: [paperA, paperNoise] });
    }
    return new Response('', { status: 404 });
  };
  const ctx = makeHost((sys, data) => {
    if (sys.includes('clarifying questions')) {
      return clarifyBroken
        ? 'not json'
        : JSON.stringify({
            questions: [
              { id: 'scope', question: 'Target hardware?', options: ['Single GPU', 'Cluster'] },
              { id: 'window', question: 'Years?', options: ['2023+', 'All'] }
            ]
          });
    }
    if (sys.includes('Decompose')) {
      return JSON.stringify({
        queries: ['memory fragmentation autoregressive inference'],
        synonyms: ['kv cache allocation']
      });
    }
    if (sys.includes('Evaluate candidate')) {
      const papers = (data.papers as { id: string; title: string }[]) ?? [];
      return JSON.stringify({
        scores: papers.map(p =>
          p.title.includes('Non-Contiguous')
            ? {
                id: p.id,
                score: 91,
                rationale:
                  'Introduces virtual block table paging directly solving allocation waste.',
                category: 'Block Paging',
                terms: ['slab allocator']
              }
            : p.title.includes('Mitigating')
              ? {
                  id: p.id,
                  score: 94,
                  rationale: 'Addresses memory fragmentation in autoregressive decoding.',
                  category: 'KV Allocation',
                  terms: ['virtual block table']
                }
              : {
                  id: p.id,
                  score: 10,
                  rationale: 'Off-topic soil study.',
                  category: 'Other',
                  terms: []
                }
        )
      });
    }
    if (sys.includes('fresh self-contained English')) {
      rewriteCalled = true;
      return JSON.stringify({ queries: ['virtual block table paging'] });
    }
    return 'Executive synthesis highlighting [#1] (Alice Researcher, 2023) and [#2] (Alice Researcher, 2024).';
  });

  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, ctx, library, store, fetchImpl });
  await act('library.createAbstract', {
    title: paperA.title,
    doi: '10.1000/pa',
    abstract: 'Local abstract'
  });
  assert.equal((await act('deepSearch.clarify', { query: userQuery })).questions.length, 2);
  clarifyBroken = true;
  const zhFb = await act('deepSearch.clarify', { query: '大语言模型显存碎片优化' });
  assert.ok(zhFb.questions.length === 3 && /[\u4e00-\u9fff]/.test(zhFb.questions[0].question));

  const full = await act('deepSearch.run', {
    query: userQuery,
    answers: { scope: 'Single GPU' },
    rounds: 2,
    maxResults: 10
  });
  assert.equal(full.aborted, false);
  assert.equal(full.completionStatus, 'partial_failure');
  assert.equal(full.roundsCompleted, 2);
  assert.equal(full.saturationCurve.length, 2);
  assert.equal(rewriteCalled, true);
  assert.ok(
    full.degraded.includes('s2') && full.overview.includes('[#1]') && full.categories.length >= 2
  );
  const foundA = full.candidates.find(c => c.doi === '10.1000/pa');
  const foundB = full.candidates.find(c => c.doi === '10.1000/pb');
  assert.ok(
    foundA &&
      foundA.foundRound === 1 &&
      foundA.inLibrary === true &&
      foundB &&
      foundB.foundRound === 2 &&
      foundB.matchScore >= 85 &&
      foundB.rationale.length > 10
  );
  assert.equal(
    full.candidates.some(c => c.doi === '10.1000/pb' && c.foundRound === 1),
    false
  );

  s2Fail = false;
  round2Called = false;
  rewriteCalled = false;
  const ac = new AbortController();
  const events: Record<string, unknown>[] = [];
  const partial = await act(
    'deepSearch.run',
    { query: userQuery, rounds: 3 },
    {
      signal: ac.signal,
      onDelta: d => {
        const ev = JSON.parse(d) as Record<string, unknown>;
        events.push(ev);
        if (ev.round === 1 && ev.stage === 'score' && Number(ev.evaluatedCount) > 0) {
          ac.abort();
        }
      }
    }
  );
  assert.equal(partial.aborted, true);
  assert.equal(partial.completionStatus, 'stopped');
  assert.equal(partial.roundsCompleted, 1);
  assert.equal(round2Called, false);
  assert.equal(rewriteCalled, false);
  const scoreEv = events.find(
    e => e.type === 'progress' && e.stage === 'score' && Array.isArray(e.candidates)
  );
  assert.ok(
    partial.candidates.some(c => c.doi === '10.1000/pa') &&
      !partial.candidates.some(c => c.doi === '10.1000/pb') &&
      scoreEv &&
      (scoreEv.candidates as { doi?: string; inLibrary?: boolean }[]).some(
        c => c.doi === '10.1000/pa' && c.inLibrary
      )
  );
  for (const bad of [
    { query: '   ' },
    { query: 'ok', rounds: 'bad' },
    { query: 'ok', answers: 'bad' },
    { query: 'ok', hardFilters: { yearFrom: 1800 } },
    { query: 'ok', hardFilters: { excludeSurveys: 'yes' } },
    { query: 'ok', questionModel: { provider: '' } }
  ]) {
    await assert.rejects(() => Promise.resolve(act('deepSearch.run', bad)), statusIs(400));
  }
  await assert.rejects(
    () => Promise.resolve(act('deepSearch.clarify', { query: 'ok', questionModel: 'bad' })),
    statusIs(400)
  );

  const prevFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  t.after(() => {
    globalThis.fetch = prevFetch;
  });
  const routes = mountPluginRoutes(t, root, ctx.llm);
  const ndRes = await routes.get('/api/paper-reader/action')!(
    new Request('http://dsh.internal/api/paper-reader/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ op: 'deepSearch.run', payload: { query: userQuery, rounds: 1 } })
    })
  );
  const frames = (await ndRes.text())
    .trim()
    .split('\n')
    .map(l => JSON.parse(l) as Record<string, unknown>);
  assert.ok(
    frames.some(
      f =>
        f.type === 'progress' &&
        f.stage === 'score' &&
        Array.isArray(f.candidates) &&
        f.candidates.length > 0
    ) && frames.at(-1)?.type === 'result'
  );
});

test('watchlist tracks topic and paper incrementally with zero LLM tokens, deduplicates cursor checks, and cascades on deleteDocument', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-watchlist-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mem = createLegacyResearchDb(t, [
    'CREATE TABLE extraction_tables(id TEXT PRIMARY KEY)',
    'CREATE TABLE extraction_cells(table_id TEXT, doc_id TEXT, col_id TEXT)'
  ]);
  assert.equal(hasResearchSchema(mem), false);
  ensureResearchSchema(mem);
  assert.equal(hasResearchSchema(mem), true);

  let llmCalls = 0;
  let phase = 1;
  let oaFail = false;
  let resolveCalls = 0;
  let s2ArxivHit = false;
  let onFetch: (() => Promise<void>) | undefined;
  const ctx = makeHost(() => {
    llmCalls++;
    throw new Error('Watchlist must never call LLM');
  });
  const p1 = oaWork('W501', 'GLP-1 Trial Update One', 2025, '2025-01-10', '10.1000/w1', [
    'Semaglutide'
  ]);
  const p2 = oaWork('W502', 'GLP-1 Trial Update Two', 2025, '2025-02-01', '10.1000/w2', [
    'Tirzepatide'
  ]);
  const oaArxiv = oaWork(
    'W701',
    'A <Fast> Method',
    2025,
    '2025-02-10',
    '10.48550/arxiv.2502.00001',
    ['Fast']
  );
  const arxivXml =
    '<feed><entry xml:lang="en"><id>http://arxiv.org/abs/2502.00001v1</id><title><![CDATA[A <Fast> Method]]></title><published>2025-02-10T00:00:00Z</published><author><name>Bob</name></author></entry></feed>';
  const cite1 = oaWork(
    'W601',
    'Follow-up Citing Seed Paper',
    2025,
    '2025-01-15',
    '10.1000/c1',
    ['Followup'],
    ['W900']
  );
  const fetchImpl: typeof fetch = async input => {
    if (onFetch) {
      const fn = onFetch;
      onFetch = undefined;
      await fn();
    }
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    if (url.hostname === 'api.openalex.org') {
      if (oaFail) {
        return new Response('rate limit', { status: 429, headers: { 'retry-after': '0' } });
      }
      const f = url.searchParams.get('filter') ?? '';
      const q = url.searchParams.get('search') ?? '';
      if (url.pathname.includes('10.1000') || url.pathname === '/works/W900') {
        resolveCalls++;
        return jsonRes(oaWork('W900', 'Seed Paper', 2024, '2024-01-01', '10.1000/seed', ['Seed']));
      }
      if (f.includes('cites:W900')) {
        return jsonRes({ results: [cite1] });
      }
      if (q.includes('arxiv')) {
        return jsonRes({ results: [oaArxiv] });
      }
      return jsonRes({ results: phase === 1 ? [p1] : [p1, p2] });
    }
    if (url.hostname === 'api.semanticscholar.org') {
      if (url.pathname.includes('/paper/ARXIV%3A2309.06180/citations')) {
        s2ArxivHit = true;
        return jsonRes({
          data: [
            {
              citingPaper: {
                paperId: 's2c1',
                title: 'ArXiv Citing Work',
                year: 2025,
                authors: [{ name: 'Eve' }]
              }
            }
          ]
        });
      }
      return jsonRes({ data: [] });
    }
    if (url.hostname === 'export.arxiv.org') {
      return new Response(arxivXml, { status: 200 });
    }
    return url.hostname === 'www.ebi.ac.uk'
      ? jsonRes({ resultList: { result: [] } })
      : new Response('<feed></feed>', { status: 200 });
  };
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, ctx, library, store, fetchImpl });
  for (const bad of [
    { kind: 'topic', query: 'x', cursorDate: '2025-02-31' },
    { kind: 'topic', query: 'x', cursorDate: '9999-99-99' },
    { kind: 'topic', query: 'x', sources: ['openalex', 'bogus'] }
  ]) {
    await assert.rejects(() => Promise.resolve(act('watchlist.save', bad)), statusIs(400));
  }
  const doc = (
    await act('library.createAbstract', {
      title: 'Seed Paper',
      doi: '10.1000/seed',
      abstract: 'Seed abstract'
    })
  ).doc;
  const topicW = (
    await act('watchlist.save', {
      kind: 'topic',
      label: 'GLP-1 Watch',
      query: 'GLP-1 obesity',
      sources: ['openalex'],
      cursorDate: '2025-01-01'
    })
  ).entry;
  const paperW = (
    await act('watchlist.save', {
      kind: 'paper',
      docId: doc.id,
      sources: ['openalex'],
      cursorDate: '2025-01-01'
    })
  ).entry;
  assert.equal((await act('watchlist.list', {})).entries.length, 2);

  const chk1 = await act('watchlist.check', {});
  const t1 = chk1.entries.find(e => e.id === topicW.id)!;
  const pEntry1 = chk1.entries.find(e => e.id === paperW.id)!;
  assert.ok(
    chk1.checkedCount === 2 &&
      chk1.newItemsCount === 2 &&
      t1.cursorDate === '2025-01-10' &&
      t1.unread.length === 1 &&
      t1.lastCheckedAt &&
      pEntry1.workId === 'W900' &&
      pEntry1.unread.length === 1
  );
  assert.equal((await act('watchlist.check', {})).newItemsCount, 0);
  assert.equal(resolveCalls, 1);

  phase = 2;
  onFetch = async () => {
    await act('watchlist.markRead', { id: topicW.id });
  };
  const chk3 = await act('watchlist.check', { id: topicW.id });
  const t3 = chk3.entries.find(e => e.id === topicW.id)!;
  assert.ok(chk3.newItemsCount === 1 && t3.cursorDate === '2025-02-01');
  assert.deepEqual(
    t3.unread.map(i => i.paper.doi),
    ['10.1000/w2']
  );

  const arxivW = (
    await act('watchlist.save', {
      kind: 'topic',
      label: 'ArXiv Watch',
      query: 'arxiv fast',
      sources: ['openalex', 'arxiv'],
      cursorDate: '2025-01-01'
    })
  ).entry;
  oaFail = true;
  const degChk = await act('watchlist.check', { id: arxivW.id });
  const a1 = degChk.entries.find(e => e.id === arxivW.id)!;
  assert.ok(
    degChk.degraded.includes('openalex') &&
      degChk.newItemsCount === 1 &&
      a1.cursorDate === '2025-01-01' &&
      a1.unread[0].paper.title === 'A <Fast> Method'
  );
  oaFail = false;
  const recChk = await act('watchlist.check', { id: arxivW.id });
  assert.ok(
    recChk.newItemsCount === 0 &&
      recChk.entries.find(e => e.id === arxivW.id)?.cursorDate === '2025-02-10'
  );
  const dupW = (
    await act('watchlist.save', {
      kind: 'topic',
      label: 'Dup Watch',
      query: 'arxiv dup',
      sources: ['openalex', 'arxiv'],
      cursorDate: '2025-01-01'
    })
  ).entry;
  assert.equal((await act('watchlist.check', { id: dupW.id })).newItemsCount, 1);
  assert.equal(llmCalls, 0);
  const axPaperW = (
    await act('watchlist.save', {
      kind: 'paper',
      label: 'Bare ArXiv Watch',
      workId: '2309.06180',
      sources: ['s2'],
      cursorDate: '2025-01-01'
    })
  ).entry;
  assert.ok((await act('watchlist.check', { id: axPaperW.id })).newItemsCount === 1 && s2ArxivHit);

  await act('library.delete', { id: doc.id });
  assert.equal(
    (await act('watchlist.list', {})).entries.some(e => e.docId === doc.id),
    false
  );
  await act('library.purgeTrash', { docId: doc.id });
  const db = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  t.after(() => db.close());
  assert.ok(
    hasResearchSchema(db) &&
      Number(
        (
          db.prepare('SELECT COUNT(*) AS n FROM watchlist WHERE doc_id=?').get(doc.id) as {
            n: number;
          }
        ).n
      ) === 0
  );
  assert.equal((await act('watchlist.delete', { id: topicW.id })).deleted, true);
});

test('deep search enforces hard filters before ranking, marks unknown venue as needs_check, distinguishes 4 completion states, and respects ZH locale', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-ds-filters-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mkOa = (
    id: string,
    title: string,
    year: number,
    doi: string,
    words: string[],
    extra: Record<string, unknown> = {}
  ) => ({
    ...oaWork(id, title, year, `${year}-05-01`, doi, words),
    ...extra
  });
  const surveyPaper = mkOa(
    'W1',
    'A Comprehensive Survey of KV-Cache Memory Fragmentation',
    2024,
    '10.1000/sv',
    ['KV', 'cache', 'memory', 'fragmentation', 'survey'],
    {
      type: 'review',
      cited_by_count: 900,
      primary_location: { source: { display_name: 'ACM Computing Surveys' } }
    }
  );
  const preprintPaper = mkOa(
    'W2',
    'KV-Cache Memory Fragmentation Preprint Analysis',
    2024,
    '10.48550/arxiv.2401.00001',
    ['KV', 'cache', 'memory', 'fragmentation'],
    {
      type: 'preprint',
      cited_by_count: 500,
      primary_location: { source: { display_name: 'arXiv' } }
    }
  );
  const peerPaper = mkOa(
    'W3',
    'Block Paging for KV-Cache Memory Fragmentation',
    2023,
    '10.1000/sosp',
    ['KV', 'cache', 'memory', 'fragmentation', 'paging'],
    { type: 'article', cited_by_count: 120, primary_location: { source: { display_name: 'SOSP' } } }
  );
  const unknownVenue = mkOa(
    'W4',
    'Slab Allocation for KV-Cache Memory Fragmentation',
    2024,
    '10.1000/unk',
    ['KV', 'cache', 'memory', 'fragmentation', 'slab'],
    { type: 'article', cited_by_count: 180 }
  );
  const oldPaper = mkOa(
    'W5',
    'Early KV-Cache Memory Fragmentation Study',
    2019,
    '10.1000/old',
    ['KV', 'cache', 'memory', 'fragmentation'],
    { type: 'article', primary_location: { source: { display_name: 'OSDI' } } }
  );
  const excludedTerm = mkOa(
    'W6',
    'Egocentric Vision KV-Cache Memory Fragmentation',
    2024,
    '10.1000/ego',
    ['egocentric', 'KV', 'cache', 'memory', 'fragmentation'],
    { type: 'article', primary_location: { source: { display_name: 'CVPR' } } }
  );

  let mode: 'ok' | 'partial' | 'all_fail' = 'ok';
  const fetchImpl: typeof fetch = async input => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    if (mode === 'all_fail') {
      return new Response('down', { status: 503, headers: { 'retry-after': '0' } });
    }
    if (url.hostname === 'api.semanticscholar.org') {
      return mode === 'partial'
        ? new Response('limit', { status: 429, headers: { 'retry-after': '0' } })
        : jsonRes({ data: [] });
    }
    if (url.hostname === 'www.ebi.ac.uk') {
      return jsonRes({ resultList: { result: [] } });
    }
    if (url.hostname === 'export.arxiv.org') {
      return new Response(
        '<feed><entry><id>http://arxiv.org/abs/2402.12345v1</id><title>ArXiv KV-Cache Memory Fragmentation</title><published>2024-02-01T00:00:00Z</published><author><name>Bob</name></author></entry></feed>',
        { status: 200 }
      );
    }
    if (url.hostname === 'api.openalex.org') {
      return jsonRes({
        results: [surveyPaper, preprintPaper, peerPaper, unknownVenue, oldPaper, excludedTerm]
      });
    }
    return new Response('', { status: 404 });
  };
  const noLlmHost = {
    llm: {
      listProviders: () => [],
      listModels: async () => [],
      stream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(new Error('LLM disabled'))
        })
      })
    }
  };
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, ctx: noLlmHost, library, store, fetchImpl });

  const zhClarify = await act('deepSearch.clarify', {
    query: 'KV-cache memory fragmentation in LLM serving',
    locale: 'zh-CN'
  });
  assert.ok(
    zhClarify.questions.length === 3 && /[\u4e00-\u9fff]/.test(zhClarify.questions[0].question)
  );

  const res = await act('deepSearch.run', {
    query:
      'KV-cache memory fragmentation, exclude surveys, peer-reviewed original research, 2022-2025',
    hardFilters: { excludeTerms: ['egocentric'] },
    rounds: 1
  });
  assert.equal(res.completionStatus, 'complete');
  assert.equal(res.aborted, false);
  assert.ok((res.excludedByConstraints ?? 0) >= 4);
  assert.deepEqual(
    res.candidates.map(c => c.doi),
    ['10.1000/sosp', '10.1000/unk']
  );
  assert.equal(res.candidates[0].constraintStatus, 'pass');
  assert.ok(res.candidates[0].matchEvidence?.includes('Peer-reviewed venue (SOSP)'));
  assert.ok(
    res.candidates[0].matchEvidence?.includes('Keyword match only (AI ranking unavailable)')
  );
  assert.equal(res.candidates[1].constraintStatus, 'needs_check');
  assert.ok(res.candidates[1].matchEvidence?.includes('Needs check: venue metadata missing'));
  for (const c of res.candidates) {
    assert.ok(!c.rationale.includes('Relevant to') && /Keyword match only/.test(c.rationale));
  }

  mode = 'partial';
  const partRes = await act('deepSearch.run', { query: 'partial failure check', rounds: 1 });
  assert.equal(partRes.completionStatus, 'partial_failure');
  assert.ok(partRes.degraded.includes('s2'));

  mode = 'all_fail';
  const failRes = await act('deepSearch.run', { query: 'all sources failed check', rounds: 1 });
  assert.equal(failRes.completionStatus, 'all_failed');
  assert.equal(failRes.candidates.length, 0);
  assert.ok(failRes.degraded.length >= 4);

  const ac = new AbortController();
  ac.abort();
  const stopRes = await act(
    'deepSearch.run',
    { query: 'stopped check', rounds: 1 },
    { signal: ac.signal }
  );
  assert.equal(stopRes.completionStatus, 'stopped');
  assert.equal(stopRes.aborted, true);
});

test('watchlist preserves structured scope, advances cursors per-source on partial failure, recovers missed items on retry, and deduplicates replays', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-wl-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const legacy = new DatabaseSync(':memory:');
  t.after(() => legacy.close());
  ensureResearchSchema(legacy);
  legacy.exec('DROP TABLE watchlist');
  legacy.exec(
    `CREATE TABLE watchlist(id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, query TEXT NOT NULL, doc_id TEXT, work_id TEXT, sources_json TEXT NOT NULL, cursor_date TEXT NOT NULL, seen_keys_json TEXT NOT NULL, unread_json TEXT NOT NULL, last_checked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT`
  );
  assert.equal(hasResearchSchema(legacy), false);
  ensureResearchSchema(legacy);
  assert.equal(hasResearchSchema(legacy), true);

  const built = buildWatchlistScope(
    'KV-cache fragmentation, exclude surveys, 2023-2025',
    { focus: 'Single GPU', evidence: 'Peer-reviewed primary studies' },
    { excludeTerms: ['egocentric'] }
  );
  assert.deepEqual(built.hardFilters, {
    excludeSurveys: true,
    peerReviewedOnly: true,
    yearFrom: 2023,
    yearTo: 2025,
    excludeTerms: ['egocentric']
  });
  assert.deepEqual(built.preferences, ['Single GPU']);
  assert.deepEqual(built.uninheritedCriteria, ['Single GPU']);

  const oaSurvey = {
    ...oaWork('W801', 'A Comprehensive Survey of KV-Cache', 2025, '2025-02-15', '10.1000/wl-sv', [
      'KV'
    ]),
    type: 'review',
    primary_location: { source: { display_name: 'ACM Computing Surveys' } }
  };
  const oaExcl = {
    ...oaWork('W802', 'Egocentric KV-Cache Serving', 2025, '2025-02-15', '10.1000/wl-ex', [
      'egocentric'
    ]),
    type: 'article',
    primary_location: { source: { display_name: 'CVPR' } }
  };
  const oaValid = {
    ...oaWork(
      'W803',
      'Single GPU Block Paging for KV-Cache',
      2025,
      '2025-02-15',
      '10.1000/oa-valid',
      ['Single', 'GPU', 'paging']
    ),
    type: 'article',
    primary_location: { source: { display_name: 'OSDI' } }
  };
  const epmcMissed = {
    title: 'Adaptive KV Pool Allocation',
    pubYear: '2025',
    firstPublicationDate: '2025-01-20',
    journalTitle: 'Nature Machine Intelligence',
    doi: '10.1000/epmc-missed',
    pmid: '990011',
    pubType: 'research-article',
    authorString: 'Lin Chen'
  };
  const epmcDup = {
    title: 'Single GPU Block Paging for KV-Cache',
    pubYear: '2025',
    firstPublicationDate: '2025-02-15',
    journalTitle: 'OSDI',
    doi: '10.1000/OA-VALID',
    pmid: '990012',
    pubType: 'research-article',
    authorString: 'Alice Researcher'
  };
  const arxivXml =
    '<feed><entry><id>http://arxiv.org/abs/2502.99999v1</id><title>ArXiv Preprint KV-Cache</title><published>2025-02-14T00:00:00Z</published><author><name>Bob</name></author></entry></feed>';

  let epmcFail = true;
  let failAll = false;
  const seenUrls: string[] = [];
  const fetchImpl: typeof fetch = async input => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    seenUrls.push(url.href);
    if (failAll) {
      return new Response('down', { status: 503, headers: { 'retry-after': '0' } });
    }
    if (url.hostname === 'api.openalex.org') {
      return jsonRes({ results: [oaSurvey, oaExcl, oaValid] });
    }
    if (url.hostname === 'www.ebi.ac.uk') {
      return epmcFail
        ? new Response('down', { status: 503, headers: { 'retry-after': '0' } })
        : jsonRes({ resultList: { result: [epmcMissed, epmcDup] } });
    }
    if (url.hostname === 'export.arxiv.org') {
      return new Response(arxivXml, { status: 200 });
    }
    return new Response('', { status: 404 });
  };
  const noLlm = {
    llm: {
      listProviders: () => [],
      listModels: async () => [],
      stream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(new Error('No LLM'))
        })
      })
    }
  };
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, ctx: noLlm, library, store, fetchImpl });

  for (const bad of [
    { kind: 'topic', query: 'x', hardFilters: { yearFrom: 1800 } },
    { kind: 'topic', query: 'x', preferences: ['ok\nbad'] },
    { kind: 'topic', query: 'x', uninheritedCriteria: 'bad' }
  ]) {
    await assert.rejects(() => Promise.resolve(act('watchlist.save', bad)), statusIs(400));
  }

  const saved = (
    await act('watchlist.save', {
      kind: 'topic',
      label: 'Scoped KV Watch',
      query: 'KV-cache fragmentation',
      sources: ['openalex', 'europepmc', 'arxiv'],
      cursorDate: '2025-01-01',
      ...built
    })
  ).entry;
  const listed = (await act('watchlist.list', {})).entries.find(e => e.id === saved.id)!;
  assert.deepEqual(listed.hardFilters, built.hardFilters);
  assert.deepEqual(listed.preferences, ['Single GPU']);
  assert.deepEqual(listed.uninheritedCriteria, ['Single GPU']);
  assert.deepEqual(listed.cursorsBySource, {
    openalex: '2025-01-01',
    europepmc: '2025-01-01',
    arxiv: '2025-01-01'
  });

  const chk1 = await act('watchlist.check', { id: saved.id });
  const e1 = chk1.entries.find(e => e.id === saved.id)!;
  assert.equal(chk1.status, 'partial_failure');
  assert.deepEqual(chk1.degraded, ['europepmc']);
  assert.equal(chk1.newItemsCount, 1);
  assert.deepEqual(
    e1.unread.map(i => i.paper.doi),
    ['10.1000/oa-valid']
  );
  assert.equal(e1.cursorsBySource?.openalex, '2025-02-15');
  assert.equal(e1.cursorsBySource?.arxiv, '2025-02-14');
  assert.equal(e1.cursorsBySource?.europepmc, '2025-01-01');
  assert.equal(e1.cursorDate, '2025-01-01');
  assert.equal(e1.lastCheckStatus, 'partial_failure');
  assert.deepEqual(e1.lastFailedSources, ['europepmc']);

  seenUrls.length = 0;
  epmcFail = false;
  const chk2 = await act('watchlist.check', { id: saved.id });
  const e2 = chk2.entries.find(e => e.id === saved.id)!;
  assert.ok(
    seenUrls.some(u => u.includes('ebi.ac.uk') && decodeURIComponent(u).includes('2025-01-01'))
  );
  assert.ok(
    seenUrls.some(
      u => u.includes('openalex.org') && u.includes('from_publication_date%3A2025-02-15')
    )
  );
  assert.equal(chk2.status, 'up_to_date');
  assert.deepEqual(chk2.degraded, []);
  assert.equal(chk2.newItemsCount, 1);
  assert.deepEqual(
    e2.unread.map(i => i.paper.doi),
    ['10.1000/epmc-missed', '10.1000/oa-valid']
  );
  assert.equal(e2.cursorsBySource?.europepmc, '2025-02-15');
  assert.equal(e2.lastCheckStatus, 'up_to_date');
  assert.equal(e2.lastFailedSources, undefined);

  const replay1 = await act('watchlist.check', { id: saved.id });
  assert.equal(replay1.newItemsCount, 0);
  assert.equal(replay1.entries.find(e => e.id === saved.id)?.unread.length, 2);
  await act('watchlist.markRead', { id: saved.id });
  await act('watchlist.save', { id: saved.id, kind: 'topic', cursorDate: '2025-01-01' });
  const replay2 = await act('watchlist.check', { id: saved.id });
  assert.equal(replay2.newItemsCount, 0);
  assert.equal(replay2.entries.find(e => e.id === saved.id)?.unread.length, 0);

  failAll = true;
  const failedChk = await act('watchlist.check', { id: saved.id });
  const eFail = failedChk.entries.find(e => e.id === saved.id)!;
  assert.equal(failedChk.status, 'failed');
  assert.equal(eFail.lastCheckStatus, 'failed');
  assert.equal(eFail.lastFailedSources?.length, 3);
  assert.deepEqual(
    eFail.cursorsBySource,
    replay2.entries.find(e => e.id === saved.id)?.cursorsBySource
  );
});
