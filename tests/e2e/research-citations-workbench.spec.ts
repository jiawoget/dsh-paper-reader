import assert from 'node:assert/strict';
import type { Locator, Page } from '@playwright/test';
import {
  computeCitationCoverage,
  computeCitationTallies
} from '../../src/shared/citation-coverage.js';
import type { CitationStatement } from '../../src/shared/citation-stance-types.js';
import { test } from './fixtures.js';
import { assertMobilePanelTargets } from './helpers/dom-probes.js';
import { openResearchDesk } from './helpers/reader.js';
import { adaptiveBlockSeed, buildCitationFixtures } from './helpers/research-fixtures.js';
import {
  buildAnalyzeReply,
  buildReclassifyReply,
  fulfillJson,
  interceptSavePaperAsAbstract,
  routeRpc,
  seedAbstractPapers
} from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

async function verifyFacetsAndFiltering(page: Page, ws: Locator, sciteUrl: string): Promise<void> {
  await page.locator('#notesTab').click();
  await page.locator('#refsTab').click();
  const conPill = page.locator('.ref-cit-pill[data-stance="contrasting"]');
  await conPill.waitFor({ state: 'visible' });
  assert.match(await conPill.innerText(), /⊘ Contrasting 1/);
  await conPill.click();
  await ws.waitFor({ state: 'visible' });
  await ws.locator('.cit-card').first().waitFor({ state: 'visible' });
  assert.equal(
    await ws.locator('.rw-nav-btn[aria-current="page"]').getAttribute('data-view'),
    'citations'
  );
  assert.equal(await ws.locator('.cit-unit[data-unit="papers"]').innerText(), 'Citing Papers (4)');
  assert.equal(
    await ws.locator('.cit-unit[data-unit="statements"]').innerText(),
    'Citation Statements (5)'
  );
  assert.ok(
    (await ws.locator('.cit-coverage-summary').innerText()) ===
      '4 citing papers · 5 statements · 4/5 classified' &&
      (await ws.locator('.cit-coverage-note').innerText()) === '1 missing upstream context'
  );
  assert.equal(
    await ws.locator('.cit-tally-btn[data-stance="contrasting"]').getAttribute('aria-pressed'),
    'true'
  );
  assert.equal(await ws.locator('.cit-facets input[data-stance="contrasting"]').isChecked(), true);
  assert.equal(await ws.locator('.cit-card').count(), 1);
  assert.equal(await ws.locator('.cit-scite-link').getAttribute('href'), sciteUrl);

  await ws.locator('.cit-tally-btn[data-stance="contrasting"]').focus();
  await page.keyboard.press('Enter');
  assert.equal(await ws.locator('.cit-card').count(), 5);
  assert.equal(await ws.locator('.cit-dist-seg').count(), 5);
  assert.ok(
    await ws.evaluate(() =>
      document.activeElement?.matches('.cit-tally-btn[data-stance="contrasting"]')
    )
  );
  await ws.locator('.cit-dir-btn[data-dir="references"]').click();
  await ws
    .locator('.cit-card', { hasText: 'Orca: Iteration-Level Scheduling' })
    .waitFor({ state: 'visible' });
  assert.match(await ws.locator('.cit-dir-btn[data-dir="cited_by"]').innerText(), /Cited by \(5\)/);
  await ws.locator('.cit-dir-btn[data-dir="cited_by"]').click();
  await ws.locator('.cit-card').nth(4).waitFor({ state: 'visible' });

  await ws.locator('.cit-facets select[data-facet="section"]').selectOption('Methods');
  assert.equal(await ws.locator('.cit-card').count(), 1);
  await ws.locator('.cit-facets select[data-facet="section"]').selectOption('');
  await ws.locator('.cit-facets select[data-facet="source"]').selectOption('local');
  assert.equal(await ws.locator('.cit-card').count(), 2);
  await ws.locator('.cit-facets input[data-facet="excludeSelf"]').check();
  assert.equal(await ws.locator('.cit-card').count(), 1);
  await ws.locator('.cit-clear-btn').click();
  await ws.locator('.cit-facets select[data-facet="year"]').selectOption('2y');
  assert.equal(await ws.locator('.cit-card').count(), 4);
  await ws.locator('.cit-clear-btn').click();
  await ws.locator('.cit-search-input').fill('prefix-aware');
  assert.equal(await ws.locator('.cit-card').count(), 1);
  await ws.locator('.cit-search-input').fill('');
  await ws.locator('.cit-sort-select').selectOption('contrasting');
  assert.equal(await ws.locator('.cit-card').first().getAttribute('data-stance'), 'contrasting');
  const expBtn = ws.locator('.cit-card[data-stance="contrasting"] .cit-expand-btn');
  await expBtn.focus();
  await page.keyboard.press('Enter');
  assert.equal(await expBtn.getAttribute('aria-expanded'), 'true');
  assert.ok(await ws.evaluate(() => document.activeElement?.matches('.cit-expand-btn')));
  assert.match(
    await ws.locator('.cit-card[data-stance="unclassified"] .cit-no-ctx').innerText(),
    /Context unavailable/
  );
  assert.ok(
    await ws.evaluate(
      () =>
        document.querySelector('.cit-facet-select[data-facet="source"]')!.getBoundingClientRect()
          .width <=
        document.querySelector('.cit-facet-select[data-facet="section"]')!.getBoundingClientRect()
          .width +
          1
    )
  );
}

async function verifySaveReclassifyAndOffline(
  page: Page,
  ws: Locator,
  localDocId: string,
  controls: { setDelay: () => void; release: () => void; setOffline: () => void }
): Promise<void> {
  const saveCard = ws.locator('.cit-card[data-citing-key="s2:ext1"]');
  await saveCard.locator('.cit-import-btn').click();
  await saveCard.locator('.cit-open-btn').waitFor({ state: 'visible' });
  await ws
    .locator('.cit-card[data-citing-key="s2:ext1#1"] .cit-open-btn')
    .waitFor({ state: 'visible' });
  await ws.locator('.cit-tally-btn[data-stance="contrasting"]').click();
  await ws
    .locator(`.cit-reclass-select[data-citing-key="local:${localDocId}:p1"]`)
    .selectOption('supporting');
  await page.waitForFunction(
    () =>
      document.querySelector('.cit-tally-btn[data-stance="supporting"] .cit-tally-count')
        ?.textContent === '2'
  );
  assert.ok(await ws.evaluate(() => document.activeElement?.matches('.cit-clear-btn')));
  await ws.locator('.cit-clear-btn').click();
  assert.equal(
    await ws
      .locator(`.cit-card[data-citing-key="local:${localDocId}:p1"] .cit-manual-tag`)
      .isVisible(),
    true
  );

  controls.setDelay();
  await ws.locator('.cit-reclass-select[data-citing-key="s2:ext1"]').selectOption('supporting');
  await ws.locator('.cit-dir-btn[data-dir="references"]').click();
  await ws
    .locator('.cit-card', { hasText: 'Orca: Iteration-Level Scheduling' })
    .waitFor({ state: 'visible' });
  controls.release();
  await page.waitForTimeout(80);
  assert.equal(
    await ws.locator('.cit-unit[data-unit="statements"]').innerText(),
    'Citation Statements (1)'
  );
  await ws.locator('.cit-dir-btn[data-dir="cited_by"]').click();
  await ws.locator('.cit-card').nth(4).waitFor({ state: 'visible' });

  controls.setOffline();
  await ws.locator('.cit-refresh-btn').click();
  await ws.locator('.cit-banner[data-kind="offline"]').waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.cit-card').count(), 2);
  await ws.locator('.cit-card[data-citing-key="local:pagedattention:p6"] .cit-jump-btn').click();
  await page.locator('#returnWorkspace').waitFor({ state: 'visible' });
  assert.equal((await page.locator('#pageCount').innerText()).trim(), '6 / 16');
  await page.locator('.return-workspace-go').click();
  await ws.locator('.cit-banner[data-kind="offline"]').waitFor({ state: 'visible' });
  await ws.locator('.cit-search-input').fill('nomatch-xyz');
  assert.equal(await ws.locator('.cit-card').count(), 0);
  await ws.locator('.rw-collapse-btn').click();
  await ws.waitFor({ state: 'hidden' });
  await page.locator('.ref-cit-all').click();
  await ws.locator('.cit-card').first().waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.cit-search-input').inputValue(), '');
  assert.equal(await ws.locator('.cit-card').count(), 2);
}

async function verifyResponsiveWorkbench(page: Page, ws: Locator): Promise<void> {
  await page.setViewportSize({ width: 1160, height: 900 });
  await page.waitForFunction(
    () =>
      document.getElementById('researchWorkspace')?.getAttribute('data-rail-collapsed') === 'true'
  );
  assert.ok(await ws.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  const mob = await ws.evaluate(() => {
    const sub = document.querySelector('.cit-subbar')!;
    const cb = document.querySelector('.cit-dir-btn[data-dir="cited_by"]')!.getBoundingClientRect();
    const rf = document
      .querySelector('.cit-dir-btn[data-dir="references"]')!
      .getBoundingClientRect();
    return {
      top: document.querySelector('.cit-body')!.getBoundingClientRect().top,
      ov: document.documentElement.scrollWidth - innerWidth,
      subOv: sub.scrollWidth - sub.clientWidth,
      cbR: cb.right,
      rfR: rf.right
    };
  });
  assert.ok(
    mob.top <= 115 && mob.ov <= 1 && mob.subOv <= 1 && mob.cbR <= 390 && mob.rfR <= 390,
    JSON.stringify(mob)
  );
  await assertMobilePanelTargets(page, '#researchWorkspace');
  await ws.locator('.cit-wb-trigger').click();
  await ws.locator('.cit-wb-picker').waitFor({ state: 'visible' });
  const mobPick = await ws.evaluate(() => {
    const r = document.querySelector('.cit-wb-picker')!.getBoundingClientRect();
    const opts = [...document.querySelectorAll('.cit-wb-picker .pp-opt')].filter(
      o => o.scrollHeight > o.clientHeight + 2
    ).length;
    return {
      l: r.left,
      r: r.right,
      ov: document.documentElement.scrollWidth - innerWidth,
      clip: opts
    };
  });
  assert.ok(
    mobPick.l >= 0 && mobPick.r <= 390 && mobPick.ov <= 1 && mobPick.clip === 0,
    JSON.stringify(mobPick)
  );
  await assertMobilePanelTargets(page, '.cit-wb-picker');
  await page.keyboard.press('Escape');
  await ws.locator('.cit-wb-picker').waitFor({ state: 'hidden' });
  await ws.locator('.cit-filters-toggle').click();
  await ws.locator('.cit-facets').waitFor({ state: 'visible' });
  await assertMobilePanelTargets(page, '.cit-facets');
  await page.keyboard.press('Escape');
  await ws.locator('.cit-facets').waitFor({ state: 'hidden' });

  await page.setViewportSize({ width: 1440, height: 900 });
  await ws.locator('.cit-search-input').fill('nomatch-xyz');
  assert.equal(await ws.locator('.cit-card').count(), 0);
  await ws.locator('.cit-empty .cit-show-all-btn').waitFor({ state: 'visible' });
  await ws.locator('.cit-empty .cit-show-all-btn').click();
  assert.equal(await ws.locator('.cit-card').count(), 2);
}

test('citations workbench tallies, facets, savePaper, delayed reclassify race, offline toggle, and mobile', async ({
  browser,
  dshHost: host
}) => {
  const { ctx, page, assertClean } = await openResearchDesk(browser, host, 'cit-workbench');
  try {
    const yr = new Date().getFullYear();
    const [localDocId] = await seedAbstractPapers(ctx.request, host.origin, [
      adaptiveBlockSeed(yr)
    ]);
    if (!(await page.locator('#rail').isVisible())) {
      await page.locator('#mobileRail').click();
    }
    await page.locator('#refsTab').click();
    await page.locator('.ref-cit-local').waitFor({ state: 'visible' });
    assert.match(await page.locator('.ref-cit-local').innerText(), /★ 1 local/);
    assert.equal(await page.locator('.ref-cit-scite').getAttribute('target'), '_blank');
    assert.equal(await page.locator('.ref-cit-scite').getAttribute('rel'), 'noopener noreferrer');

    const { target, citedStmts, refStmts } = buildCitationFixtures(localDocId, yr);
    let forceOffline = false;
    let delayReclass = false;
    let releaseReclass = () => {};
    await routeRpc(page, {
      'citations.summary': async (_payload, route) => {
        await fulfillJson(route, {
          targetKey: target.targetKey,
          tallies: computeCitationTallies(citedStmts),
          coverage: computeCitationCoverage(citedStmts, { hasCachedExternal: true }),
          sciteUrl: target.sciteUrl,
          hasCachedExternal: true
        });
      },
      'citations.analyze': async (payload, route) => {
        const dir = payload.direction === 'references' ? 'references' : 'cited_by';
        let list: CitationStatement[] = citedStmts;
        if (dir === 'references') {
          list = refStmts;
        } else if (forceOffline) {
          list = citedStmts.filter(s => s.source === 'local');
        }
        await fulfillJson(
          route,
          buildAnalyzeReply(target, list, {
            direction: dir,
            fromCache: !forceOffline,
            offline: forceOffline,
            degraded: forceOffline ? ['s2'] : []
          })
        );
      },
      'citations.reclassify': async (payload, route) => {
        if (delayReclass) {
          delayReclass = false;
          await new Promise<void>(resolve => {
            releaseReclass = resolve;
          });
        }
        await fulfillJson(route, buildReclassifyReply(citedStmts, payload));
      },
      'graph.savePaper': interceptSavePaperAsAbstract()
    });

    const ws = page.locator('#researchWorkspace');
    await verifyFacetsAndFiltering(page, ws, target.sciteUrl);
    await verifySaveReclassifyAndOffline(page, ws, localDocId, {
      setDelay: () => {
        delayReclass = true;
      },
      release: () => releaseReclass(),
      setOffline: () => {
        forceOffline = true;
      }
    });
    await verifyResponsiveWorkbench(page, ws);
    await page.unroute('**/api/paper-reader/action');
    assertClean();
  } finally {
    await ctx.close();
  }
});
