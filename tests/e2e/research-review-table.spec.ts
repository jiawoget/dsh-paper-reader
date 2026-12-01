import assert from 'node:assert/strict';
import type { Locator, Page, Request } from '@playwright/test';
import { test } from './fixtures.js';
import { assertMobilePanelTargets } from './helpers/dom-probes.js';
import { openResearchDesk } from './helpers/reader.js';
import { TWO_ABSTRACT_SEEDS } from './helpers/research-fixtures.js';
import {
  fulfillJson,
  openWorkspaceView,
  routeRpc,
  seedAbstractPapers
} from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

async function verifyInitialStatesAndInfoEscape(page: Page, ws: Locator): Promise<void> {
  await ws.locator('.rt-srow').first().waitFor({ state: 'visible' });
  assert.equal(
    await ws.locator('.rt-step-btn[data-step="screening"]').getAttribute('aria-pressed'),
    'true'
  );
  await ws.locator('.rt-step-btn[data-step="extraction"]').click();
  await ws.locator('.rt-empty').waitFor({ state: 'visible' });
  assert.ok(
    (await ws.locator('.rt-seg-btn[data-extract-scope="included"]').innerText()) ===
      'Included (0)' &&
      (await ws.locator('.rt-pilot-btn').isDisabled()) &&
      (await ws.locator('.rt-run-all-btn').isDisabled()) &&
      (await ws.locator('.rt-export-btn').isDisabled())
  );
  await ws.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  await ws.locator('.rt-grid').waitFor({ state: 'visible' });
  assert.ok(
    (await ws.getAttribute('data-rail-collapsed')) === 'true' &&
      !(await ws.locator('.rt-inspector').isVisible()) &&
      (await ws.locator('.rt-preset-select').count()) === 0 &&
      (await ws.locator('.rt-step-item .re-info-btn').count()) === 2
  );
  assert.deepEqual(
    (await ws.locator('.rt-col-label').allTextContents()).map(s => s.trim()),
    ['Research Question', 'Method', 'Key Findings', 'Limitations']
  );

  await ws.locator('.rt-step-item .re-info-btn').first().click();
  assert.ok(
    await ws.evaluate(() => {
      const b = document.querySelector('.rt-step-item .re-info-btn')!;
      return (
        b.classList.contains('is-open') &&
        getComputedStyle(b, '::after').content !== 'none' &&
        document
          .querySelector('.rt-step-btn[data-step="extraction"]')!
          .getAttribute('aria-pressed') === 'true'
      );
    })
  );
  await page.keyboard.press('Escape');
  assert.equal(await ws.locator('.rt-step-item .re-info-btn.is-open').count(), 0);
  assert.ok(
    (await ws.isVisible()) &&
      (await ws.evaluate(() => {
        const b = document.querySelector('.rt-step-item .re-info-btn')!;
        return document.activeElement === b && getComputedStyle(b, '::after').content === 'none';
      }))
  );
  await page.keyboard.press('Escape');
  await ws.waitFor({ state: 'hidden' });
  await page.keyboard.press('Control+Shift+R');
  await ws.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  await ws.locator('.rt-grid').waitFor({ state: 'visible' });
  await ws.locator('.rt-paper-cell .rt-paper-btn[data-doc-id="pagedattention"]').click();
  await ws.locator('.rt-inspector').waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.rt-inspector .rt-paper-action').count(), 4);
  await page.keyboard.press('Escape');
  await ws.locator('.rt-inspector').waitFor({ state: 'hidden' });
  assert.ok(
    (await ws.evaluate(
      () =>
        document.querySelector('.rt-col-paper')!.getBoundingClientRect().width /
          document.querySelector('.rt-main-pane')!.getBoundingClientRect().width <=
        0.31
    )) &&
      (await ws.locator('.rt-src-badge.is-pdf').count()) >= 1 &&
      (await ws.locator('.rt-src-badge.is-abstract').count()) >= 1
  );
}

async function runScreeningWorkflow(page: Page, ws: Locator): Promise<string[]> {
  await ws.locator('.rt-step-btn[data-step="screening"]').click();
  assert.equal(
    await ws.locator('.rt-seg-btn[data-screen-filter="unscreened"]').innerText(),
    'Unscreened (3)'
  );
  for (const crit of ['LLM serving', 'Open weights']) {
    await ws.locator('.rt-crit-in').fill(crit);
    await ws.locator('.rt-crit-add').click();
    await ws.locator('.rt-crit-chip', { hasText: crit }).waitFor({ state: 'visible' });
  }
  await ws.locator('.rt-screen-run').click();
  await ws
    .locator('.rt-part[data-part="excluded"] .rt-srow[data-doc-id="pagedattention"]')
    .waitFor({ state: 'visible' });
  assert.ok((await ws.locator('.rt-threshold').boundingBox())!.height >= 24);
  await ws.locator('.rt-threshold').fill('40');
  await ws
    .locator('.rt-part[data-part="included"] .rt-srow[data-doc-id="pagedattention"]')
    .waitFor({ state: 'visible' });
  await ws.locator('.rt-strict-btn').click();
  await ws
    .locator('.rt-part[data-part="excluded"] .rt-srow[data-doc-id="pagedattention"]')
    .waitFor({ state: 'visible' });
  await ws
    .locator('.rt-srow[data-doc-id="pagedattention"] .rt-dec-btn[data-decision="yes"]')
    .click();
  await ws
    .locator('.rt-part[data-part="included"] .rt-srow[data-doc-id="pagedattention"]')
    .waitFor({ state: 'visible' });
  await ws.locator('.rt-save-next').click();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLElement>('.rt-srow.is-active')?.dataset.docId !== 'pagedattention'
  );
  await ws.locator('.rt-srow[data-doc-id="pagedattention"] .rt-scrit-cell').first().click();
  await ws.locator('.rt-inspector').waitFor({ state: 'visible' });
  await ws.locator('.rt-crit-chip .rt-crit-del').first().click();
  await ws.locator('.rt-design-confirm .rt-design-remove').click();
  await ws.locator('.rt-inspector').waitFor({ state: 'hidden' });

  const otherIds = await ws
    .locator('.rt-srow')
    .evaluateAll(els =>
      els.map(e => (e as HTMLElement).dataset.docId!).filter(id => id !== 'pagedattention')
    );
  await ws
    .locator(`.rt-srow[data-doc-id="${otherIds[0]}"] .rt-dec-btn[data-decision="maybe"]`)
    .click();
  await ws
    .locator(`.rt-part[data-part="maybe"] .rt-srow[data-doc-id="${otherIds[0]}"]`)
    .waitFor({ state: 'visible' });
  await ws
    .locator(`.rt-srow[data-doc-id="${otherIds[1]}"] .rt-dec-btn[data-decision="no"]`)
    .click();
  await ws
    .locator(`.rt-part[data-part="excluded"] .rt-srow[data-doc-id="${otherIds[1]}"]`)
    .waitFor({ state: 'visible' });
  assert.deepEqual(
    [
      await ws.locator('.rt-seg-btn[data-screen-filter="yes"]').innerText(),
      await ws.locator('.rt-seg-btn[data-screen-filter="maybe"]').innerText(),
      await ws.locator('.rt-seg-btn[data-screen-filter="no"]').innerText()
    ],
    ['Included (1)', 'Maybe (1)', 'Excluded (1)']
  );
  return otherIds;
}

async function verifyExtractionAndDraftEditing(
  page: Page,
  ws: Locator,
  otherIds: string[]
): Promise<void> {
  const rtReqs: { op: string; mode?: string; docIds?: string[] }[] = [];
  const onRtReq = (req: Request) => {
    if (!req.url().includes('/api/paper-reader/action')) {
      return;
    }
    try {
      const b = req.postDataJSON() as {
        op?: string;
        payload?: { mode?: string; docIds?: string[] };
      };
      if (b.op === 'review.extract' || b.op === 'review.export') {
        rtReqs.push({ op: b.op, mode: b.payload?.mode, docIds: b.payload?.docIds });
      }
    } catch {}
  };
  page.on('request', onRtReq);
  try {
    await ws.locator('.rt-step-btn[data-step="extraction"]').click();
    await ws.locator('.rt-seg-btn[data-extract-scope="included"]').click();
    await ws.locator('.rt-grid').waitFor({ state: 'visible' });
    assert.ok(
      !(await ws.locator('.rt-inspector').isVisible()) &&
        (await ws.locator('.rt-seg-btn[data-extract-scope="included"]').innerText()) ===
          'Included (1)' &&
        (await ws.locator('.rt-seg-btn[data-extract-scope="non_excluded"]').innerText()) ===
          'All non-excluded (2)' &&
        (await ws.locator('.rt-grid tbody tr').count()) === 1
    );
    await ws.locator('.rt-pilot-btn').click();
    await ws
      .locator(
        '.rt-cell[data-doc-id="pagedattention"][data-col-id="method"] .rt-cell-badge.is-located'
      )
      .waitFor({ state: 'visible' });
    await ws.locator('.rt-run-all-btn').click();
    await page.waitForFunction(() =>
      (document.querySelector('.rt-progress')?.textContent ?? '').includes('already extracted')
    );
    await ws.locator('.rt-seg-btn[data-extract-scope="non_excluded"]').click();
    assert.equal(await ws.locator('.rt-grid tbody tr').count(), 2);
    await ws.locator('.rt-pilot-btn').click();
    await ws.locator('.rt-stop-btn').waitFor({ state: 'visible' });
    await ws.locator('.rt-stop-btn').click();
    await ws.locator('.rt-stop-btn').waitFor({ state: 'hidden' });
    await ws.locator('.rt-seg-btn[data-extract-scope="included"]').click();
    assert.ok(
      /PagedAttention block KV cache/.test(
        await ws.locator('.rt-cell[data-doc-id="pagedattention"][data-col-id="method"]').innerText()
      ) &&
        (await ws
          .locator(
            '.rt-cell[data-doc-id="pagedattention"][data-col-id="key_findings"] .rt-cell-badge.is-unverified'
          )
          .count()) === 1
    );
    await ws.locator('.rt-add-col-btn').click();
    await ws.locator('.rt-col-picker').waitFor({ state: 'visible' });
    const footBox = (await ws.locator('.rt-col-foot').boundingBox())!;
    assert.ok((await ws.locator('.rt-tpl-btn').count()) === 4 && footBox.y + footBox.height <= 900);
    await ws.locator('.rt-tpl-btn[data-preset="cs_ai"]').click();
    await ws.locator('.rt-col-label', { hasText: 'Datasets' }).waitFor({ state: 'visible' });
    await ws.locator('.rt-add-col-btn').click();
    await ws.locator('.rt-tpl-btn[data-preset="general"]').click();
    await ws.locator('.rt-col-label', { hasText: 'Key Findings' }).waitFor({ state: 'visible' });
    await ws.locator('.rt-add-col-btn').click();
    await page.keyboard.press('Escape');
    await ws.locator('.rt-col-picker').waitFor({ state: 'hidden' });
    await ws.locator('.rt-add-col-btn').click();
    await ws.locator('.rt-col-name-in').fill('Throughput');
    await ws.locator('.rt-col-submit').click();
    await ws.locator('.rt-col-label', { hasText: 'Throughput' }).waitFor({ state: 'visible' });

    const mCell = ws.locator('.rt-cell[data-doc-id="pagedattention"][data-col-id="method"]');
    const kfCell = ws.locator('.rt-cell[data-doc-id="pagedattention"][data-col-id="key_findings"]');
    const ta = ws.locator('.rt-insp-textarea');
    await mCell.click();
    await ws.locator('.rt-inspector').waitFor({ state: 'visible' });
    assert.match(await ws.locator('.rt-insp-quote').innerText(), /block tables/);
    await mCell.focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() =>
      (document.querySelector('.rt-insp-col')?.textContent ?? '').includes('Key Findings')
    );
    assert.match(await ws.locator('.rt-insp-status').innerText(), /Quote not located/);
    await ta.fill('   ');
    await ws.locator('.rt-insp-save').click();
    assert.ok(
      (await ta.getAttribute('aria-invalid')) === 'true' &&
        (await ta.getAttribute('aria-describedby')) === 'rtInspErr' &&
        (await ws.locator('.rt-insp-error').isVisible()) &&
        (await ws.evaluate(() => document.activeElement?.matches('.rt-insp-textarea')))
    );
    await ta.fill('Line 1\nLine 2');
    assert.ok(
      (await ws.locator('.rt-draft-badge').isVisible()) &&
        (await kfCell.getAttribute('data-dirty')) === 'true'
    );
    await mCell.click();
    assert.equal(await ws.locator('.rt-draft-badge').isVisible(), false);
    await kfCell.click();
    assert.equal(await ta.inputValue(), 'Line 1\nLine 2');
    await ws.locator('.rt-insp-discard').click();
    assert.equal(await kfCell.getAttribute('data-dirty'), null);

    let failSave = true;
    await routeRpc(page, {
      'review.setCell': async (_payload, route) => {
        if (failSave) {
          failSave = false;
          await fulfillJson(route, null);
          return;
        }
        await route.fallback();
      }
    });
    await ta.fill('2-4x throughput vs FasterTransformer');
    await ws.locator('.rt-insp-save').click();
    await ws.locator('.rt-insp-err-retry').waitFor({ state: 'visible' });
    assert.equal(await ta.inputValue(), '2-4x throughput vs FasterTransformer');
    await ws.locator('.rt-insp-err-retry').click();
    await kfCell.locator('.rt-cell-badge.is-manual').waitFor({ state: 'visible' });
    assert.equal(await kfCell.getAttribute('data-dirty'), null);
    await page.unroute('**/api/paper-reader/action');

    await mCell.click();
    await ws.locator('.rt-insp-jump').click();
    await page.locator('.topbar #returnWorkspace').waitFor({ state: 'visible' });
    assert.ok(
      (await page.locator('#pageCount').innerText()).trim() === '6 / 16' &&
        /Review Table/.test(await page.locator('.return-workspace-go').innerText())
    );
    await page.locator('.return-workspace-go').click();
    await ws.locator('.rt-inspector').waitFor({ state: 'visible' });
    const [mdDl] = await Promise.all([
      page.waitForEvent('download'),
      ws.locator('.rt-export-btn').click()
    ]);
    assert.match(mdDl.suggestedFilename(), /\.md$/);
    await ws.locator('.rt-export-toggle').click();
    const [csvDl] = await Promise.all([
      page.waitForEvent('download'),
      ws.locator('.rt-export-item[data-format="csv"]').click()
    ]);
    assert.match(csvDl.suggestedFilename(), /\.csv$/);
  } finally {
    page.off('request', onRtReq);
  }
  assert.deepEqual(
    rtReqs.map(r => [r.op, r.mode ?? '', r.docIds]),
    [
      ['review.extract', 'pilot', ['pagedattention']],
      ['review.extract', 'all', ['pagedattention']],
      ['review.extract', 'pilot', [otherIds[0]]],
      ['review.export', '', ['pagedattention']],
      ['review.export', '', ['pagedattention']]
    ]
  );
}

async function verifyResponsiveReviewTable(page: Page, ws: Locator): Promise<void> {
  await ws.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  await page.setViewportSize({ width: 1024, height: 768 });
  const rt1024 = await ws.locator('.rt-inspector').evaluate(el => {
    const r = el.getBoundingClientRect();
    return { w: r.width, l: r.left, r: r.right };
  });
  assert.ok(rt1024.w >= 320 && rt1024.l >= 52 && rt1024.r <= 1024, JSON.stringify(rt1024));
  await ws.locator('.rt-insp-textarea').focus();
  await page.keyboard.press('Escape');
  await ws.locator('.rt-inspector').waitFor({ state: 'hidden' });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  const rtMob = await ws.evaluate(() => {
    const eb = document.querySelector('.rt-extract-bar')!;
    const b = document.querySelector('.rt-mcard .rt-src-badge')!;
    return {
      top: document.querySelector('.rt-body-scroll')!.getBoundingClientRect().top,
      cards: document.querySelectorAll('.rt-mcard').length,
      ov: document.documentElement.scrollWidth - innerWidth,
      ebOv: eb.scrollWidth - eb.clientWidth,
      bw: b.getBoundingClientRect().width
    };
  });
  assert.ok(
    rtMob.top <= 150 && rtMob.cards >= 3 && rtMob.ov <= 1 && rtMob.ebOv <= 1 && rtMob.bw < 140,
    JSON.stringify(rtMob)
  );
  await assertMobilePanelTargets(page, '#researchWorkspace');
  await ws.locator('.rt-mcard-row').first().click();
  await ws.locator('.rt-inspector').waitFor({ state: 'visible' });
  await assertMobilePanelTargets(page, '.rt-inspector');
  await page.keyboard.press('Escape');
  await ws.locator('.rt-inspector').waitFor({ state: 'hidden' });
  await ws.locator('.rt-step-btn[data-step="screening"]').click();
  assert.ok(
    await ws.evaluate(() => {
      const sc = document.querySelector('.rt-screen-ctrls')!;
      return (
        sc.scrollWidth <= sc.clientWidth + 1 &&
        document.querySelector('.rt-body-scroll')!.getBoundingClientRect().top <= 150
      );
    })
  );
}

test('review table screening, extraction pilot/stop, draft retry, exports, and responsive views', async ({
  browser,
  dshHost: host
}) => {
  const { ctx, page, assertClean } = await openResearchDesk(browser, host, 'rw-review-table');
  try {
    await seedAbstractPapers(ctx.request, host.origin, TWO_ABSTRACT_SEEDS);
    const ws = await openWorkspaceView(page, 'review-table');
    await verifyInitialStatesAndInfoEscape(page, ws);
    const otherIds = await runScreeningWorkflow(page, ws);
    await verifyExtractionAndDraftEditing(page, ws, otherIds);
    await verifyResponsiveReviewTable(page, ws);
    assertClean();
  } finally {
    await ctx.close();
  }
});
