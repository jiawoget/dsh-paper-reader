import assert from 'node:assert/strict';
import type { Locator, Page } from '@playwright/test';
import {
  computeCitationCoverage,
  computeCitationTallies
} from '../../src/shared/citation-coverage.js';
import { test } from './fixtures.js';
import { openResearchDesk } from './helpers/reader.js';
import {
  adaptiveBlockSeed,
  buildCitationFixtures,
  buildGraphFixtures,
  mkPaper
} from './helpers/research-fixtures.js';
import {
  buildAnalyzeReply,
  buildReclassifyReply,
  fulfillJson,
  fulfillNdjson,
  openWorkspaceView,
  routeRpc,
  seedAbstractPapers
} from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

interface CrossviewState {
  getSummaryStale: () => boolean;
  resolveDocIds: string[];
  saveCalls: Record<string, unknown>[];
  webOpenCalls: Record<string, unknown>[];
}

async function setupCrossviewRoutes(
  page: Page,
  localDocId: string,
  yr: number,
  state: CrossviewState
): Promise<void> {
  const cit = buildCitationFixtures(localDocId, yr);
  cit.citedStmts[0].stance = 'supporting';
  const graph = buildGraphFixtures(localDocId, yr);
  const attPaper = mkPaper('W-ATT', cit.extTarget.title, cit.extTarget.authors, 2017, {
    citationCount: 128000,
    arxivId: '1706.03762',
    venue: 'NeurIPS'
  });
  const dsResult = {
    query: 'KV paging',
    overview: 'Overview [#1] [#2].',
    categories: ['Serving', 'Verification'],
    candidates: [
      {
        ...graph.mapNbr,
        matchScore: 91,
        rationale: 'Matches KV paging.',
        category: 'Serving',
        foundRound: 1
      },
      {
        ...graph.mapArxiv,
        matchScore: 88,
        rationale: 'Formal workflow verification.',
        category: 'Verification',
        foundRound: 1
      }
    ],
    roundsCompleted: 2,
    totalEvaluated: 10,
    saturationCurve: [{ round: 1, evaluated: 10, matched: 2, newMatches: 2 }],
    degraded: ['s2'],
    aborted: false
  };

  await routeRpc(page, {
    'citations.summary': async (_payload, route) => {
      const base = computeCitationTallies(cit.paperBStmts);
      await fulfillJson(route, {
        targetKey: cit.paperBTarget.targetKey,
        tallies: state.getSummaryStale() ? { ...base, contrasting: 1 } : base,
        coverage: computeCitationCoverage(cit.paperBStmts, { hasCachedExternal: true }),
        sciteUrl: cit.paperBTarget.sciteUrl,
        hasCachedExternal: true
      });
    },
    'citations.analyze': async (payload, route) => {
      let list = cit.citedStmts;
      let tgt: typeof cit.target | typeof cit.extTarget | typeof cit.directDoiTarget = cit.target;
      const isDir = payload.doi === '10.1000/ext-direct';
      if (isDir) {
        list = cit.directDoiStmts;
        tgt = cit.directDoiTarget;
      } else if (payload.arxivId === '1706.03762') {
        list = cit.extStmts;
        tgt = cit.extTarget;
      } else if (payload.docId === localDocId) {
        list = cit.paperBStmts;
        tgt = cit.paperBTarget;
      }
      await fulfillJson(
        route,
        buildAnalyzeReply(tgt, list, { fromCache: !isDir, degraded: isDir ? ['llm'] : [] })
      );
    },
    'citations.reclassify': async (payload, route) => {
      await fulfillJson(route, buildReclassifyReply(cit.directDoiStmts, payload));
    },
    'graph.search': async (payload, route) => {
      const q = String(payload.query ?? '').toLowerCase();
      if (q.includes('rate-limited')) {
        await fulfillJson(route, { papers: [], degraded: ['openalex', 'europepmc'] });
        return;
      }
      await fulfillJson(route, { papers: q.includes('attention') ? [attPaper] : [], degraded: [] });
    },
    'graph.resolve': async (payload, route) => {
      const id = String(payload.docId ?? '');
      if (id) {
        state.resolveDocIds.push(id);
      }
      await fulfillJson(route, {
        paper: id === localDocId ? graph.mapAlt : graph.seedP,
        degraded: [],
        fromCache: false
      });
    },
    'graph.explore': async (payload, route) => {
      const seed = String((payload.seeds as string[] | undefined)?.[0] ?? '');
      const root = seed === 'W9' ? graph.mapAlt : graph.seedP;
      await fulfillJson(route, {
        seeds: [root],
        nodes: [{ ...root, isSeed: true }, graph.mapNbr, graph.mapFar, ...graph.clusterNodes],
        edges: [
          { source: root.id, target: 'W2', kind: 'cites', weight: 1 },
          { source: 'W2', target: 'W3', kind: 'related', weight: 0.6 },
          ...graph.clusterEdges
        ],
        degraded: [],
        fromCache: false
      });
    },
    'graph.savePaper': async (payload, route) => {
      state.saveCalls.push(payload);
      const p = (payload.paper ?? {}) as { id?: string; title?: string };
      const reply =
        p.id === 'W2'
          ? {
              doc: { id: 'abs-w2', kind: 'abstract', title: p.title ?? 'FlashAttention' },
              mode: 'abstract',
              fallback: 'abstract_only',
              attachPdfSuggested: true
            }
          : { doc: { id: 'pdf-w4', kind: 'pdf', title: p.title ?? 'Lean4Agent' }, mode: 'oa-pdf' };
      await fulfillJson(route, reply);
    },
    'web.open': async (payload, route) => {
      state.webOpenCalls.push(payload);
      await fulfillJson(route, {
        doc: { id: 'pagedattention', kind: 'pdf', title: 'PagedAttention', defaultPage: 1 }
      });
    },
    'deepSearch.run': async (_payload, route) => {
      await fulfillNdjson(route, [{ type: 'result', result: dsResult }]);
    }
  });
}

async function refreshRefsTab(page: Page, ws: Locator): Promise<void> {
  await ws.locator('.rw-collapse-btn').click();
  await ws.waitFor({ state: 'hidden' });
  await page.locator('#notesTab').click();
  await page.locator('#refsTab').click();
}

async function verifyPaperPickerAndStaleSummary(
  page: Page,
  ws: Locator,
  localDocId: string,
  setSummaryStale: () => void
): Promise<void> {
  const picker = ws.locator('.cit-wb-picker');
  const search = ws.locator('.cit-wb-search');
  await ws.locator('.cit-card').first().waitFor({ state: 'visible' });
  await ws.locator('.cit-facets select[data-facet="section"]').selectOption('Methods');
  assert.equal(await ws.locator('.cit-doc-select').count(), 0);
  await ws.locator('.cit-wb-trigger').click();
  await picker.waitFor({ state: 'visible' });
  assert.match(await picker.locator('.pp-count').innerText(), /3 papers/);
  await search.fill('Adaptive');
  assert.match(await picker.locator('.pp-count').innerText(), /1 of 3/);
  await picker.locator(`.pp-opt[data-doc-id="${localDocId}"]`).click();
  await ws.locator('.cit-card', { hasText: 'Paper B Support One' }).waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.cit-card').count(), 2);
  assert.equal(await ws.locator('.cit-facets select[data-facet="section"]').inputValue(), '');

  await ws.locator('.cit-wb-trigger').click();
  await search.fill('rate-limited');
  await picker.locator('.pp-ext-note').waitFor({ state: 'visible' });
  assert.match(await picker.locator('.pp-ext-note').innerText(), /External search unavailable/);
  await search.fill('Attention');
  await picker.locator('.pp-opt.is-external').waitFor({ state: 'visible' });
  assert.match(await picker.locator('.pp-opt.is-external .pp-opt-meta').innerText(), /128k cited/);
  await picker.locator('.pp-opt.is-external').click();
  await ws.locator('.cit-card', { hasText: 'BERT Pre-training' }).waitFor({ state: 'visible' });
  assert.match(await ws.locator('.cit-title').innerText(), /Attention Is All You Need/);
  const attChip = ws.locator('.cit-recent-chip[data-recent-key="arxiv:1706.03762"]');
  assert.equal(await attChip.getAttribute('aria-pressed'), 'true');

  await ws.locator('.cit-wb-trigger').click();
  await search.fill('10.1000/ext-direct');
  await page.keyboard.press('Enter');
  await ws
    .locator('.cit-card', { hasText: 'Followup on Direct DOI' })
    .waitFor({ state: 'visible' });
  assert.match(await ws.locator('.cit-title').innerText(), /Direct DOI Benchmark Paper/);
  assert.ok(
    (await ws.locator('.cit-coverage-summary').innerText()) ===
      '2 citing papers · 2 statements · 0/2 classified' &&
      (await ws
        .locator('.cit-tally-btn[data-stance="supporting"] .cit-tally-count')
        .innerText()) === 'Pending'
  );
  await ws.locator('.cit-reclass-select[data-citing-key="oa:dir1"]').selectOption('supporting');
  await page.waitForFunction(
    () =>
      document.querySelector('.cit-coverage-summary')?.textContent ===
        '2 citing papers · 2 statements · 1/2 classified' &&
      document.querySelector('.cit-tally-btn[data-stance="supporting"] .cit-tally-count')
        ?.textContent === '1'
  );
  assert.equal(
    await ws
      .locator('.cit-recent-chip[data-recent-key="doi:10.1000/ext-direct"]')
      .getAttribute('aria-pressed'),
    'true'
  );

  await attChip.click();
  await ws.locator('.cit-card', { hasText: 'BERT Pre-training' }).waitFor({ state: 'visible' });
  assert.match(await ws.locator('.cit-title').innerText(), /Attention Is All You Need/);
  assert.match(await attChip.innerText(), /Attention Is All You Need[\s\S]*2017/);
  const localChip = ws.locator(`.cit-recent-chip[data-recent-key="doc:${localDocId}"]`);
  await localChip.click();
  await ws.locator('.cit-card', { hasText: 'Paper B Support One' }).waitFor({ state: 'visible' });
  assert.equal(await localChip.getAttribute('aria-pressed'), 'true');
  await ws.locator('.rw-nav-btn[data-view="deep-search"]').click();
  await ws.locator('.rw-nav-btn[data-view="citations"]').click();
  assert.match(await ws.locator('.cit-title').innerText(), /Adaptive Block Scheduling/);
  await ws.locator('.cit-wb-trigger').click();
  assert.match(
    (await picker.locator('.pp-current-btn').getAttribute('title')) ?? '',
    /PagedAttention/
  );
  await picker.locator('.pp-current-btn').click();
  await ws.locator('.cit-title', { hasText: 'PagedAttention' }).waitFor({ state: 'visible' });
  await attChip.waitFor({ state: 'visible' });

  await refreshRefsTab(page, ws);
  const zeroPill = page.locator('.ref-cit-pill[data-stance="contrasting"].is-zero');
  await zeroPill.waitFor({ state: 'visible' });
  await zeroPill.click();
  await ws.locator('.cit-card').first().waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.cit-card').count(), 5);

  setSummaryStale();
  await refreshRefsTab(page, ws);
  await page.locator('.ref-cit-pill[data-stance="contrasting"]:not(.is-zero)').click();
  await ws.locator('.cit-card').first().waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.cit-card').count(), 5);
  assert.match(
    await ws.locator('.cit-status').innerText(),
    /No Contrasting citations found — showing all 5/
  );
}

async function verifyCitationMapClustersAndSeedPicker(
  page: Page,
  ws: Locator,
  localDocId: string,
  resolveDocIds: string[]
): Promise<void> {
  await ws.locator('.rw-nav-btn[data-view="citation-map"]').click();
  await ws.locator('.cm-node[data-node-id="W2"]').waitFor({ state: 'visible' });
  assert.ok(resolveDocIds.includes('pagedattention'));
  assert.equal(await ws.locator('.cm-seed-select').count(), 0);
  assert.match(await ws.locator('.cm-seed-title').innerText(), /PagedAttention/);
  assert.match(
    (await ws.locator('.cm-edge[data-kind="cites"]').first().getAttribute('marker-end')) ?? '',
    /^url\(#cm-arrow(?:-hi)?\)$/
  );
  assert.ok((await ws.locator('.cm-edge[data-kind="related"]').count()) >= 1);
  assert.ok((await ws.locator('.cm-halo').count()) >= 2);
  const chipCount = await ws.locator('.cm-cluster-chip').count();
  assert.ok(chipCount >= 4, `expected All + >=3 cluster chips, got ${chipCount}`);
  assert.equal(
    await ws
      .locator('.cm-cluster-chip')
      .evaluateAll(els => els.filter(e => e.scrollWidth > e.clientWidth + 1).length),
    0
  );

  await ws.locator('.cm-row[data-node-id="W1"]').hover();
  await page.waitForFunction(() =>
    Boolean(
      document.querySelector('.cm-node[data-node-id="W1"].is-highlighted') &&
      document.querySelector('.cm-node[data-node-id="W2"].is-neighbor') &&
      document.querySelector('.cm-node[data-node-id="W3"].is-dimmed')
    )
  );
  assert.equal(
    await ws.locator('.cm-edge[data-kind="cites"]').first().getAttribute('marker-end'),
    'url(#cm-arrow-hi)'
  );
  await ws.locator('.cm-row[data-node-id="W3"]').hover();
  await page.waitForFunction(() =>
    Boolean(
      document.querySelector('.cm-node[data-node-id="W1"].is-seed-path') &&
      document.querySelector('.cm-node[data-node-id="W2"].is-seed-path') &&
      document.querySelector('.cm-edge.is-seed-path')
    )
  );
  const firstChip = ws.locator('.cm-cluster-chip:not([data-cluster-id="all"])').first();
  const cid = (await firstChip.getAttribute('data-cluster-id'))!;
  await ws.locator(`.cm-node:not([data-cluster-id="${cid}"])`).first().click();
  await ws.locator('.cm-detail').waitFor({ state: 'visible' });
  await firstChip.click();
  assert.equal(await firstChip.getAttribute('aria-pressed'), 'true');
  assert.ok(
    !(await ws.locator('.cm-detail').isVisible()) &&
      (await ws.locator(`.cm-halo[data-cluster-id="${cid}"].is-active:not(.is-dimmed)`).count()) ===
        1 &&
      (await ws.locator(`.cm-node[data-cluster-id="${cid}"].is-dimmed`).count()) === 0 &&
      (await ws.locator('.cm-node.is-dimmed').count()) >= 1 &&
      (await ws.locator('.cm-row:not([hidden])').count()) < 8
  );
  await ws.locator('.cm-cluster-chip[data-cluster-id="all"]').click();
  assert.equal(await ws.locator('.cm-row:not([hidden])').count(), 8);
  await ws.locator('.cm-zoom-btn[data-zoom-act="in"]').click();
  assert.ok(Number(await ws.locator('.cm-svg').getAttribute('data-zoom')) > 1.1);
  await ws.locator('.cm-zoom-btn[data-zoom-act="fit"]').click();
  assert.equal(await ws.locator('.cm-svg').getAttribute('data-zoom'), '1.00');
  await ws.locator('.cm-graph-bar').getByRole('button', { name: 'Timeline', exact: true }).click();
  assert.equal(await ws.locator('.cm-cluster-bar').isVisible(), false);
  assert.equal(await ws.locator('.cm-halo').count(), 0);
  await ws.locator('.cm-graph-bar').getByRole('button', { name: 'Network', exact: true }).click();
  await ws.locator('.cm-seed-change').click();
  await ws.locator('.cm-seed-picker').waitFor({ state: 'visible' });
  assert.match(await ws.locator('.cm-seed-picker .pp-count').innerText(), /3 papers/);
  await ws.locator('.cm-seed-search').fill('Adaptive');
  assert.match(await ws.locator('.cm-seed-picker .pp-count').innerText(), /1 of 3/);
  await ws.locator(`.cm-seed-opt[data-doc-id="${localDocId}"]`).click();
  await ws.locator('.cm-node[data-node-id="W9"]').waitFor({ state: 'visible' });
  assert.ok(resolveDocIds.includes(localDocId));
}

async function verifyDeepSearchArxivFormatAndLibraryUrl(
  page: Page,
  ws: Locator,
  saveCalls: Record<string, unknown>[],
  webOpenCalls: Record<string, unknown>[]
): Promise<void> {
  await ws.locator('.rw-nav-btn[data-view="deep-search"]').click();
  await ws.locator('.ds-query-input').fill('KV paging');
  await ws.locator('.ds-skip-btn').click();
  await ws.locator('.ds-card').first().waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.ds-degraded').count(), 0);
  await ws.locator('.ds-degraded-info').click();
  await ws.locator('.ds-degraded-pop').waitFor({ state: 'visible' });
  assert.match(await ws.locator('.ds-degraded-text').innerText(), /429/);
  await ws.locator('.ds-degraded-settings').click();
  await page.locator('#settings-panel-academic').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#settingsArxivFormat').inputValue(), 'html');
  await page.locator('#settingsArxivFormat').selectOption('pdf');
  await page.locator('#dialog button[type="submit"]').click();
  await page.locator('#dialog').waitFor({ state: 'hidden' });

  const nonArxivCard = ws.locator('.ds-card[data-paper-id="W2"]');
  const arxivCard = ws.locator('.ds-card[data-paper-id="W4"]');
  assert.equal(await ws.locator('.ds-save-abs, .ds-save-pdf').count(), 0);
  assert.equal(await nonArxivCard.locator('.arxiv-fmt-seg').count(), 0);
  assert.equal(await arxivCard.locator('.arxiv-fmt-seg').count(), 1);
  assert.equal(
    await arxivCard.locator('.arxiv-fmt-btn[data-format="html"]').getAttribute('aria-pressed'),
    'true'
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(60);
  const mobFmtBox = await arxivCard.locator('.arxiv-fmt-btn[data-format="pdf"]').boundingBox();
  assert.ok(
    mobFmtBox && mobFmtBox.width >= 43.5 && mobFmtBox.height >= 43.5,
    JSON.stringify(mobFmtBox)
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await arxivCard.locator('.arxiv-fmt-btn[data-format="pdf"]').click();
  assert.equal(
    await arxivCard.locator('.arxiv-fmt-btn[data-format="pdf"]').getAttribute('aria-pressed'),
    'true'
  );
  await arxivCard.locator('.ds-import-btn').click();
  await arxivCard.locator('.ds-open-btn').waitFor({ state: 'visible' });
  assert.equal(saveCalls.at(-1)?.mode, 'auto');
  assert.equal(saveCalls.at(-1)?.arxivFormat, 'pdf');

  await nonArxivCard.locator('.ds-import-btn').click();
  await nonArxivCard.locator('.ds-attach-btn').waitFor({ state: 'visible' });
  assert.match(await page.locator('#toast').innerText(), /No public full text found/);

  await page.locator('.rw-collapse-btn').click();
  await page.reload();
  await page.locator('.pdf-sheet').first().waitFor({ state: 'visible' });
  await page.locator('#library').click();
  await page.locator('#dialog').waitFor({ state: 'visible' });
  await page.locator('.reader-library button[aria-controls="library-url-form"]').click();
  await page.locator('#library-url').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.library-arxiv-fmt').isVisible(), false);
  await page.locator('#library-url').fill('2606.06523v3');
  await page.locator('.library-arxiv-fmt').waitFor({ state: 'visible' });
  assert.equal(
    await page
      .locator('.library-arxiv-fmt .arxiv-fmt-btn[data-format="pdf"]')
      .getAttribute('aria-pressed'),
    'true'
  );
  await page.locator('#library-url').fill('https://arxiv.org/html/2606.06523v3');
  assert.equal(
    await page
      .locator('.library-arxiv-fmt .arxiv-fmt-btn[data-format="html"]')
      .getAttribute('aria-pressed'),
    'true'
  );
  await page.locator('#library-url-form button[type="submit"]').click();
  await page.locator('#dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(webOpenCalls.at(-1), {
    url: 'https://arxiv.org/html/2606.06523v3',
    arxivFormat: 'html'
  });
}

test('citations paper picker, stale summary, citation map clusters, deep search arXiv format, and library URL', async ({
  browser,
  dshHost: host
}) => {
  const { ctx, page, assertClean } = await openResearchDesk(browser, host, 'cit-crossview');
  try {
    const yr = new Date().getFullYear();
    const [localDocId] = await seedAbstractPapers(ctx.request, host.origin, [
      adaptiveBlockSeed(yr),
      {
        title: 'Disaggregated Prefix Paging',
        authors: 'Sam Patel',
        year: String(yr - 1),
        doi: '10.1000/disagg-prefix',
        abstract: 'Prefix-aware remote KV pools.'
      }
    ]);
    let summaryStale = false;
    const resolveDocIds: string[] = [];
    const saveCalls: Record<string, unknown>[] = [];
    const webOpenCalls: Record<string, unknown>[] = [];
    await setupCrossviewRoutes(page, localDocId, yr, {
      getSummaryStale: () => summaryStale,
      resolveDocIds,
      saveCalls,
      webOpenCalls
    });
    if (!(await page.locator('#rail').isVisible())) {
      await page.locator('#mobileRail').click();
    }
    await page.locator('#refsTab').click();
    const ws = await openWorkspaceView(page, 'citations');
    await verifyPaperPickerAndStaleSummary(page, ws, localDocId, () => {
      summaryStale = true;
    });
    await verifyCitationMapClustersAndSeedPicker(page, ws, localDocId, resolveDocIds);
    await verifyDeepSearchArxivFormatAndLibraryUrl(page, ws, saveCalls, webOpenCalls);
    await ctx.request.post(host.origin + '/api/paper-reader/action', {
      data: { op: 'settings.save', payload: { arxivFormat: 'html' } }
    });
    await page.unroute('**/api/paper-reader/action');
    assertClean();
  } finally {
    await ctx.close();
  }
});
