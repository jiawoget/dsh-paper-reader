import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Browser, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { sampleBlockZh, startBlockTranslationFixture } from './helpers/fixtures.js';
import { afterFrames, requireBox, selectRunText } from './helpers/pdf-reader.js';
import { cardMoreAction, openCardMore, rpc } from './helpers/reader.js';

async function verifyDesktopCardAndBilingualDock(
  page: Page,
  capture: (name: string) => Promise<void>
): Promise<{ draft: string; note: Locator }> {
  const reader = page.locator('#reader');
  const original = reader.locator('#original');
  const translated = reader.locator('#translated');
  const card = page.locator('#card');
  const dock = reader.locator('#selectionDock');

  await expect(reader).toHaveAttribute('data-reading-mode', 'source');
  await expect(translated).toBeHidden();
  const sourceWidth = (await requireBox(original)).width;
  expect(sourceWidth).toBeGreaterThanOrEqual(720);

  const passage = original
    .locator('.pdf-native-text [data-block-id="p6-b2"]')
    .filter({ hasText: /mapping between logical/i })
    .first();
  await selectRunText(passage);
  await expect(card.getByRole('heading', { name: 'Passage translation' })).toBeVisible();
  await expect(card.getByText(/逻辑 KV 块/).first()).toBeVisible();

  await page.setViewportSize({ width: 2100, height: 900 });
  await expect(page.locator('#card:not([data-docked])')).toBeVisible();
  await afterFrames(page);
  const floating = await requireBox(card);
  const leftGutter = floating.x < (await requireBox(original)).x;
  const cornerX = floating.x + (leftGutter ? 4 : floating.width - 4);
  const cornerY = floating.y + floating.height - 4;
  await page.mouse.move(cornerX, cornerY);
  await page.mouse.down();
  await page.mouse.move(cornerX + (leftGutter ? -40 : 40), cornerY + 48, { steps: 8 });
  await page.mouse.up();
  const resized = await requireBox(card);
  expect(resized.width).toBeGreaterThan(floating.width + 25);
  expect(resized.height).toBeGreaterThan(floating.height + 30);

  await page.setViewportSize({ width: 1440, height: 900 });
  const cardAudit = await card.evaluate(node => {
    const bar = node.querySelector<HTMLElement>('.card-actions')!;
    const dots = Array.from(bar.querySelectorAll<HTMLElement>('.highlight-dot')).map(el =>
      el.getBoundingClientRect()
    );
    return {
      primaryCount: bar.children.length,
      hasTopLevelExplain: Boolean(bar.querySelector('.selection-explain-action')),
      dotsMin: Math.min(...dots.map(r => Math.min(r.width, r.height)))
    };
  });
  expect(cardAudit.primaryCount).toBeLessThanOrEqual(4);
  expect(cardAudit.hasTopLevelExplain).toBe(false);
  expect(cardAudit.dotsMin).toBeGreaterThanOrEqual(23.5);

  const moreMenu = await openCardMore(card);
  const menuRect = await requireBox(moreMenu);
  expect(menuRect.x).toBeGreaterThanOrEqual(0);
  expect(menuRect.y).toBeGreaterThanOrEqual(0);
  expect(menuRect.x + menuRect.width).toBeLessThanOrEqual(1440);
  expect(menuRect.y + menuRect.height).toBeLessThanOrEqual(900);
  await page.keyboard.press('Escape');
  await expect(moreMenu).toBeHidden();
  await expect(card).toBeVisible();
  await capture('C-Original.png');

  await cardMoreAction(card, 'Open bilingual view');
  await expect(reader).toHaveAttribute('data-reading-mode', 'bilingual');
  await expect(original.locator('.pdf-quote-mark').first()).toBeVisible();
  await expect(translated.locator('.pdf-quote-mark').first()).toBeVisible();
  expect((await requireBox(original)).width).toBeLessThan(sourceWidth);
  await expect(dock).toBeVisible();
  const comparison = await requireBox(dock);
  const paper = await requireBox(reader.locator('#paperScroll'));
  expect(comparison.y).toBeGreaterThanOrEqual(paper.y + paper.height - 1);

  const grip = dock.getByRole('separator', { name: 'Resize passage preview' });
  await expect(grip).toBeVisible();
  const handle = await requireBox(grip);
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 80, { steps: 8 });
  await page.mouse.up();
  expect((await requireBox(dock)).height).toBeGreaterThan(comparison.height + 65);
  await grip.press('ArrowDown');
  expect((await requireBox(dock)).height).toBeLessThan(comparison.height + 70);
  await grip.dblclick();
  expect(Math.abs((await requireBox(dock)).height - comparison.height)).toBeLessThan(2);
  await capture('B-Compare.png');
  const sourceBefore = (await requireBox(original.locator('.pdf-sheet'))).width;
  const targetBefore = (await requireBox(translated.locator('.pdf-sheet'))).width;
  await reader.locator('#originalScale').selectOption('0.75');
  await reader.locator('#translationScale').selectOption('1.25');
  await expect
    .poll(async () => (await requireBox(original.locator('.pdf-sheet'))).width)
    .toBeLessThan(sourceBefore * 0.85);
  await expect
    .poll(async () => (await requireBox(translated.locator('.pdf-sheet'))).width)
    .toBeGreaterThan(targetBefore * 1.15);
  await reader.locator('#translationOnly').click();
  await expect(original).toBeHidden();
  await expect(translated).toBeVisible();
  await reader.locator('#parallel').click();
  await expect(reader.locator('#originalScale')).toHaveValue('0.75');
  await expect(reader.locator('#translationScale')).toHaveValue('1.25');
  await reader.locator('#originalScale').selectOption('1');
  await reader.locator('#translationScale').selectOption('1');

  await card.getByRole('button', { name: 'Write note' }).click();
  const note = dock.getByRole('textbox', { name: 'Your note' });
  const draft = 'The block table lets vLLM allocate physical KV blocks as a sequence grows.';
  await note.fill(draft);
  await expect(grip).toBeVisible();
  const noteDockBefore = await requireBox(dock);
  const noteGrip = await requireBox(grip);
  await page.mouse.move(noteGrip.x + noteGrip.width / 2, noteGrip.y + noteGrip.height / 2);
  await page.mouse.down();
  await page.mouse.move(noteGrip.x + noteGrip.width / 2, noteGrip.y - 70, { steps: 6 });
  await page.mouse.up();
  expect((await requireBox(dock)).height).toBeGreaterThan(noteDockBefore.height + 40);
  await grip.dblclick();
  await capture('B-Bilingual.png');

  await reader.getByRole('button', { name: 'Original', exact: true }).click();
  await expect(reader).toHaveAttribute('data-reading-mode', 'source');
  await expect(note).toHaveValue(draft);
  await reader.getByRole('button', { name: 'Bilingual', exact: true }).click();
  await expect(note).toHaveValue(draft);
  await expect(reader.locator('#pageCount')).toHaveText('6 / 16');
  return { draft, note };
}

async function verifyMobileAndReadTextJourney(
  page: Page,
  origin: string,
  draft: string,
  note: Locator,
  capture: (name: string) => Promise<void>
): Promise<void> {
  const reader = page.locator('#reader');
  const original = reader.locator('#original');
  const translated = reader.locator('#translated');
  const card = page.locator('#card');
  const dock = reader.locator('#selectionDock');

  await page.setViewportSize({ width: 390, height: 844 });
  await reader.locator('#translationOnly').click();
  await expect(
    reader.getByRole('button', { name: 'Translation', exact: true, pressed: true })
  ).toBeVisible();
  await expect(original).toBeHidden();
  await expect(translated).toBeVisible();
  expect((await requireBox(translated)).width).toBeGreaterThanOrEqual(350);
  await expect(note).toHaveValue(draft);
  await capture('B-390.png');

  const mobileDotMin = await card.locator('.highlight-dot').evaluateAll(els =>
    Math.min(
      ...els.map(el => {
        const r = el.getBoundingClientRect();
        return Math.min(r.width, r.height);
      })
    )
  );
  expect(mobileDotMin).toBeGreaterThanOrEqual(43.5);
  const mobileMenu = await openCardMore(card);
  const mobileMenuBox = await requireBox(mobileMenu);
  expect(mobileMenuBox.x).toBeGreaterThanOrEqual(0);
  expect(mobileMenuBox.y).toBeGreaterThanOrEqual(0);
  expect(mobileMenuBox.x + mobileMenuBox.width).toBeLessThanOrEqual(390);
  expect(mobileMenuBox.y + mobileMenuBox.height).toBeLessThanOrEqual(844);
  await page.keyboard.press('Escape');

  await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await expect(dock.getByRole('heading', { name: 'Reading discussion' })).toBeVisible();
  await expect(dock.locator('.selection-chat .selection-explain-action')).toBeVisible();
  await dock.getByRole('button', { name: 'Close chat' }).click();
  await expect(dock.getByRole('heading', { name: 'Selected passage' })).toBeVisible();
  await expect(card.locator('.selection-chat')).toBeHidden();
  await expect(card.getByRole('button', { name: 'Ask AI', exact: true })).toBeFocused();
  await expect(translated.locator('.pdf-quote-mark').first()).toBeVisible();
  await card.getByRole('button', { name: 'Write note' }).click();
  await expect(note).toHaveValue(draft);

  await page.reload();
  await expect(reader.locator('#loading')).toBeHidden();
  await expect(reader).toHaveAttribute('data-reading-mode', 'translation');
  await expect(translated).toBeVisible();

  await reader.locator('#more').click();
  await reader.getByRole('combobox', { name: 'Zoom' }).selectOption('2');
  await reader.getByRole('button', { name: 'Original', exact: true }).click();
  const savedSource = new URL(origin + '/api/paper-reader/app/index.html');
  savedSource.search = new URLSearchParams({
    doc: 'pagedattention',
    page: '6',
    anchor: 'p6-b2',
    targetQuote: '逻辑 KV 块'
  }).toString();
  await page.goto(savedSource.href);
  const mark = translated.locator('.pdf-quote-mark').first();
  await expect(mark).toBeVisible();
  const markBox = await requireBox(mark);
  const viewport = await requireBox(reader.locator('#paperScroll'));
  expect(markBox.y).toBeLessThan(viewport.y + viewport.height);
  expect(markBox.y + markBox.height).toBeGreaterThan(viewport.y);

  await reader.getByRole('button', { name: 'Original', exact: true }).click();
  await reader.getByRole('button', { name: /Go to page/ }).click();
  const number = reader.getByRole('spinbutton', { name: 'Page number' });
  await number.fill('99');
  await number.press('Enter');
  await expect(number).toBeVisible();
  await number.fill('5');
  await number.press('Enter');
  await expect(
    reader.locator('[data-pdf-side="source"][aria-label="Original, page 5"]')
  ).toBeVisible();
  await expect(reader.locator('#loading')).toBeHidden();
  await reader.getByRole('button', { name: /Go to page/ }).click();
  await number.fill('6');
  await number.press('Enter');
  await expect(original.locator('.pdf-native-text [data-block-id="p6-b2"]').first()).toBeVisible();
  await expect(reader.locator('#loading')).toBeHidden();

  await reader.locator('#more').click();
  const readText = reader.locator('#menu').getByRole('button', { name: 'Read text' });
  await readText.focus();
  await page.keyboard.press('Enter');
  const text = reader.getByRole('region', { name: 'Page text' });
  await expect(text).toBeVisible();
  const block = text.locator('[data-passage-id="p6-b2"]');
  expect(
    await block.locator('p').evaluate(node => parseFloat(getComputedStyle(node).fontSize))
  ).toBeGreaterThanOrEqual(16);
  expect(
    await reader.locator('#paperScroll').evaluate(node => node.scrollWidth <= node.clientWidth + 1)
  ).toBe(true);

  const use = block.getByRole('button', { name: /Use passage/ });
  const useHasFocus = () => use.evaluate(node => node === document.activeElement);
  for (let step = 0; step < 8 && !(await useHasFocus()); step++) {
    await page.keyboard.press('Tab');
  }
  expect(await useHasFocus()).toBe(true);
  await page.keyboard.press('Enter');
  await expect(card.getByRole('heading', { name: 'Passage translation' })).toBeVisible();
  expect(
    await card.locator('.passage-counterpart .meaning').evaluate(node => {
      const actions = document.querySelector('#card .card-actions')!.getBoundingClientRect();
      return (
        node.getBoundingClientRect().bottom <= actions.top &&
        (node.scrollHeight <= node.clientHeight || getComputedStyle(node).overflowY === 'auto')
      );
    })
  ).toBe(true);
  await capture('C-390-Read-text.png');
  expect(await card.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(use).toBeFocused();

  await page.keyboard.press('Enter');
  await card.getByRole('button', { name: 'Write note' }).press('Enter');
  const keyboardNote = 'A note written from the reflowed source passage.';
  await note.fill(keyboardNote);
  await card.getByRole('button', { name: 'Save note', exact: true }).press('Enter');
  await expect(card.getByText('Note saved.', { exact: true })).toBeVisible();
  await reader.getByRole('button', { name: 'Show notes' }).click();
  const saved = reader.locator('.cm-line[data-note-id]').filter({ hasText: keyboardNote });
  const noteId = await saved.getAttribute('data-note-id');
  expect(noteId).toBeTruthy();
  await reader.locator('.source-chip[data-note-id=' + JSON.stringify(noteId) + ']').click();
  await expect(original.locator('.pdf-quote-mark').first()).toBeVisible();
  await expect(text).toBeHidden();
  await page.keyboard.press('Escape');

  await reader.locator('#paperScroll').focus();
  const paperFocus = await reader.locator('#paperScroll').evaluate(el => {
    const style = getComputedStyle(el);
    return {
      visible: el.matches(':focus-visible'),
      outlineWidth: parseFloat(style.outlineWidth) || 0,
      boxShadow: style.boxShadow
    };
  });
  expect(paperFocus.visible).toBe(true);
  expect(paperFocus.outlineWidth).toBeLessThanOrEqual(1);
  expect(paperFocus.boxShadow).not.toBe('none');
}

async function verifyCompactPhoneTouchAndPendingStatus(
  browser: Browser,
  page: Page,
  origin: string,
  authenticatedUrl: string
): Promise<void> {
  const phone = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 320, height: 720 },
    isMobile: true,
    hasTouch: true
  });
  try {
    await phone.goto(authenticatedUrl);
    await phone.goto(origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6');
    await phone.locator('#more').tap();
    await phone.locator('#menu').getByRole('button', { name: 'Read text' }).tap();
    const phoneBlock = phone
      .getByRole('region', { name: 'Page text' })
      .locator('[data-passage-id="p6-b2"]');
    const phoneCard = phone.locator('#card');
    await phoneBlock.getByRole('button', { name: /Use passage/ }).tap();
    await expect(phoneCard.getByRole('heading', { name: 'Passage translation' })).toBeVisible();
    expect(
      await phone.locator('#paperScroll').evaluate(node => node.scrollWidth <= node.clientWidth + 1)
    ).toBe(true);
    expect(
      await phone.locator('.toolbar').evaluate(node => node.scrollWidth <= node.clientWidth + 1)
    ).toBe(true);
    await phoneCard.getByRole('button', { name: 'Close selection' }).tap();

    const touchRange = (phrase: string, begin: boolean) =>
      phoneBlock.locator('p').evaluate(
        (node, opts) => {
          const value = node.firstChild as Text;
          const start = value.data.indexOf(opts.phrase);
          if (opts.begin) {
            node.dispatchEvent(
              new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })
            );
          }
          document
            .getSelection()!
            .setBaseAndExtent(value, start, value, start + opts.phrase.length);
          if (opts.begin) {
            node.dispatchEvent(
              new PointerEvent('pointercancel', { pointerType: 'touch', bubbles: true })
            );
          }
        },
        { phrase, begin }
      );
    await touchRange('physical KV blocks', true);
    await expect(
      phoneCard.getByRole('heading', { name: 'physical KV blocks', exact: true })
    ).toBeVisible();
    await touchRange('physical KV', false);
    await expect(
      phoneCard.getByRole('heading', { name: 'physical KV', exact: true })
    ).toBeVisible();

    await phone.setViewportSize({ width: 667, height: 375 });
    await phone.getByRole('button', { name: 'Paper chat', exact: true }).tap();
    await phoneCard.getByRole('button', { name: 'Ask AI', exact: true }).tap();
    expect((await requireBox(phone.locator('#paperScroll'))).height).toBeGreaterThanOrEqual(90);
  } finally {
    await phone.close();
  }

  const fixture = await page.context().newPage();
  await fixture.setContent(
    '<p>A simple lattice model describes the distance between neighboring nodes.</p>'
  );
  const pdf = await fixture.pdf({ format: 'A4' });
  await fixture.close();
  const imported = await page
    .context()
    .request.post(
      origin + '/api/paper-reader/import-pdf?title=Workflow%20translation%20fixture.pdf',
      {
        data: pdf,
        headers: { 'content-type': 'application/pdf' }
      }
    );
  expect(imported.ok()).toBe(true);
  const { doc } = (await imported.json()) as { doc: { id: string } };
  await page.goto(`${origin}/api/paper-reader/app/index.html?doc=${encodeURIComponent(doc.id)}`);
  await page.locator('#more').click();
  await page.locator('#menu').getByRole('button', { name: 'Read text' }).click();
  const pendingBlock = page
    .getByRole('region', { name: 'Page text' })
    .locator('.reading-passage')
    .first();
  const passageId = await pendingBlock.getAttribute('data-passage-id');
  expect(passageId).toBeTruthy();
  const translation = '一个简单的格子模型描述了相邻节点之间的距离。';
  const pending = Promise.withResolvers<void>();
  await page.route('**/paper-reader/action', async route => {
    const request = route.request().postDataJSON();
    if (request?.op !== 'translation.get' || request.payload.docId !== doc.id) {
      return route.continue();
    }
    await pending.promise;
    await route.fulfill({ json: { translations: { [passageId!]: translation } } });
  });
  const card = page.locator('#card');
  try {
    await pendingBlock.getByRole('button', { name: /Use passage/ }).press('Enter');
    await expect(card.getByText('Checking saved translations…', { exact: true })).toBeVisible();
    expect(await card.getByText('Translation for this passage is unavailable.').count()).toBe(0);
  } finally {
    pending.resolve();
  }
  await expect(card.getByText(translation, { exact: true })).toBeVisible();
  await page.unroute('**/paper-reader/action');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6');
  await expect(page.locator('#original .pdf-sheet')).toBeVisible();
  await page.locator('#pdfThemeBtn').click();
  await page.locator('#pdfThemeMenu [data-theme-option="sepia"]').click();
  await expect(page.locator('#reader')).toHaveAttribute('data-pdf-theme', 'sepia');
  await page.reload();
  await expect(page.locator('#original .pdf-sheet')).toBeVisible();
  await expect(page.locator('#reader')).toHaveAttribute('data-pdf-theme', 'sepia');
  await page.locator('#pdfThemeBtn').click();
  await page.locator('#pdfThemeMenu [data-theme-option="paper"]').click();
  const widthAt100 = (await requireBox(page.locator('#original .pdf-sheet'))).width;
  await page.locator('#zoom').selectOption('0.75');
  expect((await requireBox(page.locator('#original .pdf-sheet'))).width).toBeLessThan(
    widthAt100 - 40
  );
  await page.locator('#zoom').selectOption('fit-page');
  await page.waitForTimeout(100);
  const fitBox = await requireBox(page.locator('#original .pdf-stage'));
  const scrollBox = await requireBox(page.locator('#paperScroll'));
  expect(fitBox.height).toBeLessThanOrEqual(scrollBox.height + 2);
  await page.locator('#zoom').selectOption('1');
}

test('switches reading modes, resizes docks, preserves mobile/touch/keyboard flows, and applies PDF themes and zoom', async ({
  browser,
  dshHost
}) => {
  const translator = await startBlockTranslationFixture('reading-modes-zh', sampleBlockZh);
  const desktop = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1440, height: 900 }
  });
  try {
    const page = await desktop.newPage();
    const screenshots = process.env.PAPER_READER_MODES_ARTIFACTS;
    if (screenshots) {
      await mkdir(screenshots, { recursive: true });
    }
    const capture = async (name: string) => {
      if (screenshots) {
        await page.screenshot({ path: path.join(screenshots, name) });
      }
    };
    await page.goto(dshHost.authenticatedUrl);
    await rpc(desktop.request, dshHost.origin, 'settings.save', {
      baseUrl: translator.url,
      model: translator.model
    });
    await page.goto(dshHost.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6');
    await expect(
      page.locator('#original .pdf-native-text [data-block-id="p6-b2"]').first()
    ).toBeVisible();
    await expect(page.locator('#loading')).toBeHidden();

    const { draft, note } = await verifyDesktopCardAndBilingualDock(page, capture);
    await verifyMobileAndReadTextJourney(page, dshHost.origin, draft, note, capture);
    await verifyCompactPhoneTouchAndPendingStatus(
      browser,
      page,
      dshHost.origin,
      dshHost.authenticatedUrl
    );
  } finally {
    await desktop.close();
    await translator.close();
  }
});
