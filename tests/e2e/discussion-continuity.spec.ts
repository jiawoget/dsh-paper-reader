import { expect, test } from './fixtures.js';
import {
  clickExposedPaper,
  CONTINUITY_COPY,
  CONTINUITY_DOC,
  dragRunPhrase,
  drawFigureCrop,
  setupContinuitySession,
  startDiscussionModel
} from './helpers/discussion-continuity.js';
import { action } from './helpers/reader.js';

test('continuity: preserves screenshot draft, passive clicks, history excerpt/undo, and separate text thread', async ({
  browser,
  dshHost
}) => {
  const model = await startDiscussionModel(true);
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  try {
    const s = await setupContinuitySession(page, dshHost, model, '回归');
    const { field, original, originalSource } = await s.runFirstScreenshotTurn();

    await clickExposedPaper(page, page.locator('#original .pdf-raster'));
    await page.locator('#mobileRail').click();
    await page.locator('#closeRail').click();
    await page.locator('#parallel').click();
    await page.locator('#originalMode').click();
    await s.figure.click();
    await expect(s.chat.getByText(CONTINUITY_COPY.answer, { exact: true })).toBeVisible();
    await page.locator('#parallel').click();
    await s.translated.click();
    await expect(s.chat.getByText(CONTINUITY_COPY.answer, { exact: true })).toBeVisible();
    await page.locator('#originalMode').click();
    await s.photo('02-改看文章元素');

    await page.reload();
    await expect(page.locator('#loading')).toBeHidden();
    await page.locator('#next').click();
    await page.waitForURL(url => url.searchParams.get('page') === '7');
    await s.showHistory();
    const row = s.answerRow(CONTINUITY_COPY.answer);
    await expect(row.getByText(CONTINUITY_COPY.answer, { exact: true })).toBeVisible();
    await s.photo('03-刷新后翻到全文历史');

    const save = row.getByRole('button', { name: '记入笔记', exact: true });
    await expect(save).toBeVisible();
    const before = await s.getBook();
    await dragRunPhrase(page, row.locator('.paper-answer p'), CONTINUITY_COPY.sentence);
    await row.getByRole('button', { name: '记下选句', exact: true }).click();
    await expect(row.getByText('已记入', { exact: true })).toBeVisible();
    const excerpt = await s.getBook();
    expect(excerpt.markdown).toContain(CONTINUITY_COPY.sentence);
    expect(excerpt.markdown).not.toContain(CONTINUITY_COPY.remainder);
    expect(excerpt.markdown).toContain(originalSource.anchor);
    await s.photo('04-全文历史直接记下选句');

    await row.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(row.getByText('已记入', { exact: true })).toBeHidden();
    expect((await s.getBook()).markdown).toBe(before.markdown);
    await row.locator('.paper-answer p').click();
    await save.click();
    await expect(row.getByText('已记入', { exact: true })).toBeVisible();
    const book = await s.getBook();
    expect(book.markdown).toContain(CONTINUITY_COPY.answer);
    expect(book.markdown).toContain(originalSource.anchor);
    expect(new URL(page.url()).searchParams.get('page')).toBe('7');
    await row.getByRole('button', { name: '查看', exact: true }).click();
    const savedLink = page.locator('#rail .notebook-passage-link').filter({ hasText: 'p. 6' });
    const href = new URL((await savedLink.getAttribute('href'))!);
    expect(href.searchParams.get('anchor')).toBe(originalSource.anchor);
    await s.photo('05-全文历史直接存全答与回链');

    await savedLink.click();
    await page.waitForURL(
      url =>
        url.searchParams.get('page') === '6' &&
        url.searchParams.get('anchor') === originalSource.anchor
    );
    await expect(page.locator('#original .pdf-region-marker')).toBeVisible();
    if (await page.locator('#closeRail').isVisible()) {
      await page.locator('#closeRail').click();
    }
    await page.locator('#next').click();
    await page.waitForURL(url => url.searchParams.get('page') === '7');
    await s.showHistory();

    await s.history.getByRole('button', { name: '继续问这张截图', exact: true }).click();
    await expect(s.chat.getByText(CONTINUITY_COPY.answer, { exact: true })).toBeVisible();
    await page.waitForURL(url => url.searchParams.get('page') === '6');
    await expect(s.chat.locator('img')).toHaveAttribute('src', model.calls[0].image!);
    expect(model.calls).toHaveLength(1);
    await s.photo('06-从跨页历史恢复原截图');

    await field.fill(CONTINUITY_COPY.followup);
    await field.press('Enter');
    await expect(s.chat.getByText('正在回答…', { exact: true })).toBeVisible();
    const subsequent = model.gates.get(CONTINUITY_COPY.followup)!;
    const sendResponse = page.waitForResponse(
      response =>
        response.request().method() === 'POST' &&
        response.url().endsWith('/api/paper-reader/action') &&
        response.request().postDataJSON()?.payload?.question === CONTINUITY_COPY.followup
    );
    await dragRunPhrase(page, s.sourceRun(CONTINUITY_COPY.words), CONTINUITY_COPY.words);
    await s.card.getByRole('button', { name: '单独提问', exact: true }).click();
    await field.fill(CONTINUITY_COPY.textQuestion);
    await field.press('Enter');
    await expect(s.chat.getByText(CONTINUITY_COPY.textAnswer, { exact: true })).toBeVisible();
    subsequent.release.resolve();
    expect((await sendResponse).ok()).toBe(true);
    const resumed = await subsequent.reached.promise;
    expect(resumed.image).toBe(model.calls[0].image);
    expect(resumed.history).toEqual([
      { role: 'user', content: CONTINUITY_COPY.question },
      { role: 'assistant', content: CONTINUITY_COPY.answer }
    ]);
    expect(model.calls.find(call => call.question === CONTINUITY_COPY.textQuestion)?.text).toBe(
      CONTINUITY_COPY.words
    );
    expect(
      model.calls.find(call => call.question === CONTINUITY_COPY.textQuestion)?.history
    ).toEqual([]);
    const turns = (await s.getHistory()).exchanges;
    expect(turns.find(turn => turn.question === CONTINUITY_COPY.followup)?.thread).toBe(
      original.thread
    );
    expect(turns.find(turn => turn.question === CONTINUITY_COPY.textQuestion)?.thread).not.toBe(
      original.thread
    );
    expect(await s.chat.getByText(CONTINUITY_COPY.followupAnswer, { exact: true }).count()).toBe(0);
    await s.photo('07-迟到截图答复没有进入文字讨论');

    await page.reload();
    await expect(page.locator('#loading')).toBeHidden();
    await s.showHistory();
    const textRow = s.answerRow(CONTINUITY_COPY.textAnswer);
    await textRow.getByRole('button', { name: '记入笔记', exact: true }).click();
    await expect(textRow.getByText('已记入', { exact: true })).toBeVisible();
    expect((await s.getBook()).markdown).toContain(CONTINUITY_COPY.textAnswer);
    await s.history.getByRole('button', { name: '继续问这段原文', exact: true }).click();
    await expect(s.chat.getByText(CONTINUITY_COPY.textAnswer, { exact: true })).toBeVisible();
    await expect(
      s.chat.locator('.discussion-source blockquote').getByText(CONTINUITY_COPY.words, {
        exact: true
      })
    ).toBeVisible();
    expect(await s.chat.getByText(CONTINUITY_COPY.followupAnswer, { exact: true }).count()).toBe(0);
    expect(model.calls).toHaveLength(3);
    await s.photo('08-从历史恢复准确文字选段');

    await s.chat.getByRole('button', { name: '记笔记', exact: true }).click();
    const ownNote = '下一次读到该段时，对照独立逻辑缓存。';
    await s.card.getByRole('textbox', { name: '笔记内容' }).fill(ownNote);
    await s.card.getByRole('button', { name: '保存笔记', exact: true }).click();
    await expect(s.card.getByText('笔记已保存。', { exact: true })).toBeVisible();
    expect((await s.getBook()).markdown).toContain(ownNote);
    expect(s.errors).toEqual([]);
    await s.photo('09-恢复原文讨论后写个人笔记');
  } finally {
    await page.close();
    await model.close();
  }
});

test('recovery archive: deduplicates saved screenshot reply, preserves reader edits, and reopens legacy citation', async ({
  browser,
  dshHost
}) => {
  const model = await startDiscussionModel(true);
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  try {
    const s = await setupContinuitySession(
      page,
      dshHost,
      model,
      'archive',
      CONTINUITY_COPY.readerText
    );
    const { original, originalSource } = await s.runFirstScreenshotTurn();
    const [firstParagraph, secondParagraph] = CONTINUITY_COPY.readerText.split('\n\n');
    await page.locator('#mobileRail').click();
    await page.locator('#rail .cm-line').filter({ hasText: firstParagraph }).click();
    await page.keyboard.press('End');
    await page.locator('#closeRail').click();
    await s.chat.getByRole('button', { name: '记入笔记', exact: true }).click();
    await expect(s.chat.getByText('已记入', { exact: true })).toBeVisible();
    const repliesInBook = async () =>
      (await s.getBook()).markdown.split(CONTINUITY_COPY.answer).length - 1;
    expect(await repliesInBook()).toBe(1);
    const savedMarkdown = (await s.getBook()).markdown;
    expect(savedMarkdown.indexOf(firstParagraph)).toBeLessThan(
      savedMarkdown.indexOf(CONTINUITY_COPY.answer)
    );
    expect(savedMarkdown.indexOf(CONTINUITY_COPY.answer)).toBeLessThan(
      savedMarkdown.indexOf(secondParagraph)
    );
    await s.chat.getByRole('button', { name: '收起讨论', exact: true }).click();
    await s.showHistory();
    const archived = s.answerRow(CONTINUITY_COPY.answer);
    await expect(archived.getByText(CONTINUITY_COPY.answer, { exact: true })).toBeVisible();
    const archiveSave = archived.getByRole('button', { name: '记入笔记', exact: true });
    if (await archiveSave.isVisible()) {
      await archiveSave.click();
      await expect(archived.getByText('已记入', { exact: true })).toBeVisible();
    }
    await s.photo('02-同轮从截图与全文两处核对');
    expect(
      await repliesInBook(),
      'The same reply must not be inserted twice when switching from its discussion to its archive.'
    ).toBe(1);
    expect((await s.getBook()).markdown).toContain('reply=' + original.requestId);

    await page.reload();
    await expect(page.locator('#loading')).toBeHidden();
    await s.showHistory();
    await expect(archived.getByText(CONTINUITY_COPY.answer, { exact: true })).toBeVisible();
    await expect(archived.getByText('已记入', { exact: true })).toBeVisible();
    await expect(archiveSave).toBeHidden();
    await archived.getByRole('button', { name: '查看', exact: true }).click();
    const reference = page.locator('#rail .notebook-passage-link[href*="reply="]');
    const link = new URL((await reference.getAttribute('href'))!);
    expect(link.searchParams.get('reply')).toBe(original.requestId);
    expect(link.searchParams.get('anchor')).toBe(originalSource.anchor);
    await expect(reference).toHaveText('p. 6 · 图 6');

    const editor = page.getByRole('textbox', { name: '笔记 Markdown' });
    await editor.click();
    await page.keyboard.press('Control+Home');
    const wrote = page.waitForResponse(
      response =>
        response.request().method() === 'POST' &&
        response.url().endsWith('/api/paper-reader/action') &&
        response.request().postDataJSON()?.op === 'notebook.write'
    );
    const addedByReader = '自己的新增记录。';
    await page.keyboard.insertText(addedByReader);
    expect((await wrote).ok()).toBe(true);
    const afterWriting = (await s.getBook()).markdown;
    expect(afterWriting.startsWith(addedByReader + firstParagraph)).toBe(true);
    expect(afterWriting.endsWith(secondParagraph)).toBe(true);
    await s.photo('03-刷新后查看保留原有及新增文字');

    await archived.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(archived.getByText('已记入', { exact: true })).toBeHidden();
    expect(await repliesInBook()).toBe(0);
    expect((await s.getBook()).markdown).toBe(addedByReader + CONTINUITY_COPY.readerText);
    await s.photo('04-撤销只删回答保留读者文字');
    await archived.getByRole('button', { name: '继续问这张截图', exact: true }).click();
    await expect(s.chat.getByRole('button', { name: '记入笔记', exact: true })).toBeVisible();

    const legacy = savedMarkdown.replace('[p. 6 · 图 6]', '[p. 6 · 截图选区]');
    await action(page, dshHost.origin, 'notebook.write', {
      ...CONTINUITY_DOC,
      sourceUrl: s.entry,
      expectedRevision: (await s.getBook()).revision,
      markdown: legacy
    });
    const fresh = await browser.newPage({ locale: 'zh-CN' });
    try {
      await fresh.goto(dshHost.authenticatedUrl);
      await fresh.goto(s.entry);
      await fresh.getByRole('button', { name: '打开笔记' }).click();
      const oldSource = fresh.getByRole('link', { name: 'p. 6 · 截图选区', exact: true });
      const discussion = oldSource
        .locator('..')
        .getByRole('link', { name: '查看讨论', exact: true });
      const copied = (await discussion.getAttribute('href'))!;
      await oldSource.click();
      await fresh.waitForURL(url => url.searchParams.get('anchor') === originalSource.anchor);
      await expect(fresh.locator('#original .pdf-region-marker')).toBeVisible();
      await fresh.goto(copied);
      const resumed = fresh.locator('.selection-chat:visible');
      await expect(resumed.getByText(CONTINUITY_COPY.question, { exact: true })).toBeVisible();
      const focused = resumed.locator('.selection-answer:focus');
      await expect(focused).toBeVisible();
      await expect(focused).toHaveAttribute('data-reply-id', original.requestId);
      expect((await s.getBook()).markdown).toBe(legacy);
    } finally {
      await fresh.close();
    }
    expect(s.errors).toEqual([]);
  } finally {
    await page.close();
    await model.close();
  }
});

test('recovery return: restores bilingual column scroll and carries crop plus text into follow-up', async ({
  browser,
  dshHost
}) => {
  const model = await startDiscussionModel(true);
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  try {
    const s = await setupContinuitySession(page, dshHost, model, 'return');
    const { field } = await s.runFirstScreenshotTurn();
    await page.locator('#next').click();
    await page.waitForURL(url => url.searchParams.get('page') === '7');
    await expect(page.locator('#loading')).toBeHidden();
    await page.locator('#parallel').click();
    await page.locator('#zoom').selectOption('1.25');
    await page.locator('#translationMode').selectOption('column');
    await s.showHistory();
    const paper = page.locator('#paperScroll');
    await paper.evaluate(node => {
      node.scrollTo({ top: 185, left: 32, behavior: 'instant' });
      document.getElementById('translated')?.scrollTo({ top: 113, behavior: 'instant' });
    });
    const position = () =>
      paper.evaluate(node => ({
        page: new URL(location.href).searchParams.get('page'),
        mode: document.getElementById('reader')?.dataset.readingMode,
        translationScope: document.getElementById('reader')?.dataset.translationView,
        top: node.scrollTop,
        left: node.scrollLeft,
        translationTop: document.getElementById('translated')?.scrollTop
      }));
    const before = await position();
    expect(before.mode).toBe('bilingual');
    expect(before.top).toBeGreaterThan(0);
    expect(before.translationTop ?? 0).toBeGreaterThan(0);
    await s.photo('02-跳转前第7页双语位置');

    await s.history.getByRole('button', { name: '继续问这张截图', exact: true }).click();
    await page.waitForURL(url => url.searchParams.get('page') === '6');
    await expect(s.chat.getByText(CONTINUITY_COPY.answer, { exact: true })).toBeVisible();
    await expect(s.chat.locator('img')).toHaveAttribute('src', model.calls[0].image!);
    await s.chat.getByRole('button', { name: '收起讨论', exact: true }).click();
    await page.waitForURL(url => url.searchParams.get('page') === '7');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(s.history.getByRole('textbox')).toBeVisible();
    await page.waitForFunction(({ top, left, translationTop }) => {
      const reader = document.getElementById('paperScroll')!;
      const translation = document.getElementById('translated')!;
      return (
        Math.abs(reader.scrollTop - top) <= 1 &&
        Math.abs(reader.scrollLeft - left) <= 1 &&
        Math.abs(translation.scrollTop - (translationTop ?? 0)) <= 1
      );
    }, before);
    const after = await position();
    expect(after.mode).toBe(before.mode);
    expect(after.translationScope).toBe(before.translationScope);
    await s.photo('03-收起讨论后的实际阅读位置');

    await s.history.getByRole('button', { name: '全文问答', exact: true }).click();
    await page.locator('#originalMode').click();
    await drawFigureCrop(page, 8, '接着问');
    const comparison = '图 8 里的箭头和上一页图 6 中的一样吗？';
    await field.fill(comparison);
    await field.press('Home');
    await field.press('ArrowRight');
    await s.chat
      .locator('.followup-material')
      .getByRole('button', { name: '图 6', exact: true })
      .click();
    await page.waitForURL(url => url.searchParams.get('page') === '6');
    await page.getByRole('button', { name: '返回讨论', exact: true }).click();
    await page.waitForURL(url => url.searchParams.get('page') === '7');
    await expect(field).toBeVisible();
    await expect(field).toHaveValue(comparison);
    expect(await field.evaluate(input => (input as HTMLTextAreaElement).selectionStart)).toBe(1);
    expect(model.calls).toHaveLength(1);

    await s.chat.getByRole('button', { name: '移除刚加入的材料' }).click();
    await page.waitForURL(url => url.searchParams.get('page') === '6');
    await expect(s.chat.getByText(CONTINUITY_COPY.answer, { exact: true })).toBeVisible();
    await dragRunPhrase(page, s.sourceRun(CONTINUITY_COPY.words), CONTINUITY_COPY.words);
    await s.card.getByRole('button', { name: '接着问', exact: true }).click();
    await field.fill(CONTINUITY_COPY.mixedQuestion);
    await field.press('Enter');
    await expect(s.chat.getByText(CONTINUITY_COPY.mixedAnswer, { exact: true })).toBeVisible();
    const mixed = model.calls.at(-1)!;
    expect(mixed.image).toBe(model.calls[0].image);
    expect(mixed.text).toBe(CONTINUITY_COPY.words);
    expect(mixed.history).toEqual([
      { role: 'user', content: CONTINUITY_COPY.question },
      { role: 'assistant', content: CONTINUITY_COPY.answer }
    ]);
    expect(s.errors).toEqual([]);
  } finally {
    await page.close();
    await model.close();
  }
});
