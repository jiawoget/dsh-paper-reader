import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import sharp from 'sharp';
import { sampleTranslationJson, startChatModelFixture } from './fixtures.js';
import { samplePdfCanvas } from './reader.js';
import { openReader, type HostFixture } from '../host.js';
import { dragBox } from '../selection-gestures.js';

export const FIRST_QUESTION = '图 6 中，块表的箭头指向哪里？';
export const FOLLOWUP_QUESTION = '对照图 7，两个请求如何复用同一片物理内存？';
export const SEPARATE_QUESTION = '第 4.4 节说并行采样为读者提供什么？';
export const FIRST_ANSWER = '块表把逻辑块映射到物理块。图 6 中，逻辑块 0 映射到物理块 7。';
export const EXCERPT = '同一片物理内存容纳两个请求的 KV 缓存。';
export const FOLLOWUP_ANSWER = EXCERPT + '每个请求的块表独立记录映射。';
export const SEPARATE_ANSWER = '它从同一个提示生成多个输出，供使用者选择。';
export const OWN_NOTE = '我的判断：容量可按块分配，每个请求保留自己的索引。';

const ANSWERS = new Map([
  [FIRST_QUESTION, FIRST_ANSWER],
  [FOLLOWUP_QUESTION, FOLLOWUP_ANSWER],
  [SEPARATE_QUESTION, SEPARATE_ANSWER]
]);

const ORIGINAL_SENTENCE =
  'Each block table entry records the corresponding physical blocks of a logical block and the number of filled positions.';

type Point = { x: number; y: number };
export type Capture = { width: number; height: number; pixels: number[] };
export type ModelCall = { question: string; history?: unknown; images: string[] };

export const createQuestionModel = () =>
  startChatModelFixture<ModelCall>(
    'reading-two-figures',
    ({ model, userText, allImages }, record) => {
      const input = JSON.parse(userText || '{}') as {
        question: string;
        history?: unknown;
        blocks?: { id: string; text: string }[];
      };
      if (model === 'reading-two-figures' && input.blocks) {
        return { content: sampleTranslationJson(input.blocks) };
      }
      const answer = ANSWERS.get(input.question);
      if (model !== 'reading-two-figures' || !answer) {
        return { status: 422 };
      }
      record({ question: input.question, history: input.history, images: allImages });
      return { content: answer };
    }
  );

function deviceOptions(mobile: boolean) {
  return {
    locale: 'zh-CN',
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1
  };
}

export async function activateControl(control: Locator, mobile: boolean): Promise<void> {
  if (mobile) {
    await control.tap();
  } else {
    await control.click();
  }
}

export async function resolveStandaloneReaderUrl(
  browser: Browser,
  host: HostFixture
): Promise<string> {
  const context = await browser.newContext({ ...deviceOptions(false), locale: 'en-US' });
  try {
    const shell = await context.newPage();
    const pane = await openReader(shell, host.authenticatedUrl);
    await pane.getByRole('button', { name: 'More actions' }).click();
    const [page] = await Promise.all([
      context.waitForEvent('page'),
      pane.getByRole('button', { name: 'Open in new tab' }).click()
    ]);
    await expect(page.getByText('PagedAttention.pdf', { exact: true })).toBeVisible();
    return page.url();
  } finally {
    await context.close();
  }
}

export async function openZhDesk(
  browser: Browser,
  host: HostFixture,
  url: string,
  mobile: boolean
) {
  const context = await browser.newContext(deviceOptions(mobile));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('PagedAttention.pdf', { exact: true })).toBeVisible();
  return { context, page };
}

const dragGesture = (page: Page, start: Point, end: Point, touch = false, pace = 0) =>
  dragBox(page, start, end, touch, 14, pace);

export function figureLocator(page: Page, number: 6 | 7): Locator {
  return page.locator(`#original .pdf-figure[data-block-id="figure-${number}"]`);
}

export async function drawFigure(page: Page, number: 6 | 7, mobile: boolean): Promise<Capture> {
  await expect(page.locator('.pdf-capture-surface')).toBeVisible();
  const region = figureLocator(page, number);
  await region.scrollIntoViewIfNeeded();
  const rect = await region.boundingBox();
  expect(rect).not.toBeNull();
  const start = {
    x: Math.round(rect!.x + rect!.width * 0.01),
    y: Math.round(rect!.y + rect!.height * 0.025)
  };
  const end = {
    x: Math.round(rect!.x + rect!.width * 0.99),
    y: Math.round(rect!.y + rect!.height * 0.975)
  };
  const width = end.x - start.x;
  const height = end.y - start.y;
  const pixels = await samplePdfCanvas(page, [start.x, start.y, width, height], 'rgba', [48, 32]);
  await dragGesture(page, start, end, mobile);
  return { width, height, pixels };
}

export async function cropFigure(page: Page, number: 6 | 7, mobile: boolean) {
  await activateControl(page.getByRole('button', { name: '截图问 AI' }), mobile);
  const capture = await drawFigure(page, number, mobile);
  const choices = page.locator('.pdf-capture-actions');
  await expect(choices).toBeVisible();
  return { choices, capture };
}

export function visibleDiscussion(page: Page): Locator {
  return page.locator('.selection-chat:visible');
}

export async function askQuestion(page: Page, question: string, mobile: boolean): Promise<Locator> {
  const conversation = visibleDiscussion(page);
  await conversation.getByRole('textbox').fill(question);
  await activateControl(conversation.getByRole('button', { name: '发送', exact: true }), mobile);
  const reply = conversation
    .locator('.selection-answer')
    .getByText(ANSWERS.get(question)!, { exact: true });
  await expect(reply).toBeVisible();
  return reply;
}

async function textPoints(locator: Locator, phrase: string) {
  await locator.scrollIntoViewIfNeeded();
  return locator.evaluate((element, value) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let node;
    while ((node = walker.nextNode()) instanceof Text) {
      nodes.push(node);
    }
    const content = nodes.map(text => text.data).join('');
    const start = content.indexOf(value);
    if (start < 0) {
      throw new Error('Cannot locate the printed text: ' + value);
    }
    const end = start + value.length;
    const range = document.createRange();
    let offset = 0;
    for (const text of nodes) {
      const last = offset + text.data.length;
      if (start >= offset && start < last) {
        range.setStart(text, start - offset);
      }
      if (end > offset && end <= last) {
        range.setEnd(text, end - offset);
        break;
      }
      offset = last;
    }
    const rects = [...range.getClientRects()].filter(rect => rect.width && rect.height);
    const left = rects[0];
    const right = rects.at(-1)!;
    return {
      start: { x: left.left + 0.2, y: left.top + left.height / 2 },
      end: { x: right.right - 0.2, y: right.top + right.height / 2 }
    };
  }, phrase);
}

async function mouseSelectPhrase(page: Page, locator: Locator, phrase: string): Promise<void> {
  const bounds = await textPoints(locator, phrase);
  await dragGesture(page, bounds.start, bounds.end);
}

export async function verifyAttachmentPixels(
  url: string | undefined,
  expected: Capture
): Promise<void> {
  expect(url?.startsWith('data:image/png;base64,')).toBe(true);
  const png = Buffer.from(url!.replace(/^data:image\/png;base64,/, ''), 'base64');
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  expect(Math.abs(width / height / (expected.width / expected.height) - 1)).toBeLessThan(0.05);
  const values = await sharp(png).resize(48, 32, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  const difference =
    values.reduce(
      (total, value, index) =>
        total + (index % 4 === 3 ? 0 : Math.abs(value - expected.pixels[index])),
      0
    ) /
    (48 * 32 * 3);
  expect(difference).toBeLessThan(21);
}

export async function readBundledTranslation(page: Page, mobile: boolean): Promise<Locator> {
  if (mobile) {
    await activateControl(page.locator('#more'), mobile);
    await activateControl(
      page.locator('#menu').getByRole('button', { name: '读正文', exact: true }),
      mobile
    );
    const paragraph = page
      .getByRole('region', { name: '本页正文' })
      .getByText(ORIGINAL_SENTENCE, { exact: false })
      .first();
    await mouseSelectPhrase(page, paragraph, ORIGINAL_SENTENCE);
  } else {
    const textLayer = page.locator('#original .pdf-native-text');
    const left = textLayer.getByText('physical KV blocks of each request. Each block table entry', {
      exact: true
    });
    const right = textLayer.getByText(
      'and the number of filled positions. Separating logical and',
      {
        exact: true
      }
    );
    await left.scrollIntoViewIfNeeded();
    await right.scrollIntoViewIfNeeded();
    const from = await textPoints(left, 'Each block table entry');
    const to = await textPoints(right, 'and the number of filled positions.');
    await dragGesture(page, from.start, to.end);
  }
  const selection = page.locator('#card');
  await expect(selection.getByRole('heading', { name: '选段译文' })).toBeVisible();
  await expect(
    selection.getByText('每个块表条目记录逻辑块对应的物理块及已填充槽位数。', { exact: true })
  ).toBeVisible();
  return selection;
}

export async function saveReaderNote(
  page: Page,
  reply: Locator,
  mobile: boolean
): Promise<Locator> {
  await mouseSelectPhrase(page, reply, EXCERPT);
  const turn = reply.locator(
    'xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," chat-turn ")][1]'
  );
  await activateControl(turn.getByRole('button', { name: '记下选句', exact: true }), mobile);
  await expect(turn.getByText('已记入', { exact: true })).toBeVisible();
  const notebook = page.getByLabel('阅读笔记', { exact: true });
  const editor = notebook.getByRole('textbox', { name: '笔记 Markdown' });
  await activateControl(turn.getByRole('button', { name: '查看', exact: true }), mobile);
  await editor.press('Control+End');
  await page.keyboard.insertText('\n\n' + OWN_NOTE);
  await activateControl(notebook.getByRole('button', { name: '保存', exact: true }), mobile);
  await expect(notebook.getByText('已保存到本机', { exact: true })).toBeVisible();
  return notebook;
}

export async function readEarlierReply(
  page: Page,
  conversation: Locator,
  mobile: boolean
): Promise<void> {
  const first = conversation.getByText(FIRST_ANSWER, { exact: true });
  const log = conversation.getByRole('log');
  const area = await log.boundingBox();
  const answer = await first.boundingBox();
  expect(area && answer).toBeTruthy();
  if (answer!.y >= area!.y && answer!.y + answer!.height <= area!.y + area!.height) {
    return;
  }
  const center = { x: area!.x + area!.width / 2, y: area!.y + area!.height / 2 };
  if (mobile) {
    expect(
      await log.evaluate(
        (node, point) => node.contains(document.elementFromPoint(point.x, point.y)),
        center
      )
    ).toBe(true);
    const offset = () => log.evaluate(node => node.scrollTop);
    const before = await offset();
    let after = before;
    for (let i = 0; i < 3; i++) {
      await dragGesture(
        page,
        center,
        {
          x: center.x,
          y: Math.min(page.viewportSize()!.height - 15, center.y + area!.height * 0.75)
        },
        true,
        20
      );
      after = await offset();
      const box = await first.boundingBox();
      if (
        (box && box.y >= area!.y - 1 && box.y + box.height <= area!.y + area!.height + 1) ||
        after === 0
      ) {
        break;
      }
    }
    expect(after).toBeLessThan(before);
  } else {
    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel(0, -area!.height);
  }
  await page.waitForFunction(expected => {
    const scroller = document.querySelector('.selection-chat:not([hidden]) [role="log"]');
    const target = [...(scroller?.querySelectorAll('.selection-answer p') ?? [])].find(
      item => item.textContent?.trim() === expected
    );
    if (!scroller || !target) {
      return false;
    }
    const viewport = scroller.getBoundingClientRect();
    const replyRect = target.getBoundingClientRect();
    return replyRect.top >= viewport.top - 1 && replyRect.bottom <= viewport.bottom + 1;
  }, FIRST_ANSWER);
}
