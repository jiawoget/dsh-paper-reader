import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Browser, Locator, Page } from '@playwright/test';
import sharp from 'sharp';
import { bookRoot, fixturePassages, sections } from '../book-reading-fixture.js';
import type { HostFixture } from '../host.js';
import { startJsonFixture } from '../integration-fixtures.js';
import { dragBox } from '../selection-gestures.js';

const APP_ROUTE = '/api/paper-reader/app/index.html';
export const BOOK_ADDRESS = bookRoot + sections.first.slug;
export const TRANSLATED_PASSAGE =
  '计算融资总额。比较每笔交易发生的时间和金额，再判断现金流是否足以支付下一期账款。';
export const REPLIES = [
  '蓝色和绿色分别代表银行融资和股权融资。',
  '这张图比较的是银行融资和股权融资。',
  '右侧方块是绿色的。',
  '第一张图区分资金来源，第二张截图中的中英文段落比较每笔交易的时间和金额。',
  '这段译文要求比较每笔交易的时间和金额。',
  '这张流程图用两个色块表示评估步骤。'
];

export type Bounds = readonly [left: number, top: number, right: number, bottom: number];
type ModelInput = {
  regionText: string;
  question?: string;
  history?: { role: string; content: string }[];
};
type ModelPart = { type: string; text?: string; image_url?: { url: string } };
export type VisionModel = Awaited<ReturnType<typeof startVisionModel>>;
export type CropRef = Awaited<ReturnType<typeof drawCrop>>;

export const captureButton = (page: Page) =>
  page.getByRole('button', { name: /^(截图问 AI|Ask with a screenshot)$/ });
export const cropActions = (page: Page) =>
  page.getByRole('group', { name: /^(截图操作|Screenshot actions)$/ });
export const chat = (page: Page) => page.locator('#card .selection-chat');
export const preview = (page: Page) => chat(page).getByRole('img').first();
export const visibleAnswer = (page: Page, index: number) =>
  chat(page).locator('.selection-answer').getByText(REPLIES[index], { exact: true }).waitFor();

export async function startVisionModel() {
  const model = 'article-vision-fixture';
  const apiKey = randomUUID();
  const calls: { image: string; previousImages: string[]; input: ModelInput }[] = [];
  const server = await startJsonFixture((req, url, body) => {
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      return { status: 404 };
    }
    if (req.headers.authorization !== 'Bearer ' + apiKey) {
      return { status: 403 };
    }
    const envelope = body as {
      model: string;
      messages: { role: string; content: string | ModelPart[] }[];
    };
    const content = envelope.messages.findLast(message => message.role === 'user')?.content;
    if (envelope.model !== model || !content) {
      return { status: 422 };
    }
    let answer: string;
    if (typeof content === 'string') {
      const { blocks } = JSON.parse(content) as { blocks?: { id: string; text: string }[] };
      if (!blocks?.length) {
        return { status: 422 };
      }
      const translations = Object.fromEntries(
        blocks.map(({ id, text }) => [
          id,
          text.startsWith(fixturePassages.first)
            ? TRANSLATED_PASSAGE
            : '本段介绍交易金额和日期，并给出一个计算示例。'
        ])
      );
      answer = JSON.stringify({ translations });
    } else {
      const images = content.flatMap(part =>
        part.type === 'image_url' && part.image_url ? [part.image_url.url] : []
      );
      const image = images.pop();
      const text = content.find(part => part.type === 'text')?.text;
      if (!image?.startsWith('data:image/png;base64,') || !text || calls.length >= REPLIES.length) {
        return { status: 422 };
      }
      answer = REPLIES[calls.length];
      calls.push({ image, previousImages: images, input: JSON.parse(text) as ModelInput });
    }
    return {
      status: 200,
      value: {
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: answer } }]
      }
    };
  });
  return { ...server, calls, settings: { baseUrl: server.origin + '/v1', model, apiKey } };
}

export async function openArticlePage(
  browser: Browser,
  host: HostFixture,
  phone = false
): Promise<Page> {
  const page = await browser.newPage(
    phone
      ? { locale: 'en-US', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : { locale: 'zh-CN', viewport: { width: 1440, height: 940 } }
  );
  page.setDefaultTimeout(12_000);
  await page.route(/^https?:\/\//, route =>
    new URL(route.request().url()).origin === host.origin ? route.continue() : route.abort()
  );
  await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
  return page;
}

export async function openWebAddress(
  page: Page,
  host: HostFixture,
  url: string,
  title: string
): Promise<void> {
  await page.goto(host.origin + APP_ROUTE, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^(打开资料库|Open library)$/ }).click();
  const library = page.getByRole('dialog');
  await library.getByRole('button', { name: /^(打开网页|Open web page)$/ }).click();
  await library.getByRole('textbox', { name: /^(网页地址|Web address)$/ }).fill(url);
  await library
    .getByRole('button', {
      name: url === BOOK_ADDRESS ? /^(打开书籍|Open book)$/ : /^(阅读文章|Read article)$/
    })
    .click();
  await library.waitFor({ state: 'hidden' });
  await page
    .locator('#original')
    .getByRole('heading', { name: title, exact: true })
    .first()
    .waitFor();
  if (await page.locator('#closeRail').isVisible()) {
    await page.locator('#closeRail').click();
  }
}

export async function dragRectangle(
  page: Page,
  x: number,
  y: number,
  right: number,
  bottom: number,
  touch = false
) {
  const clip = { x, y, width: right - x, height: bottom - y };
  const viewport = page.viewportSize()!;
  assert.ok(
    x >= 0 && y >= 0 && right <= viewport.width && bottom <= viewport.height,
    'Drag endpoints must be on screen.'
  );
  const reference = await page.screenshot({ clip, animations: 'disabled', scale: 'css' });
  await dragBox(page, { x, y }, { x: right, y: bottom }, touch);
  return { reference, width: clip.width, height: clip.height };
}

export async function drawCrop(page: Page, target: Locator, area: Bounds, touch = false) {
  await target.scrollIntoViewIfNeeded();
  await target.evaluate(async node => {
    if (node instanceof HTMLImageElement) {
      await node.decode();
    }
  });
  if (touch) {
    await captureButton(page).tap();
  } else {
    await captureButton(page).click();
  }
  await page.getByRole('button', { name: /^(取消截图|Cancel screenshot)$/ }).waitFor();
  if (touch) {
    assert.equal(
      await page.locator('#original .web-reading-sheet').isVisible(),
      false,
      'Touch capture must keep translation visible.'
    );
  }
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  assert.ok(box, 'The same reading material must remain visible when capture starts.');
  const x = Math.round(box.x + area[0] * box.width);
  const y = Math.round(box.y + area[1] * box.height);
  const right = Math.round(box.x + area[2] * box.width);
  const bottom = Math.round(box.y + area[3] * box.height);
  const crop = await dragRectangle(page, x, y, right, bottom, touch);
  await cropActions(page).waitFor();
  return crop;
}

export async function matchesPixels(url: string, crop: CropRef): Promise<void> {
  const png = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64');
  const metadata = await sharp(png).metadata();
  assert.equal(metadata.format, 'png');
  assert.ok(
    Math.abs(metadata.width / metadata.height / (crop.width / crop.height) - 1) < 0.045,
    'The PNG must match the dragged proportions.'
  );
  const width = 80;
  const height = Math.max(8, Math.round((width * crop.height) / crop.width));
  const sample = (image: Buffer) =>
    sharp(image)
      .flatten({ background: '#fff' })
      .resize(width, height, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer();
  const [actual, expected] = await Promise.all([sample(png), sample(crop.reference)]);
  let error = 0;
  let ink = 0;
  for (let i = 0; i < expected.length; i++) {
    error += Math.abs(actual[i] - expected[i]);
    ink += 255 - expected[i];
  }
  assert.ok(
    ink / expected.length > 8,
    'The reference rectangle must contain visible illustration or text pixels.'
  );
  assert.ok(
    error / ink < 0.45,
    'Model attachment pixels must match the dragged viewport rectangle (relative error ' +
      (error / ink).toFixed(2) +
      ').'
  );
}
