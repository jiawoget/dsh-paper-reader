import assert from 'node:assert/strict';
import { test } from './fixtures.js';
import { assertNoZhEnglishLeaks, collectChromeStrings } from './helpers/i18n.js';
import { buildCitationFixtures } from './helpers/research-fixtures.js';
import {
  buildAnalyzeReply,
  fulfillJson,
  openZhResearchDesk,
  routeRpc
} from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

test('zh-CN Citations Workbench and Review Table Triage zero English/slop leaks', async ({
  browser,
  dshHost: host
}) => {
  const { ctx, page: zhPage, assertClean } = await openZhResearchDesk(browser, host, 'cit-zh');
  try {
    const { target, citedStmts } = buildCitationFixtures('local-adaptive');
    await routeRpc(zhPage, {
      'citations.analyze': async (_payload, route) => {
        await fulfillJson(route, buildAnalyzeReply(target, citedStmts, { offline: true }));
      },
      'graph.search': async (_payload, route) => {
        await fulfillJson(route, { papers: [], degraded: ['openalex'] });
      }
    });

    await zhPage.locator('#mobileRail').click();
    await zhPage.locator('#refsTab').click();
    await zhPage.locator('.ref-cit-all').click();
    await zhPage.locator('.cit-card').first().waitFor({ state: 'visible' });
    await zhPage.locator('.cit-wb-trigger').click();
    await zhPage.locator('.cit-wb-search').fill('rate-limited');
    await zhPage.locator('.cit-wb-picker .pp-ext-note').waitFor({ state: 'visible' });
    assert.equal(
      await zhPage.locator('.cit-wb-picker .pp-current-btn').innerText(),
      '当前精读文献'
    );
    const zhItems = await collectChromeStrings(
      zhPage,
      '.cit-title, .cit-byline, .cit-wb-title, .cit-recent-chip, .pp-current-btn, .cit-card-title, .cit-meta-text, .cit-ctx-text, .cit-rationale'
    );
    assertNoZhEnglishLeaks(zhItems, 'zh-CN Citations View');
    assert.equal(
      zhItems.some(s => /智能引用大卡|摘要存根|纳排筛选/.test(s.text)),
      false
    );
    assert.deepEqual(
      await zhPage.locator('.cit-facets select[data-facet="section"] option').allInnerTexts(),
      ['全部', 'Introduction', 'Methods', 'Results', 'Discussion', '未知']
    );

    await zhPage.locator('.rw-nav-btn[data-view="review-table"]').click();
    await zhPage.locator('.rt-step-btn[data-step="extraction"]').click();
    await zhPage.locator('.rt-seg-btn[data-extract-scope="all"]').click();
    await zhPage.locator('.rt-grid').waitFor({ state: 'visible' });
    await zhPage.locator('.rt-topic-in').fill('PagedAttention');
    await zhPage.locator('.rt-grid tbody .rt-check').first().click();
    const zhRt = await collectChromeStrings(
      zhPage,
      '.rt-paper-title, .rt-paper-meta, .rt-cell-val, .rt-mcard-v, .rt-col-label, .rt-tag-filter option, .question-model-trigger'
    );
    assertNoZhEnglishLeaks(zhRt, 'zh-CN Review Table Triage', [
      'pilot',
      'screening',
      'extraction',
      'evidence'
    ]);
    await zhPage.unroute('**/api/paper-reader/action');
    assertClean();
  } finally {
    await ctx.close();
  }
});
