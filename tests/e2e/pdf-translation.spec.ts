import { randomInt } from 'node:crypto';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { localTranslationAvailable } from '../../src/server/local-translation.js';
import { expect, test } from './fixtures.js';
import { sampleBlockZh, startBlockTranslationFixture } from './helpers/fixtures.js';
import {
  configureModelConnection,
  importPdfViaLibrary,
  requireBox,
  sheet,
  trackTranslationPageRequests,
  turnToPage,
  waitReaderReady,
  type ReaderScope
} from './helpers/pdf-reader.js';
import { openReader } from './host.js';

async function targetText(reader: ReaderScope, number: number): Promise<string> {
  const parts = await sheet(reader, 'Simplified Chinese', number)
    .locator('[lang="zh-CN"][data-block-id]:visible')
    .allInnerTexts();
  return parts.join('\n');
}

function countHan(text: string): number {
  return Array.from(text.matchAll(/\p{Unified_Ideograph}/gu)).length;
}

async function readBlockIds(
  reader: ReaderScope,
  side: 'Original' | 'Simplified Chinese',
  num: number
) {
  const selector =
    side === 'Original'
      ? '.pdf-native-text [data-block-id]'
      : '[lang="zh-CN"][data-block-id]:visible';
  return sheet(reader, side, num)
    .locator(selector)
    .evaluateAll(nodes =>
      Array.from(
        new Set(nodes.map(node => (node as HTMLElement).dataset.blockId).filter(Boolean))
      ).sort()
    );
}

async function verifyTranslatedPage(reader: ReaderScope, number: number): Promise<number> {
  const target = sheet(reader, 'Simplified Chinese', number);
  await expect(target.locator('[lang="zh-CN"][data-block-id]:visible').first()).toBeVisible({
    timeout: 60_000
  });
  await expect(target.locator('.pdf-translation-state')).toBeHidden({ timeout: 60_000 });
  const text = await targetText(reader, number);
  const characters = countHan(text);
  expect(characters).toBeGreaterThanOrEqual(20);

  const [sourceIds, targetIds] = await Promise.all([
    readBlockIds(reader, 'Original', number),
    readBlockIds(reader, 'Simplified Chinese', number)
  ]);
  expect(targetIds).toEqual(sourceIds);

  const missing = await target
    .locator('[lang="zh-CN"][data-block-id]')
    .evaluateAll(nodes =>
      nodes
        .filter(
          node =>
            !(node instanceof HTMLElement) ||
            !node.innerText.trim() ||
            node.getClientRects().length === 0
        )
        .map(node => (node as HTMLElement).dataset.blockId)
    );
  expect(missing).toEqual([]);

  const clipped = await target
    .locator('[lang="zh-CN"][data-block-id]:visible')
    .evaluateAll(nodes =>
      nodes
        .filter(
          node =>
            node.scrollHeight > node.clientHeight + 2 || node.scrollWidth > node.clientWidth + 2
        )
        .map(node => (node as HTMLElement).dataset.blockId)
    );
  expect(clipped).toEqual([]);

  if (number === 4) {
    for (const value of ['800', '1.6', '20.4']) {
      expect(text).toContain(value);
    }
  }
  return characters;
}

async function verifyFigureAndTextPixels(page: Page, reader: ReaderScope): Promise<void> {
  const original = await sheet(reader, 'Original', 4).screenshot({ animations: 'disabled' });
  const translation = await sheet(reader, 'Simplified Chinese', 4).screenshot({
    animations: 'disabled'
  });
  const pixels = await page.evaluate(
    async ([left, right]) => {
      const decode = async (base64: string) => {
        const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(500, 647);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        image.close();
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      const [source, target] = await Promise.all([decode(left), decode(right)]);
      let sourceFigure = 0;
      let sharedFigure = 0;
      let marked = 0;
      let different = 0;
      const isColored = (data: Uint8ClampedArray, offset: number) =>
        Math.max(data[offset], data[offset + 1], data[offset + 2]) -
          Math.min(data[offset], data[offset + 1], data[offset + 2]) >
        28;
      const tally = (x: number, y: number) => {
        const offset = (y * 500 + x) * 4;
        if (y < 118) {
          if (isColored(source, offset)) {
            sourceFigure++;
            sharedFigure += isColored(target, offset) ? 1 : 0;
          }
          return;
        }
        if (y > 184 && (source[offset] < 185 || target[offset] < 185)) {
          marked++;
          different += Math.abs(source[offset] - target[offset]) > 38 ? 1 : 0;
        }
      };
      for (let y = 25; y < 587; y++) {
        for (let x = 20; x < 480; x++) {
          tally(x, y);
        }
      }
      return { sourceFigure, sharedFigure, marked, different };
    },
    [original.toString('base64'), translation.toString('base64')]
  );
  expect(pixels.sourceFigure).toBeGreaterThan(130);
  expect(pixels.sharedFigure / pixels.sourceFigure).toBeGreaterThan(0.65);
  expect(pixels.marked).toBeGreaterThan(4500);
  expect(pixels.different / pixels.marked).toBeGreaterThan(0.33);
}

const createTranslationFixture = () =>
  startBlockTranslationFixture('paper-reader-zh-fixture', text => {
    const count = /\b(\d+)\b/.exec(text)?.[1];
    if (/library has \d+ books/i.test(text)) {
      return `图书馆有 ${count ?? ''} 本书。蓝色盒子在桌子上。`;
    }
    if (/cat is sleeping/i.test(text)) {
      return '猫正在椅子上睡觉。水在零度结冰。';
    }
    return sampleBlockZh(text);
  });

async function verifyImportedPdf(
  browserPage: Page,
  reader: ReaderScope,
  scratch: string,
  useLocalModel: boolean
): Promise<void> {
  const number = randomInt(20, 90);
  const fixture = await browserPage.context().newPage();
  await fixture.setContent(
    '<style>@page{size:letter;margin:1in}body{font:18pt Georgia}section+section{break-before:page}</style>' +
      `<section>The library has ${number} books. The blue box is on the table.</section>` +
      '<section>The cat is sleeping on a chair. Water freezes at zero degrees.</section>'
  );
  const file = path.join(scratch, 'New reading sample.pdf');
  await fixture.pdf({ path: file, preferCSSPageSize: true });
  await fixture.close();

  const requests = trackTranslationPageRequests(browserPage);
  await importPdfViaLibrary(browserPage, reader, file);
  await waitReaderReady(reader, 1);
  const first = sheet(reader, 'Simplified Chinese', 1);
  await expect(first.getByText(/\u4e66/u).first()).toBeVisible({ timeout: 150_000 });
  const firstText = await targetText(reader, 1);
  expect(firstText).toContain(String(number));
  expect(firstText).toMatch(/\u684c/u);

  const prov = reader.locator('#translationProvenance');
  await expect(prov).toBeVisible();
  await expect(prov).toHaveText(
    new RegExp((useLocalModel ? 'Local EN→ZH' : 'Online model') + ' · Live · 1/2')
  );

  await turnToPage(reader, 1, 2);
  await expect(
    sheet(reader, 'Simplified Chinese', 2)
      .getByText(/\u732b/u)
      .first()
  ).toBeVisible({
    timeout: 150_000
  });
  const secondText = await targetText(reader, 2);
  expect(secondText).toMatch(/\u6c34/u);
  expect(secondText).toMatch(/\u6905/u);
  await expect(prov).toHaveText(/Live · 2\/2/);
  expect(requests.length).toBeGreaterThanOrEqual(2);

  const before = requests.length;
  await turnToPage(reader, 2, 1);
  expect(await targetText(reader, 1)).toBe(firstText);
  await expect(prov).toHaveText(/Cached · 2\/2/);

  const sourceUrl = await reader.locator('body').evaluate(body => body.ownerDocument.location.href);
  const reopened = await browserPage.context().newPage();
  const repeated = trackTranslationPageRequests(reopened);
  await reopened.goto(sourceUrl);
  await waitReaderReady(reopened, 1);
  expect(await targetText(reopened, 1)).toBe(firstText);
  await expect(reopened.locator('#translationProvenance')).toHaveText(/Cached · 2\/2/);
  expect(requests.length).toBe(before);
  expect(repeated).toHaveLength(0);
  await reopened.close();
}

test('translates bundled and imported PDFs with figure preservation, search coverage, and cache reuse', async ({
  browser,
  dshHost
}) => {
  test.setTimeout(240_000);
  const useLocalModel = localTranslationAvailable();
  const provider = useLocalModel ? undefined : await createTranslationFixture();
  const context = await browser.newContext({
    viewport: { width: 1760, height: 1010 },
    deviceScaleFactor: 1.25,
    locale: 'en-US'
  });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const reader = await openReader(page, dshHost.authenticatedUrl);
    if (provider) {
      await configureModelConnection(reader, { baseUrl: provider.url, model: provider.model });
    }
    await reader.getByRole('button', { name: 'Bilingual', exact: true }).click();
    await waitReaderReady(reader, 6);
    await verifyTranslatedPage(reader, 6);

    const prov = reader.locator('#translationProvenance');
    await expect(prov).toBeVisible();
    await expect(prov).toHaveText(
      new RegExp((useLocalModel ? 'Local EN→ZH' : 'Online model') + ' · Live · 1/16')
    );
    expect(await prov.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

    await page.keyboard.press('Control+f');
    await reader.locator('#docSearch .doc-search-input').fill('块表');
    const cov = reader.locator('#docSearch .doc-search-coverage');
    await expect(cov).toBeVisible();
    await expect(cov).toHaveText(/\d+ match(?:es)? · 1\/16 translated pages searched/);
    await reader.getByRole('button', { name: 'Original', exact: true }).click();
    await expect(cov).toBeHidden();
    await reader.getByRole('button', { name: 'Bilingual', exact: true }).click();
    await expect(cov).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(reader.locator('#docSearch')).toBeHidden();

    await turnToPage(reader, 6, 4);
    await verifyTranslatedPage(reader, 4);
    await verifyFigureAndTextPixels(page, reader);

    const reopened = await context.newPage();
    await reopened.goto(
      await reader.locator('body').evaluate(body => body.ownerDocument.location.href)
    );
    await reopened.reload();
    await waitReaderReady(reopened, 4);
    await verifyTranslatedPage(reopened, 4);
    await expect(reopened.locator('#translationProvenance')).toHaveText(/Cached · 3\/16/);
    await reopened.close();

    await verifyImportedPdf(page, reader, dshHost.scratch, useLocalModel);
    await reader.getByRole('button', { name: 'Open library' }).click();
    await reader.getByRole('tab', { name: 'On this device' }).click();
    await reader
      .getByRole('dialog')
      .getByRole('link', { name: /PagedAttention\.pdf/ })
      .click();
    await waitReaderReady(reader, 4);

    expect(errors).toEqual([]);
    const readingArea = await requireBox(reader.locator('.workspace'));
    await page.screenshot({
      path: path.join(dshHost.artifacts, '05-pdf-reader.png'),
      animations: 'disabled',
      clip: {
        ...readingArea,
        height: Math.min(readingArea.height, Math.round(readingArea.width * 0.46))
      }
    });
  } finally {
    await context.close();
    await provider?.close();
  }
});
