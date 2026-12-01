import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Browser, Locator, Page, Request, Route } from '@playwright/test';
import sharp from 'sharp';
import { startChatModelFixture } from './fixtures.js';
import { configureModelConnection } from './pdf-reader.js';
import { samplePdfCanvas } from './reader.js';
import { openReader, type HostFixture } from '../host.js';
import { dragBox } from '../selection-gestures.js';

export const NOTE = '我需要你用德语解释下';
export const FIRST_QUESTION = '根据我的这里的笔记和截图，看一看你需要做什么，用一句话回答';
export const NEXT_QUESTION = '请现在按笔记里的要求解释这张截图。';
export const EXTRA_NOTE = '请保留 KV 缓存这个术语。';
export const REVISED_NOTE = '这次请用法语解释这段截图。\n\n只解释图下方的这几行。';
export const OTHER_NOTE = '右栏只关注解码阶段，请用日语回答。';
export const RECEIPT = '测试服务已收到请求。';

export const BLOCK_TABLE_LINES = [
  'physical KV blocks of each request. Each block table entry',
  'and the number of filled positions. Separating logical and'
] as const;

export const DECODING_LINES = [
  'requests and the latest tokens for generation phase requests)',
  'computation, vLLM uses the PagedAttention kernel to access'
] as const;

export type Capture = { width: number; height: number; raster: string };
export type ModelCall = {
  system: string;
  input: {
    question: string;
    regionText?: string;
    readerNotes?: string[];
    previousMaterial?: { readerNotes?: string[] }[];
    history?: unknown;
  };
  images: string[];
};
export type RequestRecorder = Awaited<ReturnType<typeof requestRecorder>>;

export const requestRecorder = () =>
  startChatModelFixture<ModelCall>(
    'reading-note-recorder',
    ({ model, system, userText, images }, record) => {
      assert.equal(model, 'reading-note-recorder');
      assert.ok(system && userText);
      record({ system, input: JSON.parse(userText) as ModelCall['input'], images });
      return { content: RECEIPT };
    },
    422
  );

export async function standaloneUrl(browser: Browser, host: HostFixture): Promise<string> {
  const context = await browser.newContext({ locale: 'en-US' });
  try {
    const pane = await openReader(await context.newPage(), host.authenticatedUrl);
    await pane.getByRole('button', { name: 'More actions' }).click();
    const [page] = await Promise.all([
      context.waitForEvent('page'),
      pane.getByRole('button', { name: 'Open in new tab' }).click()
    ]);
    await page.getByText('PagedAttention.pdf', { exact: true }).waitFor();
    return page.url();
  } finally {
    await context.close();
  }
}

export async function tapOrClick(control: Locator, mobile: boolean): Promise<void> {
  if (mobile) {
    await control.tap();
  } else {
    await control.click();
  }
}

export async function connectRecorder(
  page: Page,
  model: RequestRecorder,
  mobile: boolean
): Promise<void> {
  await configureModelConnection(page, {
    baseUrl: model.url,
    model: model.model,
    apiKey: model.key,
    zh: true,
    mobile
  });
  await page.getByText('连接设置已保存。', { exact: true }).waitFor({ state: 'hidden' });
}

export async function captureArea(
  page: Page,
  lines: readonly [string, string],
  mobile: boolean
): Promise<Capture> {
  await tapOrClick(page.getByRole('button', { name: '截图问 AI', exact: true }), mobile);
  await page.locator('.pdf-capture-surface').waitFor();
  const layer = page.locator('#original .pdf-native-text');
  const top = layer.getByText(lines[0], { exact: true });
  const bottom = layer.getByText(lines[1], { exact: true });
  await top.scrollIntoViewIfNeeded();
  await bottom.scrollIntoViewIfNeeded();
  const first = await top.boundingBox();
  const last = await bottom.boundingBox();
  assert.ok(first && last);
  const start = { x: Math.floor(Math.min(first.x, last.x) - 2), y: Math.floor(first.y - 2) };
  const end = {
    x: Math.ceil(Math.max(first.x + first.width, last.x + last.width) + 2),
    y: Math.ceil(last.y + last.height + 2)
  };
  const width = end.x - start.x;
  const height = end.y - start.y;
  assert.ok(
    width > 30 &&
      height > 12 &&
      start.x >= 0 &&
      start.y >= 0 &&
      end.x <= page.viewportSize()!.width &&
      end.y <= page.viewportSize()!.height,
    `The page 6 text should be in view before capturing. ${JSON.stringify({ start, end })}`
  );
  const raster = await samplePdfCanvas(page, [start.x, start.y, width, height], 'png');
  await dragBox(page, start, end, mobile);
  await page.locator('.pdf-capture-actions').waitFor();
  return { width, height, raster };
}

function pngBytes(image: string): Buffer {
  assert.ok(
    image?.startsWith('data:image/png;base64,'),
    'Selected PDF pixels must arrive as a PNG attachment.'
  );
  const png = Buffer.from(image.slice('data:image/png;base64,'.length), 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  return png;
}

export async function checkPixels(url: string, capture: Capture): Promise<number> {
  const png = pngBytes(url);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  assert.ok(Math.abs(width / height / (capture.width / capture.height) - 1) < 0.06);
  const sample = (image: Buffer) =>
    sharp(image)
      .flatten({ background: '#fff' })
      .resize(64, 32, { fit: 'fill' })
      .greyscale()
      .blur(0.7)
      .raw()
      .toBuffer();
  const [actual, reference] = await Promise.all([sample(png), sample(pngBytes(capture.raster))]);
  assert.ok(
    actual.some(value => value < 200) && reference.some(value => value < 200),
    'Both the drawn area and attachment should contain PDF ink.'
  );
  const error =
    actual.reduce((sum, value, index) => sum + Math.abs(value - reference[index]), 0) /
    actual.length;
  const blank = reference.reduce((sum, value) => sum + 255 - value, 0) / reference.length;
  assert.ok(
    error < blank * 0.65,
    'The attachment must contain the drawn PDF region. Mean pixel difference: ' +
      error.toFixed(2) +
      ', blank: ' +
      blank.toFixed(2)
  );
  return error;
}

export const discussion = (page: Page) => page.locator('.selection-chat:visible');
export const notes = (page: Page) => discussion(page).getByLabel('当前选区笔记');
export const composer = (page: Page) =>
  discussion(page).getByRole('textbox', { name: '针对此选段提问' });
export const noteEditor = (page: Page) =>
  notes(page).getByRole('textbox', { name: '笔记内容', exact: true });
export const savedNote = (page: Page, text: string) =>
  notes(page).locator('.selection-saved-note').filter({ hasText: text });

export async function saveNote(page: Page, text: string, mobile: boolean): Promise<void> {
  await noteEditor(page).fill(text);
  await tapOrClick(notes(page).getByRole('button', { name: '保存笔记', exact: true }), mobile);
  await noteEditor(page).waitFor({ state: 'hidden' });
  await savedNote(page, text.split('\n')[0]).waitFor();
}

export async function sendQuestion(page: Page, question: string, mobile: boolean): Promise<void> {
  await composer(page).fill(question);
  await tapOrClick(discussion(page).getByRole('button', { name: '发送', exact: true }), mobile);
}

export async function readReply(
  page: Page,
  recorder: RequestRecorder,
  question: string,
  submit: () => Promise<void>
): Promise<ModelCall> {
  const previous = recorder.calls.length;
  const answers = discussion(page).locator('.selection-answer').getByText(RECEIPT, { exact: true });
  const index = await answers.count();
  await submit();
  await answers.nth(index).waitFor();
  assert.equal(recorder.calls.length, previous + 1);
  const call = recorder.calls[previous];
  assert.equal(call.input.question, question);
  return call;
}

export function ask(
  page: Page,
  recorder: RequestRecorder,
  question: string,
  mobile: boolean
): Promise<ModelCall> {
  return readReply(page, recorder, question, () => sendQuestion(page, question, mobile));
}

export async function sendWhileSaving<T>(
  page: Page,
  submit: (release: () => void) => Promise<T>,
  failSave = false
): Promise<T> {
  const action = '**/api/paper-reader/action';
  const release = Promise.withResolvers<void>();
  const isNoteSave = (request: Request) =>
    request.url().endsWith('/api/paper-reader/action') &&
    request.method() === 'POST' &&
    request.postDataJSON().op === 'note.save';
  const delay = async (route: Route) => {
    if (isNoteSave(route.request())) {
      await release.promise;
      if (failSave) {
        return route.fulfill({
          status: 503,
          json: { error: 'Test note save temporarily unavailable.' }
        });
      }
    }
    await route.continue();
  };
  await page.route(action, delay);
  try {
    await Promise.all([
      page.waitForRequest(isNoteSave),
      notes(page).getByRole('button', { name: '保存笔记', exact: true }).click()
    ]);
    assert.equal(
      await notes(page).getByRole('button', { name: '保存中…', exact: true }).isDisabled(),
      true
    );
    return await submit(release.resolve);
  } finally {
    release.resolve();
    await page.unroute(action, delay);
  }
}

export function summarizeCall({ system, input, images }: ModelCall) {
  return {
    system,
    input,
    images: images.map(image => {
      const png = pngBytes(image);
      return {
        width: png.readUInt32BE(16),
        height: png.readUInt32BE(20),
        sha256: createHash('sha256').update(png).digest('hex')
      };
    })
  };
}

export function checkNotes(call: ModelCall, expected: string[]): void {
  assert.deepEqual(
    [...(call.input.readerNotes ?? [])].sort(),
    [...expected].sort(),
    'The model must receive exactly the saved notes for «' +
      call.input.question +
      '». Provider fields: ' +
      Object.keys(call.input).join(', ')
  );
}

export async function reopenFirstCapture(page: Page, mobile: boolean): Promise<void> {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await tapOrClick(page.getByRole('button', { name: '全文问答', exact: true }), mobile);
  const turn = page.locator('.paper-chat-question').filter({ hasText: FIRST_QUESTION });
  await tapOrClick(turn.locator('.source-chip'), mobile);
  await tapOrClick(
    page.locator('#original').getByRole('button', { name: '继续问这张截图', exact: true }),
    mobile
  );
  await discussion(page).getByText(FIRST_QUESTION, { exact: true }).waitFor();
  await discussion(page).getByText(NEXT_QUESTION, { exact: true }).waitFor();
}
