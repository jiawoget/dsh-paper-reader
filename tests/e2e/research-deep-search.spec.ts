import assert from 'node:assert/strict';
import type { Locator, Page } from '@playwright/test';
import { test } from './fixtures.js';
import { assertMobilePanelTargets } from './helpers/dom-probes.js';
import { openResearchDesk } from './helpers/reader.js';
import { mkPaper } from './helpers/research-fixtures.js';
import {
  fulfillJson,
  interceptSavePaperAsAbstract,
  openWorkspaceView,
  routeRpc,
  startDeepSearchStreamServer
} from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

const DS_C1 = mkPaper(
  'DS1',
  'Virtual Block Table Paging for Tensor Heaps',
  ['Lin Wu', 'Mei Zhou'],
  2024,
  {
    openAlexId: 'W801',
    venue: 'OSDI',
    doi: '10.1000/ds1',
    citationCount: 210,
    abstract: 'Eliminates KV fragmentation with non-contiguous slabs.',
    matchScore: 94,
    rationale: 'Directly removes memory waste via block tables.',
    category: 'Block Paging',
    foundRound: 1
  }
);

const DS_C2 = mkPaper('DS2', 'Prefix-Aware KV Eviction Engine', ['Sam Patel'], 2025, {
  openAlexId: 'W802',
  venue: 'MLSys',
  doi: '10.1000/ds2',
  citationCount: 88,
  abstract: 'Retains shared prompt prefixes under pressure.',
  matchScore: 82,
  rationale: 'Targets prefix reuse in autoregressive serving.',
  category: 'Prefix Sharing',
  foundRound: 2,
  constraintStatus: 'needs_check' as const,
  matchEvidence: ['Needs check: venue metadata missing']
});

async function setupDeepSearchRoutes(page: Page, streamUrl: string): Promise<void> {
  const wlEntries: Record<string, unknown>[] = [];
  await routeRpc(page, {
    'deepSearch.clarify': async (payload, route) => {
      await fulfillJson(route, {
        query: payload.query ?? '',
        questions: [
          { id: 'q1', question: 'Target hardware?', options: ['Single GPU', 'Multi-node'] },
          { id: 'q2', question: 'Time window?', options: ['Last 3 years', 'All years'] }
        ]
      });
    },
    'deepSearch.run': async (_payload, route) => {
      await route.continue({ url: streamUrl });
    },
    'watchlist.list': async (_payload, route) => {
      await fulfillJson(route, { entries: wlEntries });
    },
    'watchlist.save': async (payload, route) => {
      const entry = {
        id: 'wl1',
        kind: 'topic',
        label: String(payload.label ?? 'KV Watch'),
        query: String(payload.query ?? ''),
        sources: ['openalex'],
        cursorDate: '2025-01-01',
        seenKeys: [],
        unread: [],
        createdAt: '2025-01-01T00:00:00Z',
        updatedAt: '2025-01-01T00:00:00Z'
      };
      wlEntries.splice(0, wlEntries.length, entry);
      await fulfillJson(route, { entry });
    },
    'watchlist.check': async (_payload, route) => {
      if (wlEntries[0]) {
        (wlEntries[0] as { unread: unknown[] }).unread = [
          { key: 'ds2', paper: DS_C2, foundAt: '2025-02-01T00:00:00Z' }
        ];
      }
      await fulfillJson(route, {
        entries: wlEntries,
        checkedCount: 1,
        newItemsCount: 1,
        degraded: []
      });
    },
    'watchlist.markRead': async (_payload, route) => {
      if (wlEntries[0]) {
        (wlEntries[0] as { unread: unknown[] }).unread = [];
      }
      await fulfillJson(route, { entry: wlEntries[0] });
    },
    'graph.savePaper': interceptSavePaperAsAbstract(),
    'graph.resolve': async (_payload, route) => {
      await fulfillJson(route, { paper: DS_C1, degraded: [], fromCache: false });
    },
    'graph.explore': async (_payload, route) => {
      await fulfillJson(route, {
        seeds: [DS_C1],
        nodes: [{ ...DS_C1, isSeed: true }],
        edges: [],
        degraded: [],
        fromCache: false
      });
    }
  });
}

async function verifyClarifyStopAndFullResult(page: Page, ws: Locator): Promise<void> {
  await ws.locator('.ds-query-input').fill('Eliminate KV fragmentation');
  await ws.locator('.ds-clarify-btn').click();
  await ws.locator('.ds-q-card').first().waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.ds-q-card').count(), 2);
  await ws.locator('.ds-opt-chip', { hasText: 'Single GPU' }).focus();
  await page.keyboard.press('Enter');
  assert.ok(
    await ws.evaluate(
      () =>
        document.activeElement?.classList.contains('ds-opt-chip') &&
        document.activeElement.getAttribute('aria-pressed') === 'true'
    )
  );
  await ws.locator('.ds-start-btn').click();
  await ws.locator('.ds-curve-svg').waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.ds-scoping').count(), 0);
  await page.waitForFunction(
    () => document.querySelector('.ds-kpi[data-kpi="evaluated"] .ds-kpi-val')?.textContent === '12'
  );
  await ws.locator('.ds-stop-btn').click();
  await ws.locator('.ds-partial-banner').waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.ds-card').count(), 1);

  await ws.locator('.ds-edit-scope-btn').click();
  await ws.locator('.ds-skip-btn').click();
  await page.waitForFunction(
    () => document.querySelector('.ds-kpi[data-kpi="evaluated"] .ds-kpi-val')?.textContent === '12'
  );
  await ws.locator('.rw-nav-btn[data-view="citation-map"]').click();
  await ws.locator('.rw-nav-btn[data-view="deep-search"]').click();
  await ws.locator('.ds-partial-banner').waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.ds-telemetry').count(), 0);

  await ws.locator('.ds-edit-scope-btn').click();
  await ws.locator('.ds-skip-btn').click();
  await ws.locator('.ds-cite-ref[data-rank="1"]').waitFor({ state: 'visible' });
  assert.ok(
    await ws.evaluate(() =>
      [...document.querySelectorAll('.ds-sel-wrap, a.ds-title-link')].every(e => {
        const r = e.getBoundingClientRect();
        return r.width >= 24 && r.height >= 24;
      })
    )
  );
  await ws.locator('.ds-cat-chip[data-cat="Prefix Sharing"]').focus();
  await page.keyboard.press('Enter');
  assert.equal(await ws.locator('.ds-card').count(), 1);
  assert.equal(
    await ws.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.cat),
    'Prefix Sharing'
  );
  await ws.locator('.ds-cite-ref[data-rank="1"]').click();
  assert.equal(await ws.locator('.ds-card').count(), 2);
  assert.ok(
    (await ws.locator('.ds-card[data-rank="1"] .ds-match-pill').innerText()) === '★ 94%' &&
      (await ws.locator('.ds-card[data-rank="2"] .ds-check-pill').isVisible()) &&
      (await ws.locator('.ds-to-review-btn').isDisabled())
  );
  await ws.locator('.ds-select-top-btn').click();
  assert.equal(await ws.locator('.ds-to-review-btn').isDisabled(), false);
  await ws.locator('.ds-batch-bar .ds-sel-check').click();
  await ws.locator('.ds-card[data-rank="1"] .ds-abs-toggle').focus();
  await page.keyboard.press('Enter');
  await ws.locator('.ds-card[data-rank="1"] .ds-abs-text').waitFor({ state: 'visible' });
  assert.ok(
    await ws.evaluate(() =>
      document.activeElement?.matches('.ds-card[data-rank="1"] .ds-abs-toggle')
    )
  );
  await ws.locator('.ds-card[data-rank="1"] .ds-sel-check').focus();
  await page.keyboard.press('Space');
  assert.ok(
    await ws.evaluate(
      () =>
        document.activeElement?.matches('.ds-card[data-rank="1"] .ds-sel-check') &&
        !(document.querySelector('.ds-batch-save-btn') as HTMLButtonElement).disabled
    )
  );
  await ws.locator('.ds-card[data-rank="1"] .ds-import-btn').click();
  await ws.locator('.ds-card[data-rank="1"] .ds-open-btn').waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.ds-batch-save-btn').isDisabled(), true);
}

async function verifyWatchlistHandoffsAndMobile(page: Page, ws: Locator): Promise<void> {
  await ws.locator('.ds-wl-btn').click();
  await ws.locator('.wl-drawer').waitFor({ state: 'visible' });
  await ws.locator('.wl-add-input').fill('KV Paging Watch');
  await ws.locator('.wl-add-btn').click();
  await ws.locator('.wl-check-one').click();
  await ws.locator('.wl-unread-badge').waitFor({ state: 'visible' });
  await ws.locator('.wl-mark-read').click();
  await ws.locator('.wl-unread-badge').waitFor({ state: 'hidden' });
  await ws.locator('.wl-add-input').focus();
  await page.keyboard.press('Escape');
  await ws.locator('.wl-drawer').waitFor({ state: 'hidden' });

  await ws.locator('.ds-to-review-btn').click();
  await ws
    .locator('.rw-nav-btn[data-view="review-table"][aria-current="page"]')
    .waitFor({ state: 'visible' });
  await ws.locator('.rt-batch-pill').waitFor({ state: 'visible' });
  assert.equal(
    await ws.locator('.rt-step-btn[data-step="screening"]').getAttribute('aria-pressed'),
    'true'
  );
  await ws.locator('.rw-nav-btn[data-view="deep-search"]').click();
  await ws.locator('.ds-to-map-btn').click();
  assert.equal(
    await ws.locator('.rw-nav-btn[aria-current="page"]').getAttribute('data-view'),
    'citation-map'
  );
  await ws.locator('.rw-nav-btn[data-view="deep-search"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  assert.ok(
    await ws.evaluate(
      () =>
        document.querySelector('.ds-body')!.getBoundingClientRect().top <= 150 &&
        document.documentElement.scrollWidth <= innerWidth + 1
    )
  );
  await assertMobilePanelTargets(page, '#researchWorkspace');
}

test('deep search clarify, NDJSON stream abort/resume, watchlist, handoffs, and mobile layout', async ({
  browser,
  dshHost: host
}) => {
  const { ctx, page, assertClean } = await openResearchDesk(browser, host, 'rw-deep-search');
  const streamSrv = await startDeepSearchStreamServer(DS_C1, DS_C2);
  try {
    await setupDeepSearchRoutes(page, streamSrv.url);
    const ws = await openWorkspaceView(page, 'deep-search');
    await verifyClarifyStopAndFullResult(page, ws);
    await verifyWatchlistHandoffsAndMobile(page, ws);
    await page.unroute('**/api/paper-reader/action');
    assertClean();
  } finally {
    await streamSrv.close();
    await ctx.close();
  }
});
