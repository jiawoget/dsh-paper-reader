import assert from 'node:assert/strict';
import type { Page } from '@playwright/test';
import { sampleBlockZh, startBlockTranslationFixture } from './fixtures.js';
import {
  box,
  DESKTOP,
  FIGURE_QUOTE,
  figureCaption,
  focused,
  hasVisibleSourceMark,
  MARK_COMMENT,
  MATCHED_NOTE,
  openDoc,
  pageJump,
  PDF_ID,
  PHONE,
  pose,
  READ_DRAFT,
  readerUrl,
  selectPhrase,
  snapshot,
  SOURCE_QUOTE,
  sourceRun,
  TRANSLATED_QUOTE,
  translatedRun
} from './notebook-scenarios.js';
import { action as rpcAction, cardMoreAction, openCardMore } from './reader.js';
import { openReader, type HostFixture } from '../host.js';

type CaptureFn = (page: Page, name: string) => Promise<Buffer>;

export async function runPdfReadingScenario(
  page: Page,
  host: HostFixture,
  capture: CaptureFn
): Promise<void> {
  const translator = await startBlockTranslationFixture('notebook-scenarios-zh', sampleBlockZh);
  try {
    const pane = await openReader(page, host.authenticatedUrl);
    await pane.locator('[data-pdf-side="source"]').first().waitFor();
    await rpcAction(page, host.origin, 'settings.save', {
      baseUrl: translator.url,
      model: translator.model
    });
    await page.goto(readerUrl(host));
    const card = page.locator('#card');
    const original = page.getByRole('button', { name: 'Original', exact: true });
    const bilingual = page.getByRole('button', { name: 'Bilingual', exact: true });
    const scope = page.getByRole('combobox', { name: 'Translation scope', exact: true });
    await sourceRun(page).waitFor();
    assert.equal(await original.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#translated').isVisible(), false);
    await bilingual.click();
    await scope.selectOption('passage');
    await original.click();
    await selectPhrase(page, sourceRun(page), SOURCE_QUOTE);
    const more = await openCardMore(card, { key: 'Enter' });
    const openComparison = more.getByRole('button', { name: 'Open bilingual view', exact: true });
    await openComparison.waitFor();
    assert.equal(
      await more.getByRole('button', { name: 'See full translation', exact: true }).count(),
      0
    );
    await capture(page, '01-pdf-original-selection');
    await openComparison.press('Enter');
    assert.equal(await bilingual.getAttribute('aria-pressed'), 'true');
    assert.equal(
      await scope.inputValue(),
      'passage',
      'Opening bilingual view must respect the selected translation scope.'
    );
    assert.ok(
      await focused(bilingual),
      'Language switching should identify the newly active reading control.'
    );
    await hasVisibleSourceMark(page, 'translated');
    assert.equal(await card.locator('.selection-language').isVisible(), false);
    await scope.selectOption('column');
    assert.equal(await scope.inputValue(), 'column');
    await scope.selectOption('page');
    assert.equal(await scope.inputValue(), 'page');
    await capture(page, '02-pdf-bilingual-selection');

    await card.getByRole('button', { name: 'Close selection', exact: true }).click();
    await selectPhrase(page, translatedRun(page), TRANSLATED_QUOTE);
    await card.getByRole('heading', { name: TRANSLATED_QUOTE, exact: true }).waitFor();
    assert.equal(await card.locator('.selection-language').isVisible(), false);
    await hasVisibleSourceMark(page, 'translated');
    await card.getByRole('button', { name: 'Close selection', exact: true }).click();
    await original.click();
    const rail = page.locator('#rail');
    assert.equal(
      await rail.isVisible(),
      false,
      'The passage link should be inserted with the notebook initially closed.'
    );
    await selectPhrase(page, figureCaption(page), FIGURE_QUOTE);
    await cardMoreAction(card, 'Insert passage link', { key: 'Enter' });
    await rail.getByRole('tab', { name: 'Notes', exact: true, selected: true }).waitFor();
    const link = rail.getByRole('link').filter({ hasText: FIGURE_QUOTE });
    const citation = await box(link);
    const writingArea = await box(rail.locator('.cm-scroller'));
    assert.ok(
      citation.y >= writingArea.y - 1 &&
        citation.y + citation.height <= writingArea.y + writingArea.height + 1,
      'The inserted passage link should be visible in the notebook.'
    );
    assert.ok(await focused(rail.getByRole('textbox', { name: 'Notes Markdown', exact: true })));
    await capture(page, '16-insert-passage-link');
    await rail.locator('.notebook-status[data-saved="true"]').waitFor();
    assert.ok((await snapshot(page, host)).markdown.includes(FIGURE_QUOTE));
    await link.click();
    await page.waitForURL(
      url =>
        url.searchParams.get('anchor') === 'figure-6' &&
        url.searchParams.get('quote') === FIGURE_QUOTE
    );
    await hasVisibleSourceMark(page);
    await page.locator('#closeRail').click();

    const textToggle = page.locator('#readText');
    await textToggle.press('Enter');
    const text = page.getByRole('region', { name: 'Page text' });
    const block = text.locator('[data-passage-id="p6-b2"]');
    const use = block.getByRole('button', { name: /Use passage/ });
    await text.waitFor();
    assert.equal(await textToggle.innerText(), 'View PDF page');
    for (let i = 0; i < 10 && !(await focused(use)); i++) {
      await page.keyboard.press('Tab');
    }
    assert.ok(
      await focused(use),
      'The reflowed passage must be reachable through the regular Tab order.'
    );
    await page.keyboard.press('Enter');
    await card.getByRole('heading', { name: 'Passage translation', exact: true }).waitFor();
    assert.ok(await card.evaluate(el => el.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    assert.ok(await focused(use), 'Closing the card should restore focus to the passage.');
    await page.keyboard.press('Enter');
    await card.getByRole('button', { name: 'Write note', exact: true }).press('Enter');
    const draft = card.getByRole('textbox', { name: 'Your note' });
    await draft.fill(READ_DRAFT);
    await capture(page, '03-pdf-reflow-draft');
    await bilingual.press('Enter');
    assert.equal(await draft.inputValue(), READ_DRAFT);
    assert.equal(await text.isVisible(), false);
    await original.press('Enter');
    await text.waitFor();
    assert.equal(await draft.inputValue(), READ_DRAFT);
    await draft.press('Control+Enter');
    await card.getByText('Note saved.', { exact: true }).waitFor();
    await page.locator('#mobileRail').click();
    const line = rail.locator('.cm-line[data-note-id]').filter({ hasText: READ_DRAFT });
    const noteId = await line.getAttribute('data-note-id');
    assert.ok(noteId);
    await rail.locator('.source-chip[data-note-id=' + JSON.stringify(noteId) + ']').click();
    await hasVisibleSourceMark(page);
    assert.equal(await text.isVisible(), false, 'The note should reopen the original PDF page.');
    assert.equal(new URL(page.url()).searchParams.get('anchor'), 'p6-b2');
  } finally {
    await translator.close();
  }
}

export async function runNotebookDockingScenario(
  page: Page,
  host: HostFixture,
  capture: CaptureFn
): Promise<void> {
  await openDoc(page, host);
  const card = page.locator('#card');
  const rail = page.locator('#rail');
  const position = page.getByRole('combobox', { name: 'Notes position', exact: true });
  const display = page.getByRole('combobox', { name: 'Highlight display', exact: true });
  const notes = rail.getByRole('tab', { name: 'Notes', exact: true });
  const marks = rail.getByRole('tab', { name: 'Marks', exact: true });
  const initial = await snapshot(page, host);
  await selectPhrase(page, sourceRun(page), SOURCE_QUOTE);
  await card.getByRole('button', { name: 'Highlight', exact: true }).click();
  await page.locator('#original .annotation-highlight').first().waitFor({ state: 'attached' });
  const saved = (
    await rpcAction(page, host.origin, 'annotation.list', { docId: PDF_ID })
  ).annotations.find(mark => mark.quote === SOURCE_QUOTE);
  assert.ok(saved);
  assert.equal(
    (await snapshot(page, host)).markdown,
    initial.markdown,
    'Highlighting must leave Markdown intact.'
  );

  await selectPhrase(page, sourceRun(page), SOURCE_QUOTE);
  await card.getByRole('button', { name: 'Write note', exact: true }).click();
  await card.getByRole('textbox', { name: 'Your note' }).fill(MATCHED_NOTE);
  await card.getByRole('button', { name: 'Save note', exact: true }).click();
  await card.getByText('Note saved.', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Close passage workspace' }).press('Enter');
  await card.getByRole('button', { name: 'Close selection' }).press('Enter');
  await page.locator('#mobileRail').click();
  await pose(page, 'right');
  assert.equal(await position.inputValue(), 'right');
  assert.equal(await display.inputValue(), 'inline');
  const highlight = rail.locator(
    '.cm-content .notebook-highlight[data-annotation-id=' + JSON.stringify(saved.id) + ']'
  );
  await highlight.getByText(SOURCE_QUOTE, { exact: true }).waitFor();
  const baseline = await snapshot(page, host);

  await display.selectOption('separate');
  await notes.click();
  assert.equal(await highlight.isVisible(), false);
  await marks.press('Enter');
  await rail.locator('.annotation-entry').filter({ hasText: SOURCE_QUOTE }).click();
  const comment = rail.getByRole('textbox', { name: 'Comment', exact: true });
  await comment.fill(MARK_COMMENT);
  await comment.press('Control+Home');
  await comment.press('Shift+ArrowRight');
  assert.deepEqual(
    await comment.evaluate(el => {
      const field = el as HTMLTextAreaElement;
      return [field.selectionStart, field.selectionEnd];
    }),
    [0, 1]
  );
  await position.selectOption('left');
  await pose(page, 'left');
  assert.equal(await comment.inputValue(), MARK_COMMENT);
  await capture(page, '04-notebook-docked-left-separate');

  await position.selectOption('float');
  await pose(page, 'float');
  const handle = page.locator('#notebookHandle');
  const resting = await box(rail);
  await handle.press('ArrowLeft');
  assert.ok(
    (await box(rail)).x < resting.x,
    'The floating notebook should move with the keyboard.'
  );
  const grip = await box(handle);
  await page.mouse.move(grip.x + 9, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x - 68, grip.y + grip.height / 2 + 40, { steps: 8 });
  await page.mouse.up();
  const moved = await box(rail);
  assert.ok(
    moved.x < resting.x - 25 && moved.y > resting.y,
    'The floating notebook should follow its drag handle.'
  );
  assert.deepEqual(
    await comment.evaluate(el => {
      const field = el as HTMLTextAreaElement;
      return [field.value, field.selectionStart, field.selectionEnd];
    }),
    [MARK_COMMENT, 0, 1]
  );
  await capture(page, '05-notebook-floating-draft');
  await page.reload();
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await pose(page, 'float');
  assert.ok(
    Math.abs((await box(rail)).x - moved.x) <= 2 && Math.abs((await box(rail)).y - moved.y) <= 2
  );
  await rail.getByRole('tab', { name: 'Marks', selected: true, exact: true }).waitFor();
  await notes.click();
  assert.equal(await display.inputValue(), 'separate');
  await marks.click();
  await rail.locator('.annotation-entry').filter({ hasText: MARK_COMMENT }).click();
  assert.equal(await comment.inputValue(), MARK_COMMENT);
  await position.selectOption('right');
  await pose(page, 'right');
  const width = (await box(rail)).width;
  await page.getByRole('separator', { name: 'Resize notes', exact: true }).press('ArrowLeft');
  assert.ok((await box(rail)).width > width, 'The right sidebar should resize from the keyboard.');
  await comment.press('Control+Enter');
  await rail
    .locator('.annotation-workspace')
    .getByRole('heading', { name: 'Marks', exact: true })
    .waitFor();
  await notes.click();
  await display.selectOption('inline');
  await highlight.getByText(MARK_COMMENT, { exact: true }).waitFor();
  await rail.locator('.cm-line[data-note-id]').filter({ hasText: MATCHED_NOTE }).waitFor();
  const adjacent = await rail.locator('.cm-content').evaluate(
    (content, { id, text }) => {
      const entries = [...content.querySelectorAll('.cm-line[data-note-id], .notebook-highlight')];
      const mark = entries.findIndex(entry => entry.getAttribute('data-annotation-id') === id);
      const note = entries.findIndex(
        entry => entry.classList.contains('cm-line') && entry.textContent?.includes(text)
      );
      return mark >= 0 && note >= 0 && Math.abs(mark - note) <= 1;
    },
    { id: saved.id, text: MATCHED_NOTE }
  );
  assert.ok(adjacent, 'The matching note and highlight should be adjacent in the rich notebook.');
  const markdownMode = rail.getByRole('button', { name: 'Markdown', exact: true });
  await markdownMode.click();
  assert.equal(await highlight.isVisible(), false);
  await markdownMode.click();
  const edit = highlight.getByRole('button', { name: 'Edit highlight', exact: true });
  await edit.press('Enter');
  assert.equal(await comment.inputValue(), MARK_COMMENT);
  await rail.getByRole('button', { name: 'Close mark', exact: true }).press('Enter');
  await edit.waitFor();
  assert.ok(await focused(edit), 'Closing inline editing should return focus to its highlight.');
  assert.deepEqual(
    await snapshot(page, host),
    baseline,
    'Changing highlight display and annotation comments must not write Markdown.'
  );
  assert.ok(
    await page.locator('#original .annotation-highlight').first().count(),
    'Showing highlights in the notebook must keep paper-side ink.'
  );
  await capture(page, '06-notebook-docked-right-inline');

  await pageJump(page, 7);
  await highlight.getByRole('button', { name: 'View source · p. 6', exact: true }).click();
  await page.waitForURL(
    url => url.searchParams.get('page') === '6' && url.searchParams.get('anchor') === 'p6-b2'
  );
  await hasVisibleSourceMark(page);
  assert.equal(new URL(page.url()).searchParams.get('quote'), SOURCE_QUOTE);
  await position.selectOption('left');
  await page.locator('#parallel').press('Enter');
  await page.setViewportSize({ width: 1024, height: 768 });
  await pose(page, 'left');
  assert.equal(await page.locator('#original').isVisible(), true);
  assert.equal(await page.locator('#translated').isVisible(), true);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    true
  );
  await page.setViewportSize(PHONE);
  await pose(page, 'sheet');
  assert.equal(await position.isVisible(), false);
  await page.setViewportSize(DESKTOP);
  await pose(page, 'left');
  assert.equal(await position.inputValue(), 'left');
}
