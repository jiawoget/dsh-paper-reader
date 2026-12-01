import assert from 'node:assert/strict';
import type { Page } from '@playwright/test';
import { until } from './extension-controls.js';
import { test } from './fixtures.js';
import {
  assertBorderContrastBothThemes,
  assertContrast,
  assertDarkSurface,
  measureLocator
} from './helpers/contrast.js';
import { assertMobileChromeBudget, inspectTranslatedBlocks } from './helpers/dom-probes.js';
import { DARK_ERROR_SCOPE } from './helpers/extension-dark.js';
import { withSampleTranslator } from './helpers/fixtures.js';
import { withGuardedContext } from './helpers/tier4.js';

test.use({ dshHostOptions: { modelFixture: true } });

async function verifyBilingualCardAndDrafts(page: Page, origin: string): Promise<void> {
  // INVARIANT: Seed Page 6 translations via sample translator so this isolated spec does not
  // depend on Phase 3's cached disk state, then restore host settings so modelFixture handles chat.
  await withSampleTranslator(page, origin, 'dark-a11y-p6-zh', async () => {
    await page.getByRole('button', { name: 'Bilingual', exact: true }).click();
    await page.getByLabel('Translation scope').selectOption('page');
    await page.locator('#translated .pdf-translated-text').first().waitFor({ state: 'visible' });
    await page
      .locator('#translated .pdf-translated-text[data-block-id="p6-b2"]')
      .waitFor({ state: 'visible' });
  });
  await assertBorderContrastBothThemes(
    page,
    page.locator('#translationMode'),
    '#translationMode select'
  );
  const translatedBlock = page.locator('#translated .pdf-translated-text[data-block-id="p6-b2"]');
  await translatedBlock.waitFor({ state: 'visible' });
  await translatedBlock.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const text = walker.nextNode() as Text | null;
    if (!text || text.data.length < 4) {
      throw new Error('Missing translated text node');
    }
    document.getSelection()!.setBaseAndExtent(text, 0, text, Math.min(20, text.data.length));
    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  });
  const card = page.locator('#card');
  await card.waitFor({ state: 'visible' });
  await assertDarkSurface(card, 'bilingual #card', 0.08);
  await assertContrast(
    card.locator('.selection-excerpt blockquote'),
    '#card .selection-excerpt blockquote',
    4.5
  );
  await card.locator('.selection-counterpart > summary').click();
  await assertContrast(
    card.locator('.selection-counterpart .meaning'),
    '#card .selection-counterpart .meaning',
    4.5
  );
  await card.locator('.selection-chat-action').click();
  const chatStarter = card.locator('.chat-starter').first();
  await chatStarter.waitFor({ state: 'visible' });
  await assertDarkSurface(chatStarter, '#card .chat-starter', 0.08);
  await assertContrast(chatStarter, '#card .chat-starter', 4.5);
  const composer = card.locator('.chat-composer textarea');
  await assertBorderContrastBothThemes(page, composer, '#card .chat-composer textarea');

  await composer.fill('Summarize the KV block mapping.');
  await composer.press('Enter');
  const firstAnswer = card.locator('.selection-answer').first();
  await firstAnswer.waitFor({ state: 'visible' });
  await composer.fill('Unsent draft on memory fragmentation.');
  await firstAnswer.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const text = walker.nextNode() as Text | null;
    if (!text || text.data.trim().length < 4) {
      throw new Error('Missing answer text node for follow-up quote');
    }
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, Math.min(11, text.data.length));
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await card
    .getByRole('group', { name: 'Selected answer text' })
    .getByRole('button', { name: 'Ask follow-up', exact: true })
    .click();
  const chatDrafts = card.locator('select.chat-drafts');
  await chatDrafts.waitFor({ state: 'visible' });
  await assertDarkSurface(chatDrafts, '#card select.chat-drafts', 0.08);
  assert.equal((await measureLocator(chatDrafts)).colorScheme, 'dark');
  await assertContrast(chatDrafts, '#card select.chat-drafts text (dark)', 4.5);
  await assertBorderContrastBothThemes(page, chatDrafts, '#card select.chat-drafts');
  await page.emulateMedia({ colorScheme: 'light' });
  try {
    await assertContrast(chatDrafts, '#card select.chat-drafts text (light)', 4.5);
  } finally {
    await page.emulateMedia({ colorScheme: 'dark' });
  }
  await page.keyboard.press('Escape');
  if (await card.isVisible()) {
    await page.keyboard.press('Escape');
  }
  await card.waitFor({ state: 'hidden' });
}

async function verifyPage1Monotonicity(page: Page, origin: string): Promise<void> {
  await withSampleTranslator(page, origin, 'dark-a11y-p1-zh', async () => {
    await page.goto(origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=1');
    await page.locator('#loading').waitFor({ state: 'hidden' });
    if (!(await page.locator('#rail').isVisible())) {
      await page.locator('#mobileRail').click();
      await page.locator('#rail').waitFor({ state: 'visible' });
    }
    await page.getByLabel('Translation scope').selectOption('page');
    const p1BodyIds = ['p1-b6', 'p1-b8', 'p1-b12', 'p1-b13'] as const;
    const checkP1 = async (label: string) => {
      await until(async () => {
        const byId = new Map(
          (await inspectTranslatedBlocks(page)).bodySizes.map(b => [b.id, b.visualFont])
        );
        return p1BodyIds.every(id => (byId.get(id) ?? 0) >= 11.5);
      }, `Page 1 1440x900 bilingual + ${label} body paragraphs must reach >= 11.5px visual font`);
      const m = await inspectTranslatedBlocks(page);
      assert.equal(m.overlaps, 0, `Page 1 bilingual + ${label} must have 0 overlaps`);
      assert.ok(
        m.pageOverflow <= 1,
        `Page 1 bilingual + ${label} overflow must be <= 1px, got ${m.pageOverflow}px`
      );
      return new Map(m.bodySizes.map(b => [b.id, b.visualFont]));
    };
    const openById = await checkP1('open rail');
    await page.locator('#closeRail').click();
    await until(
      async () =>
        page
          .locator('#translated .pdf-sheet')
          .evaluate(el => el.getBoundingClientRect().width > 640),
      'Closing #rail at 1440x900 should widen translated sheet past 640px'
    );
    const closedById = await checkP1('closed rail');
    for (const id of p1BodyIds) {
      const before = openById.get(id)!;
      const after = closedById.get(id)!;
      assert.ok(
        after >= 11.5,
        `Page 1 ${id} with #rail closed must be >= 11.5px, got ${after.toFixed(2)}px`
      );
      assert.ok(
        after >= before - 0.1,
        `Closing #rail must not shrink Page 1 ${id} (${before.toFixed(2)}px -> ${after.toFixed(2)}px)`
      );
    }
  });
}

async function verifyWidenedZoomAndMobile(page: Page): Promise<void> {
  await page.locator('#mobileRail').click();
  await page.locator('#rail').waitFor({ state: 'visible' });
  await page.locator('#pageCount').click();
  await page.locator('#pageNumber').fill('6');
  await page.locator('#pageNumber').press('Enter');
  await page.locator('#loading').waitFor({ state: 'hidden' });

  await page.locator('#notesSplit').focus();
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Shift+ArrowLeft');
  }
  await until(
    async () => (await inspectTranslatedBlocks(page)).railWidth >= 420,
    'Sidebar did not widen to >= 420px'
  );
  await until(async () => {
    const m = await inspectTranslatedBlocks(page);
    return m.bodySizes.length > 0 && m.bodySizes.every(b => b.visualFont >= 11.5);
  }, 'Widened sidebar bilingual translated body blocks must keep >= 11.5px visual font floor');
  const widened = await inspectTranslatedBlocks(page);
  assert.equal(widened.overlaps, 0, 'Translated blocks must not overlap with widened sidebar');
  assert.ok(
    widened.pageOverflow <= 1,
    `Zero horizontal overflow expected with widened sidebar, got ${widened.pageOverflow}px`
  );
  assert.ok(
    widened.bodySizes
      .filter(b => b.scrollOverflows)
      .every(b => b.needsScroll && b.overflowY === 'auto'),
    'Overflowing translated blocks must enable .needs-scroll with overflow-y: auto'
  );

  await page.locator('#zoom').selectOption('2');
  await until(
    async () =>
      page.evaluate(() => {
        const s = document.getElementById('paperScroll')!;
        return s.scrollWidth > s.clientWidth + 10;
      }),
    '200% zoom should make #paperScroll scrollable'
  );
  const zoomCheck = await page.evaluate(() => {
    const topbar = document.querySelector('.topbar')!.getBoundingClientRect();
    const rail = document.getElementById('rail')!.getBoundingClientRect();
    return {
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      topbarOk: topbar.right <= window.innerWidth + 1 && topbar.top >= 0,
      railOk: rail.right <= window.innerWidth + 1 && rail.width >= 200
    };
  });
  assert.ok(
    zoomCheck.docOverflow <= 1,
    `200% zoom must not overflow document width (got ${zoomCheck.docOverflow})`
  );
  assert.ok(zoomCheck.topbarOk && zoomCheck.railOk, '200% zoom must not clip topbar or sidebar');

  await page.locator('#zoom').selectOption('1');
  await page.locator('#closeRail').click();
  await page.locator('#originalMode').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await assertMobileChromeBudget(page, 844);
  await assertDarkSurface(page.locator('.topbar'), 'mobile dark .topbar', 0.08);
  await assertDarkSurface(page.locator('#mobileBar'), 'mobile dark #mobileBar', 0.08);
  await assertContrast(page.locator('#docTitle'), 'mobile dark #docTitle', 4.5);
  await assertContrast(page.locator('#pageCount'), 'mobile dark #pageCount', 4.5);
  await page.emulateMedia({ colorScheme: 'light' });
  await assertContrast(page.locator('#docTitle'), 'mobile light #docTitle', 4.5);
  await assertContrast(page.locator('#pageCount'), 'mobile light #pageCount', 4.5);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.locator('#more').click();
  for (const name of ['Add page note', 'Read text']) {
    const box = (await page
      .locator('#menu')
      .getByRole('button', { name, exact: true })
      .boundingBox())!;
    assert.ok(box.height >= 44, `Mobile #menu ${name} height ${box.height} < 44`);
  }
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  const mobileDialog = page.getByRole('dialog');
  await mobileDialog.waitFor({ state: 'visible' });
  const closeDialogBox = (await page.locator('#closeDialog').boundingBox())!;
  assert.ok(
    closeDialogBox.width >= 44 && closeDialogBox.height >= 44,
    `Mobile #closeDialog must meet 44x44px touch target, got ${closeDialogBox.width}x${closeDialogBox.height}`
  );
  await page.locator('#closeDialog').click();
  await mobileDialog.waitFor({ state: 'hidden' });
}

test('Phase 5: bilingual #card drafts, breakpoints, 1440px floor, widened rail, 200% zoom & 390px mobile dark', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(
    browser,
    { tag: 'phase5-layout', context: { colorScheme: 'dark' }, scope: DARK_ERROR_SCOPE },
    async ({ openPage }) => {
      const page = await openPage(dshHost, '?doc=pagedattention&page=6');
      await verifyBilingualCardAndDrafts(page, dshHost.origin);

      await page.locator('#mobileRail').click();
      await page.locator('#rail').waitFor({ state: 'visible' });
      for (const width of [1381, 1380, 1280, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        const sweep = await page.evaluate(() => ({
          size: parseFloat(getComputedStyle(document.querySelector('.notebook-status')!).fontSize),
          clip:
            document.querySelector<HTMLElement>('.rail-head [role="tablist"]')!.scrollWidth -
            document.querySelector<HTMLElement>('.rail-head [role="tablist"]')!.clientWidth
        }));
        assert.ok(
          sweep.size >= 12 && sweep.clip <= 1,
          `Sweep failed at ${width}px: ${JSON.stringify(sweep)}`
        );
      }

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByLabel('Translation scope').selectOption('page');
      await until(async () => {
        const m = await inspectTranslatedBlocks(page);
        return m.bodySizes.length > 0 && m.bodySizes.every(b => b.visualFont >= 11.5);
      }, '1440px bilingual + open sidebar translated body blocks must reach >= 11.5px visual font floor');
      const openMetrics = await inspectTranslatedBlocks(page);
      assert.equal(
        openMetrics.overlaps,
        0,
        'Translated blocks must not overlap at 1440px bilingual + open sidebar'
      );
      assert.ok(
        openMetrics.pageOverflow <= 1,
        `Zero horizontal overflow expected at 1440px, got ${openMetrics.pageOverflow}px`
      );

      await verifyPage1Monotonicity(page, dshHost.origin);
      await verifyWidenedZoomAndMobile(page);
    }
  );
});
