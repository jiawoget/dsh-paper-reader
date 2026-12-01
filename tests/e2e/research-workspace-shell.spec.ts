import assert from 'node:assert/strict';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { assertMobileChromeBudget, assertMobilePanelTargets } from './helpers/dom-probes.js';
import { assertNoZhEnglishLeaks, collectChromeStrings } from './helpers/i18n.js';
import { openResearchDesk } from './helpers/reader.js';
import { mkStmt } from './helpers/research-fixtures.js';
import { fulfillJson, openZhResearchDesk, routeRpc } from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

const EN_VIEWS = [
  'Deep Search',
  'Citation Map',
  'Citations',
  'Review Table',
  'Field Trends',
  'Library Chat'
];
const ZH_VIEWS = ['深度检索', '引文脉络', '引用分析', '文献筛选与提取', '研究趋势', '文献库对话'];

const SMOKE_CITATIONS_REPLY = {
  target: {
    targetKey: 'arxiv:2309.06180',
    docId: 'pagedattention',
    title: 'PagedAttention',
    authors: ['Woosuk Kwon'],
    year: 2023,
    arxivId: '2309.06180',
    sciteUrl: 'https://scite.ai/search?q=PagedAttention'
  },
  direction: 'cited_by',
  tallies: {
    citingPapers: 1,
    citationStatements: 1,
    supporting: 1,
    extending: 0,
    contrasting: 0,
    mentioning: 0,
    unclassified: 0,
    localBackCitations: 1
  },
  statements: [
    mkStmt({
      citingKey: 'local:pagedattention:p6',
      source: 'local',
      citingDocId: 'pagedattention',
      citingPage: 6,
      citingTitle: 'PagedAttention Block Table Evaluation',
      citingAuthors: ['Woosuk Kwon'],
      citingYear: 2024,
      section: 'Methods',
      context: 'PagedAttention organizes KV cache via block table mapping.',
      stance: 'supporting',
      rationale: 'Confirms block table layout.'
    })
  ],
  sciteUrl: 'https://scite.ai/search?q=PagedAttention',
  degraded: [],
  fromCache: false,
  offline: true
};

async function verifyDesktopRailAndLaunchers(page: Page, ws: Locator): Promise<void> {
  assert.equal(await page.locator('#expandResearch').count(), 0);
  assert.equal(
    await page.locator('.topbar #workspaceSwitch .rw-sw-read[aria-pressed="true"]').count(),
    1
  );
  await page.locator('.topbar #workspaceSwitch .rw-sw-research').click();
  await ws.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#reader').isVisible(), false);
  assert.equal(await ws.locator('[role="tablist"]').count(), 0);
  assert.deepEqual(
    (await ws.locator('.rw-nav-btn .rw-label').allTextContents()).map(s => s.trim()),
    EN_VIEWS
  );
  assert.equal(
    await ws.locator('.rw-nav-btn[aria-current="page"]').getAttribute('data-view'),
    'deep-search'
  );
  assert.ok(Math.abs((await ws.locator('.rw-rail').boundingBox())!.width - 220) <= 2);
  assert.ok(
    await ws
      .locator('.rw-collapse-btn .rw-label')
      .evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth)
  );
  for (const denseId of ['citation-map', 'review-table', 'field-trends']) {
    await ws.locator(`.rw-nav-btn[data-view="${denseId}"]`).click();
    assert.equal(await ws.getAttribute('data-rail-collapsed'), 'true');
    const collapsed = await ws.evaluate(() => ({
      rail: document.querySelector('.rw-rail')!.getBoundingClientRect().width,
      labels: [...document.querySelectorAll('.rw-nav-btn .rw-label')].filter(
        el => getComputedStyle(el).display !== 'none'
      ).length,
      svgs: document.querySelectorAll('.rw-nav-btn svg').length
    }));
    assert.ok(Math.abs(collapsed.rail - 52) <= 2 && collapsed.labels === 0 && collapsed.svgs === 6);
  }

  await page.setViewportSize({ width: 1160, height: 900 });
  await ws.locator('.rw-nav-btn[data-view="deep-search"]').click();
  assert.equal(await ws.getAttribute('data-rail-collapsed'), 'true');
  const mainW = (await ws.locator('.rw-main').boundingBox())!.width;
  await ws.locator('.rw-rail-toggle').click();
  assert.equal(await ws.getAttribute('data-rail-overlay'), 'open');
  assert.ok(Math.abs((await ws.locator('.rw-rail').boundingBox())!.width - 220) <= 2);
  assert.ok(Math.abs((await ws.locator('.rw-main').boundingBox())!.width - mainW) <= 1);
  assert.ok(
    await ws
      .locator('.rw-collapse-btn .rw-label')
      .evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth)
  );
  await page.keyboard.press('Escape');
  assert.equal(await ws.getAttribute('data-rail-overlay'), 'closed');
  assert.equal(await ws.isVisible(), true);
  await page.keyboard.press('Escape');
  await ws.waitFor({ state: 'hidden' });
  assert.equal((await page.locator('#pageCount').innerText()).trim(), '5 / 16');

  await page.locator('#more').click();
  await page.locator('#menu').waitFor({ state: 'visible' });
  await page.keyboard.press('Control+Shift+R');
  await ws.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#menu').isVisible(), false);
  await page.keyboard.press('Control+Shift+R');
  await ws.waitFor({ state: 'hidden' });
  await page.locator('#library').click();
  await page.locator('.library-workspace-btn').click();
  await ws.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#dialog').isVisible(), false);
}

async function verifyCitationsSmokeAndMobile(page: Page, ws: Locator): Promise<void> {
  await routeRpc(page, {
    'citations.analyze': async (_payload, route) => {
      await fulfillJson(route, SMOKE_CITATIONS_REPLY);
    }
  });
  await ws.locator('.rw-nav-btn[data-view="citations"]').click();
  await ws.locator('.cit-search-input').fill('block table');
  const hit6 = ws.locator('.cit-jump-btn', { hasText: 'p. 6' }).first();
  await hit6.waitFor({ state: 'visible', timeout: 15_000 });
  await hit6.click();
  await page.locator('.topbar #returnWorkspace').waitFor({ state: 'visible' });
  assert.equal((await page.locator('#pageCount').innerText()).trim(), '6 / 16');
  assert.match(await page.locator('.return-workspace-go').innerText(), /Citations/);
  assert.equal(await page.locator('#jumpBack').isEnabled(), true);
  await page.locator('#jumpBack').click();
  await page.waitForFunction(
    () => document.getElementById('pageCount')?.textContent?.trim() === '5 / 16'
  );
  await page.locator('#jumpForward').click();
  await page.waitForFunction(
    () => document.getElementById('pageCount')?.textContent?.trim() === '6 / 16'
  );
  await page.locator('.return-workspace-go').click();
  await ws.waitFor({ state: 'visible' });
  assert.equal(await ws.locator('.cit-search-input').inputValue(), 'block table');
  assert.ok((await ws.locator('.cit-card').count()) >= 1);
  await hit6.click();
  await page.locator('.topbar #returnWorkspace').waitFor({ state: 'visible' });
  await page.locator('.return-workspace-close').click();
  await page.locator('#returnWorkspace').waitFor({ state: 'hidden' });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(120);
  await page.keyboard.press('Control+Shift+R');
  await ws.waitFor({ state: 'visible' });
  const mob = await ws.evaluate(() => ({
    barH: document.querySelector('.rw-mobile-bar')!.getBoundingClientRect().height,
    ov: document.documentElement.scrollWidth - innerWidth
  }));
  assert.ok(mob.barH <= 56 && mob.barH / 844 <= 0.18 && mob.ov <= 1, JSON.stringify(mob));
  await assertMobilePanelTargets(page, '#researchWorkspace');
  await ws.locator('.rw-mobile-select').selectOption('citations');
  await ws.locator('.cit-jump-btn', { hasText: 'p. 6' }).first().click();
  await page.locator('.topbar #returnWorkspace').waitFor({ state: 'visible' });
  const pillFit = await page.evaluate(() => {
    const go = document.querySelector('.return-workspace-go')!;
    const pill = document.getElementById('returnWorkspace')!;
    const bar = document.getElementById('mobileBar')!;
    return {
      sw: go.scrollWidth,
      cw: go.clientWidth,
      h: go.getBoundingClientRect().height,
      clear: pill.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top,
      ov: document.documentElement.scrollWidth - innerWidth
    };
  });
  assert.ok(
    pillFit.sw <= pillFit.cw && pillFit.h >= 44 && pillFit.clear && pillFit.ov <= 1,
    JSON.stringify(pillFit)
  );
  await page.locator('.return-workspace-go').click();
  await ws.waitFor({ state: 'visible' });
  await ws.locator('.rw-mobile-collapse').click();
  await ws.waitFor({ state: 'hidden' });
  await assertMobileChromeBudget(page, 844);
  await page.unroute('**/api/paper-reader/action');
}

async function verifyAcademicApisSettings(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#more').click();
  await page.locator('#menu').getByRole('button', { name: 'Connections', exact: true }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('tab', { name: 'Academic APIs', exact: true }).click();
  const saveBtnBox = (await dlg
    .getByRole('button', { name: 'Save connections', exact: true })
    .boundingBox())!;
  assert.ok(saveBtnBox.y + saveBtnBox.height <= 900);
  await dlg.getByLabel('OpenAlex email (polite pool)').fill('researcher@example.edu');
  await dlg.getByLabel('OpenAlex API key').fill('oa-secret-test');
  await dlg.getByRole('button', { name: 'Save connections', exact: true }).click();
  await dlg.waitFor({ state: 'hidden' });
  await page.locator('#more').click();
  await page.locator('#menu').getByRole('button', { name: 'Connections', exact: true }).click();
  await dlg.getByRole('tab', { name: 'Academic APIs', exact: true }).click();
  assert.equal(
    await dlg.getByLabel('OpenAlex email (polite pool)').inputValue(),
    'researcher@example.edu'
  );
  assert.equal(await dlg.getByLabel('OpenAlex API key').inputValue(), '');
  assert.equal(await dlg.getByLabel('OpenAlex API key').getAttribute('placeholder'), 'Key saved');
  await page.locator('#closeDialog').click();
}

async function verifyZhWorkspaceSixViews(zhPage: Page): Promise<void> {
  await zhPage.locator('#mobileRail').click();
  await zhPage.locator('#refsTab').click();
  assert.deepEqual(await zhPage.locator('.ref-graph-actions button').allInnerTexts(), [
    'Earlier',
    'Later',
    'Similar'
  ]);
  assertNoZhEnglishLeaks(
    await collectChromeStrings(zhPage, '.ref-byline'),
    'zh-CN Reference triggers'
  );
  await zhPage.keyboard.press('Control+Shift+R');
  await zhPage.locator('#researchWorkspace').waitFor({ state: 'visible' });
  assert.deepEqual(
    (await zhPage.locator('.rw-nav-btn .rw-label').allTextContents()).map(s => s.trim()),
    ZH_VIEWS
  );
  assert.ok(
    await zhPage
      .locator('.rw-collapse-btn .rw-label')
      .evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth)
  );
  await expect(zhPage.locator('.ds-example-chip')).toHaveCount(1);
  await zhPage.locator('.ds-wl-btn').click();
  await zhPage.locator('.wl-drawer').waitFor({ state: 'visible' });
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Deep Search & Watchlist', [
    'clarify',
    'watchlist'
  ]);
  await zhPage.keyboard.press('Escape');
  await zhPage.locator('.wl-drawer').waitFor({ state: 'hidden' });
  await zhPage.locator('.rw-nav-btn[data-view="citations"]').click();
  assertNoZhEnglishLeaks(
    await collectChromeStrings(
      zhPage,
      '.cit-title, .cit-byline, .cit-wb-title, .cit-recent-chip, .cit-card-title, .cit-meta-text, .cit-ctx-text, .cit-rationale'
    ),
    'zh-CN Citations'
  );
  await zhPage.locator('.rw-nav-btn[data-view="citation-map"]').click();
  assertNoZhEnglishLeaks(
    await collectChromeStrings(
      zhPage,
      '.cm-seed-pill, .cm-seed-picker, .cm-crumb, .cm-row-title, .cm-row-meta'
    ),
    'zh-CN Citation Map'
  );
  await zhPage.locator('.rw-nav-btn[data-view="field-trends"]').click();
  assertNoZhEnglishLeaks(
    await collectChromeStrings(zhPage, '.ft-starter-chip, .ft-topic-name'),
    'zh-CN Field Trends'
  );
  await zhPage.locator('.rw-nav-btn[data-view="library-chat"]').click();
  await zhPage.locator('.lc-scope-pane').waitFor({ state: 'visible' });
  const zhLc = await collectChromeStrings(
    zhPage,
    '.lc-doc-open, .lc-check, .lc-group-name, .question-model-trigger'
  );
  assertNoZhEnglishLeaks(zhLc, 'zh-CN Library Chat');
  assert.equal(
    zhLc.some(s => /全库\s*Copilot|摘要存根|筛抽矩阵|纳排筛选/.test(s.text)),
    false
  );
  await zhPage.locator('.rw-nav-btn[data-view="review-table"]').click();
  await zhPage.locator('.rt-srow').first().waitFor({ state: 'visible' });
  assert.equal(
    await zhPage.locator('.rt-step-btn[data-step="screening"]').getAttribute('aria-pressed'),
    'true'
  );
  await zhPage.locator('.rt-step-btn[data-step="extraction"]').click();
  await zhPage.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  await zhPage.locator('.rt-grid').waitFor({ state: 'visible' });
  await zhPage.locator('.rt-add-col-btn').click();
  await zhPage.locator('.rt-col-picker').waitFor({ state: 'visible' });
  const zhRt = await collectChromeStrings(
    zhPage,
    '.rt-paper-title, .rt-paper-meta, .rt-cell-val, .rt-mcard-v, .rt-col-label, .question-model-trigger'
  );
  assertNoZhEnglishLeaks(zhRt, 'zh-CN Review Table', [
    'screening',
    'extraction',
    'pico',
    'pilot',
    'evidence',
    'verified',
    'unverified',
    'throughput'
  ]);
  assert.equal(
    zhRt.some(s => /纳排筛选|筛抽矩阵|摘要存根|全库\s*Copilot/.test(s.text)),
    false
  );
}

test('research workspace shell, rail collapse, mobile budget, academic APIs, and zh-CN audit', async ({
  browser,
  dshHost: host
}) => {
  const en = await openResearchDesk(browser, host, 'rw-shell-en');
  try {
    const ws = en.page.locator('#researchWorkspace');
    await verifyDesktopRailAndLaunchers(en.page, ws);
    await verifyCitationsSmokeAndMobile(en.page, ws);
    await verifyAcademicApisSettings(en.page);
    en.assertClean();
  } finally {
    await en.ctx.close();
  }
  const zh = await openZhResearchDesk(browser, host, 'rw-shell-zh');
  try {
    await verifyZhWorkspaceSixViews(zh.page);
    zh.assertClean();
  } finally {
    await zh.ctx.close();
  }
});
