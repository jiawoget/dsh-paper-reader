import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildCrossPaperNote,
  buildScopedHistory,
  canonicalScopeDocIds,
  LibraryChatBranchStore,
  resolveSaveCandidates,
  type ChatTurn
} from '../src/shared/library-chat-branches.js';
import type { LibraryChatPreset } from '../src/shared/research-types.js';
import { apply } from '../src/server/index.js';
import { Library } from '../src/server/library.js';
import { MAX_LIBRARY_CHAT_DOCS, resolveLibraryCitations } from '../src/server/library-chat.js';
import { ReaderStore } from '../src/server/reader-store.js';
import { getDocPages, listPaperCards, replaceDocPages } from '../src/server/research-store.js';
import { createServices } from '../src/server/services.js';

const samplePdfPath = path.resolve('public/assets/pagedattention.pdf');
const hasStatus = (status: number) => (err: unknown) =>
  err instanceof Error && 'status' in err && (err as { status: number }).status === status;
const makeLlmCtx = (
  handler: (
    sys: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
    req?: { provider?: string; model?: string; reasoningEffort?: string }
  ) => AsyncIterable<{ type: string; text?: string; reason?: { kind: string } }>
) => ({
  llm: {
    listProviders: () => [{ id: 'test-provider' }],
    listModels: async () => [
      { id: 'test-model', name: 'Test Model', inputModalities: ['text'] },
      {
        id: 'reason-model',
        name: 'Reason Model',
        inputModalities: ['text'],
        reasoning: { efforts: [{ id: 'high', name: 'High' }] }
      }
    ],
    resolveModelInfo: async (_p: string, id: string) =>
      id === 'reason-model'
        ? { reasoning: { efforts: [{ id: 'high', name: 'High' }] } }
        : undefined,
    stream: (req: {
      provider?: string;
      model?: string;
      reasoningEffort?: string;
      system: string;
      messages: { content: { text?: string }[] }[];
      signal: AbortSignal;
    }) =>
      handler(
        req.system,
        JSON.parse(req.messages[0]?.content[0]?.text || '{}') as Record<string, unknown>,
        req.signal,
        req
      )
  }
});

test('paper_cards caches hits, invalidates on Attach PDF upgrade, falls back on bad JSON, and cascades atomically on delete', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-paper-cards-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let llmCalls = 0;
  let returnBadJson = false;
  const ctx = makeLlmCtx(async function* (_sys, payload) {
    llmCalls++;
    yield {
      type: 'text-delta',
      text: returnBadJson
        ? 'not json'
        : JSON.stringify({
            problem: `P:${String(payload.title)}`,
            method: `M:${String(payload.sourceKind)}`,
            findings: 'F',
            limitations: payload.sourceKind === 'abstract' ? 'None (Abstract only).' : 'Overhead.',
            futureWork: 'Quantize.'
          })
    };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, ctx, library, store });
  const stub = await act('library.createAbstract', {
    title: 'Paywalled Semaglutide Trial',
    authors: 'Wilding et al.',
    year: '2021',
    doi: '10.1056/NEJMoa2032183',
    abstract:
      'Semaglutide reduced body weight by 14.9% in adults with obesity. Gastrointestinal events were transient.'
  });
  const first = await act('library.cards', { docIds: ['pagedattention', stub.doc.id] });
  assert.equal(first.generatedCount, 2);
  assert.equal(llmCalls, 2);
  const stubCard = first.cards.find(c => c.docId === stub.doc.id)!;
  assert.equal(stubCard.sourceKind, 'abstract');
  assert.equal(
    store.withDb(false, db => listPaperCards(db, [stub.doc.id])[0])?.sourceHash,
    stubCard.sourceHash
  );
  assert.equal(store.withDb(false, db => listPaperCards(db)).length, 2);
  assert.equal(
    (await act('library.cards', { docIds: ['pagedattention', stub.doc.id] })).generatedCount,
    0
  );
  assert.equal(llmCalls, 2);
  const attached = await library.attachPdf(stub.doc.id, await readFile(samplePdfPath));
  store.withDb(true, db => replaceDocPages(db, attached.doc.id, attached.pages));
  returnBadJson = true;
  const upgraded = await act('library.cards', { docIds: [stub.doc.id] });
  assert.equal(upgraded.generatedCount, 1);
  assert.equal(llmCalls, 3);
  assert.equal(upgraded.cards[0].sourceKind, 'pdf');
  assert.notEqual(upgraded.cards[0].sourceHash, stubCard.sourceHash);
  assert.ok(upgraded.cards[0].problem.length > 10);
  await act('library.delete', { id: stub.doc.id });
  assert.equal(store.withDb(false, d => listPaperCards(d)).length, 1);
  await act('library.purgeTrash', { docId: stub.doc.id });
  const db = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  t.after(() => db.close());
  assert.equal(
    Number(
      (
        db.prepare('SELECT COUNT(*) AS n FROM paper_cards WHERE doc_id=?').get(stub.doc.id) as {
          n: number;
        }
      ).n
    ),
    0
  );
});

test('library.chat enforces 30-doc cap, tags Abstract only docs, resolves verified quotes, rejects fabricated pages, and validates inputs', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-library-chat-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let lastChatPayload: Record<string, unknown> | undefined;
  let lastReq: { provider?: string; model?: string; reasoningEffort?: string } | undefined;
  const ctx = makeLlmCtx(async function* (sys, payload, _sig, req) {
    lastReq = req;
    if (sys.includes('structured research paper card')) {
      yield {
        type: 'text-delta',
        text: JSON.stringify({
          problem: 'P',
          method: 'M',
          findings: 'F',
          limitations: 'L',
          futureWork: 'FW'
        })
      };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    lastChatPayload = payload;
    yield {
      type: 'text-delta',
      text: 'PagedAttention manages KV cache via block table (Kwon et al., 2023, p. 6; Kwon et al., 2023, p. 99). Semaglutide achieved 14.9% loss (Wilding et al., 2021, Abstract; Wilding et al., 2021, p. 2) (Abstract only). Out of scope (Ghost et al., 2020, p. 1).'
    };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, ctx, library, store });
  await act('pages.index', { docId: 'pagedattention', force: true });
  const stub = await act('library.createAbstract', {
    title: 'Semaglutide Trial',
    authors: 'Wilding et al.',
    year: '2021',
    doi: '10.1056/NEJMoa2032183',
    abstract: 'Once-weekly semaglutide reduced body weight by 14.9% in adults with obesity.'
  });
  const extraIds: string[] = [];
  for (let i = 0; i < 33; i++) {
    extraIds.push(
      (
        await act('library.createAbstract', {
          title: `Paper ${i}`,
          authors: `Author${i} et al.`,
          year: '2024',
          doi: `10.1000/test.${i}`,
          abstract: `Abstract body ${i}.`
        })
      ).doc.id
    );
  }
  const res = await act('library.chat', {
    docIds: ['pagedattention', stub.doc.id, ...extraIds],
    question: 'How does the block table work in KV cache management?',
    history: [
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Earlier answer' }
    ]
  });
  assert.equal(res.truncatedCount, 5);
  assert.equal(res.usedDocIds.length, MAX_LIBRARY_CHAT_DOCS);
  assert.equal(res.usedAbstractOnlyIds.length, MAX_LIBRARY_CHAT_DOCS - 1);
  const papers = (lastChatPayload?.papers ?? []) as Array<{
    docId: string;
    citeFormat: string;
    abstractOnly: boolean;
    excerpts: Array<{ page?: number; locator?: string }>;
  }>;
  assert.ok(papers.find(p => p.docId === 'pagedattention')!.excerpts.some(e => e.page === 6));
  const stubEntry = papers.find(p => p.docId === stub.doc.id)!;
  assert.equal(stubEntry.abstractOnly, true);
  assert.equal(stubEntry.citeFormat, '(Wilding et al., 2021, Abstract)');
  assert.match(stubEntry.excerpts[0]?.locator ?? '', /Abstract only/);
  assert.equal((lastChatPayload?.history as unknown[]).length, 2);
  assert.equal(res.citations.length, 2);
  const pdfCite = res.citations.find(c => c.docId === 'pagedattention')!;
  const absCite = res.citations.find(c => c.docId === stub.doc.id)!;
  const page6Text = store
    .withDb(false, db => getDocPages(db, 'pagedattention'))
    .find(p => p.page === 6)!
    .text.replace(/\s+/g, ' ')
    .trim();
  assert.equal(pdfCite.page, 6);
  assert.ok(page6Text.includes(pdfCite.quote));
  assert.equal(absCite.kind, 'abstract');
  assert.equal(absCite.page, undefined);
  assert.ok(absCite.quote.includes('14.9%'));
  for (const preset of [
    'compare_methods',
    'innovation_gaps',
    'limitations_open_problems',
    'cross_paper_disagreements'
  ] as LibraryChatPreset[]) {
    assert.ok(
      (await act('library.chat', { docIds: ['pagedattention'], preset })).answer.length > 0
    );
  }
  assert.deepEqual(
    resolveLibraryCitations(
      '(Kwon et al., 2023, p. 0; Kwon et al., 2023, p. 17; Kwon et al., 2023, p. 1)',
      [
        {
          doc: await library.get('pagedattention'),
          pages: store.withDb(false, db => getDocPages(db, 'pagedattention'))
        }
      ]
    ).map(c => c.page),
    [1]
  );
  const u1 = await act('library.createAbstract', {
    title: 'Undated A',
    authors: 'Jones et al.',
    abstract: 'Alpha findings.'
  });
  const u2 = await act('library.createAbstract', {
    title: 'Undated B',
    authors: 'Jones et al.',
    abstract: 'Beta findings.'
  });
  assert.deepEqual(
    resolveLibraryCitations('(Jones et al., n.d., Abstract)', [
      { doc: u1.doc, pages: [] },
      { doc: u2.doc, pages: [] }
    ]),
    []
  );
  assert.deepEqual(
    resolveLibraryCitations('(Jones et al., n.d., Abstract; Jones et al., n.d.-b, Abstract)', [
      { doc: u1.doc, pages: [], year: 'n.d.-a' },
      { doc: u2.doc, pages: [], year: 'n.d.-b' }
    ]).map(c => c.docId),
    [u2.doc.id]
  );
  await act('library.chat', {
    docIds: [u1.doc.id, u2.doc.id],
    question: 'Compare undated?',
    questionModel: { provider: 'test-provider', model: 'reason-model', reasoningEffort: 'high' }
  });
  assert.deepEqual(
    ((lastChatPayload?.papers ?? []) as Array<{ citeFormat: string }>).map(p => p.citeFormat),
    ['(Jones et al., n.d.-a, Abstract)', '(Jones et al., n.d.-b, Abstract)']
  );
  assert.deepEqual(
    {
      provider: lastReq?.provider,
      model: lastReq?.model,
      reasoningEffort: lastReq?.reasoningEffort
    },
    { provider: 'test-provider', model: 'reason-model', reasoningEffort: 'high' }
  );
  for (const bad of [
    { docIds: [], question: 'Q' },
    { docIds: ['pdf-' + '0'.repeat(64)], question: 'Q' },
    { docIds: ['pagedattention'] },
    { docIds: ['pagedattention'], preset: 'bogus' },
    { docIds: ['pagedattention'], question: 'Q', history: 'bad' }
  ]) {
    await assert.rejects(act('library.chat', bad), hasStatus(400));
  }
  await assert.rejects(
    act('library.cards', { docIds: ['pagedattention'], refresh: 'yes' }),
    hasStatus(400)
  );
});

test('HTTP NDJSON streaming delivers incremental deltas and AbortSignal preserves partial output mid-stream', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-library-stream-'));
  const prevHome = process.env.PAPER_READER_HOME;
  process.env.PAPER_READER_HOME = root;
  t.after(async () => {
    if (prevHome === undefined) {
      delete process.env.PAPER_READER_HOME;
    } else {
      process.env.PAPER_READER_HOME = prevHome;
    }
    await rm(root, { recursive: true, force: true });
  });
  const ctx = makeLlmCtx(async function* (sys, payload, signal) {
    if (sys.includes('structured research paper card')) {
      yield {
        type: 'text-delta',
        text: JSON.stringify({
          problem: 'P',
          method: 'M',
          findings: 'F',
          limitations: 'L',
          futureWork: 'FW'
        })
      };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    yield { type: 'text-delta', text: 'First synthesis part ' };
    if (payload.question === 'abort-midstream') {
      if (signal?.aborted) {
        throw new Error('aborted');
      }
      await new Promise((_, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      );
    }
    yield { type: 'text-delta', text: '(Kwon et al., 2023, p. 1).' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const routes = new Map<string, (req: Request) => Promise<Response>>();
  apply({
    connection: { fetch: { register: r => routes.set(r.path, r.fetch) } },
    inject: (svcs, setup) => {
      if (svcs[0] === 'llm') {
        setup({ llm: ctx.llm } as never);
      }
      return () => {};
    }
  });
  const res = await routes.get('/api/paper-reader/action')!(
    new Request('http://dsh.internal/api/paper-reader/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({
        op: 'library.chat',
        payload: { docIds: ['pagedattention'], question: 'Summarize PagedAttention.' }
      })
    })
  );
  assert.equal(res.status, 200);
  const frames = (await res.text())
    .trim()
    .split('\n')
    .map(l => JSON.parse(l) as Record<string, unknown>);
  const final = frames.at(-1) as {
    answer: string;
    citations: Array<{ page?: number }>;
    usedDocIds: string[];
  };
  assert.deepEqual(
    frames.filter(f => typeof f.delta === 'string').map(f => String(f.delta)),
    ['First synthesis part ', '(Kwon et al., 2023, p. 1).']
  );
  assert.equal(final.answer, 'First synthesis part (Kwon et al., 2023, p. 1).');
  assert.equal(final.citations[0]?.page, 1);
  assert.deepEqual(final.usedDocIds, ['pagedattention']);
  const ac = new AbortController();
  const partial: string[] = [];
  const svc = createServices({ root, ctx });
  await assert.rejects(
    svc(
      'library.chat',
      { docIds: ['pagedattention'], question: 'abort-midstream' },
      {
        signal: ac.signal,
        onDelta: d => {
          partial.push(d);
          ac.abort();
        }
      }
    ),
    hasStatus(499)
  );
  assert.equal(partial.join(''), 'First synthesis part ');
});

test('library.cards stops sibling worker on error and skips concurrently deleted docs', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-library-race-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let failMode = true;
  let calls = 0;
  let siblingAborted = false;
  let delId = '';
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const ctx = makeLlmCtx(async function* (_s, _p, signal) {
    if (failMode) {
      const n = ++calls;
      await new Promise(r => setTimeout(r, n === 1 ? 10 : 35));
      if (n === 1) {
        throw new Error('boom');
      }
      siblingAborted = Boolean(signal?.aborted);
    } else if (delId) {
      await act('library.delete', { id: delId });
      delId = '';
    }
    yield {
      type: 'text-delta',
      text: JSON.stringify({
        problem: 'P',
        method: 'M',
        findings: 'F',
        limitations: 'L',
        futureWork: 'FW'
      })
    };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const act = createServices({ root, ctx, library, store });
  const ids = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      act('library.createAbstract', {
        title: `Batch ${i}`,
        authors: `Auth${i} et al.`,
        year: '2024',
        doi: `10.1000/b.${i}`,
        abstract: `Body ${i}.`
      }).then(r => r.doc.id)
    )
  );
  await assert.rejects(act('library.cards', { docIds: ids }), hasStatus(502));
  await new Promise(r => setTimeout(r, 80));
  assert.equal(calls, 2);
  assert.equal(siblingAborted, true);
  assert.equal(store.withDb(false, db => listPaperCards(db, ids)).length, 0);
  failMode = false;
  delId = ids[0];
  await act('library.cards', { docIds: [ids[0]] });
  assert.equal(store.withDb(false, db => listPaperCards(db, [ids[0]])).length, 0);
});

test('library.chat isolates scope history on branches and server without leaking excluded docs or abstract pages', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-library-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let lastSys = '';
  let lastPayload: Record<string, unknown> | undefined;
  const ctx = makeLlmCtx(async function* (sys, payload) {
    if (sys.includes('structured research paper card')) {
      yield {
        type: 'text-delta',
        text: JSON.stringify({
          problem: 'P',
          method: 'M',
          findings: 'F',
          limitations: 'L',
          futureWork: 'FW'
        })
      };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    lastSys = sys;
    lastPayload = payload;
    const hasA = ((payload.papers ?? []) as Array<{ docId: string }>).some(
      p => p.docId === docA.id
    );
    yield {
      type: 'text-delta',
      text: hasA
        ? 'Paper A reports UNIQUE-88412 tokens (Alpha et al., 2024, p. 1). Paper B reports 14.9% loss (Beta et al., 2021, Abstract; Beta et al., 2021, p. 4) (Abstract only).'
        : 'Paper C partitions KV cache (Kwon et al., 2023, p. 6). Paper B reports 14.9% loss (Beta et al., 2021, Abstract; Beta et al., 2021, p. 3) (Abstract only).'
    };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, ctx, library, store });
  const docA = (
    await act('web.import', {
      title: 'Alpha Fulltext Paper',
      url: 'https://example.org/alpha',
      paragraphs: ['Alpha et al. (2024) measured UNIQUE-88412 tokens per second on page one.']
    })
  ).doc;
  await act('library.updateMeta', { id: docA.id, authors: 'Alpha et al.', year: '2024' });
  await act('pages.index', { docId: docA.id, force: true });
  const docB = (
    await act('library.createAbstract', {
      title: 'Beta Abstract Study',
      authors: 'Beta et al.',
      year: '2021',
      abstract: 'Once-weekly treatment achieved 14.9% weight reduction.'
    })
  ).doc;
  await act('pages.index', { docId: 'pagedattention', force: true });
  const branches = new LibraryChatBranchStore();
  branches.setActiveScope([docA.id, docB.id]);
  const resAB = await act('library.chat', {
    docIds: [docB.id, docA.id],
    question: 'Summarize A and B'
  });
  assert.match(lastSys, /Never fabricate or invent page numbers for Abstract only papers/i);
  assert.deepEqual(resAB.scopeDocIds, canonicalScopeDocIds([docA.id, docB.id]));
  assert.deepEqual(
    resAB.sources?.map(s => [s.docId, s.kind]),
    [
      [docB.id, 'abstract'],
      [docA.id, 'fulltext']
    ]
  );
  assert.equal(resAB.citations.find(c => c.docId === docB.id)?.page, undefined);
  const toTurn = (id: string, question: string, r: typeof resAB): ChatTurn => ({
    id,
    question,
    answer: r.answer,
    citations: r.citations,
    usedDocIds: r.usedDocIds,
    usedAbstractOnlyIds: r.usedAbstractOnlyIds,
    scopeDocIds: r.scopeDocIds!,
    sources: r.sources!,
    truncatedCount: 0
  });
  branches.recordTurn([docA.id, docB.id], toTurn('t1', 'Summarize A and B', resAB));
  assert.equal(branches.setActiveScope([docB.id, 'pagedattention']), true);
  assert.deepEqual(branches.getActiveTurns(), []);
  assert.deepEqual(buildScopedHistory(branches.getActiveTurns(), [docB.id, 'pagedattention']), []);
  const resBC = await act('library.chat', {
    docIds: [docB.id, 'pagedattention'],
    question: 'Compare B and C',
    history: [
      { role: 'user', content: 'Summarize A and B', scopeDocIds: resAB.scopeDocIds },
      { role: 'assistant', content: resAB.answer, scopeDocIds: resAB.scopeDocIds }
    ]
  });
  assert.equal(JSON.stringify(lastPayload).includes('UNIQUE-88412'), false);
  assert.deepEqual(lastPayload?.history, []);
  assert.deepEqual(
    ((lastPayload?.papers ?? []) as Array<{ docId: string }>).map(p => p.docId),
    [docB.id, 'pagedattention']
  );
  assert.equal(resBC.citations.find(c => c.docId === docB.id)?.page, undefined);
  await act('library.chat', { docIds: [docA.id, docB.id], question: 'Check A again' });
  await act('library.chat', {
    docIds: [docB.id, 'pagedattention'],
    question: 'Stale untagged client',
    history: [
      { role: 'user', content: 'Old Q' },
      { role: 'assistant', content: 'UNIQUE-88412 leaked' }
    ]
  });
  assert.equal(JSON.stringify(lastPayload).includes('UNIQUE-88412'), false);
  assert.deepEqual(lastPayload?.history, []);
  await assert.rejects(
    act('library.chat', {
      docIds: [docB.id],
      question: 'Bad scope',
      history: [{ role: 'user', content: 'Hi', scopeDocIds: 'bad' }]
    }),
    hasStatus(400)
  );
  branches.recordTurn([docB.id, 'pagedattention'], toTurn('t2', 'Compare B and C', resBC));
  branches.setActiveScope([docA.id, docB.id]);
  assert.equal(branches.getActiveTurns().length, 1);
  assert.ok(branches.getActiveTurns()[0].answer.includes('UNIQUE-88412'));
  assert.deepEqual(
    branches.getActiveTurns()[0].sources.map(s => s.docId),
    [docB.id, docA.id]
  );
  const restored = new LibraryChatBranchStore();
  restored.restore(branches.save(), []);
  assert.equal(restored.listSavedBranches().length, 2);
  assert.equal(restored.getActiveTurns()[0].id, 't1');
});

test('library chat save-note preserves multi-source provenance and honors user destination independent of citation order', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-library-note-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, library, store });
  const docA = (
    await act('web.import', {
      title: 'Alpha Fulltext',
      url: 'https://example.org/a',
      paragraphs: ['Alpha body.']
    })
  ).doc;
  const docB = (
    await act('library.createAbstract', {
      title: 'Beta Abstract Only',
      authors: 'Beta et al.',
      year: '2021',
      abstract: 'Abstract finding.'
    })
  ).doc;
  const docC = await library.get('pagedattention');
  const cites = [
    {
      key: `${docC.id}:p6`,
      docId: docC.id,
      authorLabel: 'Kwon et al.',
      year: '2023',
      page: 6,
      quote: 'KV cache blocks.',
      title: docC.paperTitle || docC.title,
      kind: 'pdf' as const
    },
    {
      key: `${docB.id}:abstract`,
      docId: docB.id,
      authorLabel: 'Beta et al.',
      year: '2021',
      quote: 'Abstract finding.',
      title: docB.title,
      kind: 'abstract' as const
    },
    {
      key: `${docA.id}:p2`,
      docId: docA.id,
      authorLabel: 'Alpha et al.',
      year: '2024',
      page: 2,
      quote: 'Alpha body.',
      title: docA.title,
      kind: 'web' as const
    }
  ];
  const baseTurn: ChatTurn = {
    id: 'n1',
    question: 'Compare A, B, and C',
    answer: 'Cross-paper synthesis across A, B, and C.',
    citations: cites,
    usedDocIds: [docA.id, docB.id, docC.id],
    usedAbstractOnlyIds: [docB.id],
    scopeDocIds: canonicalScopeDocIds([docA.id, docB.id, docC.id]),
    truncatedCount: 4,
    sources: [
      { docId: docA.id, kind: 'fulltext', title: docA.title },
      { docId: docB.id, kind: 'abstract', title: docB.title },
      { docId: docC.id, kind: 'fulltext', title: docC.paperTitle || docC.title }
    ]
  };
  const reversed = { ...baseTurn, citations: [...cites].reverse() };
  assert.deepEqual(
    resolveSaveCandidates(baseTurn, [docA, docB, docC]).map(d => d.id),
    resolveSaveCandidates(reversed, [docA, docB, docC]).map(d => d.id)
  );
  const builtC = buildCrossPaperNote(reversed, docC, false);
  assert.equal(builtC.page, 6);
  assert.match(builtC.text, /Sources \(3, capped at 30; \+4 omitted\):/);
  assert.match(builtC.text, /Alpha Fulltext — p\. 2/);
  assert.match(builtC.text, /Beta Abstract Only — Abstract(?![\s\d]*p\.)/);
  assert.match(builtC.text, /p\. 6/);
  const { note } = await act('note.save', {
    docId: docC.id,
    title: docC.paperTitle || docC.title,
    page: builtC.page,
    anchor: '',
    label: builtC.label,
    sourceUrl: '',
    quote: builtC.quote,
    text: builtC.text
  });
  const reloaded = (await act('state', {})).notes.find(n => n.id === note.id);
  assert.equal(reloaded?.docId, docC.id);
  assert.equal(reloaded?.page, 6);
  assert.ok(reloaded?.text.includes('Beta Abstract Only — Abstract'));
  const builtBZh = buildCrossPaperNote(baseTurn, docB, true);
  assert.equal(builtBZh.label, '文献库对话 · 仅摘要');
  assert.deepEqual(builtBZh.sources.find(s => s.docId === docB.id)?.pages, []);
  assert.match(builtBZh.text, /Beta Abstract Only — 仅摘要/);
  assert.equal(/Beta Abstract Only — 第/.test(builtBZh.text), false);
});
