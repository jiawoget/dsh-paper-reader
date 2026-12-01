import assert from 'node:assert/strict';
import type { Locator, Page } from '@playwright/test';
import { test } from './fixtures.js';
import { assertMobilePanelTargets } from './helpers/dom-probes.js';
import { openResearchDesk } from './helpers/reader.js';
import { buildGraphFixtures, mkPaper } from './helpers/research-fixtures.js';
import { fulfillJson, interceptSavePaperAsAbstract, routeRpc } from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

async function verifyGraphInteractionAndImport(page: Page, ws: Locator): Promise<void> {
  if (!(await page.locator('#rail').isVisible())) {
    await page.locator('#mobileRail').click();
  }
  await page.locator('#refsTab').click();
  await page.locator('.ref-graph-actions button[data-graph-dir="earlier"]').click();
  await ws.waitFor({ state: 'visible' });
  assert.equal(await ws.getAttribute('data-rail-collapsed'), 'true');
  await ws.locator('.cm-node[data-node-id="W2"]').waitFor({ state: 'visible' });
  assert.equal(
    await ws.locator('.cm-node[data-node-id="W1"]').getAttribute('data-kind'),
    'library'
  );
  assert.equal(
    await ws.locator('.cm-node[data-node-id="W2"]').getAttribute('data-kind'),
    'discovery'
  );
  assert.ok(
    (await ws.locator('.cm-row[data-node-id="W2"] .cm-row-title').boundingBox())!.height >= 24
  );

  const baseW2Fill = await ws
    .locator('.cm-node[data-node-id="W2"] .cm-node-circle')
    .evaluate(el => getComputedStyle(el).fill);
  await ws.locator('.cm-row[data-node-id="W2"]').hover();
  await page.waitForFunction(
    (prev: string) =>
      Boolean(
        document.querySelector('.cm-node[data-node-id="W2"].is-highlighted .cm-node-circle') &&
        getComputedStyle(document.querySelector('.cm-node[data-node-id="W2"] .cm-node-circle')!)
          .fill !== prev
      ),
    baseW2Fill
  );
  assert.ok(
    await ws.evaluate(() =>
      Boolean(
        document.querySelector('.cm-node[data-node-id="W1"].is-neighbor') &&
        document.querySelector('.cm-node[data-node-id="WX0"].is-dimmed')
      )
    )
  );
  await ws.locator('.cm-graph-bar').getByRole('button', { name: 'Timeline', exact: true }).click();
  assert.ok(
    (await ws.locator('.cm-axis-label').count()) >= 2 &&
      (await ws.locator('.cm-axis-y-label').count()) >= 2
  );
  await ws
    .locator('.cm-graph-bar')
    .getByRole('button', { name: 'Last Author', exact: true })
    .click();
  assert.equal(
    (await ws.locator('.cm-node[data-node-id="W2"] .cm-node-label').textContent())?.trim(),
    'Re 2022'
  );
  await ws.locator('.cm-list').evaluate(el => {
    el.scrollTop = 48;
  });
  await ws.locator('.cm-row[data-node-id="W2"] .cm-import-btn').click();
  await ws.locator('.cm-row[data-node-id="W2"] .cm-open-btn').waitFor({ state: 'visible' });
  assert.equal(
    await ws.locator('.cm-node[data-node-id="W2"]').getAttribute('data-kind'),
    'library'
  );
  assert.ok((await ws.locator('.cm-list').evaluate(el => el.scrollTop)) >= 40);
}

async function verifyCrumbsAndResponsiveLayout(page: Page, ws: Locator): Promise<void> {
  await ws.locator('.cm-row[data-node-id="W2"] .cm-row-title').click();
  await ws.locator('.cm-detail').waitFor({ state: 'visible' });
  const widths = await ws.evaluate(() => ({
    total: document.querySelector('.cm-split')!.getBoundingClientRect().width,
    graph: document.querySelector('.cm-graph-pane')!.getBoundingClientRect().width
  }));
  assert.ok(widths.graph / widths.total >= 0.55, JSON.stringify(widths));
  for (const [idx, dir] of (['later', 'earlier', 'later'] as const).entries()) {
    if (!(await ws.locator('.cm-detail').isVisible())) {
      await ws.locator('.cm-row-title').first().click();
    }
    await ws.locator(`.cm-detail-dirs button[data-dir="${dir}"]`).click();
    await ws.locator(`.cm-crumb[data-step="${idx + 1}"]`).waitFor({ state: 'visible' });
  }
  await ws.locator('.cm-degraded').waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.cm-crumb').count(), 4);

  await page.setViewportSize({ width: 1024, height: 768 });
  const d1024 = await ws.evaluate(() => ({
    ov: document.documentElement.scrollWidth - innerWidth,
    mOv:
      document.querySelector('.rw-main')!.scrollWidth -
      document.querySelector('.rw-main')!.clientWidth,
    sw: document.querySelector('.cm-split')!.getBoundingClientRect().width,
    mw: document.querySelector('.rw-main')!.clientWidth
  }));
  assert.ok(d1024.ov <= 1 && d1024.mOv <= 1 && d1024.sw <= d1024.mw + 1, JSON.stringify(d1024));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  const m4 = await ws.evaluate(() => ({
    ov: document.documentElement.scrollWidth - innerWidth,
    mOv:
      document.querySelector('.rw-main')!.scrollWidth -
      document.querySelector('.rw-main')!.clientWidth,
    sw: document.querySelector('.cm-split')!.getBoundingClientRect().width
  }));
  assert.ok(m4.ov <= 1 && m4.mOv <= 1 && m4.sw <= 391, JSON.stringify(m4));
  const mCrumbs = await ws
    .locator('.cm-crumb')
    .evaluateAll(els => els.map(el => ({ sw: el.scrollWidth, cw: el.clientWidth })));
  assert.ok(mCrumbs.length === 4 && mCrumbs.every(c => c.sw <= c.cw + 1), JSON.stringify(mCrumbs));

  await page.setViewportSize({ width: 1440, height: 900 });
  await ws.locator('.cm-crumb[data-step="0"]').click();
  assert.equal(await ws.locator('.cm-crumb').count(), 1);
  await ws.locator('.cm-detail .cm-open-btn').click();
  await page.locator('.topbar #returnWorkspace').waitFor({ state: 'visible' });
  assert.match(await page.locator('.return-workspace-go').innerText(), /Citation Map/);
  await page.locator('.return-workspace-go').click();
  await ws.waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.cm-crumb').count(), 1);
  assert.equal(
    await ws
      .locator('.cm-graph-bar')
      .getByRole('button', { name: 'Timeline', exact: true })
      .getAttribute('aria-pressed'),
    'true'
  );
  await ws.locator('.cm-back-btn').click();
  await ws.locator('.cm-detail').waitFor({ state: 'hidden' });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(100);
  const listTop = await ws.locator('.cm-list').evaluate(el => el.getBoundingClientRect().top);
  assert.ok(listTop <= 152, `Mobile top chrome above .cm-list ${listTop}px > 152px`);
  await ws.locator('.cm-mobile-tabs').getByRole('button', { name: 'Graph', exact: true }).click();
  assert.equal(await ws.locator('.cm-split').getAttribute('data-mobile-pane'), 'graph');
  const svgTop = await ws.locator('.cm-svg').evaluate(el => el.getBoundingClientRect().top);
  assert.ok(svgTop <= 152, `Mobile top chrome above .cm-svg ${svgTop}px > 152px`);
  await ws.locator('.cm-mobile-tabs').getByRole('button', { name: 'List', exact: true }).click();
  await assertMobilePanelTargets(page, '#researchWorkspace');
}

test('citation map resolve, explore, savePaper, inspector, crumbs, and mobile viewports', async ({
  browser,
  dshHost: host
}) => {
  const { ctx, page, assertClean } = await openResearchDesk(browser, host, 'rw-citation-map');
  try {
    const { seedP } = buildGraphFixtures();
    const discP = mkPaper(
      'W2',
      'FlashAttention: Fast and Memory-Efficient Attention',
      ['Tri Dao', 'Christopher Re'],
      2022,
      {
        venue: 'NeurIPS',
        doi: '10.48550/arXiv.2205.14135',
        citationCount: 2400,
        oaPdfUrl: 'https://arxiv.org/pdf/2205.14135.pdf',
        abstract: 'IO-aware exact attention.'
      }
    );
    const laterP = mkPaper(
      'W3',
      'vLLM-Next: Disaggregated Serving',
      ['Alice Chen', 'Bob Zhang'],
      2025,
      {
        venue: 'OSDI',
        citationCount: 120,
        abstract: 'Follow-up serving engine.'
      }
    );
    const extraRows = Array.from({ length: 8 }, (_, i) =>
      mkPaper(
        `WX${i}`,
        `Related Systems Paper ${i + 1}`,
        [`Author${i} One`, `Senior${i} Last`],
        2019 + (i % 5),
        { venue: 'SysML', citationCount: 50 + i }
      )
    );
    await routeRpc(page, {
      'graph.resolve': async (_payload, route) => {
        await fulfillJson(route, { paper: seedP, degraded: [], fromCache: false });
      },
      'graph.savePaper': interceptSavePaperAsAbstract(),
      'graph.explore': async (payload, route) => {
        const isLater = payload.direction === 'later';
        const nodes = isLater
          ? [{ ...discP, isSeed: true }, laterP]
          : [{ ...seedP, isSeed: true }, discP, ...extraRows];
        const edges = isLater
          ? [{ source: 'W3', target: 'W2', kind: 'cites' }]
          : [{ source: 'W1', target: 'W2', kind: 'cites' }];
        await fulfillJson(route, {
          seeds: [isLater ? discP : seedP],
          nodes,
          edges,
          degraded: isLater ? ['s2'] : [],
          fromCache: false
        });
      }
    });
    const ws = page.locator('#researchWorkspace');
    await verifyGraphInteractionAndImport(page, ws);
    await verifyCrumbsAndResponsiveLayout(page, ws);
    await page.unroute('**/api/paper-reader/action');
    assertClean();
  } finally {
    await ctx.close();
  }
});
