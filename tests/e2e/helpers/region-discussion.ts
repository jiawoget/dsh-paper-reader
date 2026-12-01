import assert from 'node:assert/strict';
import type { Locator, Page } from '@playwright/test';
import { sampleBlockZh, startChatModelFixture } from './fixtures.js';
import { dragBox } from '../selection-gestures.js';

export type Bounds = readonly [left: number, top: number, right: number, bottom: number];
export interface Crop {
  aspect: number;
  pixels: number[];
}
export interface ModelCall {
  image?: string;
  text: string;
  answer: string;
}

const SAMPLE_WIDTH = 64;
const SAMPLE_HEIGHT = 48;

export const REPLIES = [
  '截图里的箭头从块表指向物理块。',
  '查块表的第 0 项，即可找到逻辑块 0 对应的物理块。',
  '所检阅的当前截图中未显示吞吐量曲线，其他页面未检查。',
  '这个选框只覆盖图右侧的一部分物理块。',
  '每行对应一个块表项，记录一个逻辑块的物理位置。',
  'The crop shows the block table and part of the physical block grid.',
  'The physical blocks are the cells on the right side of the crop.'
];

export type VisionFixture = Awaited<ReturnType<typeof visionFixture>>;

function tryBuildSampleTranslation(latest: string): string | null {
  try {
    const parsed = JSON.parse(latest) as { blocks?: { id: string; text: string }[] };
    if (!parsed.blocks?.length) {
      return null;
    }
    const translations = Object.fromEntries(
      parsed.blocks.map(block => [block.id, sampleBlockZh(block.text)])
    );
    return JSON.stringify({ translations });
  } catch {
    return null;
  }
}

export async function visionFixture() {
  let replyIndex = 0;
  const srv = await startChatModelFixture<ModelCall>('region-vision-fixture', (req, record) => {
    if (req.model !== 'region-vision-fixture') {
      return { status: 400 };
    }
    const sampleTranslation = tryBuildSampleTranslation(req.userText);
    if (sampleTranslation !== null) {
      return { content: sampleTranslation };
    }
    const answer = REPLIES[replyIndex++] ?? 'This extra answer was not expected.';
    record({ image: req.images[0], text: req.userText, answer });
    return { content: answer };
  });
  return {
    calls: srv.calls,
    model: srv.model,
    key: srv.key,
    baseUrl: srv.url,
    close: srv.close
  };
}

export function figure(page: Page): Locator {
  return page.locator('#original .pdf-figure[data-block-id="figure-6"]');
}

export async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  assert.ok(bounds, 'The intended control or PDF crop must be visible.');
  return bounds;
}

export async function drawCrop(page: Page, area: Bounds, touch = false): Promise<Crop> {
  const trigger = page.locator('#captureRegion');
  if (touch) {
    await trigger.tap();
  } else {
    await trigger.click();
  }
  await page.locator('.pdf-capture-surface').waitFor();
  const subject = figure(page);
  await subject.scrollIntoViewIfNeeded();
  const rect = await box(subject);
  const start = {
    x: Math.round(rect.x + area[0] * rect.width),
    y: Math.round(rect.y + area[1] * rect.height)
  };
  const end = {
    x: Math.round(rect.x + area[2] * rect.width),
    y: Math.round(rect.y + area[3] * rect.height)
  };
  const width = end.x - start.x;
  const height = end.y - start.y;
  const paper = await box(page.locator('#original canvas.pdf-raster'));
  const sourceArea = {
    x: (start.x - paper.x) / paper.width,
    y: (start.y - paper.y) / paper.height,
    width: width / paper.width,
    height: height / paper.height
  };
  await dragBox(page, start, end, touch);
  await page.locator('.pdf-capture-actions').waitFor();
  const marker = await box(page.locator('#original .pdf-region-marker'));
  const endError = Math.max(
    Math.abs(marker.x - start.x),
    Math.abs(marker.y - start.y),
    Math.abs(marker.x + marker.width - end.x),
    Math.abs(marker.y + marker.height - end.y)
  );
  assert.ok(endError <= 2, 'The selection marker must follow both pointer endpoints.');

  const pixels = await page.evaluate(
    async ({ sourceArea, sampleWidth, sampleHeight }) => {
      const moduleUrl = new URL('../vendor/pdf.mjs', location.href).href;
      const pdfjs: typeof import('pdfjs-dist') = await import(moduleUrl);
      const task = pdfjs.getDocument({
        url: new URL('assets/pagedattention.pdf', location.href).href,
        standardFontDataUrl: new URL('../vendor/standard_fonts/', location.href).href
      });
      try {
        const sheet = await (await task.promise).getPage(6);
        const viewport = sheet.getViewport({ scale: 3 });
        const source = document.createElement('canvas');
        source.width = Math.ceil(viewport.width);
        source.height = Math.ceil(viewport.height);
        await sheet.render({ canvas: source, viewport, background: '#ffffff' }).promise;
        const sample = document.createElement('canvas');
        sample.width = sampleWidth;
        sample.height = sampleHeight;
        const ctx = sample.getContext('2d')!;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          source,
          sourceArea.x * source.width,
          sourceArea.y * source.height,
          sourceArea.width * source.width,
          sourceArea.height * source.height,
          0,
          0,
          sampleWidth,
          sampleHeight
        );
        return Array.from(ctx.getImageData(0, 0, sampleWidth, sampleHeight).data);
      } finally {
        await task.destroy();
      }
    },
    { sourceArea, sampleWidth: SAMPLE_WIDTH, sampleHeight: SAMPLE_HEIGHT }
  );
  assert.ok(
    pixels.some((value, index) => index % 4 === 0 && value < 190),
    'The named PDF area contains drawn ink.'
  );
  return { aspect: width / height, pixels };
}

export async function matchesCrop(
  page: Page,
  url: string | undefined,
  expected: Crop
): Promise<void> {
  assert.ok(
    url && url.startsWith('data:image/png;base64,'),
    'The model must receive a PNG through image_url.'
  );
  const png = Buffer.from(url.split(',')[1], 'base64');
  assert.equal(
    png.subarray(0, 8).toString('hex'),
    '89504e470d0a1a0a',
    'The attachment must be usable PNG bytes.'
  );
  const actualWidth = png.readUInt32BE(16);
  const actualHeight = png.readUInt32BE(20);
  const actualAspect = actualWidth / actualHeight;
  assert.ok(
    Math.abs(actualAspect / expected.aspect - 1) < 0.05,
    'The PNG aspect ratio must fit the dragged box, received ' +
      actualWidth +
      '×' +
      actualHeight +
      '.'
  );
  const values = await page.evaluate(
    async ({ url, sampleWidth, sampleHeight }) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = sampleWidth;
      canvas.height = sampleHeight;
      const ctx = canvas.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
    },
    { url, sampleWidth: SAMPLE_WIDTH, sampleHeight: SAMPLE_HEIGHT }
  );
  assert.ok(
    values.some((value, index) => index % 4 === 0 && value < 190),
    'The PNG must contain ink from the PDF.'
  );
  const meanError =
    values.reduce(
      (total, value, index) =>
        total + (index % 4 === 3 ? 0 : Math.abs(value - expected.pixels[index])),
      0
    ) /
    (SAMPLE_WIDTH * SAMPLE_HEIGHT * 3);
  assert.ok(
    meanError < 14,
    'The PNG must contain the pixels in the dragged box, mean sample error ' +
      meanError.toFixed(2) +
      '.'
  );
}

export function chat(page: Page): Locator {
  return page.locator('#card .selection-chat');
}

export async function sendQuestion(page: Page, question: string, touch = false): Promise<void> {
  const input = chat(page).getByRole('textbox');
  await input.fill(question);
  if (touch) {
    await chat(page).getByRole('button', { name: 'Send', exact: true }).tap();
  } else {
    await input.press('Enter');
  }
}

export async function answer(page: Page, text: string): Promise<void> {
  await chat(page).locator('.selection-answer').getByText(text, { exact: true }).waitFor();
}

export function priorTurns(call: ModelCall, question: string, answerText: string): void {
  const from = call.text.indexOf(question);
  assert.ok(
    from >= 0 && call.text.indexOf(answerText, from) > from,
    'The model must receive the preceding reader and assistant turn in order.'
  );
}

export async function touchCancelRestoresView(page: Page, previousView: Locator): Promise<void> {
  const trigger = page.locator('#captureRegion');
  const surface = page.locator('.pdf-capture-surface');
  await previousView.waitFor();
  const offset = await page.locator('#paperScroll').evaluate(node => {
    node.scrollTo({ top: 145, left: 28, behavior: 'instant' });
    return { top: node.scrollTop, left: node.scrollLeft };
  });
  assert.ok(offset.top > 0, 'The cancellation check must start partway down the document.');
  await trigger.tap();
  await surface.waitFor();
  await page.locator('#original .pdf-sheet').waitFor();
  assert.equal(
    await previousView.isVisible(),
    false,
    'The original paper must temporarily replace the current view.'
  );
  await trigger.tap();
  await surface.waitFor({ state: 'hidden' });
  await previousView.waitFor();
  await page.waitForFunction(({ top, left }) => {
    const node = document.getElementById('paperScroll')!;
    return Math.abs(node.scrollTop - top) <= 1 && Math.abs(node.scrollLeft - left) <= 1;
  }, offset);
}
