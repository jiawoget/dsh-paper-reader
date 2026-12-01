import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { openReader, type HostFixture } from './host.js';
import { idleDensity } from './idle-density.js';
import { assertDesktopChromeCraft } from './helpers/dom-probes.js';
import { sampleBlockZh, startBlockTranslationFixture } from './helpers/fixtures.js';
import { requireBox, selectRunText } from './helpers/pdf-reader.js';
import { rpc } from './helpers/reader.js';
import {
  dragLocator,
  dragWord,
  rasterMetrics,
  verifyChatDuringFirstPaint,
  verifyMobileChromeJourney,
  verifyNotebookLayouts
} from './helpers/reading-layout.js';

const CUSTOM_PDF = process.env.PAPER_READER_LAYOUT_PDF;
const TITLE = CUSTOM_PDF ? path.basename(CUSTOM_PDF) : 'PagedAttention.pdf';
const PAGE_NUMBER = CUSTOM_PDF ? 2 : 6;
const EXAMPLE_BLOCK = CUSTOM_PDF ? 'p2-b3' : 'p6-b2';

async function setupTranslationFixture(
  context: BrowserContext,
  host: { origin: string; scratch: string },
  id: string,
  bytes: Buffer
): Promise<(() => Promise<void>) | undefined> {
  if (CUSTOM_PDF) {
    expect(id).toBe('pdf-' + createHash('sha256').update(bytes).digest('hex'));
    const translations = path.join(host.scratch, 'reader', 'translations', id);
    await mkdir(translations, { recursive: true });
    await copyFile(
      new URL('../fixtures/resnet-selection-page-2.zh-CN.json', import.meta.url),
      path.join(translations, '2.json')
    );
    return undefined;
  }
  const translator = await startBlockTranslationFixture('reading-layout-zh', sampleBlockZh);
  await rpc(context.request, host.origin, 'settings.save', {
    baseUrl: translator.url,
    model: translator.model
  });
  return () => translator.close();
}

async function verifyRasterZoomAndSplitters(
  page: Page,
  destination: string,
  failures: string[]
): Promise<void> {
  const reader = page.locator('#reader');
  const original = reader.locator('#original');
  const translated = reader.locator('#translated');
  const rail = reader.locator('#rail');

  await page.getByRole('button', { name: 'Bilingual', exact: true }).click();
  await page.getByLabel('Translation scope').selectOption('page');
  await expect(
    translated.locator('.pdf-translated-text[data-block-id="' + EXAMPLE_BLOCK + '"]')
  ).toBeVisible();
  await page.waitForFunction(() => {
    const canvases = [...document.querySelectorAll<HTMLCanvasElement>('.pdf-raster')];
    return (
      canvases.length === 2 &&
      canvases.every(canvas => {
        const physicalWidth = canvas.getBoundingClientRect().width * devicePixelRatio;
        return (
          physicalWidth > 0 &&
          canvas.width >= physicalWidth - 1 &&
          canvas.width <= physicalWidth * 1.12
        );
      })
    );
  });
  const initial = await rasterMetrics(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForFunction(
    () => document.querySelector('.pdf-raster')!.getBoundingClientRect().width > 650
  );
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLCanvasElement>('.pdf-raster')].every(
          canvas => canvas.width >= canvas.getBoundingClientRect().width * devicePixelRatio - 2
        ),
      {},
      { timeout: 8000 }
    )
    .catch(async () => {
      throw new Error(
        'Resizing left stale PDF pixels: ' +
          JSON.stringify({ initial, enlarged: await rasterMetrics(page) })
      );
    });
  const enlarged = await rasterMetrics(page);
  expect(enlarged.every((canvas, index) => canvas.backingWidth > initial[index].backingWidth)).toBe(
    true
  );
  await page.screenshot({ path: path.join(destination, 'pdf-resolution.png'), scale: 'device' });

  const liveRun = page
    .locator('#original .pdf-native-text [data-block-id="' + EXAMPLE_BLOCK + '"]')
    .first();
  const originalNode = await liveRun.elementHandle();
  await page.getByLabel('Zoom').selectOption('1.5');
  await page
    .waitForFunction(
      old => {
        const canvas = document.querySelector<HTMLCanvasElement>('#original .pdf-raster')!;
        return (
          canvas.width > old * 1.45 &&
          canvas.width >= canvas.getBoundingClientRect().width * devicePixelRatio - 2
        );
      },
      enlarged[0].backingWidth,
      { timeout: 6500 }
    )
    .catch(async () => {
      throw new Error(
        'Zoom did not resolve: ' +
          JSON.stringify({
            enlarged,
            zoomed: await rasterMetrics(page),
            style: await page.locator('.pages').getAttribute('style'),
            mode: await page.locator('#translated .pdf-sheet').getAttribute('data-focus'),
            failures
          })
      );
    });
  const zoomed = await rasterMetrics(page);
  expect(
    await originalNode!.evaluate(node => node.isConnected),
    'Rerendering must preserve real PDF text and its selection ranges.'
  ).toBe(true);
  await writeFile(
    path.join(destination, 'pdf-resolution.json'),
    JSON.stringify({ document: TITLE, page: PAGE_NUMBER, initial, enlarged, zoomed }, null, 2)
  );
  await page.getByLabel('Zoom').selectOption('1');

  await page.getByRole('button', { name: 'Show notes' }).click();
  await expect(rail).toBeVisible();
  const before = await requireBox(original);
  const oldRail = await requireBox(rail);
  await dragLocator(
    page,
    page.getByRole('separator', { name: 'Resize original and translation' }),
    125
  );
  expect((await requireBox(original)).width).toBeGreaterThan(before.width + 110);
  await dragLocator(page, page.getByRole('separator', { name: 'Resize notes' }), -85);
  const sizedRail = await requireBox(rail);
  const sizedSource = await requireBox(original);
  expect(sizedRail.width).toBeGreaterThan(oldRail.width + 77);
  await page.reload();
  await expect(liveRun).toBeVisible();
  expect(
    Math.abs(sizedRail.width - (await requireBox(rail)).width) < 2 &&
      Math.abs(sizedSource.width - (await requireBox(original)).width) < 2
  ).toBe(true);
  await page.screenshot({ path: path.join(destination, 'resizable-panes.png'), scale: 'css' });
}

async function verifyColumnPassageAndSharedDock(page: Page, destination: string): Promise<void> {
  const reader = page.locator('#reader');
  const original = reader.locator('#original');
  const translated = reader.locator('#translated');
  const rail = reader.locator('#rail');
  const sourceRuns = page.locator('#original .pdf-native-text span[data-block-id]');
  const sides = await sourceRuns.evaluateAll((runs, example) => {
    const frame = document.querySelector('#original')!.getBoundingClientRect();
    return [false, true].map(right => {
      if (!right) {
        return example;
      }
      const run = runs.find(
        el =>
          el.textContent!.trim().length > 20 &&
          el.getBoundingClientRect().top > frame.top + 30 &&
          (el.getBoundingClientRect().left - frame.left) / frame.width > 0.5 === right &&
          document.querySelector(
            '#translated .pdf-translated-text[data-role="paragraph"][data-block-id="' +
              (el as HTMLElement).dataset.blockId +
              '"]:not([hidden])'
          )
      );
      if (!run) {
        throw new Error('Missing printed column.');
      }
      return (run as HTMLElement).dataset.blockId!;
    });
  }, EXAMPLE_BLOCK);
  const right = sourceRuns
    .filter({ hasText: /./ })
    .and(page.locator('[data-block-id="' + sides[1] + '"]'))
    .first();
  const left = page
    .locator('#original .pdf-native-text span[data-block-id="' + sides[0] + '"]')
    .first();

  await page.getByLabel('Translation scope').selectOption('column');
  await left.click();
  await expect(page.getByText('Left printed column', { exact: true })).toBeVisible();
  await right.click();
  await expect(page.getByText('Right printed column', { exact: true })).toBeVisible();
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();
  await page.screenshot({
    path: path.join(destination, 'active-printed-column.png'),
    scale: 'css'
  });

  await page.getByLabel('Translation scope').selectOption('passage');
  await left.evaluate(el => {
    const text = el.firstChild as Text;
    document.getSelection()!.collapse(text, 1);
  });
  const focus = page.locator('#translated .pdf-translated-text:visible');
  await page.waitForFunction(
    id =>
      document
        .querySelector('#translated [data-active-block]')
        ?.getAttribute('data-active-block') === id,
    sides[0]
  );
  expect(await focus.count()).toBe(1);
  await expect(focus).toHaveAttribute('data-block-id', sides[0]);
  expect(
    await focus.evaluate(el => parseFloat(getComputedStyle(el).fontSize))
  ).toBeGreaterThanOrEqual(16);
  await page.screenshot({ path: path.join(destination, 'active-passage.png'), scale: 'css' });

  const word = CUSTOM_PDF ? 'residual' : 'physical';
  const run = page
    .locator('#original .pdf-native-text span[data-block-id="' + sides[0] + '"]')
    .filter({ hasText: word })
    .first();
  await verifyChatDuringFirstPaint(page, run, word, sides[1]);
  await expect(focus).toBeVisible();
  await expect(page.getByLabel('Translation scope')).toHaveValue('passage');
  await expect(focus).toHaveAttribute('data-block-id', sides[0]);

  const picked = await dragWord(page, run, word);
  const selection = page.locator('#card .selection-main');
  const dock = reader.locator('#selectionDock');
  const ask = selection.getByRole('button', { name: 'Ask AI' });
  const write = selection.getByRole('button', { name: 'Write note' });
  const question = dock.getByRole('textbox', { name: 'Message about this selection' });
  const note = dock.getByRole('textbox', { name: 'Your note' });
  const mark = original.locator('.pdf-quote-mark').first();
  await expect(selection.getByRole('heading', { name: picked, exact: true })).toBeVisible();
  await expect(mark).toBeVisible();
  await ask.click();
  await question.fill('Which feature is preserved?');
  const unobstructed = await mark.evaluate(el => {
    const r = el.getBoundingClientRect();
    return Boolean(
      document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('#original')
    );
  });
  expect(unobstructed, 'The shared dock must leave the selected text exposed.').toBe(true);
  const paperBox = await requireBox(reader.locator('#paperScroll'));
  expect((await requireBox(dock)).y).toBeGreaterThanOrEqual(paperBox.y + paperBox.height - 1);
  await write.click();
  await note.fill('Keep this draft with the selected phrase.');
  await expect(question).toBeHidden();
  await ask.click();
  await expect(question).toHaveValue('Which feature is preserved?');
  await expect(note).toBeHidden();
  await page.screenshot({
    path: path.join(destination, 'shared-passage-dock.png'),
    scale: 'css'
  });
  await dock.getByRole('button', { name: 'Close chat' }).click();
  await expect(question).toBeHidden();
  await expect(dock).toBeVisible();
  await expect(ask).toBeFocused();
  await expect(mark).toBeVisible();
  await write.press('Enter');
  await expect(note).toHaveValue('Keep this draft with the selected phrase.');
  await note.press('Escape');
  await expect(note).toBeHidden();
  await expect(dock).toBeVisible();
  await expect(write).toBeFocused();
  await expect(mark).toBeVisible();
  await selection.getByRole('button', { name: 'Close selection' }).click();
  await expect(mark).toBeHidden();
  await expect(reader.locator('#paperScroll')).toBeFocused();
  await page.getByLabel('More actions').click();
  await page.getByRole('button', { name: 'Reset reading layout' }).click();
  await expect(reader).toHaveAttribute('data-reading-mode', 'source');
  await expect(translated).toBeHidden();
  await expect(rail).toBeHidden();
  await page.getByRole('button', { name: 'Bilingual', exact: true }).click();
  await expect(page.getByLabel('Translation scope')).toHaveValue('page');
  expect(
    Math.abs((await requireBox(original)).width - (await requireBox(translated)).width)
  ).toBeLessThan(2);
}

async function verifyEmbeddedLaptopLayouts(
  browser: Browser,
  host: HostFixture,
  id: string,
  title: string,
  pageNumber: number,
  destination: string
): Promise<void> {
  const laptops = [];
  for (const size of [
    { width: 1280, height: 720, dpr: 1.5 },
    { width: 1536, height: 864, dpr: 1.25 }
  ]) {
    const laptop = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: size.dpr,
      locale: 'en-US'
    });
    try {
      const embedded = await laptop.newPage();
      const frame = await openReader(embedded, host.authenticatedUrl);
      const desk = frame.locator('#reader');
      const showNotebook = frame.getByRole('button', { name: 'Show notes' });
      await expect(desk).toHaveAttribute('data-reading-mode', 'source');
      expect((await requireBox(frame.locator('#original'))).width).toBeGreaterThanOrEqual(720);
      await expect(frame.locator('#translated')).toBeHidden();
      await expect(desk).toHaveAttribute('data-notebook-open', 'false');
      await frame.getByRole('button', { name: 'Bilingual', exact: true }).click();
      await expect(frame.getByLabel('Translation scope')).toHaveValue('column');
      await showNotebook.click();
      await frame.locator('#original .pdf-native-text [data-block-id="p6-b7"]').first().click();
      await expect(frame.getByText('Right printed column', { exact: true })).toBeVisible();
      const dimensions = await desk.evaluate(el => {
        const original = el.querySelector('#original')!.getBoundingClientRect();
        const target = el.querySelector('#translated')!.getBoundingClientRect();
        const action = el.querySelector('#more')!.getBoundingClientRect();
        return {
          iframe: innerWidth,
          original: original.width,
          translation: target.width,
          buttonsInFrame: action.right <= innerWidth,
          overflow: document.documentElement.scrollWidth - innerWidth,
          notesOpen: el.getAttribute('data-notebook-open')
        };
      });
      expect(
        dimensions.iframe < size.width &&
          dimensions.original > 400 &&
          dimensions.translation > 220 &&
          dimensions.buttonsInFrame &&
          dimensions.overflow <= 1
      ).toBe(true);
      if (size.width === 1280) {
        await expect(frame.getByRole('tab', { name: 'Notes', exact: true })).toBeVisible();
        const notebook = frame.locator('#rail');
        const start = (await requireBox(notebook)).width;
        const grip = frame.getByRole('separator', { name: 'Resize notes' });
        await dragLocator(embedded, grip, -45);
        expect((await requireBox(notebook)).width).toBeGreaterThanOrEqual(start + 40);
        await grip.press('ArrowRight');
        expect(Math.abs((await requireBox(notebook)).width - start - 25)).toBeLessThan(3);
        await expect(notebook).toBeVisible();
        await selectRunText(
          frame.locator('#original .pdf-native-text [data-block-id="p6-b7"]').first(),
          11
        );
        await frame.getByRole('button', { name: 'Close selection' }).click();
      }
      const actual = await frame
        .locator('.pdf-raster')
        .first()
        .evaluate(async () => {
          const deadline = performance.now() + 8000;
          for (;;) {
            const canvases = [...document.querySelectorAll<HTMLCanvasElement>('.pdf-raster')];
            const ratios = canvases.map(
              canvas => canvas.width / canvas.getBoundingClientRect().width
            );
            if (ratios.length === 2 && ratios.every(ratio => ratio >= devicePixelRatio - 0.005)) {
              return ratios;
            }
            if (performance.now() > deadline) {
              throw new Error('Embedded rasters remained below display density: ' + ratios);
            }
            await new Promise(requestAnimationFrame);
          }
        });
      await embedded.screenshot({
        path: path.join(destination, 'laptop-' + size.width + '.png'),
        scale: 'device'
      });
      laptops.push({ ...size, ...dimensions, canvasPixelsPerCssPixel: actual });
      if (size.width === 1536) {
        const visibleReader = embedded
          .frames()
          .find(candidate => candidate.url().includes('/api/paper-reader/app/index.html'));
        expect(visibleReader).toBeTruthy();
        await visibleReader!.goto(
          host.origin + '/api/paper-reader/app/index.html?doc=' + id + '&page=' + pageNumber
        );
        const density = await idleDensity(embedded, visibleReader!);
        await writeFile(
          path.join(destination, 'idle-density.json'),
          JSON.stringify({ paper: title, page: pageNumber, ...density }, null, 2)
        );
      }
    } finally {
      await laptop.close();
    }
  }
  await writeFile(path.join(destination, 'laptop-layouts.json'), JSON.stringify(laptops, null, 2));
}

test('verifies notebook layouts, high-DPR rasters, splitters, column/passage focus, mobile chrome, and embedded iframe DPR updates', async ({
  browser,
  dshHost
}) => {
  test.setTimeout(150_000);
  const bytes = await readFile(
    CUSTOM_PDF ?? new URL('../../public/assets/pagedattention.pdf', import.meta.url)
  );
  let closeTranslator: (() => Promise<void>) | undefined;
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1000, height: 800 },
    deviceScaleFactor: 2
  });
  try {
    const page = await context.newPage();
    const failures: string[] = [];
    page.on('pageerror', error => failures.push(error.message));
    await page.goto(dshHost.authenticatedUrl);
    const result = await context.request.post(
      dshHost.origin + '/api/paper-reader/import-pdf?title=' + encodeURIComponent(TITLE),
      { headers: { 'Content-Type': 'application/pdf' }, data: bytes }
    );
    expect(result.status()).toBe(200);
    const { doc } = (await result.json()) as { doc: { id: string } };
    closeTranslator = await setupTranslationFixture(context, dshHost, doc.id, bytes);
    const destination = CUSTOM_PDF
      ? path.join(dshHost.artifacts, 'reviews', 'reading-desk')
      : path.join(dshHost.scratch, 'review');
    await mkdir(destination, { recursive: true });
    const docUrl =
      dshHost.origin + '/api/paper-reader/app/index.html?doc=' + doc.id + '&page=' + PAGE_NUMBER;
    await page.goto(docUrl);
    await expect(
      page.locator('#original .pdf-native-text span[data-block-id]').first()
    ).toBeVisible();
    await expect(page.getByText('Opening document…', { exact: true })).toBeHidden();
    const reader = page.locator('#reader');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');
    expect((await requireBox(reader.locator('#original'))).width).toBeGreaterThanOrEqual(720);
    await expect(reader.locator('#translated')).toBeHidden();
    await expect(reader.locator('#rail')).toBeHidden();

    await verifyNotebookLayouts(page);
    await verifyRasterZoomAndSplitters(page, destination, failures);
    await verifyColumnPassageAndSharedDock(page, destination);
    await assertDesktopChromeCraft(page);
    await verifyMobileChromeJourney(
      page,
      browser,
      dshHost.authenticatedUrl,
      docUrl,
      PAGE_NUMBER,
      Boolean(CUSTOM_PDF)
    );
    await verifyEmbeddedLaptopLayouts(browser, dshHost, doc.id, TITLE, PAGE_NUMBER, destination);
    expect(failures).toEqual([]);
  } finally {
    await context.close();
    await closeTranslator?.();
  }
});
