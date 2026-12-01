import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { test } from './fixtures.js';
import { action } from './helpers/reader.js';
import {
  answer,
  box,
  chat,
  drawCrop,
  figure,
  matchesCrop,
  priorTurns,
  REPLIES,
  sendQuestion,
  touchCancelRestoresView,
  visionFixture,
  type Bounds,
  type VisionFixture
} from './helpers/region-discussion.js';
import { openReader, type HostFixture } from './host.js';

const DOC_ID = 'pagedattention';
const FIRST_REGION: Bounds = [0.07, 0.16, 0.62, 0.83];
const OTHER_REGION: Bounds = [0.66, 0.14, 0.95, 0.7];
const PHONE_REGION: Bounds = [0.11, 0.07, 0.78, 0.59];
const FIRST_QUESTION = '这张截图里箭头指向哪里？';
const FOLLOWUP = '逻辑块 0 怎样通过块表找到物理块？';
const ISOLATED_QUESTION = '只看这张图，不看历史，图中是否包含吞吐量曲线？';
const OTHER_QUESTION = '右侧这个区域显示了哪些物理块？';
const AFTER_REOPEN = '图中每行对应什么？';
const COMPACT_QUESTION = 'Which objects in the screenshot are physical blocks?';

async function verifyDesktopRegionThreads(
  page: Page,
  host: HostFixture,
  model: VisionFixture,
  screenshot: (p: Page, name: string) => Promise<Buffer>
): Promise<void> {
  await drawCrop(page, FIRST_REGION);
  await screenshot(page, '01-截图框选');
  await page.keyboard.press('Escape');
  await page.locator('.pdf-capture-surface').waitFor({ state: 'hidden' });
  await page.locator('.pdf-capture-actions').waitFor({ state: 'hidden' });
  assert.equal(await chat(page).isVisible(), false);
  assert.equal(model.calls.length, 0, 'Canceling selection must avoid a model request.');
  assert.ok(await page.locator('#captureRegion').evaluate(node => node === document.activeElement));

  await page.locator('#captureRegion').press('Enter');
  const surface = page.locator('.pdf-capture-surface');
  await surface.waitFor();
  assert.ok(await surface.evaluate(node => node === document.activeElement));
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Enter');
  await page
    .locator('.pdf-capture-actions')
    .getByRole('button', { name: '提问', exact: true })
    .waitFor();
  await page.keyboard.press('Escape');
  await surface.waitFor({ state: 'hidden' });
  assert.equal(model.calls.length, 0);

  const firstCrop = await drawCrop(page, FIRST_REGION);
  await page
    .locator('.pdf-capture-actions')
    .getByRole('button', { name: '提问', exact: true })
    .click();
  const input = chat(page).getByRole('textbox');
  await input.waitFor();
  assert.ok(
    await input.evaluate(node => node === document.activeElement),
    'Ask should open the composer ready for typing.'
  );
  assert.equal(model.calls.length, 0, 'Ask should wait for the reader to send a question.');
  await sendQuestion(page, FIRST_QUESTION);
  await answer(page, REPLIES[0]);
  const first = model.calls[0];
  assert.equal(model.calls.length, 1);
  assert.ok(first.text.includes(FIRST_QUESTION));
  await matchesCrop(page, first.image, firstCrop);
  const preview = chat(page).locator('img').first();
  await preview.waitFor();
  assert.equal(await preview.getAttribute('src'), first.image);

  await sendQuestion(page, FOLLOWUP);
  await answer(page, REPLIES[1]);
  const second = model.calls[1];
  assert.equal(model.calls.length, 2);
  assert.equal(second.image, first.image, 'A follow-up must send the same screenshot bytes again.');
  assert.ok(second.text.includes(FOLLOWUP));
  priorTurns(second, FIRST_QUESTION, first.answer);
  const cropOnlyToggle = chat(page).getByRole('button', { name: '仅看此图', exact: true });
  await cropOnlyToggle.click();
  assert.equal(await cropOnlyToggle.getAttribute('aria-pressed'), 'true');
  await sendQuestion(page, ISOLATED_QUESTION);
  await answer(page, REPLIES[2]);
  const isolated = model.calls[2];
  assert.equal(model.calls.length, 3);
  assert.ok(
    isolated.text.includes(ISOLATED_QUESTION) &&
      !isolated.text.includes(FIRST_QUESTION) &&
      !isolated.text.includes(FOLLOWUP)
  );
  await chat(page)
    .locator('.chat-evidence-meta')
    .filter({ hasText: '依据：仅此截图（第 6 页 · 图 6，未带历史）' })
    .waitFor();
  await chat(page)
    .locator('.chat-turn.assistant')
    .last()
    .getByRole('button', { name: '记入笔记', exact: true })
    .click();
  await chat(page)
    .locator('.chat-turn.assistant')
    .last()
    .getByRole('button', { name: '查看', exact: true })
    .click();
  await page
    .locator('#rail')
    .getByRole('link', { name: 'p. 6 · 图 6', exact: true })
    .first()
    .waitFor();
  await page.locator('#closeRail').click();
  await cropOnlyToggle.click();
  await screenshot(page, '02-同一截图继续追问');
  const draft = '回到图上核对后再继续。';
  await input.fill(draft);
  await chat(page)
    .getByRole('button', { name: /查看原处/ })
    .click();
  await page.locator('#original .pdf-region-marker').waitFor();
  await page.getByRole('button', { name: '返回讨论', exact: true }).click();
  assert.equal(await input.inputValue(), draft);
  assert.equal(await preview.getAttribute('src'), first.image);
  assert.equal(model.calls.length, 3);

  const history = () => action(page, host.origin, 'chat.history', { docId: DOC_ID });
  const initial = (await history()).exchanges;
  const saved = initial.find(turn => turn.question === FIRST_QUESTION);
  assert.ok(saved?.source);
  assert.match(saved.source.anchor, /^region-\d+-\d+-\d+-\d+$/);
  assert.equal(new URL(saved.source.sourceUrl).searchParams.get('anchor'), saved.source.anchor);
  assert.equal(initial.find(turn => turn.question === FOLLOWUP)?.thread, saved.thread);
  assert.equal(
    initial.find(turn => turn.question === ISOLATED_QUESTION)?.evidenceScope,
    'crop_only'
  );

  await chat(page).getByRole('button', { name: '收起讨论', exact: true }).click();
  await page.locator('#zoom').selectOption('1.25');
  await page.locator('#parallel').click();
  const separateCrop = await drawCrop(page, OTHER_REGION);
  await page
    .locator('.pdf-capture-actions')
    .getByRole('button', { name: '单独提问', exact: true })
    .click();
  assert.equal(await chat(page).getByText(REPLIES[0], { exact: true }).count(), 0);
  await sendQuestion(page, OTHER_QUESTION);
  await answer(page, REPLIES[3]);
  const third = model.calls[3];
  assert.equal(model.calls.length, 4);
  assert.ok(
    third.text.includes(OTHER_QUESTION) &&
      !third.text.includes(FIRST_QUESTION) &&
      !third.text.includes(first.answer)
  );
  assert.notEqual(
    third.image,
    first.image,
    'A different part of the same figure must produce a different PNG.'
  );
  await matchesCrop(page, third.image, separateCrop);
  const other = (await history()).exchanges.find(turn => turn.question === OTHER_QUESTION);
  assert.ok(other?.source);
  assert.notEqual(other.thread, saved.thread);
  assert.notEqual(other.source.anchor, saved.source.anchor);

  await page.reload();
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await page.locator('#next').click();
  await page.waitForURL(url => url.searchParams.get('page') === '7');
  await page.getByRole('button', { name: '全文问答', exact: true }).click();
  const oldTurn = page.locator('.paper-chat-question').filter({ hasText: FIRST_QUESTION });
  await oldTurn.locator('.source-chip').click();
  await page.waitForURL(
    url =>
      url.searchParams.get('page') === '6' &&
      url.searchParams.get('anchor') === saved.source?.anchor
  );
  await page.locator('#original .pdf-region-marker').click();
  await answer(page, REPLIES[0]);
  await answer(page, REPLIES[1]);
  assert.equal(
    model.calls.length,
    4,
    'Reopening a crop should restore both turns without sending a request.'
  );
  await matchesCrop(page, (await preview.getAttribute('src')) ?? undefined, firstCrop);
  await sendQuestion(page, AFTER_REOPEN);
  await answer(page, REPLIES[4]);
  const resumed = model.calls[4];
  assert.ok(resumed.text.includes(AFTER_REOPEN));
  priorTurns(resumed, FIRST_QUESTION, first.answer);
  priorTurns(resumed, FOLLOWUP, second.answer);
  await matchesCrop(page, resumed.image, firstCrop);
  assert.equal(
    (await history()).exchanges.find(turn => turn.question === AFTER_REOPEN)?.thread,
    saved.thread
  );
}

async function verifyPinsAndPngExport(page: Page, model: VisionFixture): Promise<void> {
  await chat(page).getByRole('button', { name: '收起讨论', exact: true }).click();
  const actBtn = (name: string) =>
    page.locator('.pdf-capture-actions').getByRole('button', { name, exact: true });
  await drawCrop(page, FIRST_REGION);
  assert.equal(await page.locator('.pdf-capture-cutout').isVisible(), true);
  await actBtn('取消').click();
  await page.locator('.pdf-capture-surface').waitFor({ state: 'hidden' });
  assert.equal(model.calls.length, 5);
  assert.ok(await page.locator('#captureRegion').evaluate(node => node === document.activeElement));

  await drawCrop(page, FIRST_REGION);
  await actBtn('钉选').click();
  const pinCard = page.locator('.figure-pin-card').first();
  await pinCard.waitFor();
  assert.match(await pinCard.locator('.figure-pin-jump').innerText(), /图 6.*第 6 页/);
  assert.ok(
    await pinCard.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth > 0)
  );
  await page.locator('#next').click();
  await page.waitForURL(url => url.searchParams.get('page') === '7');
  assert.equal(await pinCard.isVisible(), true);
  const widthBefore = (await box(pinCard)).width;
  await pinCard.locator('.figure-pin-zoom').click();
  assert.ok(
    (await pinCard.getAttribute('data-zoomed')) === 'true' &&
      (await box(pinCard)).width > widthBefore
  );
  await pinCard.locator('.figure-pin-collapse').click();
  assert.ok(
    (await pinCard.getAttribute('data-collapsed')) === 'true' &&
      !(await pinCard.locator('.figure-pin-body').isVisible())
  );
  await pinCard.locator('.figure-pin-collapse').click();
  const headBox = await box(pinCard.locator('.figure-pin-head'));
  const beforeDrag = await box(pinCard);
  await page.mouse.move(headBox.x + headBox.width * 0.5, headBox.y + headBox.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(
    headBox.x + headBox.width * 0.5 - 40,
    headBox.y + headBox.height * 0.5 + 24,
    { steps: 5 }
  );
  await page.mouse.up();
  assert.ok((await box(pinCard)).x < beforeDrag.x - 10);
  await pinCard.locator('.figure-pin-jump').click();
  await page.waitForURL(url => url.searchParams.get('page') === '6');
  const pinHead = pinCard.locator('.figure-pin-head');
  const pinX = (await box(pinCard)).x;
  await pinHead.focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await page.waitForURL(url => url.searchParams.get('page') === '7');
  assert.ok(Math.abs((await box(pinCard)).x - pinX) <= 1);
  await pinHead.focus();
  await page.keyboard.press('ArrowLeft');
  assert.ok((await box(pinCard)).x < pinX - 10);
  await page.locator('#jumpForward').click();
  await page.waitForURL(url => url.searchParams.get('page') === '6');
  await page.locator('#jumpBack').click();
  await page.waitForURL(url => url.searchParams.get('page') === '7');
  await page.locator('#jumpForward').click();
  await page.waitForURL(url => url.searchParams.get('page') === '6');
  for (const extra of [OTHER_REGION, [0.08, 0.2, 0.4, 0.5] as Bounds]) {
    await drawCrop(page, extra);
    await actBtn('钉选').click();
    await page.locator('.pdf-capture-actions').waitFor({ state: 'hidden' });
  }
  assert.equal(await page.locator('.figure-pin-card').count(), 3);
  const fourthRegion: Bounds = [0.45, 0.2, 0.85, 0.5];
  await drawCrop(page, fourthRegion);
  await actBtn('钉选').click();
  const picker = page.locator('dialog.pin-replace-dialog');
  await picker.waitFor({ state: 'visible' });
  assert.equal(await picker.locator('.pin-replace-option').count(), 3);
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.figure-pin-card').count(), 3);
  await drawCrop(page, fourthRegion);
  await actBtn('钉选').click();
  await picker.waitFor({ state: 'visible' });
  await picker.locator('.pin-replace-option').nth(1).click();
  await picker.waitFor({ state: 'hidden' });
  await page.locator('#toast').filter({ hasText: '已替换' }).waitFor();
  assert.equal(await page.locator('.figure-pin-card').count(), 3);

  await drawCrop(page, FIRST_REGION);
  const dlPromise = page.waitForEvent('download');
  await actBtn('保存 PNG').click();
  const dl = await dlPromise;
  assert.match(dl.suggestedFilename(), /-p6-region\.png$/);
  assert.equal(
    (await readFile((await dl.path())!)).subarray(0, 8).toString('hex'),
    '89504e470d0a1a0a'
  );

  await page.evaluate(() => {
    const stub = { write: () => Promise.resolve() };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: stub });
  });
  await drawCrop(page, FIRST_REGION);
  await actBtn('复制 PNG').click();
  await page.locator('#toast').filter({ hasText: 'PNG 已复制到剪贴板' }).waitFor();
  await page.evaluate(() => {
    const stub = { write: () => Promise.reject(new Error('denied')) };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: stub });
  });
  await drawCrop(page, FIRST_REGION);
  await actBtn('复制 PNG').click();
  await page.locator('#toast').filter({ hasText: '保存 PNG' }).waitFor();
}

async function verifyMobileTouchRegion(
  browser: Browser,
  host: HostFixture,
  entry: string,
  model: VisionFixture,
  screenshot: (p: Page, name: string) => Promise<Buffer>
): Promise<void> {
  const phone = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true
  });
  try {
    phone.setDefaultTimeout(10_000);
    const phoneErrors: string[] = [];
    phone.on('pageerror', error => phoneErrors.push(error.message));
    await phone.goto(host.authenticatedUrl);
    await phone.goto(entry);
    await figure(phone).waitFor();
    await phone.locator('#more').tap();
    await phone.locator('#zoom').selectOption('1.5');
    await phone.locator('#parallel').tap();
    await touchCancelRestoresView(phone, phone.locator('#translated .pdf-sheet'));
    assert.equal(await phone.locator('#parallel').getAttribute('aria-pressed'), 'true');
    await phone.locator('#originalMode').tap();
    await phone.locator('#more').tap();
    await phone.locator('#zoom').selectOption('1');
    await phone.locator('#more').tap();
    await phone.locator('#menu').getByRole('button', { name: 'Read text' }).tap();
    const pageText = phone.getByRole('region', { name: 'Page text' });
    await touchCancelRestoresView(phone, pageText);
    assert.equal(
      model.calls.length,
      5,
      'Canceling in translated or reflowed reading must not contact the model.'
    );

    const title = phone.locator('#docTitle');
    assert.equal(await title.innerText(), 'PagedAttention.pdf');
    assert.ok(
      (await box(title)).width >= 64,
      'The compact toolbar must leave room for the paper title.'
    );
    const compactCrop = await drawCrop(phone, PHONE_REGION, true);
    assert.ok(
      (await box(title)).width >= 64,
      'The paper title must remain visible while framing the screenshot.'
    );
    await phone
      .locator('.pdf-capture-actions')
      .getByRole('button', { name: 'Explain', exact: true })
      .tap();
    await answer(phone, REPLIES[5]);
    const explained = model.calls[5];
    assert.equal(model.calls.length, 6, 'Explain should send one question after a touch crop.');
    await matchesCrop(phone, explained.image, compactCrop);
    await sendQuestion(phone, COMPACT_QUESTION, true);
    await answer(phone, REPLIES[6]);
    const phoneFollowup = model.calls[6];
    assert.equal(model.calls.length, 7);
    assert.equal(phoneFollowup.image, explained.image);
    assert.ok(
      phoneFollowup.text.includes(COMPACT_QUESTION) && phoneFollowup.text.includes(explained.answer)
    );
    assert.equal(
      await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      true
    );
    const send = await box(chat(phone).getByRole('button', { name: 'Send', exact: true }));
    assert.ok(send.y + send.height <= 845, 'The compact composer must remain within reach.');
    await screenshot(phone, '03-触屏截图追问');
    await chat(phone).getByRole('button', { name: 'Close chat', exact: true }).tap();
    await pageText.waitFor();
    await drawCrop(phone, PHONE_REGION, true);
    for (const btn of await phone.locator('.pdf-capture-actions .btn:visible').all()) {
      const b = await box(btn);
      assert.ok(b.width >= 44 && b.height >= 44, 'Mobile capture action must be >= 44x44px');
    }
    await phone
      .locator('.pdf-capture-actions')
      .getByRole('button', { name: 'Pin', exact: true })
      .tap();
    const phonePin = phone.locator('.figure-pin-card').first();
    await phonePin.waitFor();
    const pinRect = await box(phonePin);
    const barRect = await box(phone.locator('#mobileBar'));
    assert.ok(
      pinRect.x >= 0 &&
        pinRect.x + pinRect.width <= 391 &&
        pinRect.y + pinRect.height <= barRect.y + 1
    );
    assert.equal(
      await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      true
    );
    for (const btn of await phonePin.locator('button:visible').all()) {
      const b = await box(btn);
      assert.ok(b.width >= 44 && b.height >= 44, 'Mobile pin button must be >= 44x44px');
    }
    assert.deepEqual(phoneErrors, []);
  } finally {
    await phone.close();
  }
}

test('PDF region screenshot discussions, pins, PNG save/copy, and mobile touch capture', async ({
  browser,
  dshHost: host
}) => {
  test.setTimeout(150_000);
  const model = await visionFixture();
  const directory = path.join(host.artifacts, 'reviews', 'region-discussion');
  const entry = host.origin + '/api/paper-reader/app/index.html?doc=' + DOC_ID + '&page=6';
  await mkdir(directory, { recursive: true });
  const screenshot = (page: Page, name: string) =>
    page.screenshot({ path: path.join(directory, name + '.png'), animations: 'disabled' });
  let page: Page | undefined;
  try {
    const hostPage = await browser.newPage({
      locale: 'en-US',
      viewport: { width: 1440, height: 900 }
    });
    try {
      const pane = await openReader(hostPage, host.authenticatedUrl);
      await pane.locator('#original .pdf-figure[data-block-id="figure-6"]').waitFor();
      assert.ok(
        await pane.locator('#captureRegion').isVisible(),
        'The PDF toolbar must offer screenshot questions in DSH.'
      );
    } finally {
      await hostPage.close();
    }

    page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(host.authenticatedUrl);
    await action(page, host.origin, 'settings.save', {
      baseUrl: model.baseUrl,
      apiKey: model.key,
      model: model.model
    });
    await page.goto(entry);
    await figure(page).waitFor();
    assert.ok(
      await page.locator('#captureRegion').isVisible(),
      'The PDF toolbar must offer screenshot questions.'
    );
    await verifyDesktopRegionThreads(page, host, model, screenshot);
    await verifyPinsAndPngExport(page, model);
    assert.deepEqual(errors, []);
    await verifyMobileTouchRegion(browser, host, entry, model, screenshot);
  } finally {
    await page?.close();
    await model.close();
  }
});
