import assert from 'node:assert/strict';
import { chromium, type Browser } from '@playwright/test';
import { withHost, type HostFixture } from '../tests/e2e/host.js';
import { openReaderPage } from '../tests/e2e/helpers/reader.js';
import {
  assertDesktopChromeCraft,
  assertMobileChromeBudget,
  assertMobilePanelTargets
} from '../tests/e2e/helpers/dom-probes.js';

async function checkSkinTheme(
  browser: Browser,
  host: HostFixture,
  skin: 'ink' | 'classic',
  colorScheme: 'light' | 'dark'
): Promise<void> {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme,
    locale: 'en-US'
  });
  await ctx.addInitScript(id => localStorage.setItem('reader.skin', id), skin);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  try {
    const page = await openReaderPage(ctx, host, '?doc=pagedattention&page=6', {
      tag: `ux-smoke-${skin}-${colorScheme}`,
      scope: { allowZotero503: true },
      pageErrors,
      consoleErrors
    });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.skin), skin);
    const inkDomCount = await page.locator('.ink-folio, .ink-thread, .ink-place').count();
    if (skin === 'classic') {
      assert.equal(inkDomCount, 0, `Classic skin (${colorScheme}) leaked ink DOM nodes`);
    } else {
      assert.ok(inkDomCount > 0, `Blue Ink skin (${colorScheme}) did not mount folio/thread`);
    }
    await assertDesktopChromeCraft(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(120);
    await assertMobileChromeBudget(page, 844);
    await page.locator('#mobileRail').click();
    await page.locator('#rail').waitFor({ state: 'visible' });
    await assertMobilePanelTargets(page, '#rail');
    await page.locator('#closeRail').click();
    await page.locator('#rail').waitFor({ state: 'hidden' });
    await page.locator('#more').click();
    await page.locator('#menu').waitFor({ state: 'visible' });
    await assertMobilePanelTargets(page, '#menu');
    assert.equal(
      await page
        .locator(`#menu .menu-skin-option[data-skin-id="${skin}"]`)
        .getAttribute('aria-checked'),
      'true'
    );
    await page.locator('#menu').getByRole('button', { name: 'Connections', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'visible' });
    await assertMobilePanelTargets(page, '#dialog');
    assert.deepEqual(
      pageErrors,
      [],
      `Page errors (${skin}/${colorScheme}): ${pageErrors.join('; ')}`
    );
    assert.deepEqual(
      consoleErrors,
      [],
      `Console errors (${skin}/${colorScheme}): ${consoleErrors.join('; ')}`
    );
  } finally {
    await ctx.close();
  }
}

async function run(): Promise<void> {
  const started = Date.now();
  await withHost(async host => {
    const browser = await chromium.launch({ executablePath: host.executable, headless: true });
    try {
      for (const skin of ['ink', 'classic'] as const) {
        await Promise.all(
          ['light', 'dark'].map(scheme =>
            checkSkinTheme(browser, host, skin, scheme as 'light' | 'dark')
          )
        );
      }
    } finally {
      await browser.close();
    }
  });
  console.log(
    `PASS ux-smoke (ink + classic, desktop 1024-1440px + mobile 390x844 light/dark) in ${((Date.now() - started) / 1000).toFixed(1)}s`
  );
}

run().catch(error => {
  console.error(error);
  process.exit(1);
});
