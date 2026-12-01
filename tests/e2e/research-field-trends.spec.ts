import assert from 'node:assert/strict';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { test } from './fixtures.js';
import { assertMobilePanelTargets } from './helpers/dom-probes.js';
import { openResearchDesk } from './helpers/reader.js';
import { buildGraphFixtures, mkPaper, mkTrendsCells } from './helpers/research-fixtures.js';
import {
  fulfillJson,
  interceptSavePaperAsAbstract,
  openWorkspaceView,
  routeRpc
} from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

const FT_PAPER = mkPaper(
  'FT1',
  'Draft-Verify Decoding for Fast LLMs',
  ['Jane Doe', 'John Roe'],
  2025,
  {
    openAlexId: 'W901',
    venue: 'ICML',
    citationCount: 185,
    oaPdfUrl: 'https://arxiv.org/pdf/2501.00001.pdf',
    abstract: 'Speculative decoding accelerates generation.'
  }
);

function buildTrendsTopics(missing23: boolean) {
  return [
    {
      topicId: 'T1',
      topicName: 'KV Cache Compression',
      totalVolume: 480,
      recent2yr: 300,
      prior2yr: 120,
      growth: 1.5,
      lowBase: false,
      citationHeat: 64.2,
      localCount: 1,
      localDocIds: ['pagedattention'],
      cells: mkTrendsCells([
        [2022, 40, 0.25, false, 45],
        [2023, 80, 1, false, 70],
        [2024, 130, 0.625, false, 90],
        [2025, 170, 0.308, false, 60],
        [2026, 60, null, false, 15]
      ])
    },
    {
      topicId: 'T2',
      topicName: 'Speculative Decoding',
      totalVolume: missing23 ? 91 : 95,
      recent2yr: 60,
      prior2yr: missing23 ? 2 : 6,
      growth: missing23 ? null : 9,
      lowBase: !missing23,
      citationHeat: 42.5,
      localCount: 0,
      localDocIds: [],
      cells: mkTrendsCells([
        [2022, 0, null, true, 0],
        missing23 ? [2023, null, null, false, 0, 'missing'] : [2023, 4, 4, true, 20],
        [2024, 24, missing23 ? null : 5, true, 40],
        [2025, 48, 1, false, 55],
        [2026, 17, null, false, 12]
      ])
    }
  ];
}

async function verifyTrendsChartAndDrilldown(
  ctx: BrowserContext,
  origin: string,
  page: Page,
  ws: Locator,
  isRetrySeen: () => boolean
): Promise<void> {
  assert.equal(await ws.getAttribute('data-rail-collapsed'), 'true');
  await ws.locator('.ft-starter-chip', { hasText: 'LLM inference' }).click();
  await ws.locator('.ft-chart-svg').waitFor({ state: 'visible' });
  assert.ok(
    (await ws.locator('.ft-table').count()) === 0 &&
      (await ws.locator('.ft-axis-x.is-ytd').textContent()) === '2026* YTD' &&
      (await ws.locator('.ft-series-ytd[stroke-dasharray="4 4"]').count()) >= 1 &&
      (await ws.locator('.ft-pill.is-cache').count()) === 1 &&
      (await ws.locator('.ft-point.is-missing[data-topic-id="T2"][data-year="2023"]').count()) ===
        1 &&
      !(await ws.locator('.ft-drill').isVisible())
  );
  await ws.locator('.ft-retry-missing-btn').click();
  await ws.locator('.ft-missing-pill').waitFor({ state: 'hidden' });
  assert.ok(isRetrySeen() && (await ws.locator('.ft-point.is-missing').count()) === 0);

  await ws.locator('.ft-legend-item[data-topic-id="T2"]').click();
  assert.ok(
    (await ws.locator('.ft-legend-item[data-topic-id="T2"]').getAttribute('aria-pressed')) ===
      'true' &&
      (await ws.locator('.ft-rank-row[data-topic-id="T2"].is-focused').count()) === 1 &&
      /My Library ★1/.test(
        await ws.locator('.ft-rank-row[data-topic-id="T1"] .ft-lib-btn').innerText()
      )
  );
  await ws.locator('.ft-rank-row[data-topic-id="T2"] .ft-blind-tag').click();
  await ws.locator('.ft-drill').waitFor({ state: 'visible' });
  assert.match(await ws.locator('.ft-drill-ctx').innerText(), /Local match: tags, title, abstract/);
  await ws.locator('.ft-link-local-btn').click();
  await ws.locator('.ft-link-opt[data-doc-id="pagedattention"]').click();
  assert.match(
    await ws.locator('.ft-rank-row[data-topic-id="T2"] .ft-lib-btn').innerText(),
    /My Library ★1/
  );
  await ctx.request.post(origin + '/api/paper-reader/action', {
    data: {
      op: 'library.triage',
      payload: { docId: 'pagedattention', removeTags: ['Speculative Decoding'] }
    }
  });
  await page.keyboard.press('Escape');
  await ws.locator('.ft-drill').waitFor({ state: 'hidden' });

  const svgBox = (await ws.locator('.ft-chart-svg').boundingBox())!;
  await page.mouse.move(svgBox.x + svgBox.width * 0.5, svgBox.y + svgBox.height * 0.5);
  await ws.locator('.ft-tooltip').waitFor({ state: 'visible' });
  await ws.locator('.ft-point[data-topic-id="T2"][data-year="2025"]').click();
  await ws.locator('.ft-drill').waitFor({ state: 'visible' });
  await ws.locator('.ft-paper-card[data-paper-id="FT1"] .ft-import-btn').click();
  await ws
    .locator('.ft-paper-card[data-paper-id="FT1"] .ft-open-btn')
    .waitFor({ state: 'visible' });
  assert.match(
    await ws.locator('.ft-rank-row[data-topic-id="T2"] .ft-lib-btn').innerText(),
    /My Library ★2/
  );
  await ws.locator('.ft-paper-card[data-paper-id="FT1"] .ft-open-btn').click();
  await page.locator('.topbar #returnWorkspace').waitFor({ state: 'visible' });
  assert.match(await page.locator('.return-workspace-go').innerText(), /Field Trends/);
  await page.locator('.return-workspace-go').click();
  await ws.locator('.ft-drill').waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await ws.locator('.ft-drill').waitFor({ state: 'hidden' });
  assert.equal(await ws.isVisible(), true);
  await ws.locator('.ft-rank-row[data-topic-id="T1"] .ft-lib-btn').click();
  await ws
    .locator('.ft-drill-tab[data-sort="library"][aria-pressed="true"]')
    .waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await ws.locator('.ft-drill').waitFor({ state: 'hidden' });
}

async function verifyMatrixResponsiveAndHandoff(
  page: Page,
  ws: Locator,
  getQueryCount: () => number
): Promise<void> {
  await ws.locator('.ft-seg-btn[data-view-mode="matrix"]').click();
  await ws.locator('.ft-table').waitFor({ state: 'visible' });
  await ws.locator('.ft-seg-btn[data-metric="growth"]').click();
  assert.ok(
    (await ws
      .locator('.ft-cell[data-topic-id="T2"][data-year="2024"]')
      .getAttribute('data-low-base')) === 'true' &&
      (await ws.locator('.ft-cell[data-topic-id="T1"][data-year="2026"]').innerText()).trim() ===
        'YTD*'
  );
  await ws.locator('.ft-seg-btn[data-metric="citations"]').click();
  assert.equal(
    (await ws.locator('.ft-cell[data-topic-id="T1"][data-year="2024"]').innerText()).trim(),
    '90'
  );
  await ws.locator('.ft-sort').selectOption('blind_spots_first');
  await ws.locator('.ft-blind-btn').click();
  assert.equal(await ws.locator('.ft-topic-name').count(), 0);
  await ws.locator('.ft-blind-btn').click();
  assert.ok((await ws.locator('.ft-topic-name').count()) === 2 && getQueryCount() === 2);
  await ws.locator('.ft-cell[data-topic-id="T2"][data-year="2024"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.year),
    '2025'
  );
  await page.setViewportSize({ width: 1024, height: 768 });
  assert.ok(
    await ws.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth + 1 &&
        document.querySelector('.ft-col-topic')!.getBoundingClientRect().width /
          document.querySelector('.ft-matrix-pane')!.getBoundingClientRect().width <=
          0.31
    )
  );
  await ws.locator('.ft-seg-btn[data-view-mode="chart"]').click();
  await ws.locator('.ft-seg-btn[data-metric="volume"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  const ftMob = await ws.evaluate(() => ({
    top: document.querySelector('.ft-matrix-scroll')!.getBoundingClientRect().top,
    ov: document.documentElement.scrollWidth - innerWidth
  }));
  assert.ok(ftMob.top <= 150 && ftMob.ov <= 1, JSON.stringify(ftMob));
  await assertMobilePanelTargets(page, '#researchWorkspace');
  await ws.locator('.ft-rank-row[data-topic-id="T1"] .ft-lib-btn').click();
  await ws.locator('.ft-deep-btn').click();
  assert.ok(
    (await ws.locator('.rw-nav-btn[aria-current="page"]').getAttribute('data-view')) ===
      'deep-search' && /KV Cache Compression/.test(await ws.locator('.ds-query-input').inputValue())
  );
}

test('field trends missing-cell retry, local link, drilldown import, matrix, and Deep Search handoff', async ({
  browser,
  dshHost: host
}) => {
  const { ctx, page, assertClean } = await openResearchDesk(browser, host, 'rw-field-trends');
  try {
    const { seedP } = buildGraphFixtures();
    let trendsQueryCount = 0;
    let trendsRetrySeen = false;
    await routeRpc(page, {
      'graph.savePaper': interceptSavePaperAsAbstract(),
      'trends.query': async (payload, route) => {
        trendsQueryCount++;
        const isRetry = Boolean(payload.retryMissing);
        if (isRetry) {
          trendsRetrySeen = true;
        }
        await fulfillJson(route, {
          query: payload.query ?? 'LLM inference',
          source: 'openalex',
          windowYears: 5,
          years: [2022, 2023, 2024, 2025, 2026],
          ytdYear: 2026,
          requestedWindow: { startYear: 2022, endYear: 2026 },
          actualWindow: { startYear: 2022, endYear: 2026 },
          missingRequestedYears: isRetry ? [] : [2023],
          metric: 'volume',
          sort: 'fastest_growing',
          blindSpotsOnly: false,
          topics: buildTrendsTopics(!isRetry),
          degraded: [],
          fromCache: !isRetry,
          cachedAt: Date.now()
        });
      },
      'trends.papers': async (payload, route) => {
        const isLib = payload.sort === 'library';
        const papers = isLib
          ? [
              {
                ...seedP,
                localDocId: 'pagedattention',
                primaryTopicId: 'T1',
                primaryTopicName: 'KV Cache Compression'
              }
            ]
          : [
              {
                ...FT_PAPER,
                primaryTopicId: payload.topicId ?? 'T2',
                primaryTopicName: 'Speculative Decoding'
              }
            ];
        await fulfillJson(route, {
          query: 'LLM inference',
          topicId: payload.topicId ?? 'T2',
          topicName: isLib ? 'KV Cache Compression' : 'Speculative Decoding',
          year: payload.year ?? 2025,
          source: 'openalex',
          sort: payload.sort ?? 'representative',
          papers,
          degraded: [],
          fromCache: false
        });
      }
    });
    const ws = await openWorkspaceView(page, 'field-trends');
    await verifyTrendsChartAndDrilldown(ctx, host.origin, page, ws, () => trendsRetrySeen);
    await verifyMatrixResponsiveAndHandoff(page, ws, () => trendsQueryCount);
    await page.unroute('**/api/paper-reader/action');
    assertClean();
  } finally {
    await ctx.close();
  }
});
