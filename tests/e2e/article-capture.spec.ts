import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import {
  bookTitle,
  fixtureBlog,
  fixturePassages,
  googleUrl,
  sections,
  startPublisherFixture
} from './book-reading-fixture.js';
import { test, withPublisherHost } from './fixtures.js';
import {
  BOOK_ADDRESS,
  type Bounds,
  captureButton,
  chat,
  cropActions,
  dragRectangle,
  drawCrop,
  matchesPixels,
  openArticlePage,
  openWebAddress,
  preview,
  REPLIES,
  startVisionModel,
  TRANSLATED_PASSAGE,
  type VisionModel,
  visibleAnswer
} from './helpers/article-capture.js';
import { action } from './helpers/reader.js';
import type { HostFixture } from './host.js';

const FOLLOWUP = '图中的两种资金来源是什么？';
const AFTER_RELOAD = '重开讨论后，这张图的右侧是什么颜色？';
const COMPARE_CROPS = '图中的融资方式与这段中英对照文字有什么关系？';

async function explain(page: Page, index: number, touch = false): Promise<void> {
  const button = cropActions(page).getByRole('button', { name: /^(解释|Explain)$/ });
  if (touch) {
    await button.tap();
  } else {
    await button.click();
  }
  await visibleAnswer(page, index);
}

async function follow(page: Page, question: string, index: number): Promise<void> {
  const input = chat(page).getByRole('textbox');
  await input.fill(question);
  await input.press('Enter');
  await visibleAnswer(page, index);
}

async function screenshot(page: Page, host: HostFixture, name: string): Promise<void> {
  if (!process.argv.includes('--evidence')) {
    return;
  }
  const directory = path.join(host.artifacts, 'reviews', 'article-capture');
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: path.join(directory, name + '.png'), animations: 'disabled' });
}

async function verifyBookDiagramAndReload(
  page: Page,
  host: HostFixture,
  model: VisionModel
): Promise<{
  entry: URL;
  docId: string;
  firstImage: string;
  savedThread: string;
  savedAnchor: string;
}> {
  await action(page, host.origin, 'settings.save', model.settings);
  await openWebAddress(page, host, BOOK_ADDRESS, sections.first.title);
  assert.equal(await page.locator('#docTitle').innerText(), bookTitle);
  await page.locator('#parallel').click();
  await page.locator('#translated .web-reading-sheet').waitFor();
  assert.ok(
    await captureButton(page).isVisible(),
    'OpenStax 1.1 in bilingual view must offer 截图问 AI in the reader toolbar.'
  );
  await page.locator('.article-translation-bar[data-state="prompt"]').waitFor();
  await page
    .locator('#original p')
    .filter({ hasText: fixturePassages.first })
    .scrollIntoViewIfNeeded();
  await page
    .locator('.article-translation-bar')
    .getByRole('button', { name: '翻译当前屏', exact: true })
    .click();
  await page.locator('#translated').getByText(TRANSLATED_PASSAGE, { exact: true }).waitFor();
  const entry = new URL(page.url());
  const docId = entry.searchParams.get('doc')!;
  const section = Number(entry.searchParams.get('page'));
  const diagram = page
    .locator('#original')
    .getByRole('img', { name: 'Bank financing and equity financing' });
  const area: Bounds = [0.24, 0.15, 0.72, 0.67];
  await drawCrop(page, diagram, area);
  await page.keyboard.press('Escape');
  await cropActions(page).waitFor({ state: 'hidden' });
  assert.equal(await chat(page).isVisible(), false);
  assert.equal(model.calls.length, 0, 'Canceling a book screenshot must not send a model request.');

  await drawCrop(page, diagram, area);
  assert.equal(await page.locator('.pdf-capture-cutout').isVisible(), true);
  await cropActions(page).getByRole('button', { name: '取消', exact: true }).click();
  await cropActions(page).waitFor({ state: 'hidden' });
  assert.equal(model.calls.length, 0);
  await drawCrop(page, diagram, area);
  await cropActions(page).getByRole('button', { name: '钉选', exact: true }).click();
  const bookPin = page.locator('.figure-pin-card').first();
  await bookPin.waitFor();
  assert.ok(
    await bookPin.locator('img').evaluate(node => (node as HTMLImageElement).naturalWidth > 0)
  );
  await bookPin.locator('.figure-pin-close').click();
  await bookPin.waitFor({ state: 'hidden' });

  const crop = await drawCrop(page, diagram, area);
  await screenshot(page, host, '01-book-bilingual-selection');
  await explain(page, 0);
  assert.equal(model.calls.length, 1);
  const first = model.calls[0];
  await matchesPixels(first.image, crop);
  assert.ok(
    (await preview(page).getAttribute('src')) === first.image,
    'The chat preview must show the PNG received by the vision model.'
  );
  await screenshot(page, host, '02-book-explanation');
  await follow(page, FOLLOWUP, 1);
  assert.equal(model.calls.length, 2);
  assert.ok(model.calls[1].image === first.image, 'A follow-up must resend the same PNG bytes.');
  assert.equal(model.calls[1].input.question, FOLLOWUP);
  assert.ok(model.calls[1].input.history?.some(turn => turn.content === REPLIES[0]));
  const history = () => action(page, host.origin, 'chat.history', { docId });
  const exchanges = (await history()).exchanges;
  const saved = exchanges.find(turn => turn.answer === REPLIES[0]);
  assert.ok(saved?.source);
  assert.equal(saved.source.docId, docId);
  assert.equal(saved.source.page, section);
  assert.equal(saved.source.side, 'source');
  assert.match(saved.source.anchor, /^article-/);
  assert.equal(new URL(saved.source.sourceUrl).searchParams.get('anchor'), saved.source.anchor);
  assert.equal(exchanges.find(turn => turn.question === FOLLOWUP)?.thread, saved.thread);

  await page.reload();
  await page
    .locator('#original')
    .getByRole('heading', { name: sections.first.title, exact: true })
    .first()
    .waitFor();
  await page.getByRole('button', { name: '下一节', exact: true }).click();
  await page
    .locator('#original')
    .getByRole('heading', { name: sections.second.title, exact: true })
    .first()
    .waitFor();
  await page.getByRole('button', { name: '本节问答', exact: true }).click();
  await page
    .locator('.paper-chat-reply')
    .filter({ hasText: REPLIES[0] })
    .getByRole('button', { name: '继续问这张截图' })
    .click();
  await visibleAnswer(page, 0);
  await visibleAnswer(page, 1);
  assert.equal(new URL(page.url()).searchParams.get('page'), String(section));
  assert.ok(
    (await preview(page).getAttribute('src')) === first.image,
    'Reopening the discussion must restore the original PNG.'
  );
  assert.equal(
    model.calls.length,
    2,
    'Opening the saved discussion must not send a new explanation.'
  );
  await follow(page, AFTER_RELOAD, 2);
  assert.equal(model.calls.length, 3);
  assert.ok(
    model.calls[2].image === first.image,
    'The model must receive the same PNG after reloading and switching sections.'
  );
  assert.deepEqual(
    model.calls[2].input.history?.map(turn => turn.content),
    [saved.question, REPLIES[0], FOLLOWUP, REPLIES[1]]
  );
  assert.equal(
    (await history()).exchanges.find(turn => turn.question === AFTER_RELOAD)?.thread,
    saved.thread
  );
  return {
    entry,
    docId,
    firstImage: first.image,
    savedThread: saved.thread,
    savedAnchor: saved.source.anchor
  };
}

async function verifyCrossColumnAndSecondarySurfaces(
  browser: Browser,
  page: Page,
  host: HostFixture,
  model: VisionModel,
  ctx: {
    entry: URL;
    docId: string;
    firstImage: string;
    savedThread: string;
    savedAnchor: string;
  }
): Promise<void> {
  await chat(page).getByRole('button', { name: '再截一张', exact: true }).click();
  await page.getByRole('button', { name: '取消截图', exact: true }).waitFor();
  const sourceParagraph = page.locator('#original p').filter({ hasText: fixturePassages.first });
  const translation = page.locator('#translated').getByText(TRANSLATED_PASSAGE, { exact: true });
  await sourceParagraph.scrollIntoViewIfNeeded();
  await translation.scrollIntoViewIfNeeded();
  const sourceBox = await sourceParagraph.boundingBox();
  const translatedBox = await translation.boundingBox();
  assert.ok(sourceBox && translatedBox && translatedBox.x > sourceBox.x + sourceBox.width);
  const both = await dragRectangle(
    page,
    Math.floor(sourceBox.x),
    Math.floor(Math.min(sourceBox.y, translatedBox.y)),
    Math.round(translatedBox.x + translatedBox.width * 0.92),
    Math.ceil(translatedBox.y + translatedBox.height)
  );
  await chat(page).getByRole('button', { name: '移除刚加入的材料', exact: true }).waitFor();
  assert.equal(model.calls.length, 3, 'Adding material should wait for a question.');
  await follow(page, COMPARE_CROPS, 3);
  assert.equal(model.calls.length, 4);
  const combined = model.calls[3];
  assert.ok(
    combined.previousImages.length === 1 && combined.previousImages[0] === ctx.firstImage,
    'The previous diagram must reach the model with its original PNG bytes alongside the new crop.'
  );
  assert.ok(combined.image !== ctx.firstImage);
  assert.ok(
    combined.input.regionText.includes(fixturePassages.first) &&
      combined.input.regionText.includes('计算融资总额'),
    'Dragging across both panes must include the selected English and Chinese text.'
  );
  await matchesPixels(combined.image, both);
  assert.equal(
    (await action(page, host.origin, 'chat.history', { docId: ctx.docId })).exchanges.find(
      turn => turn.question === COMPARE_CROPS
    )?.thread,
    ctx.savedThread
  );

  const phone = await openArticlePage(browser, host, true);
  try {
    await phone.goto(ctx.entry.href);
    await phone.locator('#parallel').tap();
    const translated = phone.locator('#translated').getByText(TRANSLATED_PASSAGE, { exact: true });
    const textCrop = await drawCrop(phone, translated, [0, 0.04, 0.97, 0.9], true);
    await explain(phone, 4, true);
    assert.equal(model.calls.length, 5);
    await matchesPixels(model.calls[4].image, textCrop);
    assert.match(
      model.calls[4].input.regionText,
      /[\u3400-\u9fff]/u,
      'A translated crop must supply text from the Chinese pane.'
    );
    const phoneTurn = (
      await action(phone, host.origin, 'chat.history', { docId: ctx.docId })
    ).exchanges.find(turn => turn.answer === REPLIES[4]);
    assert.equal(phoneTurn?.source?.side, 'translation');
    assert.notEqual(phoneTurn?.source?.anchor, ctx.savedAnchor);
    await screenshot(phone, host, '03-mobile-translation-explanation');
    await chat(phone).getByRole('button', { name: 'Close chat', exact: true }).tap();
    await translated.waitFor();
    assert.equal(await phone.locator('#original .web-reading-sheet').isVisible(), false);
  } finally {
    await phone.close();
  }

  const article = await openArticlePage(browser, host);
  try {
    await openWebAddress(article, host, googleUrl, fixtureBlog.title);
    const image = article
      .locator('#original')
      .getByRole('img', { name: 'Two paths through the evaluation' });
    const articleCrop = await drawCrop(article, image, [0.32, 0.04, 0.94, 0.71]);
    await explain(article, 5);
    assert.equal(model.calls.length, 6);
    await matchesPixels(model.calls[5].image, articleCrop);
    assert.ok(
      model.calls[5].image !== ctx.firstImage,
      'A different crop must send different PNG bytes.'
    );
  } finally {
    await article.close();
  }
}

test('article screenshot capture across bilingual book diagram, cross-column drag, mobile translation, and blog article', async ({
  browser
}) => {
  test.setTimeout(150_000);
  const fixture = await startPublisherFixture({ includeFinanceDiagram: true });
  try {
    await withPublisherHost(
      { logPrefix: 'paper-reader-article-capture', publisherOrigin: fixture.origin },
      async host => {
        const model = await startVisionModel();
        let page: Page | undefined;
        try {
          page = await openArticlePage(browser, host);
          const ctx = await verifyBookDiagramAndReload(page, host, model);
          await verifyCrossColumnAndSecondarySurfaces(browser, page, host, model, ctx);
        } finally {
          await page?.close();
          await model.close();
        }
      }
    );
  } finally {
    await fixture.close();
  }
});
