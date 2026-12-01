import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import type { HostFixture } from '../host.js';
import { closeServer, tryReplySampleTranslation } from './fixtures.js';
import { action } from './reader.js';

export const CONTINUITY_DOC = {
  docId: 'pagedattention',
  title: 'PagedAttention.pdf'
};

export const CONTINUITY_COPY = {
  question: '这个截图中块表的箭头指向什么？',
  sentence: '块表将逻辑块映射到物理块。',
  remainder: '截图中的箭头指向相应的物理块。',
  answer: '块表将逻辑块映射到物理块。截图中的箭头指向相应的物理块。',
  followup: '在同一截图上，查表后还需要读取什么？',
  followupAnswer: '还需要读出对应物理块中存放的键和值。',
  words: 'each request',
  textQuestion: '这个选段里的 request 指什么？',
  textAnswer: '这里指一次需要独立缓存上下文的推理请求。',
  mixedQuestion: '把这句原文和图 6 放在一起看，块表属于谁？',
  mixedAnswer: '每个请求用自己的块表查找物理块。',
  readerText: '看原文时先独立思考。\n\n这里预留下一条阅读记录。'
};

interface ModelPart {
  type: string;
  text?: string;
  image_url?: { url?: string };
}

export interface DiscussionModelRequest {
  question: string;
  text?: string;
  history?: { role: string; content: string }[];
  image?: string;
}

export async function startDiscussionModel(hold = true) {
  const key = randomUUID();
  const model = 'discussion-continuity-fixture';
  const replies = new Map([
    [CONTINUITY_COPY.question, CONTINUITY_COPY.answer],
    [CONTINUITY_COPY.followup, CONTINUITY_COPY.followupAnswer],
    [CONTINUITY_COPY.textQuestion, CONTINUITY_COPY.textAnswer],
    [CONTINUITY_COPY.mixedQuestion, CONTINUITY_COPY.mixedAnswer]
  ]);
  const gates = new Map(
    [CONTINUITY_COPY.question, CONTINUITY_COPY.followup].map(value => [
      value,
      {
        reached: Promise.withResolvers<DiscussionModelRequest>(),
        release: Promise.withResolvers<void>()
      }
    ])
  );
  const calls: DiscussionModelRequest[] = [];
  const server = createServer(async (request, response) => {
    if (request.url !== '/v1/chat/completions' || request.method !== 'POST') {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== 'Bearer ' + key) {
      response.writeHead(403).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.from(chunk));
      }
      const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        model: string;
        messages: { role: string; content: string | ModelPart[] }[];
      };
      const input = envelope.messages.find(message => message.role === 'user')?.content;
      const json =
        typeof input === 'string' ? input : input?.find(part => part.type === 'text')?.text;
      if (envelope.model !== model || !json) {
        response.writeHead(400).end();
        return;
      }
      const image = Array.isArray(input)
        ? input.find(part => part.type === 'image_url')?.image_url?.url
        : undefined;
      if (tryReplySampleTranslation(response, json)) {
        return;
      }
      const payload = { ...JSON.parse(json), image } as DiscussionModelRequest;
      const reply = replies.get(payload.question);
      const needsImage = payload.question !== CONTINUITY_COPY.textQuestion;
      if (!reply || needsImage !== Boolean(image?.startsWith('data:image/png;base64,'))) {
        response.writeHead(422).end();
        return;
      }
      calls.push(payload);
      const gate = gates.get(payload.question);
      gate?.reached.resolve(payload);
      if (hold && gate) {
        await gate.release.promise;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }]
        })
      );
    } catch {
      response.writeHead(400).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  expect(Boolean(address && typeof address !== 'string')).toBe(true);
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    key,
    model,
    calls,
    gates,
    origin: 'http://127.0.0.1:' + port,
    close: () => {
      for (const gate of gates.values()) {
        gate.release.resolve();
      }
      return closeServer(server);
    }
  };
}

export async function drawFigureCrop(page: Page, figureNumber = 6, intent = '提问'): Promise<void> {
  await page.locator('#captureRegion').click();
  const figure = page.locator('#original .pdf-figure[data-block-id="figure-' + figureNumber + '"]');
  await figure.scrollIntoViewIfNeeded();
  const area = await figure.boundingBox();
  expect(area, 'The figure being captured must be visible.').not.toBeNull();
  await page.mouse.move(area!.x + area!.width * 0.08, area!.y + area!.height * 0.18);
  await page.mouse.down();
  await page.mouse.move(area!.x + area!.width * 0.59, area!.y + area!.height * 0.75, { steps: 12 });
  await page.mouse.up();
  await page
    .locator('.pdf-capture-actions')
    .getByRole('button', { name: intent, exact: true })
    .click();
}

export async function clickExposedPaper(page: Page, locator: Locator): Promise<void> {
  const point = await locator.evaluate(element => {
    const area = element.getBoundingClientRect();
    for (const horizontal of [0.03, 0.97, 0.06, 0.93, 0.12, 0.88]) {
      for (const vertical of [0.1, 0.19, 0.27, 0.4, 0.58, 0.72, 0.86]) {
        const x = area.left + area.width * horizontal;
        const y = area.top + area.height * vertical;
        const target = document.elementFromPoint(x, y);
        if (
          target?.closest('#paperScroll') &&
          !target.closest('[data-block-id], #card, button, #rail') &&
          target.closest('#original, #translated') === element.closest('#original, #translated')
        ) {
          return { x, y };
        }
      }
    }
    return undefined;
  });
  expect(point, 'An exposed non-interactive page point must be clickable.').toBeTruthy();
  await page.mouse.click(point!.x, point!.y);
}

export async function dragRunPhrase(page: Page, run: Locator, phrase: string): Promise<void> {
  await run.scrollIntoViewIfNeeded();
  const points = await run.evaluate((element, value) => {
    const node = element.firstChild;
    if (!(node instanceof Text)) {
      throw new Error('A visible PDF text run is required.');
    }
    const index = node.data.indexOf(value);
    if (index < 0) {
      throw new Error('The PDF text run did not contain ' + value);
    }
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + value.length);
    const bounds = range.getBoundingClientRect();
    return {
      left: bounds.left + 0.4,
      right: bounds.right - 0.4,
      y: bounds.top + bounds.height / 2
    };
  }, phrase);
  await page.mouse.move(points.left, points.y);
  await page.mouse.down();
  await page.mouse.move(points.right, points.y, { steps: 10 });
  await page.mouse.up();
}

export async function setupContinuitySession(
  page: Page,
  host: HostFixture,
  model: Awaited<ReturnType<typeof startDiscussionModel>>,
  evidenceLabel: string,
  seedNotebook?: string
) {
  const entry =
    host.origin + '/api/paper-reader/app/index.html?doc=' + CONTINUITY_DOC.docId + '&page=6';
  const evidence = path.join(host.artifacts, 'reviews', 'reader-journeys', evidenceLabel);
  await mkdir(evidence, { recursive: true });
  page.setDefaultTimeout(12_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  const photo = (name: string) =>
    page.screenshot({ path: path.join(evidence, name + '.png'), animations: 'disabled' });
  const chat = page.locator('.selection-chat:visible');
  const card = page.locator('#card');
  const history = page.getByRole('region', { name: '全文问答' });
  const figure = page.locator('#original .pdf-figure[data-block-id="figure-6"]');
  const sourceRun = (words: string) =>
    page
      .locator('#original .pdf-native-text [data-block-id="p6-b2"]')
      .filter({ hasText: words })
      .first();
  const translated = page
    .locator('#translated .pdf-translated-text[data-block-id="p6-b2"]')
    .filter({ hasText: /逻辑/ });
  const getBook = () =>
    action(page, host.origin, 'notebook.get', { ...CONTINUITY_DOC, sourceUrl: entry });
  const getHistory = () =>
    action(page, host.origin, 'chat.history', { docId: CONTINUITY_DOC.docId });
  const answerRow = (value: string) =>
    history.locator('.paper-chat-reply').filter({ hasText: value });
  const showHistory = async () => {
    if (!(await history.getByRole('textbox').isVisible())) {
      await history.getByRole('button', { name: '全文问答', exact: true }).click();
    }
  };

  await page.goto(host.authenticatedUrl);
  await action(page, host.origin, 'settings.save', {
    baseUrl: model.origin + '/v1',
    apiKey: model.key,
    model: model.model
  });
  if (seedNotebook) {
    const book = await getBook();
    await action(page, host.origin, 'notebook.write', {
      ...CONTINUITY_DOC,
      sourceUrl: entry,
      expectedRevision: book.revision,
      markdown: seedNotebook
    });
  }
  await page.goto(entry);
  await expect(figure).toBeVisible();
  const browserScript = await page.request.get(host.origin + '/api/paper-reader/app/app.js');
  expect(browserScript.ok()).toBe(true);
  const browserDigest = createHash('sha256')
    .update(await browserScript.body())
    .digest('hex');
  const serverDigest = createHash('sha256')
    .update(await readFile('dist/server/index.js'))
    .digest('hex');
  expect(browserDigest.length).toBe(64);
  expect(serverDigest.length).toBe(64);

  const runFirstScreenshotTurn = async () => {
    await drawFigureCrop(page);
    const field = chat.getByRole('textbox');
    await field.fill(CONTINUITY_COPY.question);
    await clickExposedPaper(page, page.locator('#original .pdf-raster'));
    await expect(field).toHaveValue(CONTINUITY_COPY.question);
    await sourceRun(CONTINUITY_COPY.words).click();
    await expect(field).toHaveValue(CONTINUITY_COPY.question);
    await figure.click();
    await expect(field).toHaveValue(CONTINUITY_COPY.question);
    await page.locator('#parallel').click();
    await translated.click();
    await expect(field).toHaveValue(CONTINUITY_COPY.question);
    await page.locator('#originalMode').click();
    await page.reload();
    await expect(page.locator('#loading')).toBeHidden();
    await showHistory();
    await history.locator('summary').filter({ hasText: '未发送的追问' }).click();
    await history.getByRole('button', { name: new RegExp(CONTINUITY_COPY.question) }).click();
    await expect(field).toBeVisible();
    await expect(field).toHaveValue(CONTINUITY_COPY.question);
    expect(model.calls).toHaveLength(0);
    expect((await getHistory()).exchanges).toEqual([]);
    await photo('00-刷新后找回未发送的首问');

    await field.press('Enter');
    await expect(chat.getByText('正在回答…', { exact: true })).toBeVisible();
    await figure.click();
    await expect(chat.getByText('正在回答…', { exact: true })).toBeVisible();
    const first = model.gates.get(CONTINUITY_COPY.question)!;
    await Promise.race([
      first.reached.promise,
      page.waitForTimeout(12_000).then(() => {
        if (!model.calls.some(call => call.question === CONTINUITY_COPY.question)) {
          throw new Error('The loopback model did not receive the first screenshot.');
        }
      })
    ]);
    first.release.resolve();
    await expect(chat.getByText(CONTINUITY_COPY.answer, { exact: true })).toBeVisible();
    const original = (await getHistory()).exchanges.find(
      turn => turn.question === CONTINUITY_COPY.question
    );
    expect(original?.source).toBeTruthy();
    expect(original!.source!.anchor.startsWith('region-')).toBe(true);
    expect(model.calls).toHaveLength(1);
    await photo('01-截图刚回答');
    return { field, original: original!, originalSource: original!.source! };
  };

  return {
    entry,
    errors,
    photo,
    chat,
    card,
    history,
    figure,
    sourceRun,
    translated,
    getBook,
    getHistory,
    answerRow,
    showHistory,
    runFirstScreenshotTurn
  };
}
