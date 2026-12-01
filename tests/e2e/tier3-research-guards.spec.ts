import assert from 'node:assert/strict';
import type { APIRequestContext, Page, Route } from '@playwright/test';
import { test } from './fixtures.js';
import {
  assertCitationEdgeInspection,
  assertReviewEntryStepPersistence
} from './helpers/dom-probes.js';
import { authContext, rpc, type ErrorScope } from './helpers/reader.js';
import { withGuardedContext } from './helpers/tier4.js';

function parseActionBody<T>(route: Route): T | null {
  const req = route.request();
  if (req.method() !== 'POST') {
    return null;
  }
  try {
    return req.postDataJSON() as T;
  } catch {
    return null;
  }
}

async function fulfillJson(route: Route, status: number, payload: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(payload)
  });
}

async function verifyReviewAbstractAndTags(
  page: Page,
  scope: ErrorScope,
  webId: string
): Promise<void> {
  await page.locator('.rt-step-btn[data-step="extraction"]').click();
  await page.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  let failPagedAbsOnce = true;
  let slowAbsHit = false;
  let releaseSlowAbs: (() => void) | null = null;
  const slowAbsReady = new Promise<void>(resolve => {
    releaseSlowAbs = resolve;
  });
  const absRoute = async (route: Route) => {
    const body = parseActionBody<{ op?: string; payload?: { docId?: string } }>(route);
    if (
      body?.op === 'library.abstract' &&
      body.payload?.docId === 'pagedattention' &&
      failPagedAbsOnce
    ) {
      failPagedAbsOnce = false;
      await fulfillJson(route, 500, { error: 'Injected abstract failure' });
      return;
    }
    if (body?.op === 'library.abstract' && body.payload?.docId === webId && !slowAbsHit) {
      slowAbsHit = true;
      await slowAbsReady;
      await fulfillJson(route, 200, {
        docId: webId,
        abstract: 'STALE_WEB_ABSTRACT',
        source: 'metadata'
      });
      return;
    }
    await route.continue();
  };
  await page.route('**/api/paper-reader/action', absRoute);
  const pagedBtn = page.locator('.rt-grid .rt-paper-btn[data-doc-id="pagedattention"]');
  const webBtn = page.locator(`.rt-grid .rt-paper-btn[data-doc-id="${webId}"]`);
  scope.allowExpected500 = true;
  await pagedBtn.click();
  await page.locator('.rt-insp-abs-error').waitFor({ state: 'visible' });
  assert.ok(
    (await page.locator('.rt-insp-abs-error').innerText()).includes('Could not load abstract.')
  );
  scope.allowExpected500 = false;
  await page.locator('.rt-insp-abs-retry').click();
  await page.locator('.rt-insp-abstract[data-state="ready"]').waitFor({ state: 'visible' });
  assert.ok(
    (await page.locator('.rt-insp-abstract').innerText()).includes(
      'High throughput serving of large language models'
    )
  );
  await webBtn.click();
  await page
    .locator('.rt-insp-abstract[data-state="loading"][aria-busy="true"]')
    .waitFor({ state: 'visible' });
  await pagedBtn.click();
  await page.locator('.rt-insp-abstract[data-state="ready"]').waitFor({ state: 'visible' });
  releaseSlowAbs!();
  await page.waitForTimeout(80);
  assert.ok(
    (await page.locator('.rt-insp-abstract').innerText()).includes(
      'High throughput serving of large language models'
    )
  );
  await page.unroute('**/api/paper-reader/action', absRoute);
  await webBtn.click();
  await page.locator('.rt-insp-abstract[data-state="empty"]').waitFor({ state: 'visible' });
  assert.equal(
    (await page.locator('.rt-insp-abstract').innerText()).trim(),
    'No abstract available for this paper.'
  );
  await pagedBtn.click();
  await page.locator('.rt-insp-tags .tp-trigger').click();
  await page.locator('.tp-popover .tp-input').fill('review-cat');
  await page.locator('.tp-popover .tp-input').press('Enter');
  await page.locator('.rt-insp-tags .tp-chip', { hasText: 'review-cat' }).waitFor({
    state: 'visible'
  });
  await page.keyboard.press('Escape');
  await page.locator('.tp-popover').waitFor({ state: 'detached' });
  await page.locator('.rt-tag-filter').selectOption('review-cat');
  assert.equal(await page.locator('.rt-grid .rt-paper-btn').count(), 1);
  await page.locator('.rt-tag-filter').selectOption('');
  await page.locator('.rt-insp-close').click();
}

async function verifyColumnAndCriteriaUndo(
  page: Page,
  request: APIRequestContext,
  origin: string,
  scope: ErrorScope,
  webId: string
): Promise<void> {
  await rpc(request, origin, 'review.setCell', {
    docId: 'pagedattention',
    colId: 'method',
    value: 'Block KV Table'
  });
  await rpc(request, origin, 'review.setCell', {
    docId: webId,
    colId: 'method',
    value: 'Long Web Scheduler'
  });
  await page.locator('.rw-collapse-btn').click();
  await page.getByRole('button', { name: 'Research', exact: true }).click();
  await page.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  await page.locator('.rt-grid').waitFor({ state: 'visible' });
  await page.locator('.rt-col-del[data-col-del-id="method"]').click();
  await page.locator('.rt-design-confirm').waitFor({ state: 'visible' });
  assert.match(
    await page.locator('.rt-design-msg').innerText(),
    /Remove "Method"\? 2 papers have values\./
  );
  await page.keyboard.press('Escape');
  await page.locator('.rt-design-confirm').waitFor({ state: 'hidden' });
  assert.ok(
    await page.evaluate(() =>
      document.activeElement?.matches('.rt-col-del[data-col-del-id="method"]')
    )
  );
  await page.locator('.rt-col-del[data-col-del-id="method"]').click();
  await page.locator('.rt-design-remove').click();
  await page.waitForFunction(
    () => !document.querySelector('.rt-col-del[data-col-del-id="method"]')
  );
  await page.locator('#toast').getByRole('button', { name: 'Undo', exact: true }).click();
  await page.locator('.rt-col-del[data-col-del-id="method"]').waitFor({ state: 'visible' });
  assert.deepEqual(
    (await page.locator('.rt-col-label').allTextContents()).map(s => s.trim()),
    ['Research Question', 'Method', 'Key Findings', 'Limitations']
  );
  assert.match(
    await page.locator('.rt-cell[data-doc-id="pagedattention"][data-col-id="method"]').innerText(),
    /Block KV Table/
  );
  assert.match(
    await page.locator(`.rt-cell[data-doc-id="${webId}"][data-col-id="method"]`).innerText(),
    /Long Web Scheduler/
  );

  await page.locator('.rt-step-btn[data-step="screening"]').click();
  let failCritOnce = true;
  const critRoute = async (route: Route) => {
    const body = parseActionBody<{ op?: string }>(route);
    if (failCritOnce && body?.op === 'review.saveTable') {
      failCritOnce = false;
      await fulfillJson(route, 500, { error: 'Injected criterion save failure' });
      return;
    }
    await route.continue();
  };
  await page.route('**/api/paper-reader/action', critRoute);
  scope.allowExpected500 = true;
  await page.locator('.rt-crit-in').fill('Peer reviewed benchmark');
  await page.locator('.rt-crit-add').click();
  await page
    .locator('#toast')
    .filter({ hasText: 'Injected criterion save failure' })
    .waitFor({ state: 'visible' });
  scope.allowExpected500 = false;
  assert.equal(await page.locator('.rt-crit-in').inputValue(), 'Peer reviewed benchmark');
  assert.equal(await page.locator('.rt-crit-chip').count(), 0);
  assert.ok(await page.evaluate(() => document.activeElement?.matches('.rt-crit-in')));
  await page.unroute('**/api/paper-reader/action', critRoute);
  await page.locator('.rt-crit-in').press('Enter');
  await page
    .locator('.rt-crit-chip', { hasText: 'Peer reviewed benchmark' })
    .waitFor({ state: 'visible' });
  assert.equal(await page.locator('.rt-crit-chip').count(), 1);
  assert.equal(await page.locator('.rt-crit-in').inputValue(), '');
  await page.locator('.rt-crit-chip .rt-crit-req').click();
  await page.locator('.rt-crit-chip .rt-crit-req[aria-pressed="true"]').waitFor();
  await page.locator('.rt-crit-in').fill('Open code');
  await page.locator('.rt-crit-add').click();
  await page.locator('.rt-crit-chip', { hasText: 'Open code' }).waitFor({ state: 'visible' });
  await rpc(request, origin, 'review.setCell', {
    docId: 'pagedattention',
    colId: 'screen:peer_reviewed_benchmark',
    value: 'yes'
  });
  await rpc(request, origin, 'review.setCell', {
    docId: webId,
    colId: 'screen:peer_reviewed_benchmark',
    value: 'no'
  });
  await page.locator('.rw-collapse-btn').click();
  await page.getByRole('button', { name: 'Research', exact: true }).click();
  await page.locator('.rt-seg-btn[data-screen-filter="all"]').click();
  await page.locator('.rt-crit-del[data-crit-del-id="peer_reviewed_benchmark"]').click();
  await page.locator('.rt-design-confirm').waitFor({ state: 'visible' });
  assert.match(
    await page.locator('.rt-design-msg').innerText(),
    /Remove "Peer reviewed benchmark"\? 2 papers have decisions\./
  );
  await page.locator('.rt-design-remove').click();
  await page.waitForFunction(
    () => !document.querySelector('.rt-crit-del[data-crit-del-id="peer_reviewed_benchmark"]')
  );
  await page.locator('#toast').getByRole('button', { name: 'Undo', exact: true }).click();
  await page
    .locator('.rt-crit-del[data-crit-del-id="peer_reviewed_benchmark"]')
    .waitFor({ state: 'visible' });
  assert.deepEqual(
    (await page.locator('.rt-crit-lbl').allTextContents()).map(s => s.trim()),
    ['Peer reviewed benchmark', 'Open code']
  );
  assert.equal(
    await page
      .locator('.rt-crit-chip')
      .first()
      .locator('.rt-crit-req')
      .getAttribute('aria-pressed'),
    'true'
  );
  assert.match(
    await page
      .locator(
        '.rt-scrit-cell[data-doc-id="pagedattention"][data-col-id="screen:peer_reviewed_benchmark"]'
      )
      .innerText(),
    /Yes/
  );
  assert.match(
    await page
      .locator(
        `.rt-scrit-cell[data-doc-id="${webId}"][data-col-id="screen:peer_reviewed_benchmark"]`
      )
      .innerText(),
    /No/
  );
}

async function verifyWatchlistScopeAndRetry(page: Page): Promise<void> {
  await page.locator('.rw-nav-btn[data-view="deep-search"]').click();
  const savedPayloads: Record<string, unknown>[] = [];
  let wlCheckStep = 0;
  const wlPaper = {
    id: 'W991',
    title: 'Adaptive KV Pool Allocation',
    authors: ['Lin Chen'],
    firstAuthor: 'Lin Chen',
    lastAuthor: 'Lin Chen',
    year: 2025,
    venue: 'OSDI',
    doi: '10.1000/epmc-missed',
    source: 'europepmc',
    inLibrary: false
  };
  const wlEntry: Record<string, unknown> = {
    id: 'wl-scope-1',
    kind: 'topic',
    label: 'KV-cache fragmentation, 2023-2025',
    query: 'KV-cache fragmentation, 2023-2025',
    sources: ['openalex', 'europepmc'],
    cursorDate: '2025-01-01',
    cursorsBySource: { openalex: '2025-01-01', europepmc: '2025-01-01' },
    lastCheckStatus: 'idle',
    seenKeys: [],
    unread: [],
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z'
  };
  const wlEntries: Record<string, unknown>[] = [];
  const wlRoute = async (route: Route) => {
    const body = parseActionBody<{ op?: string; payload?: Record<string, unknown> }>(route);
    if (body?.op === 'watchlist.list') {
      await fulfillJson(route, 200, { entries: wlEntries });
      return;
    }
    if (body?.op === 'watchlist.save') {
      if (body.payload) {
        savedPayloads.push(body.payload);
      }
      Object.assign(wlEntry, {
        hardFilters: body.payload?.hardFilters,
        preferences: ['Single GPU'],
        uninheritedCriteria: ['Single GPU']
      });
      wlEntries.splice(0, wlEntries.length, { ...wlEntry });
      await fulfillJson(route, 200, { entry: wlEntries[0] });
      return;
    }
    if (body?.op === 'watchlist.check') {
      wlCheckStep++;
      if (wlCheckStep === 1) {
        Object.assign(wlEntries[0], {
          cursorDate: '2025-01-01',
          cursorsBySource: { openalex: '2025-02-15', europepmc: '2025-01-01' },
          lastCheckStatus: 'partial_failure',
          lastFailedSources: ['europepmc'],
          lastCheckedAt: '2025-02-16T00:00:00Z'
        });
        await fulfillJson(route, 200, {
          entries: wlEntries,
          checkedCount: 1,
          newItemsCount: 0,
          degraded: ['europepmc'],
          status: 'partial_failure'
        });
        return;
      }
      Object.assign(wlEntries[0], {
        cursorDate: '2025-02-15',
        cursorsBySource: { openalex: '2025-02-15', europepmc: '2025-02-15' },
        lastCheckStatus: 'up_to_date',
        lastFailedSources: undefined,
        unread: [
          { key: 'doi:10.1000/epmc-missed', paper: wlPaper, foundAt: '2025-02-16T00:00:00Z' }
        ]
      });
      await fulfillJson(route, 200, {
        entries: wlEntries,
        checkedCount: 1,
        newItemsCount: wlCheckStep === 2 ? 1 : 0,
        degraded: [],
        status: 'up_to_date'
      });
      return;
    }
    await route.continue();
  };
  await page.route('**/api/paper-reader/action', wlRoute);
  await page.locator('.ds-query-input').fill('KV-cache fragmentation, 2023-2025');
  await page.locator('.ds-filter-chip[data-filter="excludeSurveys"]').click();
  await page.locator('.ds-filter-chip[data-filter="peerReviewedOnly"]').click();
  await page.locator('.ds-wl-btn').click();
  await page.locator('.wl-drawer').waitFor({ state: 'visible' });
  await page.locator('.wl-watch-cur').click();
  await page.locator('.wl-scope-tag').first().waitFor({ state: 'visible' });
  assert.deepEqual(savedPayloads.at(-1)?.hardFilters, {
    excludeSurveys: true,
    peerReviewedOnly: true,
    yearFrom: 2023,
    yearTo: 2025
  });
  assert.deepEqual(await page.locator('.wl-scope-tag').allInnerTexts(), [
    'No surveys',
    'Peer-reviewed',
    '2023–2025'
  ]);
  assert.ok((await page.locator('.wl-scope-uninherited').innerText()).includes('Single GPU'));
  await page.locator('.wl-check-one').click();
  await page.locator('.wl-entry-warn').waitFor({ state: 'visible' });
  const partialStatus = await page.locator('.wl-status').innerText();
  assert.equal(await page.locator('.wl-status').getAttribute('data-state'), 'partial_failure');
  assert.ok(partialStatus.includes('Europe PMC') && !/up to date/i.test(partialStatus));
  const entryMeta = await page.locator('.wl-entry-meta').innerText();
  assert.ok(
    entryMeta.includes('OpenAlex 2025-02-15') && entryMeta.includes('Europe PMC 2025-01-01')
  );
  assert.equal((await page.locator('.wl-check-one').innerText()).trim(), 'Retry');
  await page.locator('.wl-check-one').click();
  await page.locator('.wl-unread-badge').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.wl-entry-warn').count(), 0);
  assert.equal((await page.locator('.wl-unread-badge').innerText()).trim(), '1');
  await page.locator('.wl-check-one').click();
  await page.waitForFunction(() =>
    document.querySelector('.wl-status')?.textContent?.includes('Up to date')
  );
  assert.equal((await page.locator('.wl-unread-badge').innerText()).trim(), '1');
  await page.unroute('**/api/paper-reader/action', wlRoute);
  await page.keyboard.press('Escape');
  await page.locator('.wl-drawer').waitFor({ state: 'hidden' });
}

test('W3-2 part 2: Review Table guards/undo, Watchlist scope/retry & Citation edge inspection', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(browser, { tag: 'W3-2-research' }, async ({ ctx, scope, openPage }) => {
    await authContext(ctx, dshHost);
    const webId = (
      await rpc<{ doc: { id: string } }>(ctx.request, dshHost.origin, 'web.import', {
        title: 'Zebra Long Web Article',
        url: 'https://example.org/zebra-review-article',
        paragraphs: [
          'Benchmark overview of kv-cache scheduling under concurrent serving.',
          'Evaluation across long-context inference traces.'
        ]
      })
    ).body.doc.id;
    const page = await openPage(dshHost, '?doc=' + webId);
    await page.getByRole('button', { name: 'Research', exact: true }).click();
    await page.locator('.rw-nav-btn[data-view="review-table"]').click();
    await page.locator('.rt-srow').first().waitFor({ state: 'visible' });
    assert.equal(
      await page.locator('.rt-step-btn[data-step="screening"]').getAttribute('aria-pressed'),
      'true'
    );
    await verifyReviewAbstractAndTags(page, scope, webId);
    await verifyColumnAndCriteriaUndo(page, ctx.request, dshHost.origin, scope, webId);
    await assertReviewEntryStepPersistence(page, dshHost.origin, webId);
    await verifyWatchlistScopeAndRetry(page);
    await assertCitationEdgeInspection(page);
    await page.locator('.rw-collapse-btn').click();
  });
});
