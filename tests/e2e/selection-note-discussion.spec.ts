import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test } from './fixtures.js';
import {
  ask,
  BLOCK_TABLE_LINES,
  captureArea,
  checkNotes,
  checkPixels,
  composer,
  connectRecorder,
  DECODING_LINES,
  discussion,
  EXTRA_NOTE,
  FIRST_QUESTION,
  NEXT_QUESTION,
  NOTE,
  noteEditor,
  notes,
  OTHER_NOTE,
  readReply,
  RECEIPT,
  reopenFirstCapture,
  requestRecorder,
  REVISED_NOTE,
  savedNote,
  saveNote,
  sendQuestion,
  sendWhileSaving,
  standaloneUrl,
  summarizeCall,
  tapOrClick,
  type RequestRecorder
} from './helpers/selection-note-discussion.js';

const baseline = process.argv.includes('--baseline');

function selectedDevices(): boolean[] {
  if (process.argv.includes('--mobile')) {
    return [true];
  }
  if (process.argv.includes('--desktop')) {
    return [false];
  }
  return [false, true];
}

async function verifyExtraNoteSaveRace(
  page: Page,
  model: RequestRecorder,
  mobile: boolean
): Promise<void> {
  await tapOrClick(notes(page).getByRole('button', { name: '再记一条', exact: true }), mobile);
  await noteEditor(page).fill(EXTRA_NOTE);
  checkNotes(await ask(page, model, '这个框里说块表记录了什么？', mobile), [NOTE]);
  if (mobile) {
    await saveNote(page, EXTRA_NOTE, mobile);
    return;
  }
  const question = '现在连刚保存的笔记一起看。';
  const beforeFailure = model.calls.length;
  const problem = discussion(page)
    .getByRole('alert')
    .getByText('请先保存这条笔记，再重试提问。', { exact: true });
  const retry = discussion(page).getByRole('button', { name: '重试', exact: true });
  await sendWhileSaving(
    page,
    async release => {
      await sendQuestion(page, question, false);
      release();
      await problem.waitFor();
    },
    true
  );
  assert.equal(
    model.calls.length,
    beforeFailure,
    'A failed save should stop the pending question before it reaches the model.'
  );
  assert.equal(
    await noteEditor(page).inputValue(),
    EXTRA_NOTE,
    'A failed save should preserve the note draft.'
  );
  assert.equal(
    await composer(page).inputValue(),
    question,
    'A failed save should preserve the unsent question.'
  );
  await retry.click();
  await problem.waitFor();
  assert.equal(model.calls.length, beforeFailure, 'Retry should still wait for a successful save.');
  const saved = await sendWhileSaving(page, release =>
    readReply(page, model, question, async () => {
      await retry.click();
      release();
    })
  );
  checkNotes(saved, [NOTE, EXTRA_NOTE]);
}

async function verifyDesktopDeletionAndMixedMaterial(
  page: Page,
  model: RequestRecorder,
  firstImages: string[]
): Promise<void> {
  const noteId = await savedNote(page, EXTRA_NOTE).getAttribute('data-note-id');
  assert.ok(noteId);
  await page.locator('#mobileRail').click();
  const notebook = page.getByLabel('阅读笔记', { exact: true });
  const linkedNote = notebook.locator(
    '.notebook-source[data-note-id=' + JSON.stringify(noteId) + ']'
  );
  await linkedNote.getByRole('button', { name: '删除关联笔记', exact: true }).click();
  await notebook.getByRole('button', { name: '保存', exact: true }).click();
  await notebook.getByText('已保存到本机', { exact: true }).waitFor();
  await page.locator('#closeRail').click();
  await savedNote(page, EXTRA_NOTE).waitFor({ state: 'hidden' });
  checkNotes(await ask(page, model, '删除一条后，这个框还剩哪些笔记？', false), [REVISED_NOTE]);

  await page.getByRole('button', { name: '读正文', exact: true }).click();
  await page
    .getByRole('region', { name: '本页正文' })
    .getByRole('button', { name: /选中此段 · 第 6 页 · 第 7 段$/ })
    .click();
  await page.locator('#card').getByRole('button', { name: '接着问', exact: true }).click();
  const mixed = await ask(page, model, '也看看这段原文，按前一张截图的笔记解释。', false);
  checkNotes(mixed, []);
  assert.deepEqual(
    mixed.input.previousMaterial?.map(material => material.readerNotes),
    [[REVISED_NOTE]]
  );
  assert.deepEqual(mixed.images, firstImages);
}

for (const mobile of selectedDevices()) {
  const device = mobile ? 'phone' : 'desktop';
  test(`selection note discussion (${device})`, async ({ browser, dshHost: host }) => {
    test.setTimeout(120_000);
    const model = await requestRecorder();
    const evidence =
      process.env.PAPER_READER_NOTE_ARTIFACTS ??
      path.join(host.artifacts, 'reviews', 'selection-note-discussion');
    await mkdir(evidence, { recursive: true });
    const prefix = path.join(evidence, (baseline ? 'old-' : 'new-') + device);
    const pixelErrors: Record<string, number> = {};
    let page: Page | undefined;
    try {
      const url = await standaloneUrl(browser, host);
      page = await browser.newPage({
        locale: 'zh-CN',
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
        isMobile: mobile,
        hasTouch: mobile,
        deviceScaleFactor: mobile ? 2 : 1
      });
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.getByText('PagedAttention.pdf', { exact: true }).waitFor();
      await connectRecorder(page, model, mobile);
      const pageJump = page.getByRole('button', { name: /跳转到页码/ });
      if (!(await pageJump.innerText()).includes('6 /')) {
        await tapOrClick(pageJump, mobile);
        await page.getByRole('spinbutton', { name: '页码' }).fill('6');
        await tapOrClick(page.getByRole('button', { name: '跳转', exact: true }), mobile);
      }
      const capture = await captureArea(page, BLOCK_TABLE_LINES, mobile);
      await tapOrClick(
        page.locator('.pdf-capture-actions').getByRole('button', { name: '记笔记', exact: true }),
        mobile
      );
      await saveNote(page, NOTE, mobile);
      assert.equal(model.calls.length, 0, 'Saving a note does not contact the model.');
      const first = await ask(page, model, FIRST_QUESTION, mobile);
      const photo = () =>
        page!.screenshot({ path: prefix + '.png', animations: 'disabled', scale: 'css' });
      if (mobile) {
        await photo();
      }
      const next = await ask(page, model, NEXT_QUESTION, mobile);
      assert.equal(first.images.length, 1);
      assert.match(
        first.input.regionText ?? '',
        /Each block table entry records the corresponding physical blocks/
      );
      pixelErrors.first = await checkPixels(first.images[0], capture);
      assert.deepEqual(
        next.images,
        first.images,
        'Both prompts should receive the same screenshot.'
      );
      const preview = discussion(page).getByRole('img', { name: '框选的 PDF 区域' });
      assert.equal(await preview.getAttribute('src'), first.images[0]);
      assert.deepEqual(next.input.history, [
        { role: 'user', content: FIRST_QUESTION },
        { role: 'assistant', content: RECEIPT }
      ]);
      if (!mobile) {
        await photo();
      }
      checkNotes(first, [NOTE]);
      checkNotes(next, [NOTE]);

      await verifyExtraNoteSaveRace(page, model, mobile);

      await tapOrClick(
        savedNote(page, NOTE).getByRole('button', { name: '编辑', exact: true }),
        mobile
      );
      await saveNote(page, REVISED_NOTE, mobile);
      checkNotes(await ask(page, model, '请按这里最新保存的笔记回答。', mobile), [
        REVISED_NOTE,
        EXTRA_NOTE
      ]);

      await tapOrClick(
        discussion(page).getByRole('button', { name: '收起讨论', exact: true }),
        mobile
      );
      const otherCapture = await captureArea(page, DECODING_LINES, mobile);
      await tapOrClick(
        page.locator('.pdf-capture-actions').getByRole('button', { name: '记笔记', exact: true }),
        mobile
      );
      await saveNote(page, OTHER_NOTE, mobile);
      const other = await ask(page, model, '让我看看这个框的笔记和正文。', mobile);
      checkNotes(other, [OTHER_NOTE]);
      assert.deepEqual(
        other.input.history,
        [],
        'A separate screenshot on the same page must have its own discussion.'
      );
      assert.equal(other.images.length, 1);
      assert.notEqual(other.images[0], first.images[0]);
      pixelErrors.other = await checkPixels(other.images[0], otherCapture);

      const beforeReopen = model.calls.length;
      await reopenFirstCapture(page, mobile);
      await savedNote(page, REVISED_NOTE.split('\n')[0]).waitFor();
      await savedNote(page, EXTRA_NOTE).waitFor();
      assert.equal(
        model.calls.length,
        beforeReopen,
        'Reopening the original discussion should load it without calling the model.'
      );
      const reopened = await ask(page, model, '重新打开后，这个框有哪些笔记？', mobile);
      checkNotes(reopened, [REVISED_NOTE, EXTRA_NOTE]);
      assert.equal(reopened.images.length, 1);
      pixelErrors.reopened = await checkPixels(reopened.images[0], capture);

      if (!mobile) {
        await verifyDesktopDeletionAndMixedMaterial(page, model, first.images);
      }
      assert.deepEqual(errors, []);
    } finally {
      if (model.calls.length) {
        await writeFile(
          prefix + '-requests.json',
          JSON.stringify({ pixelErrors, calls: model.calls.map(summarizeCall) }, null, 2) + '\n'
        );
      }
      await page?.close();
      await model.close();
    }
  });
}
