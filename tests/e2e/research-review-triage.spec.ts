import assert from 'node:assert/strict';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { test } from './fixtures.js';
import { assertMobilePanelTargets } from './helpers/dom-probes.js';
import { openResearchDesk } from './helpers/reader.js';
import { adaptiveBlockSeed } from './helpers/research-fixtures.js';
import {
  fulfillJson,
  openWorkspaceView,
  routeRpc,
  seedAbstractPapers
} from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

async function verifyRerankAndBulkTriage(
  page: Page,
  ws: Locator,
  ids: { localDocId: string; quantDoc: string; clinDoc: string }
): Promise<void> {
  await ws.locator('.rt-step-btn[data-step="extraction"]').click();
  await ws.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  await ws.locator('.rt-grid').waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.rt-bulk-bar').isVisible(), false);

  await ws.locator('.rt-topic-in').fill('sub-4-bit');
  await ws.locator('.rt-rel-pill').first().waitFor({ state: 'visible' });
  assert.ok(
    (await ws.locator('.rt-grid tbody tr').first().getAttribute('data-doc-id')) === ids.quantDoc &&
      !(await ws.locator('.rt-include-top-btn').isVisible())
  );
  await ws.locator('.rt-topic-in').fill('KV cache quantization');
  await ws.locator('.rt-rel-pill').first().waitFor({ state: 'visible' });
  assert.equal(
    await ws.locator('.rt-grid tbody tr').first().getAttribute('data-doc-id'),
    ids.quantDoc
  );
  assert.match(
    await ws.locator('.rt-seg-btn[data-scope="matches"]').innerText(),
    /Topic matches \(/
  );
  await ws.locator('.rt-seg-btn[data-scope="all"]').click();
  assert.ok((await ws.locator('.rt-grid tbody tr').count()) >= 4);
  await ws.locator('.rt-rerank-btn').click();
  await ws.locator('.rt-rel-pill[data-ai="true"]').first().waitFor({ state: 'visible' });
  assert.equal(
    await ws.locator('.rt-grid tbody tr').first().getAttribute('data-doc-id'),
    ids.localDocId
  );
  await ws.locator('.rt-topic-in').fill('');
  await ws.locator('.rt-tag-filter').selectOption('clinical');
  assert.equal(await ws.locator('.rt-grid tbody tr').count(), 1);
  await ws.locator('.rt-tag-filter').selectOption('');

  await ws.locator('.rt-step-btn[data-step="screening"]').click();
  await ws.locator('.rt-srow').first().waitFor({ state: 'visible' });
  assert.ok(
    await ws.evaluate(() => {
      const c = document.querySelector('.rt-content')!;
      const p = document.querySelector('.rt-pager')!;
      c.scrollTop = 300;
      return c.getBoundingClientRect().bottom <= p.getBoundingClientRect().top + 1;
    })
  );
  const sChecks = ws.locator('.rt-srow .rt-check');
  await sChecks.nth(0).click();
  await sChecks.nth(2).click({ modifiers: ['Shift'] });
  await ws.locator('.rt-bulk-bar').waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.rt-bulk-count').innerText(), '3 selected');
  await ws.locator('.rt-bulk-clear').click();
  assert.equal(await ws.locator('.rt-bulk-bar').isVisible(), false);

  await ws.locator(`.rt-srow[data-doc-id="${ids.clinDoc}"] .rt-check`).click();
  await ws.locator('.rt-tag-filter').selectOption('quantization');
  await ws
    .locator(`.rt-srow[data-doc-id="${ids.quantDoc}"] .rt-check`)
    .click({ modifiers: ['Shift'] });
  assert.equal(await ws.locator('.rt-bulk-count').innerText(), '2 selected');
  await ws.locator('.rt-bulk-clear').click();
  await ws.locator('.rt-tag-filter').selectOption('');

  await ws.locator(`.rt-srow[data-doc-id="${ids.quantDoc}"] .rt-check`).click();
  await ws.locator('.rt-bulk-inc').click();
  await ws
    .locator(`.rt-part[data-part="included"] .rt-srow[data-doc-id="${ids.quantDoc}"]`)
    .waitFor({ state: 'visible' });
  await ws.locator(`.rt-srow[data-doc-id="${ids.clinDoc}"] .rt-check`).click();
  await ws.locator('.rt-bulk-exc').click();
  await ws
    .locator(`.rt-part[data-part="excluded"] .rt-srow[data-doc-id="${ids.clinDoc}"]`)
    .waitFor({ state: 'visible' });

  await ws.locator('.rt-step-btn[data-step="extraction"]').click();
  await ws.locator('.rt-seg-btn[data-extract-scope="included"]').click();
  await ws.locator('.rt-grid').waitFor({ state: 'visible' });
  assert.ok(
    (await ws
      .locator('.rt-seg-btn[data-extract-scope="included"]')
      .getAttribute('aria-pressed')) === 'true' &&
      (await ws.locator(`.rt-grid tbody tr[data-doc-id="${ids.clinDoc}"]`).count()) === 0
  );
  await ws.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  assert.equal(await ws.locator(`.rt-grid tbody tr[data-doc-id="${ids.clinDoc}"]`).count(), 1);
  await ws.locator('.rt-seg-btn[data-extract-scope="included"]').click();
  await ws.locator(`.rt-grid tbody tr[data-doc-id="${ids.quantDoc}"] .rt-check`).click();
  assert.ok(
    (await ws.locator('.rt-bulk-export').innerText()) === 'Export MD (1)' &&
      (await ws.locator('.rt-bulk-export-csv').innerText()) === 'Export CSV (1)'
  );
  const [selMd] = await Promise.all([
    page.waitForEvent('download'),
    ws.locator('.rt-bulk-export').click()
  ]);
  assert.match(selMd.suggestedFilename(), /\.md$/);
  await ws.locator('.rt-bulk-exclude').click();
  await page.waitForFunction(
    id => !document.querySelector(`.rt-grid tbody tr[data-doc-id="${id}"]`),
    ids.quantDoc
  );
  await ws.locator('.rt-topic-in').fill('sub-4-bit');
  await ws.locator('.rt-seg-btn[data-scope="matches"]').click();
  assert.ok(
    !(await ws.locator('.rt-sel-matched-btn').isVisible()) &&
      (await ws.locator('.rt-export-btn').isDisabled())
  );
  await ws.locator('.rt-topic-in').fill('');
}

async function verifyExtractionStatesAndMobile(
  ctx: BrowserContext,
  origin: string,
  page: Page,
  ws: Locator,
  clinDoc: string
): Promise<void> {
  await ws.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  const paMethod = ws.locator('.rt-cell[data-doc-id="pagedattention"][data-col-id="method"]');
  const paLim = ws.locator('.rt-cell[data-doc-id="pagedattention"][data-col-id="limitations"]');
  const clinMethod = ws.locator(`.rt-cell[data-doc-id="${clinDoc}"][data-col-id="method"]`);
  assert.ok(
    (await paMethod.getAttribute('data-cell-state')) === 'not_run' &&
      /Not run/.test(await paMethod.innerText())
  );
  await paLim.click();
  await ws.locator('.rt-inspector').waitFor({ state: 'visible' });
  const jumpA = ws.locator('a.rt-insp-jump');
  assert.ok(
    (await jumpA.innerText()) === 'Open paper ↗' &&
      ((await jumpA.getAttribute('href')) ?? '').includes('doc=pagedattention') &&
      !((await jumpA.getAttribute('href')) ?? '').includes('page=1')
  );
  await clinMethod.click();
  assert.equal(await jumpA.innerText(), 'Open Abstract ↗');

  await ctx.request.post(origin + '/api/paper-reader/action', {
    data: { op: 'review.extract', payload: { mode: 'all', docIds: ['pagedattention'] } }
  });
  await ws.locator('.rw-nav-btn[data-view="deep-search"]').click();
  await ws.locator('.rw-nav-btn[data-view="review-table"]').click();
  await ws.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  await paMethod.locator('.rt-cell-badge.is-located').waitFor({ state: 'visible' });
  assert.equal(await paMethod.locator('.rt-cell-badge.is-located').innerText(), '◇');
  await paMethod.click();
  await ws.locator('.rt-insp-verify-btn').waitFor({ state: 'visible' });
  assert.ok(
    /Quote located on p\. 6/.test(await ws.locator('.rt-insp-status').innerText()) &&
      /Awaiting human verification/.test(await ws.locator('.rt-insp-verify-row').innerText())
  );
  assert.ok(
    (await jumpA.innerText()) === 'Jump to p. 6 ↗' &&
      /doc=pagedattention&page=6&quote=/.test((await jumpA.getAttribute('href')) ?? '')
  );
  await ws.locator('.rt-insp-verify-btn').click();
  await paMethod.locator('.rt-cell-badge.is-human-verified').waitFor({ state: 'visible' });
  assert.ok(
    (await paMethod.locator('.rt-cell-badge.is-human-verified').innerText()) === '✓' &&
      (await ws.locator('.rt-insp-verify-btn').getAttribute('aria-pressed')) === 'true' &&
      (await ws.locator('.rt-insp-verify-btn').innerText()) === 'Unverify'
  );
  await ws.locator('.rw-nav-btn[data-view="deep-search"]').click();
  await ws.locator('.rw-nav-btn[data-view="review-table"]').click();
  await ws.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  await paMethod.locator('.rt-cell-badge.is-human-verified').waitFor({ state: 'visible' });
  await paLim.click();
  assert.ok(
    (await jumpA.innerText()) === 'Open paper ↗' &&
      !((await jumpA.getAttribute('href')) ?? '').includes('page=1')
  );

  let synth5 = true;
  await routeRpc(page, {
    'review.get': async (_payload, route) => {
      if (!synth5) {
        await route.fallback();
        return;
      }
      synth5 = false;
      const resp = await route.fetch();
      const j = (await resp.json()) as { cells: Record<string, unknown>[] };
      j.cells.push(
        {
          tableId: 'default',
          docId: 'pagedattention',
          colId: 'limitations',
          value: '',
          quote: '',
          page: null,
          reasoning: '',
          verified: false,
          quoteStatus: 'none',
          humanVerified: false,
          cellState: 'not_reported',
          manualOverride: false,
          sourceKind: 'pdf',
          status: 'not_reported',
          updatedAt: 9
        },
        {
          tableId: 'default',
          docId: clinDoc,
          colId: 'method',
          value: '',
          quote: '',
          page: null,
          reasoning: '',
          verified: false,
          quoteStatus: 'none',
          humanVerified: false,
          cellState: 'insufficient_source',
          manualOverride: false,
          sourceKind: 'abstract',
          status: 'insufficient_source',
          updatedAt: 9
        },
        {
          tableId: 'default',
          docId: clinDoc,
          colId: 'limitations',
          value: '',
          quote: '',
          page: null,
          reasoning: '503',
          verified: false,
          quoteStatus: 'none',
          humanVerified: false,
          cellState: 'failed',
          manualOverride: false,
          sourceKind: 'abstract',
          status: 'error',
          updatedAt: 9
        }
      );
      await fulfillJson(route, j);
    }
  });
  await ws.locator('.rw-nav-btn[data-view="deep-search"]').click();
  await ws.locator('.rw-nav-btn[data-view="review-table"]').click();
  await ws.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  assert.ok(
    (await ws.locator('.rt-cell[data-cell-state="extracted"]').count()) >= 1 &&
      (await ws.locator('.rt-cell[data-cell-state="not_run"]').count()) >= 1 &&
      (await ws.locator('.rt-cell[data-cell-state="not_reported"] .rt-state-pill').innerText()) ===
        'Not reported' &&
      (await ws
        .locator('.rt-cell[data-cell-state="insufficient_source"] .rt-state-pill')
        .innerText()) === 'Abstract only' &&
      (await ws.locator('.rt-cell[data-cell-state="failed"] .rt-state-pill').innerText()) ===
        'Failed' &&
      (await ws.locator('.rt-cell[data-cell-state="failed"] .rt-cell-badge').count()) === 0
  );
  await page.unroute('**/api/paper-reader/action');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  assert.ok(
    await ws.evaluate(() => {
      const b = document.querySelector('.rt-body-scroll')!;
      const p = document.querySelector('.rt-pager')!;
      const cards = [...document.querySelectorAll('.rt-mcard')];
      b.scrollTop = 200;
      return (
        b.getBoundingClientRect().top <= 150 &&
        document.documentElement.scrollWidth <= innerWidth + 1 &&
        cards.every(c => c.getBoundingClientRect().bottom <= p.getBoundingClientRect().top + 1)
      );
    })
  );
  await assertMobilePanelTargets(page, '#researchWorkspace');
}

test('review table triage rerank, shift-select bulk actions, human verification, 5 cell states, and mobile', async ({
  browser,
  dshHost: host
}) => {
  const { ctx, page, assertClean } = await openResearchDesk(browser, host, 'cit-review-triage');
  try {
    const yr = new Date().getFullYear();
    const [localDocId, quantDoc, clinDoc] = await seedAbstractPapers(ctx.request, host.origin, [
      adaptiveBlockSeed(yr),
      {
        title: 'KV Cache Quantization for Long Contexts',
        authors: 'Hana Kim',
        year: '2025',
        abstract: 'Sub-4-bit KV cache quantization accelerates long-context inference.',
        tags: ['quantization']
      },
      {
        title: 'Clinical Semaglutide Weight Outcomes',
        authors: 'Dr. Lee',
        year: '2024',
        abstract: 'Randomized placebo-controlled weight management study.',
        tags: ['clinical']
      }
    ]);
    await routeRpc(page, {
      'review.rerank': async (_payload, route) => {
        await fulfillJson(route, {
          scores: [
            { docId: localDocId, score: 97, rationale: 'Directly optimizes serving pipelines' },
            { docId: quantDoc, score: 86, rationale: 'Quantizes KV cache' }
          ]
        });
      }
    });
    const ws = await openWorkspaceView(page, 'review-table');
    await verifyRerankAndBulkTriage(page, ws, { localDocId, quantDoc, clinDoc });
    await verifyExtractionStatesAndMobile(ctx, host.origin, page, ws, clinDoc);
    assertClean();
  } finally {
    await ctx.close();
  }
});
