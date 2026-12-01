import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  LIBRARY_PAGE_SIZE,
  rankDocsByRelevance,
  slicePage
} from '../src/shared/library-relevance.js';
import {
  reviewCellDraftKey,
  ReviewCellDraftStore
} from '../src/reader/research/review-cell-drafts.js';
import {
  countAffectedCells,
  removeAtWithSnapshot,
  restoreAt
} from '../src/reader/research/review-design-undo.js';
import { resolveReviewScope } from '../src/shared/review-scope.js';
import {
  computeScreeningStatus,
  deriveExtractionStatus,
  exportReviewCsv,
  exportReviewMarkdown,
  resolveCellState,
  resolveQuoteStatus,
  REVIEW_PRESETS,
  SUGGESTED_REVIEW_COLUMNS,
  verifyQuote,
  type ExtractionCell,
  type ReviewTable
} from '../src/shared/review-types.js';
import type { DocumentInfo } from '../src/shared/types.js';
import { Library } from '../src/server/library.js';
import { ReaderStore } from '../src/server/reader-store.js';
import {
  ensureResearchSchema,
  hasResearchSchema,
  replaceDocPages
} from '../src/server/research-store.js';
import { createServices } from '../src/server/services.js';
import { createLegacyResearchDb, makeMockLlmHost, mountPluginRoutes } from './helpers/fixtures.js';

const samplePdfPath = path.resolve('public/assets/pagedattention.pdf');
const statusIs = (code: number) => (e: unknown) =>
  e instanceof Error && 'status' in e && (e as { status: number }).status === code;
const fakeHost = makeMockLlmHost;

test('verifyQuote normalizes whitespace/hyphens/ligatures, rejects fabricated quotes, and enforces abstract rules', () => {
  const pages = [
    {
      page: 1,
      text: 'PagedAttention eliminates KV-cache fragmen-\ntation using ﬁne-grained virtual memory blocks.'
    },
    { page: 6, text: 'The block table maps logical KV blocks to physical GPU memory blocks.' }
  ];
  assert.deepEqual(
    verifyQuote({
      quote: 'KV cache fragmentation using fine-grained virtual memory',
      page: 1,
      sourceKind: 'pdf',
      pages
    }),
    { verified: true, page: 1 }
  );
  assert.deepEqual(
    verifyQuote({ quote: 'block table maps logical KV blocks', page: 2, sourceKind: 'pdf', pages }),
    {
      verified: true,
      page: 6
    }
  );
  assert.deepEqual(
    verifyQuote({
      quote: 'fabricated nonexistent benchmark result',
      page: 1,
      sourceKind: 'pdf',
      pages
    }),
    { verified: false, page: 1 }
  );
  assert.deepEqual(
    verifyQuote({
      quote: 'fabricated nonexistent benchmark result',
      page: 99,
      sourceKind: 'pdf',
      pages
    }),
    { verified: false, page: null }
  );
  assert.deepEqual(verifyQuote({ quote: 'short', page: 1, sourceKind: 'pdf', pages }), {
    verified: false,
    page: 1
  });
  assert.deepEqual(
    verifyQuote({
      quote: 'mean body weight reduction of 14.9%',
      page: 2,
      sourceKind: 'abstract',
      abstract:
        'Once-weekly semaglutide produced a mean body weight reduction of 14.9% versus placebo.'
    }),
    { verified: true, page: null }
  );
  assert.deepEqual(
    verifyQuote({
      quote: 'hallucinated trial endpoint',
      page: 1,
      sourceKind: 'abstract',
      abstract: 'Once-weekly semaglutide trial.'
    }),
    { verified: false, page: null }
  );
  assert.deepEqual(
    REVIEW_PRESETS.general.columns.map(c => c.id),
    ['research_question', 'method', 'key_findings', 'limitations']
  );
  assert.equal(REVIEW_PRESETS.cs_ai.columns.length, 5);
  assert.equal(REVIEW_PRESETS.pico.columns.length, 5);
  assert.equal(REVIEW_PRESETS.custom.columns.length, 4);
  assert.ok(SUGGESTED_REVIEW_COLUMNS.length >= 4);
});

test('screening respects strictCriterion/threshold/manualOverride, syncs doc_meta, and upgrades legacy PR-3 schema', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-review-screen-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mem = createLegacyResearchDb(t);
  assert.equal(hasResearchSchema(mem), false);
  ensureResearchSchema(mem);
  assert.equal(hasResearchSchema(mem), true);
  let onScreen: (() => Promise<void>) | undefined;
  const ctx = fakeHost(async (_sys, data) => {
    if (onScreen) {
      const fn = onScreen;
      onScreen = undefined;
      await fn();
    }
    return JSON.stringify({
      criteria: {
        c1: {
          decision: 'yes',
          quote: 'randomized controlled clinical trial',
          page: null,
          reasoning: 'RCT'
        },
        c2: {
          decision: String((data.paper as { title?: string })?.title ?? '').includes('Alpha')
            ? 'yes'
            : 'no',
          quote: 'semaglutide 2.4 mg',
          page: null,
          reasoning: 'Dose'
        }
      }
    });
  });
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, ctx, library, store });
  const initTable = (await act('review.get', {})).table;
  assert.equal(initTable.preset, 'general');
  assert.deepEqual(
    initTable.columns.map(c => c.id),
    ['research_question', 'method', 'key_findings', 'limitations']
  );
  const d1 = await act('library.createAbstract', {
    title: 'Alpha Trial',
    authors: 'A et al.',
    year: '2024',
    abstract: 'A randomized controlled clinical trial of semaglutide 2.4 mg in adults.'
  });
  const d2 = await act('library.createAbstract', {
    title: 'Beta Trial',
    authors: 'B et al.',
    year: '2024',
    abstract: 'A randomized controlled clinical trial of placebo comparator only.'
  });
  const csSaved = await act('review.saveTable', { preset: 'cs_ai' });
  assert.equal(csSaved.table.preset, 'cs_ai');
  assert.equal(csSaved.table.columns.length, 5);
  const customKeep = await act('review.saveTable', { preset: 'custom' });
  assert.equal(customKeep.table.preset, 'custom');
  assert.equal(customKeep.table.columns.length, 5);
  const saved = await act('review.saveTable', {
    preset: 'pico',
    strictCriterion: true,
    threshold: 0.6,
    criteria: [
      { id: 'c1', label: 'RCT' },
      { id: 'c2', label: 'Semaglutide' }
    ]
  });
  assert.equal(saved.table.preset, 'pico');
  assert.equal(saved.table.columns.length, 5);
  const scr = await act('review.screen', { docIds: [d1.doc.id, d2.doc.id] });
  assert.equal(scr.processedDocs, 2);
  assert.ok(
    store.listDocMeta(d1.doc.id).get(d1.doc.id)?.tags.includes('screen:yes') &&
      store.listDocMeta(d2.doc.id).get(d2.doc.id)?.tags.includes('screen:no')
  );
  const d2Cells = scr.cells.filter(c => c.docId === d2.doc.id && c.colId !== '__screen__');
  assert.equal(computeScreeningStatus(saved.table.criteria, d2Cells, true, 0.4).decision, 'no');
  assert.equal(computeScreeningStatus(saved.table.criteria, d2Cells, false, 0.4).decision, 'yes');
  assert.equal(computeScreeningStatus(saved.table.criteria, d2Cells, false, 0.8).decision, 'no');
  assert.deepEqual(
    computeScreeningStatus(
      [
        { id: 'c1', label: 'RCT' },
        { id: 'c2', label: 'Semaglutide', required: true }
      ],
      d2Cells,
      false,
      0.4
    ),
    {
      status: 'no',
      decision: 'no',
      score: 0.5,
      manualOverride: false,
      included: false,
      evaluatedCount: 2
    }
  );
  const locked = await act('review.setCell', {
    docId: d2.doc.id,
    colId: '__screen__',
    value: 'maybe',
    reasoning: 'Borderline'
  });
  assert.equal(locked.cell.manualOverride, true);
  assert.ok(
    locked.meta?.tags.includes('screen:maybe') &&
      !store.listDocMeta(d2.doc.id).get(d2.doc.id)?.tags.includes('screen:no')
  );
  await act('review.screen', { docIds: [d2.doc.id], force: true });
  assert.ok(store.listDocMeta(d2.doc.id).get(d2.doc.id)?.tags.includes('screen:maybe'));
  onScreen = async () => {
    await act('review.setCell', { docId: d1.doc.id, colId: 'screen:c1', value: 'no', page: 5 });
  };
  await act('review.screen', { docIds: [d1.doc.id], force: true });
  const d1Cells = new Map(
    (await act('review.get', {})).cells.filter(c => c.docId === d1.doc.id).map(c => [c.colId, c])
  );
  assert.equal(d1Cells.get('screen:c1')?.value, 'no');
  assert.equal(d1Cells.get('screen:c1')?.manualOverride, true);
  assert.equal(d1Cells.get('screen:c1')?.page, null);
  assert.equal(d1Cells.get('__screen__')?.value, 'no');
  assert.ok(store.listDocMeta(d1.doc.id).get(d1.doc.id)?.tags.includes('screen:no'));
  for (const bad of [
    { preset: 'bogus' },
    { threshold: 1.5 },
    { columns: [] },
    { columns: [{ id: '__screen__', name: 'X', prompt: 'Y', type: 'text' }] }
  ]) {
    await assert.rejects(() => Promise.resolve(act('review.saveTable', bad)), statusIs(400));
  }
});

test('extraction enforces manualOverride lock, Pilot(3), Abort/resume, Attach PDF upgrade, delete cascade, and safe CSV/MD export', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-review-ext-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let calls = 0;
  let active = 0;
  let maxActive = 0;
  let siblingAborted = false;
  let abortMode = false;
  let deleteMidId = '';
  let deleteQueuedId = '';
  const calledTitles: string[] = [];
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const ctx = fakeHost(async (_sys, data, sig) => {
    calls++;
    active++;
    maxActive = Math.max(maxActive, active);
    const paper = data.paper as { title: string; sourceKind: string };
    calledTitles.push(paper.title);
    try {
      if (abortMode) {
        await new Promise<void>((res, rej) => {
          const tm = setTimeout(res, paper.title === 'Doc 0' ? 10 : 80);
          sig?.addEventListener(
            'abort',
            () => {
              clearTimeout(tm);
              siblingAborted = true;
              rej(new Error('aborted'));
            },
            { once: true }
          );
        });
      }
      if (deleteMidId && paper.title === 'Doc 4') {
        await act('library.delete', { id: deleteMidId });
        deleteMidId = '';
      }
      if (deleteQueuedId) {
        if (paper.title === 'Doc 0') {
          await act('library.delete', { id: deleteQueuedId });
          deleteQueuedId = '';
        } else if (paper.title === 'Doc 1') {
          await new Promise(r => setTimeout(r, 20));
        }
      }
      return JSON.stringify({
        cells: {
          method: {
            value: `M-${paper.sourceKind}-${calls}`,
            quote: paper.sourceKind === 'pdf' ? 'block table' : 'Semaglutide 2.4 mg weekly',
            page: paper.sourceKind === 'pdf' ? 6 : null,
            reasoning: 'R'
          },
          limitations: {
            value: '=CMD|"/C calc"',
            quote: 'hallucinated quote text',
            page: 99,
            reasoning: 'L'
          }
        }
      });
    } finally {
      active--;
    }
  });
  const act = createServices({ root, ctx, library, store });
  await act('review.saveTable', {
    preset: 'cs_ai',
    columns: [
      { id: 'method', name: 'Method', prompt: 'Method', type: 'text' },
      { id: 'limitations', name: 'Limitations', prompt: 'Limits', type: 'text' }
    ]
  });
  const docs = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      act('library.createAbstract', {
        title: `Doc ${i}`,
        authors: `Auth ${i}`,
        year: '2024',
        doi: `10.1000/rev.${i}`,
        abstract: `Study ${i} evaluated Semaglutide 2.4 mg weekly with clear outcomes.`
      }).then(r => r.doc)
    )
  );

  abortMode = true;
  const ac = new AbortController();
  const partial = await act(
    'review.extract',
    { mode: 'pilot', docIds: docs.map(d => d.id) },
    { signal: ac.signal, onDelta: () => ac.abort() }
  );
  assert.equal(partial.aborted, true);
  assert.equal(partial.processedDocs, 1);
  assert.equal(siblingAborted, true);
  assert.ok(maxActive <= 2);
  abortMode = false;
  calls = 0;
  calledTitles.length = 0;
  const pilot = await act('review.extract', { mode: 'pilot', docIds: docs.map(d => d.id) });
  assert.equal(pilot.processedDocs, 3);
  assert.equal(pilot.skippedDocs, 1);
  assert.equal(calledTitles.includes('Doc 0'), false);
  deleteMidId = docs[4].id;
  await act('review.extract', { mode: 'all', docIds: docs.map(d => d.id) });
  const db = new DatabaseSync(path.join(root, 'reader.sqlite'), { readOnly: true });
  t.after(() => db.close());
  const cellCount = (id: string) =>
    Number(
      (
        db.prepare('SELECT COUNT(*) AS n FROM extraction_cells WHERE doc_id=?').get(id) as {
          n: number;
        }
      ).n
    );
  deleteQueuedId = docs[2].id;
  const qRes = await act('review.extract', {
    mode: 'reextract',
    docIds: docs.slice(0, 4).map(d => d.id)
  });
  assert.equal(
    (await act('review.get', {})).cells.some(c => c.docId === docs[2].id || c.docId === docs[4].id),
    false
  );
  await act('library.purgeTrash', {});
  assert.equal(cellCount(docs[4].id), 0);
  assert.equal(cellCount(docs[2].id), 0);
  assert.equal(qRes.processedDocs, 3);
  assert.equal(qRes.failedDocs, 0);
  assert.equal(new Set(qRes.cells.map(c => c.docId)).size, 3);

  await act('review.setCell', {
    docId: docs[0].id,
    colId: 'method',
    value: 'MANUAL-LOCK, "quoted"\nline2',
    reasoning: 'Human'
  });
  const beforeCalls = calls;
  assert.equal(
    (await act('review.extract', { mode: 'cell', docId: docs[0].id, colId: 'method' }))
      .processedDocs,
    0
  );
  assert.equal(calls, beforeCalls);
  const attached = await library.attachPdf(docs[0].id, await readFile(samplePdfPath));
  store.withDb(true, d => replaceDocPages(d, attached.doc.id, attached.pages));
  assert.equal(
    (await act('review.extract', { mode: 'reextract', docId: docs[0].id })).processedDocs,
    1
  );
  const after = (await act('review.get', {})).cells.filter(c => c.docId === docs[0].id);
  const mCell = after.find(c => c.colId === 'method')!;
  const lCell = after.find(c => c.colId === 'limitations')!;
  assert.equal(mCell.value, 'MANUAL-LOCK, "quoted"\nline2');
  assert.equal(mCell.manualOverride, true);
  assert.equal(lCell.sourceKind, 'pdf');
  assert.equal(lCell.verified, false);
  assert.equal(lCell.page, null);

  const csv = await act('review.export', { format: 'csv', docIds: [docs[0].id] });
  const md = await act('review.export', { format: 'markdown', docIds: [docs[0].id] });
  assert.ok(
    csv.content.includes('"MANUAL-LOCK, ""quoted""\nline2"') &&
      csv.content.includes(`"'=CMD|""/C calc"""`) &&
      md.content.includes('=CMD\\|"/C calc"') &&
      !md.content.split('\n')[2].includes('\r')
  );
  const injTbl: ReviewTable = {
    id: 't',
    name: 'T',
    preset: 'cs_ai',
    criteria: [],
    columns: [{ id: 'c', name: 'C', prompt: '', type: 'text' }],
    strictCriterion: false,
    threshold: 0.6,
    updatedAt: 0
  };
  const injCells: ExtractionCell[] = [
    '=1+1',
    '+2',
    '-3',
    '@SUM(A1)',
    '\t=1',
    '\r+1',
    '  =EVIL()'
  ].map((v, i) => ({
    tableId: 't',
    docId: `d${i}`,
    colId: 'c',
    value: v,
    quote: '',
    page: null,
    reasoning: '',
    verified: false,
    manualOverride: false,
    sourceKind: 'abstract',
    status: 'done',
    updatedAt: 0
  }));
  const injCsv = exportReviewCsv(
    injTbl,
    injCells.map(c => ({ id: c.docId, kind: 'abstract', title: 'P' })),
    injCells
  );
  for (const tok of ["'=1+1", "'+2", "'-3", "'@SUM(A1)", "'  =EVIL()"]) {
    assert.ok(injCsv.includes(tok));
  }
  assert.ok(
    exportReviewMarkdown(
      injTbl,
      [{ id: 'd0', kind: 'abstract', title: 'A|B\n\\|x\\|' }],
      injCells.slice(0, 1)
    ).includes('A\\|B \\|x\\|')
  );

  await act('library.delete', { id: docs[0].id });
  assert.equal(
    (await act('review.get', {})).cells.some(c => c.docId === docs[0].id),
    false
  );
  await act('library.purgeTrash', { docId: docs[0].id });
  assert.equal(cellCount(docs[0].id), 0);

  const routes = mountPluginRoutes(t, root, ctx.llm);
  const streamRes = await routes.get('/api/paper-reader/action')!(
    new Request('http://dsh.internal/api/paper-reader/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({
        op: 'review.extract',
        payload: { mode: 'cell', docId: docs[1].id, colId: 'method', force: true }
      })
    })
  );
  const frames = (await streamRes.text())
    .trim()
    .split('\n')
    .map(l => JSON.parse(l) as Record<string, unknown>);
  assert.ok(
    frames.some(f => typeof f.delta === 'string' && String(f.delta).includes('"kind":"extract"'))
  );
});

test('BM25 relevance ranks 520 English+CJK papers in <50ms with bounded pagination', () => {
  const docs: DocumentInfo[] = Array.from({ length: 520 }, (_, i) => ({
    id: `doc-${i}`,
    kind: 'abstract',
    authors: `Author ${i}`,
    year: String(2020 + (i % 6)),
    title:
      i === 42
        ? 'PagedAttention Virtual Memory KV Cache Serving'
        : i === 108
          ? '大语言模型注意力机制与显存优化综述'
          : i === 250
            ? '低比特量化推理加速方法'
            : `Synthetic Benchmark Study ${i}`,
    abstract:
      i === 42
        ? 'Virtual memory paging eliminates KV cache fragmentation in LLM serving.'
        : i === 108
          ? '系统分析大语言模型中的注意力机制与缓存管理策略。'
          : i === 250
            ? '针对大模型的权重量化与推理加速。'
            : `Evaluation of synthetic topic cluster ${i % 17} across standard workloads.`,
    meta: {
      status: 'unread',
      starred: false,
      tags: i === 42 ? ['kv-cache', 'serving'] : i === 77 ? ['kv-cache'] : [`grp-${i % 10}`]
    }
  }));
  const t0 = performance.now();
  const ranked = rankDocsByRelevance(
    'KV cache virtual memory paging',
    docs,
    new Map([['doc-300', 'virtual memory kv cache paging block table']])
  );
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 50, `Expected <50ms for 520 docs, got ${elapsedMs.toFixed(2)}ms`);
  assert.equal(ranked.length, 520);
  assert.equal(ranked[0].docId, 'doc-42');
  assert.ok(ranked[0].score >= 85 && ranked[0].score <= 100);
  assert.ok(
    ranked.find(r => r.docId === 'doc-77')!.score > 0 &&
      ranked.find(r => r.docId === 'doc-300')!.score > 0 &&
      ranked.at(-1)!.score === 0
  );
  for (let i = 1; i < ranked.length; i++) {
    assert.ok(ranked[i - 1].score >= ranked[i].score);
  }
  const page = slicePage(ranked, LIBRARY_PAGE_SIZE);
  assert.deepEqual(
    { shown: page.shown, total: page.total, hasMore: page.hasMore },
    { shown: 50, total: 520, hasMore: true }
  );
  assert.equal(slicePage(ranked, Number.NaN).shown, LIBRARY_PAGE_SIZE);
  const zhRanked = rankDocsByRelevance('大模型注意力机制', docs);
  const zhSingle = rankDocsByRelevance('量', docs);
  assert.ok(
    zhRanked[0].docId === 'doc-108' &&
      zhRanked[0].score >= 70 &&
      zhSingle[0].docId === 'doc-250' &&
      zhSingle[0].score > 0
  );
});

test('review.bulkSetCell is atomic with doc_meta sync, accepts >500 docs, and review.rerank degrades cleanly offline', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-review-bulk-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const seenAbstracts = new Map<string, string>();
  let malformed = false;
  const rerankHost = fakeHost((_sys, data) => {
    const scores: Record<string, { score: unknown; rationale: string }> = {};
    const papers = (data.papers as { docId: string; title: string; abstract?: string }[]) ?? [];
    for (const [idx, p] of papers.entries()) {
      seenAbstracts.set(p.docId, p.abstract ?? '');
      scores[p.docId] = malformed
        ? { score: idx === 0 ? null : idx === 1 ? '' : '82', rationale: 'Parsed' }
        : {
            score: p.title.includes('Target') ? 94 : 28,
            rationale: p.title.includes('Target') ? 'Direct match' : 'Tangential'
          };
    }
    return JSON.stringify({ scores });
  });
  const act = createServices({ root, ctx: rerankHost, library, store });
  const ids = (
    await Promise.all([
      act('library.createAbstract', {
        title: 'Target KV Cache Paging',
        authors: 'A',
        year: '2025',
        abstract: 'Virtual memory KV paging.'
      }),
      act('library.createAbstract', {
        title: 'Unrelated Vision Study',
        authors: 'B',
        year: '2024',
        abstract: 'Image classification benchmark.'
      }),
      act('library.createAbstract', {
        title: 'Elastic Block Study',
        authors: 'C',
        year: '2025',
        abstract: 'Eliminates KV cache fragmentation via paged serving.'
      })
    ])
  ).map(r => r.doc.id);
  const rev = await act('review.get', {});
  const listed = (await act('library.list', {})).docs;
  assert.ok(rev.snippets?.[ids[2]]?.includes('KV cache fragmentation'));
  assert.ok(
    rankDocsByRelevance(
      'KV cache fragmentation paged serving',
      listed,
      new Map(Object.entries(rev.snippets ?? {}))
    ).find(r => r.docId === ids[2])!.score > 0
  );
  await act('review.saveTable', { criteria: [{ id: 'c1', label: 'KV scope' }] });
  assert.equal(
    (await act('review.bulkSetCell', { docIds: [ids[0]], colId: 'screen:c1', value: 'yes' }))
      .updatedCount,
    1
  );
  const bulkYes = await act('review.bulkSetCell', {
    docIds: ids,
    colId: '__screen__',
    value: 'yes',
    reasoning: 'Top match'
  });
  assert.equal(bulkYes.updatedCount, 3);
  for (const id of ids) {
    assert.ok(store.listDocMeta(id).get(id)?.tags.includes('screen:yes'));
  }
  await assert.rejects(
    () => act('review.bulkSetCell', { docIds: ids, colId: 'nonexistent_col', value: 'yes' }),
    statusIs(400)
  );
  await assert.rejects(
    () => act('review.bulkSetCell', { docIds: ids, colId: '__screen__', value: 'invalid_val' }),
    statusIs(400)
  );
  store.withDb(true, db =>
    db.exec(
      `CREATE TRIGGER fail_second BEFORE UPDATE ON extraction_cells WHEN NEW.doc_id='${ids[1]}' BEGIN SELECT RAISE(ABORT, 'boom'); END;`
    )
  );
  await assert.rejects(
    () => act('review.bulkSetCell', { docIds: ids, colId: '__screen__', value: 'no' }),
    statusIs(500)
  );
  store.withDb(true, db => db.exec('DROP TRIGGER fail_second;'));
  assert.ok(
    store.listDocMeta(ids[0]).get(ids[0])?.tags.includes('screen:yes') &&
      !store.listDocMeta(ids[0]).get(ids[0])?.tags.includes('screen:no')
  );

  const reranked = await act('review.rerank', { topic: 'KV cache serving', docIds: ids });
  assert.ok(
    reranked.degraded === undefined &&
      reranked.scores.length === 3 &&
      reranked.scores[0].score === 94 &&
      reranked.scores.at(-1)!.score === 28 &&
      reranked.scores[0].rationale === 'Direct match'
  );
  assert.ok(
    seenAbstracts.get(ids[0])?.includes('Virtual memory KV paging.') &&
      seenAbstracts.get(ids[2])?.includes('KV cache fragmentation')
  );
  malformed = true;
  const strictParsed = await act('review.rerank', { topic: 'KV cache serving', docIds: ids });
  assert.deepEqual(
    strictParsed.scores.map(s => [s.docId, s.score]),
    [[ids[2], 82]]
  );
  malformed = false;
  assert.deepEqual(
    await createServices({ root, library, store })('review.rerank', {
      topic: 'KV cache serving',
      docIds: ids
    }),
    { scores: [], degraded: true }
  );

  const manyDocs: DocumentInfo[] = Array.from({ length: 950 }, (_, i) => ({
    id: `syn-${i}`,
    kind: 'abstract',
    title: `Paper ${i}`
  }));
  store.withDb(true, db => {
    const ins = db.prepare(
      'INSERT OR IGNORE INTO documents(id,kind,title,created_at) VALUES(?,?,?,?)'
    );
    const now = new Date().toISOString();
    for (const d of manyDocs) {
      ins.run(d.id, d.kind, d.title, now);
    }
  });
  const manySet = new Set(manyDocs.map(d => d.id));
  const bigLib = Object.assign(Object.create(library) as Library, {
    list: async () => manyDocs,
    get: async (id: string) => manyDocs.find(d => d.id === id)!,
    hasSync: (id: unknown) => typeof id === 'string' && manySet.has(id)
  });
  const bigAct = createServices({ root, ctx: rerankHost, library: bigLib, store });
  assert.equal(
    (
      await bigAct('review.bulkSetCell', {
        docIds: manyDocs.map(d => d.id),
        colId: '__screen__',
        value: 'yes'
      })
    ).updatedCount,
    950
  );
  assert.equal(
    (await bigAct('review.get', {})).cells.filter(c => c.docId.startsWith('syn-')).length,
    950
  );
});

test('4-state screening scope strictly authorizes yes-only inclusion, non_excluded secondary scope, empty-set 400 guards, and CSV/MD parity across 3- and 5-paper libraries', async t => {
  const mkCell = (
    docId: string,
    colId: string,
    value: string,
    manualOverride = false,
    status: 'done' | 'error' = 'done'
  ): ExtractionCell => ({
    tableId: 'default',
    docId,
    colId,
    value,
    quote: '',
    page: null,
    reasoning: '',
    verified: false,
    manualOverride,
    sourceKind: 'abstract',
    status,
    updatedAt: 1
  });
  const cr = [{ id: 'c1', label: 'River memory' }];
  assert.deepEqual(computeScreeningStatus(cr, [], false, 0.6), {
    status: 'unscreened',
    decision: null,
    score: 0,
    manualOverride: false,
    included: false,
    evaluatedCount: 0
  });
  assert.deepEqual(
    computeScreeningStatus(cr, [mkCell('d', 'screen:c1', '', false, 'error')], false, 0.6),
    {
      status: 'unscreened',
      decision: null,
      score: 0,
      manualOverride: false,
      included: false,
      evaluatedCount: 0
    }
  );
  assert.deepEqual(
    computeScreeningStatus(cr, [mkCell('d', '__screen__', 'maybe', false)], false, 0.6),
    {
      status: 'maybe',
      decision: 'maybe',
      score: 0,
      manualOverride: false,
      included: false,
      evaluatedCount: 0
    }
  );
  assert.deepEqual(
    computeScreeningStatus(cr, [mkCell('d', 'screen:c1', 'maybe', false)], false, 0.6),
    {
      status: 'maybe',
      decision: 'maybe',
      score: 0.5,
      manualOverride: false,
      included: false,
      evaluatedCount: 1
    }
  );
  assert.deepEqual(
    computeScreeningStatus(cr, [mkCell('d', '__screen__', 'yes', true)], false, 0.6),
    {
      status: 'yes',
      decision: 'yes',
      score: 0,
      manualOverride: true,
      included: true,
      evaluatedCount: 0
    }
  );

  const root5 = await mkdtemp(path.join(tmpdir(), 'reader-review-scope5-'));
  t.after(() => rm(root5, { recursive: true, force: true }));
  const called5: string[] = [];
  const store5 = new ReaderStore(root5);
  const lib5 = new Library(root5, undefined, id => store5.deleteDocument(id));
  const host5 = fakeHost((_sys, data) => {
    const title = String((data.paper as { title?: string })?.title ?? '');
    called5.push(title);
    return JSON.stringify({
      cells: {
        method: {
          value: `Extracted-${title}`,
          quote: 'synthetic river study',
          page: null,
          reasoning: 'R'
        }
      }
    });
  });
  const act5 = createServices({ root: root5, ctx: host5, library: lib5, store: store5 });
  await act5('review.saveTable', {
    criteria: cr,
    columns: [{ id: 'method', name: 'Method', prompt: 'Method', type: 'text' }]
  });
  const d5 = await Promise.all(
    [
      'River Memory Alpha',
      'River Memory Beta',
      'River Memory Gamma',
      'River Memory Delta',
      'Sample Fifth'
    ].map(title =>
      act5('library.createAbstract', {
        title,
        authors: 'A',
        year: '2024',
        abstract: `${title} synthetic river study.`
      }).then(r => r.doc)
    )
  );
  const [alpha, beta, gamma, delta, fifth] = d5;
  const zeroRev = await act5('review.get', {});
  const zeroScope = resolveReviewScope(d5, zeroRev.table, zeroRev.cells);
  assert.deepEqual(zeroScope.counts, {
    all: 5,
    unscreened: 5,
    maybe: 0,
    yes: 0,
    no: 0,
    nonExcluded: 0
  });
  assert.deepEqual(zeroScope.authorizedIds, []);
  assert.deepEqual(zeroScope.pilotIds, []);
  for (const bad of [
    { mode: 'pilot', docIds: [] },
    { mode: 'all', docIds: [] },
    { mode: 'pilot' },
    { mode: 'all' },
    { mode: 'reextract', docIds: [] },
    { mode: 'all', docIds: ['missing-doc'] }
  ]) {
    await assert.rejects(() => act5('review.extract', bad), statusIs(400));
  }
  for (const bad of [
    { format: 'csv', docIds: [] },
    { format: 'markdown', docIds: [] },
    { format: 'csv' },
    { format: 'markdown', docIds: ['missing-doc'] }
  ]) {
    await assert.rejects(() => act5('review.export', bad), statusIs(400));
  }
  assert.equal(called5.length, 0);
  assert.equal((await act5('review.get', {})).cells.length, 0);

  await act5('review.setCell', { docId: alpha.id, colId: '__screen__', value: 'yes' });
  await act5('review.setCell', { docId: beta.id, colId: '__screen__', value: 'no' });
  await act5('review.setCell', { docId: gamma.id, colId: '__screen__', value: 'maybe' });
  const rev5 = await act5('review.get', {});
  const scInc = resolveReviewScope(d5, rev5.table, rev5.cells, { extractScope: 'included' });
  assert.deepEqual(scInc.counts, {
    all: 5,
    unscreened: 2,
    maybe: 1,
    yes: 1,
    no: 1,
    nonExcluded: 2
  });
  assert.deepEqual(scInc.authorizedIds, [alpha.id]);
  assert.deepEqual(scInc.pilotIds, [alpha.id]);
  assert.deepEqual(
    resolveReviewScope(d5, rev5.table, rev5.cells, { screenFilter: 'unscreened' }).screeningIds,
    [delta.id, fifth.id]
  );
  assert.deepEqual(
    resolveReviewScope(d5, rev5.table, rev5.cells, { screenFilter: 'maybe' }).screeningIds,
    [gamma.id]
  );
  assert.deepEqual(
    resolveReviewScope(d5, rev5.table, rev5.cells, { screenFilter: 'yes' }).screeningIds,
    [alpha.id]
  );
  assert.deepEqual(
    resolveReviewScope(d5, rev5.table, rev5.cells, { screenFilter: 'no' }).screeningIds,
    [beta.id]
  );
  const scNonExc = resolveReviewScope(d5, rev5.table, rev5.cells, { extractScope: 'non_excluded' });
  assert.deepEqual(scNonExc.authorizedIds, [alpha.id, gamma.id]);
  assert.deepEqual(scNonExc.pilotIds, [alpha.id, gamma.id]);
  assert.deepEqual(
    resolveReviewScope(d5, rev5.table, rev5.cells, { extractScope: 'all' }).pilotIds,
    [alpha.id, beta.id, gamma.id]
  );

  const p5 = await act5('review.extract', { mode: 'pilot', docIds: scInc.pilotIds });
  assert.equal(p5.processedDocs, 1);
  assert.deepEqual(called5, ['River Memory Alpha']);
  const a5 = await act5('review.extract', { mode: 'all', docIds: scInc.authorizedIds });
  assert.equal(a5.processedDocs, 0);
  assert.equal(a5.skippedDocs, 1);
  const methodDocs5 = (await act5('review.get', {})).cells
    .filter(c => c.colId === 'method')
    .map(c => c.docId);
  assert.deepEqual(methodDocs5, [alpha.id]);
  const csv5 = await act5('review.export', { format: 'csv', docIds: scInc.authorizedIds });
  const md5 = await act5('review.export', { format: 'markdown', docIds: scInc.authorizedIds });
  assert.equal(csv5.content.trim().split('\n').length, 2);
  assert.ok(
    csv5.content.includes('River Memory Alpha') && !csv5.content.includes('River Memory Gamma')
  );
  assert.equal(md5.content.trim().split('\n').length, 3);
  assert.ok(
    md5.content.includes('River Memory Alpha') && !md5.content.includes('River Memory Beta')
  );

  await act5('review.setCell', { docId: alpha.id, colId: 'method', value: 'Locked Human Value' });
  await act5('review.setCell', { docId: gamma.id, colId: '__screen__', value: 'yes' });
  const rev5b = await act5('review.get', {});
  const scTwo = resolveReviewScope(d5, rev5b.table, rev5b.cells, { extractScope: 'included' });
  assert.deepEqual(scTwo.authorizedIds, [alpha.id, gamma.id]);
  assert.deepEqual(scTwo.pilotIds, [gamma.id]);
  await act5('review.extract', { mode: 'all', docIds: scTwo.authorizedIds });
  const afterTwo = (await act5('review.get', {})).cells.filter(c => c.colId === 'method');
  assert.equal(afterTwo.find(c => c.docId === alpha.id)?.value, 'Locked Human Value');
  assert.equal(afterTwo.find(c => c.docId === alpha.id)?.manualOverride, true);
  assert.equal(afterTwo.find(c => c.docId === gamma.id)?.value, 'Extracted-River Memory Gamma');
  assert.equal(
    (await act5('review.export', { format: 'csv', docIds: scTwo.authorizedIds })).content
      .trim()
      .split('\n').length,
    3
  );

  const root3 = await mkdtemp(path.join(tmpdir(), 'reader-review-scope3-'));
  t.after(() => rm(root3, { recursive: true, force: true }));
  const called3: string[] = [];
  const store3 = new ReaderStore(root3);
  const lib3 = new Library(root3, undefined, id => store3.deleteDocument(id));
  const host3 = fakeHost((_sys, data) => {
    const title = String((data.paper as { title?: string })?.title ?? '');
    called3.push(title);
    return JSON.stringify({
      cells: { method: { value: `M-${title}`, quote: '', page: null, reasoning: 'R' } }
    });
  });
  const act3 = createServices({ root: root3, ctx: host3, library: lib3, store: store3 });
  await act3('review.saveTable', {
    columns: [{ id: 'method', name: 'Method', prompt: 'Method', type: 'text' }]
  });
  const [sDoc, fDoc, vDoc] = await Promise.all(
    ['PagedAttention Sample', 'FlashAttention', 'vAttention'].map(title =>
      act3('library.createAbstract', { title, abstract: `${title} abstract.` }).then(r => r.doc)
    )
  );
  await act3('review.setCell', { docId: sDoc.id, colId: '__screen__', value: 'yes' });
  await act3('review.setCell', { docId: fDoc.id, colId: '__screen__', value: 'maybe' });
  await act3('review.setCell', { docId: vDoc.id, colId: '__screen__', value: 'no' });
  const reopenedStore3 = new ReaderStore(root3);
  const reopenedAct3 = createServices({
    root: root3,
    ctx: host3,
    library: lib3,
    store: reopenedStore3
  });
  const rev3 = await reopenedAct3('review.get', {});
  const sc3 = resolveReviewScope([sDoc, fDoc, vDoc], rev3.table, rev3.cells);
  assert.deepEqual(sc3.counts, { all: 3, unscreened: 0, maybe: 1, yes: 1, no: 1, nonExcluded: 2 });
  assert.deepEqual(sc3.authorizedIds, [sDoc.id]);
  assert.deepEqual(sc3.pilotIds, [sDoc.id]);
  assert.equal(
    (await reopenedAct3('review.extract', { mode: 'pilot', docIds: sc3.pilotIds })).processedDocs,
    1
  );
  assert.deepEqual(called3, ['PagedAttention Sample']);
  const csv3 = await reopenedAct3('review.export', { format: 'csv', docIds: sc3.authorizedIds });
  assert.equal(csv3.content.trim().split('\n').length, 2);
  assert.ok(
    csv3.content.includes('PagedAttention Sample') && !csv3.content.includes('FlashAttention')
  );
});

test('ReviewCellDraftStore preserves multi-line drafts across switches, isolates tables, guards stale saves, and supports retry/discard', () => {
  const store = new ReviewCellDraftStore();
  const kA = reviewCellDraftKey('t1', 'docA', 'method');
  const kB = reviewCellDraftKey('t1', 'docA', 'screen:c1');
  const kT2 = reviewCellDraftKey('t2', 'docA', 'method');
  assert.equal(kA, 't1::docA::method');

  const multi = 'Line 1\nLine 2\n  indented';
  store.setDraft(kA, { value: multi, baselineValue: 'orig' });
  store.setDraft(kB, {
    value: 'no',
    reasoning: 'Wrong cohort',
    baselineValue: 'yes',
    baselineReasoning: ''
  });
  assert.equal(store.isDirty(kA), true);
  assert.equal(store.isDirty(kB), true);
  assert.equal(store.hasAnyDirty('t1'), true);
  assert.equal(store.hasAnyDirty('t2'), false);
  assert.equal(store.getDraft(kT2), undefined);
  assert.equal(store.getDraft(kA)?.value, multi);
  assert.deepEqual(
    [store.getDraft(kB)?.value, store.getDraft(kB)?.reasoning],
    ['no', 'Wrong cohort']
  );

  const seq1 = store.beginSave(kA);
  assert.equal(store.getDraft(kA)?.saving, true);
  const edited = `${multi}\nLine 4`;
  store.setDraft(kA, { value: edited, baselineValue: 'orig' });
  assert.equal(store.commitSave(kA, seq1, { value: multi }), false);
  assert.equal(store.failSave(kA, seq1, 'late timeout'), false);
  assert.equal(store.getDraft(kA)?.value, edited);
  assert.equal(store.getDraft(kA)?.baselineValue, multi);
  assert.equal(store.getDraft(kA)?.error, undefined);
  assert.equal(store.isDirty(kA), true);
  const seq2 = store.beginSave(kA);
  assert.equal(store.commitSave(kA, seq2), true);
  assert.equal(store.getDraft(kA), undefined);
  assert.equal(store.isDirty(kA), false);

  const seqFail = store.beginSave(kB);
  assert.equal(store.failSave(kB, seqFail, 'HTTP 500'), true);
  assert.deepEqual(
    {
      v: store.getDraft(kB)?.value,
      r: store.getDraft(kB)?.reasoning,
      e: store.getDraft(kB)?.error,
      s: store.getDraft(kB)?.saving
    },
    { v: 'no', r: 'Wrong cohort', e: 'HTTP 500', s: false }
  );
  const seqRetry = store.beginSave(kB);
  assert.equal(store.getDraft(kB)?.error, undefined);
  assert.equal(store.getDraft(kB)?.saving, true);
  assert.equal(store.commitSave(kB, seqRetry), true);
  assert.equal(store.isDirty(kB), false);
  assert.equal(store.hasAnyDirty('t1'), false);

  store.setDraft(kA, { value: 'temp', baselineValue: 'orig' });
  assert.equal(store.setDraft(kA, { value: 'orig', baselineValue: 'orig' }), undefined);
  assert.equal(store.isDirty(kA), false);

  store.setDraft(kA, { value: 'v1', baselineValue: 'orig' });
  const seqRev = store.beginSave(kA);
  store.setDraft(kA, { value: 'orig', baselineValue: 'orig' });
  assert.equal(store.commitSave(kA, seqRev, { value: 'v1' }), false);
  assert.equal(store.isDirty(kA), true);
  assert.equal(store.getDraft(kA)?.value, 'orig');

  const seqDisc = store.beginSave(kA);
  assert.equal(store.discard(kA), true);
  assert.equal(store.isDirty(kA), false);
  assert.equal(store.commitSave(kA, seqDisc), false);
  assert.equal(store.failSave(kA, seqDisc, 'err'), false);

  const kOther = reviewCellDraftKey('t1', 'docB', 'method');
  store.setDraft(kA, { value: 'x', baselineValue: '' });
  store.setDraft(kOther, { value: 'y', baselineValue: '' });
  store.discardDoc('docA');
  assert.equal(store.isDirty(kA), false);
  assert.equal(store.isDirty(kOther), true);
});

test('legacy verified=1 migrates to quoteStatus=located without humanVerified, human verify persists, and all 5 cell states export cleanly', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-review-hver-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const initStore = new ReaderStore(root);
  const library = new Library(root, undefined, id => initStore.deleteDocument(id));
  const initAct = createServices({ root, library, store: initStore });
  await initAct('review.saveTable', {
    preset: 'custom',
    columns: [
      { id: 'effect', name: 'Effect Size', prompt: 'Effect', type: 'text' },
      { id: 'dosage', name: 'Dosage', prompt: 'Dose', type: 'text' }
    ]
  });
  const absDoc = (
    await initAct('library.createAbstract', {
      title: 'Semaglutide Weight Study',
      authors: 'Dr. A',
      year: '2024',
      abstract:
        'Once-weekly semaglutide produced a mean body weight reduction of 14.9% versus placebo.'
    })
  ).doc;
  const legacyDb = new DatabaseSync(path.join(root, 'reader.sqlite'));
  legacyDb.exec('DROP TABLE extraction_cells');
  legacyDb.exec(
    "CREATE TABLE extraction_cells(table_id TEXT NOT NULL, doc_id TEXT NOT NULL, col_id TEXT NOT NULL, value TEXT NOT NULL, quote TEXT NOT NULL DEFAULT '', page INTEGER, reasoning TEXT NOT NULL DEFAULT '', verified INTEGER NOT NULL DEFAULT 0, manual_override INTEGER NOT NULL DEFAULT 0, source_kind TEXT NOT NULL DEFAULT 'pdf', status TEXT NOT NULL DEFAULT 'done', updated_at INTEGER NOT NULL, PRIMARY KEY(table_id, doc_id, col_id)) STRICT"
  );
  assert.equal(hasResearchSchema(legacyDb), false);
  const insLegacy = legacyDb.prepare(
    "INSERT INTO extraction_cells(table_id,doc_id,col_id,value,quote,page,reasoning,verified,manual_override,source_kind,status,updated_at) VALUES('default',?,?,?,?,?,?,?,?,?,?,1)"
  );
  insLegacy.run(
    absDoc.id,
    'effect',
    '14.9 kg',
    'mean body weight reduction of 14.9%',
    null,
    'Wrong unit',
    1,
    0,
    'abstract',
    'done'
  );
  insLegacy.run(absDoc.id, 'dosage', 'Not reported', '', null, 'Absent', 0, 0, 'abstract', 'done');
  legacyDb.close();
  const store = new ReaderStore(root);

  let failNext = false;
  let nextEffectVal = '14.9 kg';
  const ctx = fakeHost((_sys, data) => {
    if (failNext) {
      failNext = false;
      throw new Error('upstream 503');
    }
    const paper = data.paper as { sourceKind: string };
    return JSON.stringify({
      cells: {
        effect: {
          value: nextEffectVal,
          quote:
            paper.sourceKind === 'pdf'
              ? 'The block table maps logical KV blocks'
              : 'mean body weight reduction of 14.9%',
          page: paper.sourceKind === 'pdf' ? 6 : null,
          reasoning: 'Extracted'
        },
        dosage: { value: 'Insufficient source', quote: '', page: null, reasoning: 'Not stated' }
      }
    });
  });
  const act = createServices({ root, ctx, library, store });
  const migrated = (await act('review.get', {})).cells;
  const migEffect = migrated.find(c => c.docId === absDoc.id && c.colId === 'effect')!;
  const migDosage = migrated.find(c => c.docId === absDoc.id && c.colId === 'dosage')!;
  assert.equal(migEffect.quoteStatus, 'located');
  assert.equal(migEffect.verified, true);
  assert.equal(migEffect.humanVerified, false);
  assert.equal(migEffect.humanVerifiedAt, undefined);
  assert.equal(migEffect.cellState, 'extracted');
  assert.equal(migDosage.cellState, 'insufficient_source');
  await assert.rejects(
    () => act('review.setCell', { docId: absDoc.id, colId: 'dosage', humanVerified: true }),
    statusIs(400)
  );

  const pdfDoc = (
    await act('library.createAbstract', {
      title: 'Full Text Trial',
      authors: 'Dr. B',
      year: '2025',
      abstract: 'Summary.'
    })
  ).doc;
  const attached = await library.attachPdf(pdfDoc.id, await readFile(samplePdfPath));
  store.withDb(true, d =>
    replaceDocPages(d, attached.doc.id, [
      { page: 6, text: 'The block table maps logical KV blocks to physical GPU memory blocks.' }
    ])
  );
  const unrunDoc = (
    await act('library.createAbstract', {
      title: 'Not Run Paper',
      authors: 'Dr. C',
      year: '2025',
      abstract: 'Pending.'
    })
  ).doc;
  const failDoc = (
    await act('library.createAbstract', {
      title: 'Failed Paper',
      authors: 'Dr. D',
      year: '2025',
      abstract: 'Err.'
    })
  ).doc;

  await act('review.extract', { mode: 'all', docIds: [pdfDoc.id] });
  failNext = true;
  await act('review.extract', { mode: 'all', docIds: [failDoc.id] });
  const afterExt = (await act('review.get', {})).cells;
  const pdfEffect = afterExt.find(c => c.docId === pdfDoc.id && c.colId === 'effect')!;
  const pdfDosage = afterExt.find(c => c.docId === pdfDoc.id && c.colId === 'dosage')!;
  const failEffect = afterExt.find(c => c.docId === failDoc.id && c.colId === 'effect')!;
  assert.equal(pdfEffect.quoteStatus, 'located');
  assert.equal(pdfEffect.humanVerified, false);
  assert.equal(pdfEffect.page, 6);
  assert.equal(pdfDosage.status, 'not_reported');
  assert.equal(pdfDosage.cellState, 'not_reported');
  assert.equal(pdfDosage.value, '');
  assert.equal(deriveExtractionStatus('Insufficient source', 'pdf'), 'not_reported');
  assert.equal(
    resolveCellState(
      { status: 'done', value: 'Insufficient source', sourceKind: 'pdf', manualOverride: false },
      'pdf'
    ),
    'not_reported'
  );
  assert.equal(failEffect.status, 'error');
  assert.equal(failEffect.cellState, 'failed');
  assert.equal(resolveCellState(undefined, 'pdf'), 'not_run');
  assert.equal(resolveQuoteStatus({ quote: 'abc', verified: false }), 'unlocated');

  await assert.rejects(
    () => act('review.setCell', { docId: unrunDoc.id, colId: 'effect', humanVerified: true }),
    statusIs(400)
  );
  await assert.rejects(
    () => act('review.setCell', { docId: failDoc.id, colId: 'effect', humanVerified: true }),
    statusIs(400)
  );

  const preCsv = (
    await act('review.export', {
      format: 'csv',
      docIds: [pdfDoc.id, absDoc.id, unrunDoc.id, failDoc.id]
    })
  ).content;
  assert.ok(preCsv.includes('Quote located (p. 6) · Awaiting human verification'));
  assert.ok(
    preCsv.includes('Insufficient source (abstract only)') &&
      preCsv.includes('Not reported') &&
      preCsv.includes('Not run') &&
      preCsv.includes('Failed')
  );

  const verifiedRes = await act('review.setCell', {
    docId: pdfDoc.id,
    colId: 'effect',
    humanVerified: true
  });
  assert.equal(verifiedRes.cell.humanVerified, true);
  assert.equal(verifiedRes.cell.manualOverride, false);
  assert.ok(typeof verifiedRes.cell.humanVerifiedAt === 'number');
  const reopenedAct = createServices({ root, ctx, library, store: new ReaderStore(root) });
  const reloadedCell = (await reopenedAct('review.get', {})).cells.find(
    c => c.docId === pdfDoc.id && c.colId === 'effect'
  )!;
  assert.equal(reloadedCell.humanVerified, true);
  assert.equal(reloadedCell.quoteStatus, 'located');
  const postCsv = (await reopenedAct('review.export', { format: 'csv', docIds: [pdfDoc.id] }))
    .content;
  const postMd = (
    await reopenedAct('review.export', {
      format: 'markdown',
      docIds: [pdfDoc.id, absDoc.id, unrunDoc.id, failDoc.id]
    })
  ).content;
  assert.ok(postCsv.includes('Quote located (p. 6) · Human verified'));
  assert.ok(
    postMd.includes('Quote located (p. 6) · Human verified') &&
      postMd.includes('Insufficient source (abstract only)') &&
      postMd.includes('Not run') &&
      postMd.includes('Failed')
  );

  nextEffectVal = 'OVERWRITTEN-AI';
  await reopenedAct('review.extract', { mode: 'reextract', docId: pdfDoc.id });
  const afterReextract = (await reopenedAct('review.get', {})).cells.find(
    c => c.docId === pdfDoc.id && c.colId === 'effect'
  )!;
  assert.equal(afterReextract.value, '14.9 kg');
  assert.equal(afterReextract.humanVerified, true);
  await reopenedAct('review.extract', {
    mode: 'cell',
    docId: pdfDoc.id,
    colId: 'effect',
    force: true
  });
  const afterForce = (await reopenedAct('review.get', {})).cells.find(
    c => c.docId === pdfDoc.id && c.colId === 'effect'
  )!;
  assert.equal(afterForce.value, 'OVERWRITTEN-AI');
  assert.equal(afterForce.humanVerified, false);
  assert.equal(afterForce.humanVerifiedAt, undefined);

  await reopenedAct('review.setCell', { docId: pdfDoc.id, colId: 'effect', humanVerified: true });
  const unverifiedRes = await reopenedAct('review.setCell', {
    docId: pdfDoc.id,
    colId: 'effect',
    humanVerified: false
  });
  assert.equal(unverifiedRes.cell.humanVerified, false);
  assert.equal(unverifiedRes.cell.humanVerifiedAt, undefined);
});

test('review-design-undo counts affected cells, snapshots/restores exact order & IDs, and saveTable preserves historical cells across remove -> undo', async t => {
  const mk = (
    docId: string,
    colId: string,
    value: string,
    status: ExtractionCell['status'] = 'done',
    humanVerified = false
  ): ExtractionCell => ({
    tableId: 'default',
    docId,
    colId,
    value,
    quote: '',
    page: null,
    reasoning: '',
    verified: false,
    humanVerified,
    manualOverride: false,
    sourceKind: 'abstract',
    status,
    updatedAt: 1
  });
  const sampleCells: ExtractionCell[] = [
    mk('d1', 'method', 'PagedAttention'),
    mk('d2', 'method', '   '),
    mk('d3', 'method', '', 'not_reported', true),
    mk('d4', 'method', '', 'not_reported', false),
    mk('d5', 'method', '', 'error'),
    mk('d1', 'other', 'X'),
    mk('d1', 'screen:c1', 'yes'),
    mk('d2', 'screen:c1', 'no'),
    mk('d3', 'screen:c1', '', 'error'),
    mk('d4', 'screen:c1', 'unknown')
  ];
  assert.equal(countAffectedCells(sampleCells, 'method'), 2);
  assert.equal(countAffectedCells(sampleCells, 'screen:c1'), 2);
  assert.equal(countAffectedCells(sampleCells, 'missing'), 0);
  const cols = REVIEW_PRESETS.general.columns.map(c => ({ ...c }));
  assert.equal(removeAtWithSnapshot(cols, -1), null);
  assert.equal(removeAtWithSnapshot(cols, 99), null);
  const removedCol = removeAtWithSnapshot(cols, 1)!;
  assert.deepEqual(
    removedCol.next.map(c => c.id),
    ['research_question', 'key_findings', 'limitations']
  );
  assert.deepEqual(removedCol.snapshot, { index: 1, item: cols[1] });
  assert.deepEqual(restoreAt(removedCol.next, removedCol.snapshot), cols);
  assert.deepEqual(restoreAt(cols, removedCol.snapshot), cols);
  assert.equal(
    restoreAt(removedCol.next.slice(0, 1), { index: 5, item: cols[1] }).at(-1)?.id,
    'method'
  );

  const root = await mkdtemp(path.join(tmpdir(), 'reader-review-undo-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, library, store });
  const [p1, p2] = await Promise.all(
    ['Alpha', 'Beta'].map(title =>
      act('library.createAbstract', { title, abstract: `${title} study.` }).then(r => r.doc)
    )
  );
  const crits = [
    { id: 'c1', label: 'RCT', required: true },
    { id: 'c2', label: 'English' }
  ];
  await act('review.saveTable', { criteria: crits });
  await Promise.all([
    act('review.setCell', { docId: p1.id, colId: 'method', value: 'Method Alpha' }),
    act('review.setCell', { docId: p2.id, colId: 'method', value: 'Method Beta' }),
    act('review.setCell', { docId: p1.id, colId: 'screen:c1', value: 'yes' }),
    act('review.setCell', { docId: p2.id, colId: 'screen:c1', value: 'no' })
  ]);
  const before = await act('review.get', {});
  assert.equal(countAffectedCells(before.cells, 'method'), 2);
  assert.equal(countAffectedCells(before.cells, 'screen:c1'), 2);
  const colRm = removeAtWithSnapshot(before.table.columns, 1)!;
  const critRm = removeAtWithSnapshot(before.table.criteria, 0)!;
  await act('review.saveTable', { columns: colRm.next, criteria: critRm.next });
  const mid = await act('review.get', {});
  assert.equal(
    mid.table.columns.some(c => c.id === 'method'),
    false
  );
  assert.equal(
    mid.table.criteria.some(c => c.id === 'c1'),
    false
  );
  await act('review.saveTable', {
    columns: restoreAt(mid.table.columns, colRm.snapshot),
    criteria: restoreAt(mid.table.criteria, critRm.snapshot)
  });
  const after = await act('review.get', {});
  assert.deepEqual(after.table.columns[1], before.table.columns[1]);
  assert.deepEqual(after.table.criteria[0], crits[0]);
  assert.deepEqual(
    after.cells
      .filter(c => c.colId === 'method')
      .map(c => [c.docId, c.value])
      .sort(),
    [
      [p1.id, 'Method Alpha'],
      [p2.id, 'Method Beta']
    ].sort()
  );
  assert.deepEqual(
    after.cells
      .filter(c => c.colId === 'screen:c1')
      .map(c => [c.docId, c.value])
      .sort(),
    [
      [p1.id, 'yes'],
      [p2.id, 'no']
    ].sort()
  );
});
