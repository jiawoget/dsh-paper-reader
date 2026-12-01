import assert from 'node:assert/strict';
import type { Locator, Page } from '@playwright/test';
import { test } from './fixtures.js';
import {
  assertBorderContrastBothThemes,
  assertContrast,
  assertDarkSurface,
  measureLocator
} from './helpers/contrast.js';
import { assertReviewColumnDialogA11y } from './helpers/dom-probes.js';
import { DARK_ERROR_SCOPE } from './helpers/extension-dark.js';
import { assertLibraryA11y } from './helpers/library-probes.js';
import { withGuardedContext } from './helpers/tier4.js';

test.use({ dshHostOptions: { modelFixture: true } });

async function verifyInBoundsBothThemes(
  page: Page,
  target: Locator,
  contrastTarget: Locator,
  label: string
): Promise<void> {
  for (const scheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const box = (await target.boundingBox())!;
    assert.ok(
      box.x >= 0 && box.y >= 0 && box.x + box.width <= 1440 && box.y + box.height <= 900,
      `${label} must remain in viewport bounds in ${scheme} mode`
    );
    await assertContrast(contrastTarget, `${label} (${scheme})`, 4.5);
  }
  await page.emulateMedia({ colorScheme: 'dark' });
}

async function verifyLateDialogs(page: Page): Promise<void> {
  await page.locator('#library').click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible' });
  await assertDarkSurface(dialog, 'libraryDialog', 0.08);
  await dialog.getByRole('tab', { name: 'Zotero', exact: true }).click();
  await dialog.locator('.reader-library select').first().waitFor({ state: 'visible' });
  await assertBorderContrastBothThemes(
    page,
    dialog.locator('.reader-library .search').first(),
    'libraryDialog .search'
  );
  await assertBorderContrastBothThemes(
    page,
    dialog.locator('.reader-library select').first(),
    'libraryDialog select'
  );
  await dialog.getByRole('tab', { name: 'On this device', exact: true }).click();
  await assertContrast(
    dialog.locator('.library-row-text strong').first(),
    'libraryDialog row strong',
    4.5
  );
  await dialog.getByRole('button', { name: 'Open web page', exact: true }).click();
  const urlInput = dialog.locator('#library-url');
  await assertDarkSurface(urlInput, '#library-url input', 0.08);
  assert.equal((await measureLocator(urlInput)).colorScheme, 'dark');
  await assertBorderContrastBothThemes(page, urlInput, 'libraryDialog #library-url');
  await urlInput.fill('ftp://invalid.example');
  await dialog.getByRole('button', { name: 'Read article', exact: true }).click();
  const libStatus = dialog.locator('.library-url .library-status');
  await libStatus.waitFor({ state: 'visible' });
  await assertContrast(libStatus, 'libraryDialog invalid URL status', 4.5);
  await assertLibraryA11y(page);
  await page.locator('#closeDialog').click();
  await dialog.waitFor({ state: 'hidden' });

  await page.locator('#more').click();
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await dialog.waitFor({ state: 'visible' });
  await assertDarkSurface(dialog, 'settingsDialog', 0.08);
  const langSelect = dialog.locator('.field select').first();
  await assertDarkSurface(langSelect, 'settingsDialog select', 0.08);
  assert.equal((await measureLocator(langSelect)).colorScheme, 'dark');
  await assertContrast(langSelect, 'settingsDialog select text', 4.5);
  await assertBorderContrastBothThemes(page, langSelect, 'settingsDialog .field select');
  const advanced = dialog.locator('.settings-advanced');
  assert.equal(await advanced.evaluate(el => (el as HTMLDetailsElement).open), false);
  await advanced.locator('summary').click();
  await assertBorderContrastBothThemes(
    page,
    dialog.locator('.field input').first(),
    'settingsDialog .field input'
  );
  assert.ok(
    (await dialog.getByRole('button', { name: 'Save connections', exact: true }).boundingBox())!.y <
      860
  );
  for (const tab of ['Obsidian', 'Zotero']) {
    await dialog.getByRole('tab', { name: tab, exact: true }).click();
  }
  await page.locator('#closeDialog').click();
  await dialog.waitFor({ state: 'hidden' });

  await page.locator('#more').click();
  await page.getByRole('button', { name: 'Vocabulary and history', exact: true }).click();
  await dialog.waitFor({ state: 'visible' });
  await assertDarkSurface(dialog, 'collectionsDialog', 0.08);
  await assertContrast(dialog.locator('h2'), 'collectionsDialog h2', 4.5);
  await assertBorderContrastBothThemes(
    page,
    dialog.locator('.search').first(),
    'collectionsDialog .search'
  );
  await page.locator('#closeDialog').click();
  await dialog.waitFor({ state: 'hidden' });
}

async function verifyPdfCapturePopoversAndPins(page: Page): Promise<void> {
  const sheetStyle = await page.locator('#original .pdf-sheet').evaluate(el => ({
    bg: getComputedStyle(el).backgroundColor,
    scheme: getComputedStyle(el).colorScheme
  }));
  assert.equal(
    sheetStyle.bg,
    'rgb(255, 255, 255)',
    '.pdf-sheet must stay white paper in dark mode'
  );
  assert.equal(sheetStyle.scheme, 'light', '.pdf-sheet must keep color-scheme: light');

  await page.locator('#captureRegion').click();
  const captureSurface = page.locator('#original .pdf-capture-surface');
  await captureSurface.waitFor({ state: 'visible' });
  const capBox = (await captureSurface.boundingBox())!;
  await page.mouse.move(capBox.x + 80, capBox.y + 80);
  await page.mouse.down();
  await page.mouse.move(capBox.x + 220, capBox.y + 170, { steps: 6 });
  await page.mouse.up();
  const capActions = page.locator('.pdf-capture-actions');
  await capActions.waitFor({ state: 'visible' });
  await assertDarkSurface(capActions, '.pdf-capture-actions', 0.08);
  await assertContrast(capActions.locator('.btn').first(), '.pdf-capture-actions .btn', 4.5);
  await page.keyboard.press('Escape');

  await page.locator('#pageCount').click();
  await assertBorderContrastBothThemes(page, page.locator('#pageJump input'), '#pageJump input');
  await page.locator('#pageNumber').fill('1');
  await page.locator('#pageNumber').press('Enter');
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await page.locator('#original .pdf-citation-focus').first().focus();
  const citePreview = page.locator('.citation-preview');
  await citePreview.waitFor({ state: 'visible' });
  await verifyInBoundsBothThemes(page, citePreview, citePreview, '.citation-preview');
  await page.keyboard.press('Escape');

  await page.locator('#pageCount').click();
  await page.locator('#pageNumber').fill('6');
  await page.locator('#pageNumber').press('Enter');
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await page.locator('#placePin').click();
  const fig6 = page.locator('#original .pdf-figure[data-block-id="figure-6"]');
  await fig6.scrollIntoViewIfNeeded();
  const fig6Box = (await fig6.boundingBox())!;
  await page.mouse.click(fig6Box.x + fig6Box.width * 0.2, fig6Box.y + fig6Box.height * 0.35);
  const annPop = page.locator('.annotation-popover');
  await annPop.waitFor({ state: 'visible' });
  await verifyInBoundsBothThemes(page, annPop, annPop.locator('h2'), '.annotation-popover');

  await annPop.getByRole('textbox', { name: 'Comment', exact: true }).fill('First pin');
  await annPop.getByRole('button', { name: 'Save', exact: true }).click();
  if (await annPop.isVisible()) {
    await page.keyboard.press('Escape');
  }
  await annPop.waitFor({ state: 'hidden' });
  await page.locator('#placePin').click();
  await page.mouse.click(fig6Box.x + fig6Box.width * 0.2 + 4, fig6Box.y + fig6Box.height * 0.35);
  await annPop.waitFor({ state: 'visible' });
  await annPop.getByRole('textbox', { name: 'Comment', exact: true }).fill('Second pin');
  await annPop.getByRole('button', { name: 'Save', exact: true }).click();
  if (await annPop.isVisible()) {
    await page.keyboard.press('Escape');
  }
  await annPop.waitFor({ state: 'hidden' });
  await page.locator('#original .annotation-pin[data-count="2"]').click();
  const chooser = page.locator('.annotation-chooser');
  await chooser.waitFor({ state: 'visible' });
  await assertDarkSurface(chooser, '.annotation-chooser', 0.08);
  await assertContrast(chooser.locator('strong'), '.annotation-chooser strong', 4.5);
  await assertContrast(chooser.locator('button').first(), '.annotation-chooser button', 4.5);
  await page.keyboard.press('Escape');
  await chooser.waitFor({ state: 'hidden' });
}

test('Phase 3b: dark dialogs, white PDF paper invariant, capture, popovers, pins & review dialog a11y', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(
    browser,
    {
      tag: 'phase3b-dialogs',
      context: { colorScheme: 'dark', reducedMotion: 'reduce' },
      scope: DARK_ERROR_SCOPE
    },
    async ({ openPage }) => {
      const page = await openPage(dshHost, '?doc=pagedattention&page=6');
      await verifyLateDialogs(page);
      await verifyPdfCapturePopoversAndPins(page);
      await assertReviewColumnDialogA11y(page);
    }
  );
});
