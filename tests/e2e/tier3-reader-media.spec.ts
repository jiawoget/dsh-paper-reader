import assert from 'node:assert/strict';
import type { Page } from '@playwright/test';
import { until } from './extension-controls.js';
import { test } from './fixtures.js';
import { assertDarkAndContrast } from './helpers/contrast.js';
import { inspectTranslatedBlocks } from './helpers/dom-probes.js';
import { startVersatileLlmFixture } from './helpers/fixtures.js';
import { rpc } from './helpers/reader.js';
import { configureLlm, waitForAutoIndex, withGuardedContext } from './helpers/tier4.js';
import { dragBox } from './selection-gestures.js';

let llm: Awaited<ReturnType<typeof startVersatileLlmFixture>>;

test.beforeAll(async () => {
  llm = await startVersatileLlmFixture('tier3-llm-fixture');
});

test.afterAll(async () => {
  await llm.close();
});

async function verifyDocSearchAndLinks(page: Page): Promise<void> {
  const internalLink = page
    .locator('#original .pdf-link-internal[data-link-kind="internal"]')
    .first();
  await internalLink.waitFor();
  await internalLink.click();
  await page.waitForFunction(() => document.getElementById('pageCount')?.textContent !== '6 / 16');
  await page.locator('#jumpBack').click();
  await page.waitForFunction(() => document.getElementById('pageCount')?.textContent === '6 / 16');

  await page.locator('#paperScroll').focus();
  await page.keyboard.press('Control+f');
  const searchInput = page.locator('#docSearch .doc-search-input');
  await searchInput.waitFor({ state: 'visible' });
  await assertDarkAndContrast(searchInput, 'T3-10 dark docSearch input', 0.12, 4.5);
  await searchInput.fill('LLaMA-13B');
  await page.locator('#docSearchResults .doc-search-hit').first().waitFor({ state: 'visible' });
  await searchInput.press('Enter');
  await page.waitForFunction(() => document.getElementById('pageCount')?.textContent === '12 / 16');
  assert.equal(await page.locator('#docSearch .doc-search-count').textContent(), '1 / 1');
  await page.waitForFunction(
    () =>
      (CSS.highlights.get('paper-find-current')?.size ?? 0) > 0 &&
      (CSS.highlights.get('paper-find-matches')?.size ?? 0) > 0
  );
  await page.locator('#paperScroll').focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForFunction(() => document.getElementById('pageCount')?.textContent === '6 / 16');
  await page.keyboard.press('Control+f');
  await searchInput.fill('FasterTransformer');
  await page.waitForFunction(
    () => document.querySelector('#docSearch .doc-search-count')?.textContent === '– / 14'
  );
  assert.equal(await page.locator('#docSearchResults .doc-search-hit').count(), 14);
  await page.locator('#docSearchResults .doc-search-hit').first().click();
  await page.waitForFunction(() => document.getElementById('pageCount')?.textContent === '1 / 16');
  assert.equal(await page.locator('#docSearch .doc-search-count').textContent(), '1 / 14');
  await page.waitForFunction(() => (CSS.highlights.get('paper-find-current')?.size ?? 0) > 0);
  await searchInput.press('Escape');
  await page.locator('#docSearch').waitFor({ state: 'hidden' });
  assert.ok(
    await page.evaluate(
      () => !CSS.highlights.has('paper-find-matches') && !CSS.highlights.has('paper-find-current')
    )
  );
  await page.locator('#paperScroll').focus();
  await page.keyboard.press('n');
  await page.locator('#rail .cm-editor .cm-content').click();
  await page.keyboard.press('Control+f');
  assert.equal(await page.locator('#docSearch').isVisible(), false);
  await page.locator('#closeRail').click();

  await page.locator('#pageCount').click();
  await page.locator('#pageNumber').fill('1');
  await page.locator('#pageJump button[type="submit"]').click();
  const extLink = page
    .locator('#original .pdf-link-external[href*="github.com/vllm-project/vllm"]')
    .first();
  await extLink.waitFor();
  assert.equal(await extLink.getAttribute('target'), '_blank');
  assert.equal(await extLink.getAttribute('rel'), 'noopener noreferrer');
}

test('T3-09: auto-index 16p, sharp region screenshot, German, Stop abort/restore & dark pin', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(
    browser,
    { tag: 'T3-09', context: { colorScheme: 'dark' } },
    async ({ ctx, openPage }) => {
      try {
        await configureLlm(ctx, dshHost, llm, 'German');
        const page = await waitForAutoIndex(ctx, () => openPage(dshHost));

        await page.locator('#captureRegion').click();
        await page.locator('.pdf-capture-surface').waitFor({ state: 'visible' });
        const fig = page.locator('#original .pdf-figure[data-block-id="figure-6"]');
        await fig.scrollIntoViewIfNeeded();
        const rect = (await fig.boundingBox())!;
        await dragBox(
          page,
          { x: Math.round(rect.x + rect.width * 0.08), y: Math.round(rect.y + rect.height * 0.16) },
          { x: Math.round(rect.x + rect.width * 0.62), y: Math.round(rect.y + rect.height * 0.8) },
          false
        );
        const captureActions = page.locator('.pdf-capture-actions');
        await captureActions.waitFor({ state: 'visible' });
        await assertDarkAndContrast(
          captureActions.getByRole('button', { name: 'Ask', exact: true }),
          'T3-09 capture Ask',
          0.12,
          4.5
        );

        llm.setHoldNext(true);
        const heldPromise = llm.waitForHeldRequest();
        await captureActions.getByRole('button', { name: 'Ask', exact: true }).click();
        const composer = page.locator('#card .selection-chat textarea');
        await composer.waitFor({ state: 'visible' });
        const question = 'Was zeigt dieses Blockzuordnungsdiagramm?';
        await composer.fill(question);
        await composer.press('Enter');

        const stopBtn = page.locator('#card').getByRole('button', { name: 'Stop', exact: true });
        await stopBtn.waitFor({ state: 'visible' });
        await heldPromise;
        const heldCall = llm.calls.at(-1);
        assert.ok(
          heldCall?.hasValidPng,
          'Vision request must carry valid PNG bytes decoded by sharp'
        );
        assert.ok(heldCall?.target === 'German', 'Vision request must target German');

        await stopBtn.click();
        await stopBtn.waitFor({ state: 'hidden' });
        await until(
          () => llm.getAbortedCount() >= 1,
          'Expected Stop button to abort in-flight LLM request'
        );
        assert.equal(await page.locator('#card .selection-answer').count(), 0);
        assert.equal(await page.locator('#card .chat-error:visible').count(), 0);
        assert.equal(
          await composer.inputValue(),
          question,
          'Aborted prompt must be restored in composer'
        );

        await composer.press('Enter');
        await page.locator('#card .selection-answer').getByText('Deutsche Antwort:').waitFor();
        const previewWidth = await page
          .locator('#card img')
          .first()
          .evaluate(img => (img as HTMLImageElement).naturalWidth);
        assert.ok(previewWidth > 0, 'Cropped PNG preview must render with naturalWidth > 0');

        await page
          .locator('#card')
          .getByRole('button', { name: 'Close chat', exact: true })
          .click();
        await page.locator('#card').waitFor({ state: 'hidden' });

        await page.locator('#placePin').click();
        await page.mouse.click(rect.x + rect.width * 0.2, rect.y + rect.height * 0.3);
        const popover = page.locator('.annotation-popover');
        await popover.waitFor({ state: 'visible' });
        await assertDarkAndContrast(
          popover.getByRole('textbox', { name: 'Comment' }),
          'T3-09 pin popover',
          0.12,
          4.5
        );
        await popover.getByRole('textbox', { name: 'Comment' }).fill('German pin check');
        await popover.getByRole('button', { name: 'Save', exact: true }).click();
        await popover.waitFor({ state: 'hidden' });
        await page.locator('#original .annotation-pin').first().waitFor({ state: 'visible' });
        const listed = await rpc<{ annotations: { text: string }[] }>(
          ctx.request,
          dshHost.origin,
          'annotation.list',
          { docId: 'pagedattention' }
        );
        assert.ok(listed.body.annotations.some(a => a.text === 'German pin check'));
      } finally {
        llm.releaseHeld();
      }
    }
  );
});

test('T3-10: 1440px Japanese floor, white PDF sheet, shortcuts/reset, links & Ctrl+F docSearch', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(
    browser,
    { tag: 'T3-10', context: { colorScheme: 'dark' } },
    async ({ ctx, openPage }) => {
      await configureLlm(ctx, dshHost, llm, 'Japanese');
      // INVARIANT: T3-10 runs in its own isolated host, so wait for auto-index before Ctrl+F docSearch.
      const page = await waitForAutoIndex(ctx, () => openPage(dshHost));

      await page.locator('#parallel').click();
      await page.getByLabel('Translation scope').selectOption('page');
      await page.locator('#mobileRail').click();
      await page.locator('#rail').waitFor({ state: 'visible' });
      await page.locator('#translated .pdf-translated-text[lang="ja"]:visible').first().waitFor();

      const pdfSheetStyle = await page.locator('#original .pdf-sheet').evaluate(el => ({
        bg: getComputedStyle(el).backgroundColor,
        scheme: getComputedStyle(el).colorScheme
      }));
      assert.equal(pdfSheetStyle.bg, 'rgb(255, 255, 255)', '.pdf-sheet must stay white paper');
      assert.equal(pdfSheetStyle.scheme, 'light', '.pdf-sheet must declare light color-scheme');
      await assertDarkAndContrast(
        page.locator('.topbar #docTitle'),
        'T3-10 dark topbar',
        0.08,
        4.5
      );
      await assertDarkAndContrast(page.locator('#rail #notesTab'), 'T3-10 dark rail', 0.08, 4.5);

      await until(async () => {
        const m = await inspectTranslatedBlocks(page);
        return m.bodySizes.length > 0 && m.bodySizes.every(b => b.visualFont >= 11.5);
      }, '1440px Japanese bilingual body blocks must meet >= 11.5px visual font floor');
      const metrics = await inspectTranslatedBlocks(page);
      assert.equal(metrics.overlaps, 0, 'Japanese translated blocks must not overlap');
      assert.ok(metrics.pageOverflow <= 1, 'Zero horizontal overflow at 1440px');

      for (const width of [1440, 1380]) {
        await page.setViewportSize({ width, height: 900 });
        const statusSize = await page
          .locator('.notebook-status')
          .evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        assert.ok(
          statusSize >= 12,
          `.notebook-status fontSize at ${width}px must be >= 12px, got ${statusSize}`
        );
      }
      await page.setViewportSize({ width: 1440, height: 900 });

      await page.locator('#paperScroll').focus();
      await page.keyboard.press('Shift++');
      assert.equal(await page.locator('#zoom').inputValue(), '1.25');
      await page.keyboard.press('-');
      assert.equal(await page.locator('#zoom').inputValue(), '1');
      await page.keyboard.press('n');
      assert.equal(await page.locator('#reader').getAttribute('data-notebook-open'), 'false');
      await page.keyboard.press('n');
      assert.equal(await page.locator('#reader').getAttribute('data-notebook-open'), 'true');
      await page.keyboard.press('Shift++');
      assert.equal(await page.locator('#zoom').inputValue(), '1.25');

      await page.locator('#more').click();
      await page
        .locator('#menu')
        .getByRole('button', { name: 'Reset reading layout', exact: true })
        .click();
      await page.locator('#toast').filter({ hasText: 'Reading layout reset.' }).waitFor();
      assert.equal(await page.locator('#zoom').inputValue(), '1');
      assert.equal(await page.locator('#reader').getAttribute('data-reading-mode'), 'source');
      assert.equal(await page.locator('#reader').getAttribute('data-notebook-open'), 'false');

      await verifyDocSearchAndLinks(page);
    }
  );
});
