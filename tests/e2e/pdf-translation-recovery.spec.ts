import { createHash } from 'node:crypto';
import type { FrameLocator, Locator, Page, Response } from '@playwright/test';
import { localTranslationAvailable } from '../../src/server/local-translation.js';
import { expect, test } from './fixtures.js';
import { startBlockTranslationFixture } from './helpers/fixtures.js';
import { afterFrames, sheet } from './helpers/pdf-reader.js';
import { openReader } from './host.js';

const sentences = [
  'The farmer planted 37 apple trees beside the river last spring.',
  'The train carried 84 passengers from the station to the city.'
];
const localFailSentences = [
  'The observatory recorded 19 bright stars before sunrise.',
  'The bridge crossed the wide valley at dawn.'
];
type Translations = Record<string, string>;
const clean = (value: string) => value.replace(/\s+/g, ' ').trim();

const echoProvider = () =>
  startBlockTranslationFixture('paper-reader-echo-fault', text => text, true);

const chineseProvider = () =>
  startBlockTranslationFixture('paper-reader-zh-recovery', text => {
    if (/apple trees/i.test(text)) {
      return '去年春天农民在河边种了 37 棵苹果树。';
    }
    if (/passengers/i.test(text)) {
      return '火车载着 84 名乘客从车站开往城市。';
    }
    if (/observatory/i.test(text)) {
      return '天文台在黎明前记录了 19 颗明亮恒星。';
    }
    if (/bridge/i.test(text)) {
      return '大桥在黎明时分跨越了宽阔的河谷。';
    }
    return '中文译文：' + text;
  });

async function newPdf(page: Page, lines: readonly string[] = sentences): Promise<Buffer> {
  const source = await page.context().newPage();
  try {
    await source.setContent(
      '<style>@page{size:letter;margin:1in}body{margin:0;font:16pt Arial}p+p{break-before:page}</style>' +
        lines.map(sentence => '<p>' + sentence + '</p>').join('')
    );
    return await source.pdf({ preferCSSPageSize: true });
  } finally {
    await source.close();
  }
}

async function inkPixels(targetSheet: Locator): Promise<number> {
  return targetSheet.locator('canvas.pdf-raster').evaluate(canvas => {
    const sample = new OffscreenCanvas(384, 496);
    const context = sample.getContext('2d')!;
    context.drawImage(canvas as HTMLCanvasElement, 0, 0, sample.width, sample.height);
    const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 175 && pixels[i + 3] > 200) {
        dark++;
      }
    }
    return dark;
  });
}

function painted(targetSheet: Locator): Promise<Translations> {
  return targetSheet
    .locator('.pdf-translated-text[lang="zh-CN"][data-block-id]:visible')
    .evaluateAll(nodes =>
      Object.fromEntries(
        nodes.map(node => [node.getAttribute('data-block-id')!, (node.textContent || '').trim()])
      )
    );
}

function readTranslationCache(
  reader: FrameLocator,
  docId: string,
  pageNumber: number
): Promise<Translations> {
  return reader.locator('body').evaluate(
    async (body, payload) => {
      const response = await fetch(new URL('../action', body.ownerDocument.baseURI), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'translation.get', payload })
      });
      if (!response.ok) {
        throw new Error('Translation cache read failed with HTTP ' + response.status + '.');
      }
      return (await response.json()).translations;
    },
    { docId, page: pageNumber }
  );
}

function isTranslationPageResult(response: Response, docId: string, number: number): boolean {
  const request = response.request();
  if (
    request.method() !== 'POST' ||
    !new URL(request.url()).pathname.endsWith('/paper-reader/action')
  ) {
    return false;
  }
  const body = request.postDataJSON();
  return (
    body.op === 'translation.page' && body.payload.docId === docId && body.payload.page === number
  );
}

function createGate() {
  return { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
}

async function waitGateStarted(signal: Promise<void>, description: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      signal,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(description + ' did not request a translation.')),
          25_000
        );
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function saveConnectionFields(
  reader: FrameLocator,
  url: string,
  model: string
): Promise<void> {
  const dialog = reader.getByRole('dialog');
  await dialog.getByLabel('API base URL').fill(url);
  await dialog.getByLabel('Model', { exact: true }).fill(model);
  await dialog.getByRole('button', { name: 'Save connections' }).click();
  await expect(dialog).toBeHidden();
}

async function verifyLocalDiagnosticRecovery(
  page: Page,
  reader: FrameLocator,
  originalUrl: string,
  originalModel: string,
  onlineUrl: string,
  onlineModel: string
): Promise<void> {
  await reader.getByRole('button', { name: 'More actions' }).click();
  await reader.getByRole('button', { name: 'Connections', exact: true }).click();
  await saveConnectionFields(reader, originalUrl, originalModel);

  const localPdf = await newPdf(page, localFailSentences);
  const localDocId = 'pdf-' + createHash('sha256').update(localPdf).digest('hex');
  const fakeModelDir = '/opt/dsh/.runtime/mt-weights/opus-mt-en-zh';
  const installCmd = 'dsh plugin --profile web exec paper-reader-install-model';
  const loadFailMsg =
    'The local translation model could not load. Verify the installed weights and CPU runtime.';
  let loadFail503Count = 0;
  let injectLoadFail = true;

  await page.context().route('**/api/paper-reader/action', async route => {
    const req = route.request();
    const body = req.method() === 'POST' && injectLoadFail ? req.postDataJSON() : null;
    if (body?.op === 'state') {
      const upstream = await route.fetch();
      const payload = await upstream.json();
      payload.settings.localTranslationAvailable = true;
      delete payload.settings.localTranslationDiagnostic;
      await route.fulfill({ response: upstream, json: payload });
      return;
    }
    if (body?.op === 'translation.page' && body.payload.docId === localDocId) {
      loadFail503Count++;
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          error: loadFailMsg,
          diagnostic: {
            kind: 'load_failed',
            modelDir: fakeModelDir,
            installCommand: installCmd,
            detail: loadFailMsg
          }
        })
      });
      return;
    }
    await route.continue();
  });

  await reader.getByRole('button', { name: 'Open library' }).click();
  const [localPicker] = await Promise.all([
    page.waitForEvent('filechooser'),
    reader.getByRole('button', { name: 'Open file' }).click()
  ]);
  await localPicker.setFiles({
    name: 'Local model diagnostic.pdf',
    mimeType: 'application/pdf',
    buffer: localPdf
  });
  await expect(reader.getByRole('dialog')).toBeHidden();

  const diagBanner = reader.locator('.pdf-translation-state[data-diagnostic="local-translation"]');
  await expect(diagBanner).toBeVisible({ timeout: 20_000 });
  expect(clean(await sheet(reader, 'Original', 1).locator('.pdf-native-text').innerText())).toBe(
    localFailSentences[0]
  );
  expect(
    await reader
      .locator('#paperScroll')
      .evaluate(node => node.scrollHeight >= node.clientHeight && node.clientHeight > 100)
  ).toBe(true);
  await expect(diagBanner.locator('.tr-diag-title')).toHaveText(
    /Local translation model unavailable/
  );
  await expect(diagBanner.locator('[data-field="modelDir"]')).toHaveText(fakeModelDir);
  await expect(diagBanner.locator('[data-field="installCommand"]')).toHaveText(installCmd);
  await expect(diagBanner.getByRole('button', { name: 'Copy install command' })).toBeVisible();
  expect(loadFail503Count).toBe(1);

  await reader.getByRole('button', { name: 'Next page' }).click();
  await expect(diagBanner).toBeVisible();
  expect(clean(await sheet(reader, 'Original', 2).locator('.pdf-native-text').innerText())).toBe(
    localFailSentences[1]
  );
  await reader.getByRole('button', { name: 'Previous page' }).click();
  await expect(diagBanner).toBeVisible();
  expect(loadFail503Count).toBe(1);

  await diagBanner.getByRole('button', { name: 'Switch to online LLM' }).click();
  await expect(reader.locator('#settings-panel-ai')).toBeVisible();
  await saveConnectionFields(reader, onlineUrl, onlineModel);
  injectLoadFail = false;
  await diagBanner.getByRole('button', { name: 'Retry translation' }).click();
  await expect(
    sheet(reader, 'Simplified Chinese', 1).locator('.pdf-translated-text:visible').first()
  ).toBeVisible({ timeout: 20_000 });
  await expect(diagBanner).toBeHidden();
  expect(Object.values(await painted(sheet(reader, 'Simplified Chinese', 1))).join(' ')).toMatch(
    /天文台|19/
  );
}

test('recovers from echoed English failure, isolates stale responses, and recovers from local model load diagnostics', async ({
  browser,
  dshHost
}) => {
  test.setTimeout(240_000);
  const faulty = await echoProvider();
  const fallback = localTranslationAvailable() ? undefined : await chineseProvider();
  const gates = [createGate(), createGate()];
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    locale: 'en-US'
  });
  let onlineProvider: Awaited<ReturnType<typeof chineseProvider>> | undefined;
  try {
    const page = await context.newPage();
    const browserErrors: string[] = [];
    page.on('pageerror', error => browserErrors.push(error.message));
    const pdf = await newPdf(page);
    const docId = 'pdf-' + createHash('sha256').update(pdf).digest('hex');
    const reader = await openReader(page, dshHost.authenticatedUrl);
    await reader.getByRole('button', { name: 'Bilingual', exact: true }).click();
    await reader.getByRole('button', { name: 'More actions' }).click();
    await reader.getByRole('button', { name: 'Connections', exact: true }).click();
    const dialog = reader.getByRole('dialog');
    const urlField = dialog.getByLabel('API base URL');
    const modelField = dialog.getByLabel('Model', { exact: true });
    const originalUrl = await urlField.inputValue();
    const originalModel = await modelField.inputValue();
    await saveConnectionFields(reader, faulty.url, faulty.model);

    await reader.getByRole('button', { name: 'Open library' }).click();
    const [picker] = await Promise.all([
      page.waitForEvent('filechooser'),
      reader.getByRole('button', { name: 'Open file' }).click()
    ]);
    const [failure] = await Promise.all([
      page.waitForResponse(response => isTranslationPageResult(response, docId, 1), {
        timeout: 40_000
      }),
      picker.setFiles({
        name: 'Translation recovery field notes.pdf',
        mimeType: 'application/pdf',
        buffer: pdf
      })
    ]);
    await expect(dialog).toBeHidden();
    expect(failure.ok()).toBe(false);
    const failureMessage = (await failure.json()).error as string;
    expect(failureMessage).toMatch(/English|untranslated/i);
    expect(faulty.errors).toEqual([]);
    expect(faulty.requests.map(blocks => clean(blocks.map(block => block.text).join(' ')))).toEqual(
      [sentences[0]]
    );

    const status = reader.locator('.pdf-translation-state');
    await expect(reader.locator('.pdf-translation-state[data-state="error"]')).toBeVisible();
    await expect(status.locator('.pdf-status-message')).toHaveText(failureMessage);
    const retry = status.getByRole('button', { name: 'Retry translation' });
    await expect(retry).toBeVisible();

    const original = sheet(reader, 'Original', 1);
    const target = sheet(reader, 'Simplified Chinese', 1);
    expect(clean(await original.locator('.pdf-native-text').innerText())).toBe(sentences[0]);
    expect(await painted(target)).toEqual({});
    expect(await target.locator('.pdf-native-text').count()).toBe(0);
    const sourceInk = await inkPixels(original);
    const targetInk = await inkPixels(target);
    expect(sourceInk).toBeGreaterThan(150);
    expect(targetInk).toBeLessThan(sourceInk * 0.1);
    expect(await readTranslationCache(reader, docId, 1)).toEqual({});

    await status.getByRole('button', { name: 'Connections', exact: true }).click();
    await expect(urlField).toHaveValue(faulty.url);
    await expect(modelField).toHaveValue(faulty.model);
    await saveConnectionFields(
      reader,
      fallback ? fallback.url : originalUrl,
      fallback ? fallback.model : originalModel
    );

    const requestedPages: number[] = [];
    await context.route('**/api/paper-reader/action', async route => {
      const request = route.request();
      if (request.method() === 'POST') {
        const body = request.postDataJSON();
        if (body.op === 'translation.page' && body.payload.docId === docId) {
          const number = Number(body.payload.page);
          requestedPages.push(number);
          const hold = gates[number - 1];
          if (hold) {
            hold.started.resolve();
            await hold.release.promise;
          }
        }
      }
      await route.continue();
    });

    await retry.click();
    await waitGateStarted(gates[0].started.promise, 'Retry');
    await expect(reader.locator('.pdf-translation-state[data-state="loading"]')).toBeVisible();
    await reader.getByRole('button', { name: 'Next page' }).click();
    await waitGateStarted(gates[1].started.promise, 'The second page');
    const second = sheet(reader, 'Simplified Chinese', 2);
    await expect(second).toBeVisible();
    await expect(second.locator('.pdf-translation-state[data-state="loading"]')).toBeVisible();
    expect(clean(await sheet(reader, 'Original', 2).locator('.pdf-native-text').innerText())).toBe(
      sentences[1]
    );

    const firstReply = page.waitForResponse(
      response => isTranslationPageResult(response, docId, 1),
      {
        timeout: 150_000
      }
    );
    gates[0].release.resolve();
    const firstResponse = await firstReply;
    expect(firstResponse.status()).toBe(200);
    const firstMap = (await firstResponse.json()).translations as Translations;
    expect(Object.keys(firstMap).sort()).toEqual(faulty.requests[0].map(block => block.id).sort());
    const firstText = Object.values(firstMap).join(' ');
    expect(firstText).toMatch(/\u82f9\u679c/u);
    expect(firstText).toMatch(/37/);

    await afterFrames(page);
    expect(await painted(second)).toEqual({});
    expect(await readTranslationCache(reader, docId, 1)).toEqual(firstMap);
    expect(await readTranslationCache(reader, docId, 2)).toEqual({});

    const secondReply = page.waitForResponse(
      response => isTranslationPageResult(response, docId, 2),
      {
        timeout: 150_000
      }
    );
    gates[1].release.resolve();
    const secondResponse = await secondReply;
    expect(secondResponse.status()).toBe(200);
    const secondMap = (await secondResponse.json()).translations as Translations;
    const secondText = Object.values(secondMap).join(' ');
    expect(secondText).toMatch(/\u4e58\u5ba2|\u65c5\u5ba2/u);
    expect(secondText).toMatch(/84/);
    expect(Object.values(secondMap)).not.toEqual(Object.values(firstMap));
    await expect(status).toBeHidden();
    expect(await painted(second)).toEqual(secondMap);
    expect(await readTranslationCache(reader, docId, 2)).toEqual(secondMap);

    await reader.getByRole('button', { name: 'Previous page' }).click();
    await expect(target.locator('.pdf-translated-text:visible').first()).toBeVisible();
    expect(await painted(target)).toEqual(firstMap);

    const savedUrl = await reader
      .locator('body')
      .evaluate(body => body.ownerDocument.location.href);
    expect(new URL(savedUrl).searchParams.get('doc')).toBe(docId);
    expect(new URL(savedUrl).searchParams.get('page')).toBe('1');
    const reopened = await context.newPage();
    await reopened.goto(savedUrl);
    const restored = sheet(reopened, 'Simplified Chinese', 1);
    await expect(restored.locator('.pdf-translated-text:visible').first()).toBeVisible();
    expect(await painted(restored)).toEqual(firstMap);
    expect(requestedPages).toEqual([1, 2]);
    expect(faulty.requests).toHaveLength(1);
    await reopened.close();

    await context.unroute('**/api/paper-reader/action');
    onlineProvider = fallback ?? (await chineseProvider());
    await verifyLocalDiagnosticRecovery(
      page,
      reader,
      originalUrl,
      originalModel,
      onlineProvider.url,
      onlineProvider.model
    );
    expect(browserErrors).toEqual([]);
  } finally {
    for (const hold of gates) {
      hold.release.resolve();
    }
    await context.unroute('**/api/paper-reader/action').catch(() => undefined);
    await context.close();
    await faulty.close();
    if (onlineProvider && onlineProvider !== fallback) {
      await onlineProvider.close();
    }
    await fallback?.close();
  }
});
