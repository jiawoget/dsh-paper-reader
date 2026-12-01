import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { assertMobileChromeBudget, assertMobilePanelTargets } from './dom-probes.js';
import { assertNoZhEnglishLeaks, collectChromeStrings } from './i18n.js';
import { requireBox } from './pdf-reader.js';

export async function rasterMetrics(page: Page) {
  return page.locator('.pdf-raster').evaluateAll(nodes =>
    nodes.map(node => {
      const canvas = node as HTMLCanvasElement;
      const displayed = canvas.getBoundingClientRect();
      return {
        side: canvas.closest<HTMLElement>('[data-pdf-side]')?.dataset.pdfSide,
        cssWidth: displayed.width,
        backingWidth: canvas.width,
        backingHeight: canvas.height,
        ratio: canvas.width / displayed.width,
        dpr: window.devicePixelRatio
      };
    })
  );
}

export async function dragLocator(page: Page, locator: Locator, dx: number, dy = 0): Promise<void> {
  const rect = await requireBox(locator);
  const x = rect.x + rect.width / 2;
  const y = rect.y + Math.min(rect.height / 2, 30);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
}

export async function dragWord(page: Page, run: Locator, word: string): Promise<string> {
  await run.scrollIntoViewIfNeeded();
  const glyphs = await run.evaluate((el, targetWord) => {
    const node = el.firstChild as Text;
    const index = node.data.toLowerCase().indexOf(targetWord);
    if (index < 0) {
      throw new Error('Missing test word ' + targetWord);
    }
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + targetWord.length);
    const rect = range.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      y: rect.top + rect.height / 2,
      selected: range.toString()
    };
  }, word);
  await page.mouse.move(glyphs.left + 0.1, glyphs.y);
  await page.mouse.down();
  await page.mouse.move(glyphs.right - 0.1, glyphs.y, { steps: 12 });
  await page.mouse.up();
  return glyphs.selected;
}

export async function verifyNotebookLayouts(page: Page): Promise<void> {
  const rail = page.locator('#rail');
  const paper = page.locator('#paperScroll');
  const editor = rail.getByRole('textbox', { name: 'Notes Markdown' });
  const show = page.getByRole('button', { name: 'Show notes' });
  const close = rail.getByRole('button', { name: 'Close notes' });
  await page.getByRole('button', { name: 'Bilingual', exact: true }).click();
  await show.click();
  const workspace = await requireBox(page.locator('.workspace'));
  const right = await requireBox(rail);
  const frame = await requireBox(page.locator('#reader'));
  expect(
    right.x >= workspace.x + workspace.width && right.height >= workspace.height - 1,
    'The notebook stays docked on the chosen side in bilingual mode.'
  ).toBe(true);
  const grip = page.getByRole('separator', { name: 'Resize notes' });
  await expect(grip).toHaveAttribute('aria-orientation', 'vertical');
  await grip.press('ArrowLeft');
  expect((await requireBox(rail)).width).toBeGreaterThanOrEqual(right.width + 18);

  await editor.click();
  await editor.press('Control+End');
  await editor.press('End');
  await page.keyboard.insertText(' draft ending');
  await editor.press('Shift+ArrowLeft');
  const editorNode = await editor.elementHandle();
  const selected = () => page.evaluate(() => document.getSelection()?.toString());
  expect(await selected()).toBe('g');
  await page.getByLabel('Zoom').selectOption('2');
  const position = await paper.evaluate(node => {
    node.scrollTop = 120;
    return node.scrollTop / document.querySelector('#original')!.scrollHeight;
  });
  expect(position).toBeGreaterThan(0);
  const positionControl = rail.getByRole('combobox', { name: 'Notes position' });
  await positionControl.selectOption('float');
  const floated = await requireBox(rail);
  expect(floated.width < workspace.width * 0.65 && floated.y < workspace.height).toBe(true);
  expect(
    Math.abs(
      position -
        (await paper.evaluate(
          node => node.scrollTop / document.querySelector('#original')!.scrollHeight
        ))
    )
  ).toBeLessThan(0.005);
  const handle = rail.getByRole('heading', { name: 'Notes', exact: true });
  await dragLocator(page, handle, 500, 900);
  const bounded = await requireBox(rail);
  expect(
    Math.abs(bounded.x + bounded.width - frame.width) <= 1 &&
      Math.abs(bounded.y + bounded.height - frame.height) <= 1
  ).toBe(true);
  await dragLocator(page, handle, floated.x - bounded.x, floated.y - bounded.y);
  await dragLocator(page, handle, -90, 30);
  const moved = await requireBox(rail);
  expect(Math.abs(moved.x - floated.x + 90) < 2 && Math.abs(moved.y - floated.y - 30) < 2).toBe(
    true
  );
  await handle.press('ArrowLeft');
  await handle.press('ArrowUp');
  const nudged = await requireBox(rail);
  expect(nudged.x < moved.x && nudged.y < moved.y).toBe(true);
  await editor.focus();
  expect(await selected(), 'Moving the notebook keeps the editor selection.').toBe('g');
  await close.click();
  await expect(show).toBeFocused();
  await show.click();
  expect(await requireBox(rail)).toEqual(nudged);
  expect(await editorNode!.evaluate(node => node.isConnected)).toBe(true);
  await handle.press('Escape');
  await expect(rail).toBeHidden();
  await show.press('Enter');

  await page.setViewportSize({ width: 390, height: 740 });
  await expect(positionControl).toBeHidden();
  for (const viewport of [
    { width: 390, height: 740 },
    { width: 844, height: 390 }
  ]) {
    await page.setViewportSize(viewport);
    const sheet = await requireBox(page.getByRole('dialog', { name: 'Reading notes' }));
    expect(
      Math.abs(sheet.width - viewport.width) <= 1 &&
        Math.abs(sheet.y + sheet.height - viewport.height) <= 1
    ).toBe(true);
    const dismiss = await requireBox(close);
    expect(sheet.y > 0 && dismiss.y >= sheet.y, JSON.stringify({ viewport, sheet, dismiss })).toBe(
      true
    );
    expect(await editorNode!.evaluate(node => node.isConnected)).toBe(true);
    await close.press('Escape');
    await expect(show).toBeFocused();
    await show.press('Enter');
    await expect(close).toBeFocused();
    await close.press('Shift+Tab');
    expect(await rail.evaluate(node => node.contains(document.activeElement))).toBe(true);
  }
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(positionControl).toBeVisible();
  await page.reload();
  await expect(positionControl).toBeVisible();
  expect(await requireBox(rail)).toEqual(nudged);
  await positionControl.selectOption('right');
  await expect(editor).toBeVisible();
  expect(await editor.innerText()).toContain('draft ending');
  await close.click();
  await page.getByLabel('Zoom').selectOption('1');
  await page.getByRole('button', { name: 'Original', exact: true }).click();
}

export async function verifyChatDuringFirstPaint(
  page: Page,
  run: Locator,
  word: string,
  previousAnchor: string
): Promise<void> {
  // Hold the real PDF.js graphics worker while text extraction and native selection run normally.
  const gate = Promise.withResolvers<void>();
  let waiting = false;
  await page.context().route(
    '**/vendor/pdf.renderer.mjs',
    async route => {
      waiting = true;
      await gate.promise;
      await route.continue();
    },
    { times: 1 }
  );
  await page.evaluate(anchor => {
    const url = new URL(location.href);
    url.searchParams.set('anchor', anchor);
    history.replaceState(null, '', url);
  }, previousAnchor);
  const selection = page.locator('#card .selection-main');
  const chat = page.locator('#card .selection-chat');
  const composer = chat.getByLabel('Message about this selection');
  const mark = page.locator('#original .pdf-quote-mark').first();
  const draft = 'I started this question before the PDF finished drawing.';
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(run).toBeVisible();
    expect(waiting, 'The graphics worker must be waiting while selectable text is mounted.').toBe(
      true
    );
    expect(
      await page.locator('#original canvas').evaluate(node => (node as HTMLCanvasElement).width)
    ).toBe(1);
    expect(
      await run.evaluate(node => getComputedStyle(node).color),
      'Source glyphs must be readable before artwork is available.'
    ).not.toBe('rgba(0, 0, 0, 0)');
    const picked = await dragWord(page, run, word);
    await expect(selection.getByRole('heading', { name: picked, exact: true })).toBeVisible({
      timeout: 3500
    });
    await expect(mark).toBeVisible();
    await selection.getByRole('button', { name: 'Ask AI' }).click();
    await composer.pressSequentially(draft);
    const liveCard = await selection.elementHandle();
    const liveChat = await chat.elementHandle();
    const originalMark = await requireBox(mark);
    await expect(composer).toHaveValue(draft);
    await expect(page.locator('#loading')).toBeVisible();
    expect(
      await page.locator('#original canvas').evaluate(node => (node as HTMLCanvasElement).width)
    ).toBe(1);
    gate.resolve();
    await expect(page.locator('#loading')).toBeHidden();
    expect(
      await page.locator('#original canvas').evaluate(node => (node as HTMLCanvasElement).width > 1)
    ).toBe(true);
    expect(
      (await liveCard!.evaluate(node => node.isConnected)) &&
        (await liveChat!.evaluate(node => node.isConnected))
    ).toBe(true);
    await expect(composer).toHaveValue(draft);
    await expect(composer).toBeFocused();
    const paintedMark = await requireBox(mark);
    expect(
      Math.abs(paintedMark.x - originalMark.x) < 1 &&
        Math.abs(paintedMark.y - originalMark.y) < 1 &&
        Math.abs(paintedMark.width - originalMark.width) < 1 &&
        Math.abs(paintedMark.height - originalMark.height) < 1
    ).toBe(true);
    expect(await run.evaluate(node => getComputedStyle(node).color)).toBe('rgba(0, 0, 0, 0)');
    expect(new URL(page.url()).searchParams.get('anchor')).toBeNull();
    await selection.getByRole('button', { name: 'Close passage workspace' }).click();
    await selection.getByRole('button', { name: 'Close selection' }).click();
  } finally {
    gate.resolve();
  }
}

export async function verifyMobileChromeJourney(
  page: Page,
  browser: Browser,
  authUrl: string,
  url: string,
  pageNum: number,
  hasCustomFile: boolean
): Promise<void> {
  await page.getByRole('button', { name: 'Original', exact: true }).click();
  for (const vp of [
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
    { width: 1024, height: 768 }
  ]) {
    await page.setViewportSize(vp);
    await expect(page.locator('#mobileBar')).toBeHidden();
    await expect(page.locator('#pageFormat')).toBeVisible();
    expect((await requireBox(page.locator('#docTitle'))).width).toBeGreaterThanOrEqual(80);
    expect(await page.locator('.topbar').evaluate(n => n.scrollWidth <= n.clientWidth + 1)).toBe(
      true
    );
    const toggle = page
      .getByRole('region', { name: 'Paper chat' })
      .getByRole('button', { name: 'Paper chat' });
    await toggle.click();
    await expect(page.locator('.paper-chat')).toHaveAttribute('data-open', 'true');
    await toggle.click();
    await expect(page.locator('.paper-chat')).toHaveAttribute('data-open', 'false');
  }
  await page.setViewportSize({ width: 360, height: 740 });
  await assertMobileChromeBudget(page, 740);
  await page.setViewportSize({ width: 390, height: 844 });
  await assertMobileChromeBudget(page, 844);
  await page.locator('#next').click();
  await expect(page.locator('#loading')).toBeHidden();
  expect((await page.locator('#pageCount').innerText()).startsWith(`${pageNum + 1} /`)).toBe(true);
  await page.locator('#prev').click();
  await expect(page.locator('#loading')).toBeHidden();
  await page.locator('#pageCount').click();
  await page.waitForFunction(() => Boolean(document.getElementById('pageJump')?.style.top));
  const jumpBox = await requireBox(page.locator('#pageJump'));
  const countBox = await requireBox(page.locator('#pageCount'));
  expect(
    jumpBox.y >= 8 &&
      jumpBox.y + jumpBox.height <= countBox.y + 1 &&
      jumpBox.x >= 8 &&
      jumpBox.x + jumpBox.width <= 383
  ).toBe(true);
  await assertMobilePanelTargets(page, '#pageJump');
  if (!hasCustomFile) {
    await page.locator('#pageNumber').fill('12');
    await page.locator('#pageJump button[type="submit"]').click();
    await expect(page.locator('#loading')).toBeHidden();
    await assertMobileChromeBudget(page, 844);
    await page.setViewportSize({ width: 360, height: 740 });
    await assertMobileChromeBudget(page, 740);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#pageCount').click();
    await page.locator('#pageNumber').fill(String(pageNum));
    await page.locator('#pageJump button[type="submit"]').click();
    await expect(page.locator('#loading')).toBeHidden();
  } else {
    await page.keyboard.press('Escape');
  }
  await page.locator('#parallel').click();
  await expect(page.locator('#translated')).toBeVisible();
  await expect(page.locator('#original')).toBeHidden();
  await page.locator('#originalMode').click();
  await expect(page.locator('#original')).toBeVisible();
  await page.locator('#captureRegion').click();
  await expect(page.locator('.pdf-capture-surface')).toBeVisible();
  await page.keyboard.press('Escape');
  const chatToggle = page
    .getByRole('region', { name: 'Paper chat' })
    .getByRole('button', { name: 'Paper chat' });
  await chatToggle.click();
  await expect(page.locator('.paper-chat')).toHaveAttribute('data-open', 'true');
  await assertMobilePanelTargets(page, '.paper-chat');
  await chatToggle.click();
  await expect(page.locator('.paper-chat')).toHaveAttribute('data-open', 'false');
  await page.locator('#mobileRail').click();
  await expect(page.locator('#rail')).toHaveAttribute('aria-modal', 'true');
  await page.locator('#notesTab').click();
  await assertMobilePanelTargets(page, '#rail');
  for (const tab of ['#annotationsTab', '#refsTab']) {
    await page.locator(tab).click();
    await assertMobilePanelTargets(page, '#rail');
  }
  await page.locator('#closeRail').click();
  await page.locator('#more').click();
  await page.locator('#menu').getByRole('button', { name: 'Read text', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Page text' })).toBeVisible();
  await page.locator('#more').click();
  await page.locator('#menu').getByRole('button', { name: 'View PDF page', exact: true }).click();
  await page.locator('#more').click();
  await page.locator('#menu').getByRole('button', { name: 'Add page note', exact: true }).click();
  const placement = page.locator('#original .pdf-sheet .annotation-placement');
  await expect(placement).toBeVisible();
  await expect(page.locator('#pageFormat #readText')).toBeHidden();
  await placement.click({ position: { x: 140, y: 180 } });
  const pinEditor = page.locator('#rail').getByRole('textbox').first();
  await expect(pinEditor).toBeVisible();
  await assertMobilePanelTargets(page, '#rail');
  await pinEditor.fill('Mobile pin target');
  await page.locator('#rail').getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('#closeRail').click();
  await expect(page.locator('#original .annotation-pin').first()).toBeVisible();
  await assertMobileChromeBudget(page, 844, true);
  await page.locator('#more').click();
  await expect(page.locator('#menu')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('#menu')).toBeHidden();

  const zhCtx = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 390, height: 844 }
  });
  try {
    const zhPage = await zhCtx.newPage();
    await zhPage.goto(authUrl);
    await zhPage.goto(url);
    await expect(
      zhPage.locator('#original .pdf-native-text span[data-block-id]').first()
    ).toBeVisible();
    await expect(zhPage.locator('#loading')).toBeHidden();
    await assertMobileChromeBudget(zhPage, 844);
    await zhPage.locator('#more').click();
    for (const label of ['添加页边笔记', '读正文']) {
      expect(
        (
          await requireBox(
            zhPage.locator('#menu').getByRole('button', { name: label, exact: true })
          )
        ).height
      ).toBeGreaterThanOrEqual(44);
    }
    assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN mobile chrome');
  } finally {
    await zhCtx.close();
  }
}
