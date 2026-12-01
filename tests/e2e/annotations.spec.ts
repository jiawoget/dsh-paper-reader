import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import type { NotebookSnapshot, Operations } from '../../src/shared/types.js';
import { test } from './fixtures.js';
import {
  FIRST_PIN,
  HIGHLIGHT_COMMENT,
  verifyReadingPackAndBibRetry,
  waitLoaded
} from './helpers/annotations.js';
import { assertContrast } from './helpers/contrast.js';
import { action as rpcAction, selectBlockTables } from './helpers/reader.js';

test.use({ locale: 'en-US', viewport: { width: 1440, height: 900 } });

async function goToPage(page: Page, n: number): Promise<void> {
  await page.locator('#pageCount').click();
  await page.locator('#pageNumber').fill(String(n));
  await page.locator('#pageNumber').press('Enter');
  await page.waitForURL(url => url.searchParams.get('page') === String(n));
  await waitLoaded(page);
}

async function selectPhrase(page: Page, blockId: string, match: RegExp): Promise<void> {
  const el = page
    .locator(`#original .pdf-native-text [data-block-id="${blockId}"]`)
    .filter({ hasText: match })
    .first();
  await el.evaluate(node => {
    const text = node.firstChild as Text;
    document.getSelection()!.setBaseAndExtent(text, 0, text, Math.min(text.data.length, 32));
    node.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  });
  await page.locator('#card').waitFor({ state: 'visible' });
}

async function placeFigurePin(
  page: Page,
  text: string,
  figure: string,
  capture: (name: string) => Promise<void>
): Promise<void> {
  const target = page.locator('#original .pdf-figure[data-block-id="' + figure + '"]');
  await target.scrollIntoViewIfNeeded();
  const bounds = (await target.boundingBox())!;
  await page.locator('#placePin').click();
  const cross = page.locator('.annotation-placement');
  if (figure === 'figure-6') {
    await cross.press('ArrowLeft');
    await cross.press('Escape');
    assert.equal(await page.locator('#placePin').getAttribute('aria-pressed'), 'false');
    await page.locator('#placePin').click();
  }
  await page.mouse.click(bounds.x + bounds.width * 0.16, bounds.y + bounds.height * 0.35);
  const popup = page.getByRole('region', { name: 'Page note', exact: true });
  await popup.getByRole('textbox', { name: 'Comment' }).fill(text);
  if (figure === 'figure-6') {
    const card = (await popup.boundingBox())!;
    assert.ok(
      card.x + card.width <= bounds.x ||
        card.x >= bounds.x + bounds.width ||
        card.y + card.height <= bounds.y ||
        card.y >= bounds.y + bounds.height,
      'Writing the margin note should leave the figure visible.'
    );
    await capture('At Figure 6');
  }
  await popup.getByRole('button', { name: 'Save', exact: true }).click();
  await popup.waitFor({ state: 'hidden' });
}

async function verifyHighlightsAndConflictResolution(
  page: Page,
  origin: string,
  initialMarkdown: string,
  marks: () => Promise<Operations['annotation.list'][1]['annotations']>,
  book: () => Promise<NotebookSnapshot>,
  capture: (name: string) => Promise<void>
): Promise<void> {
  await selectBlockTables(page);
  const hlBtn = page.getByRole('button', { name: 'Highlight', exact: true });
  const noteBtn = page.locator('#card').getByRole('button', { name: 'Write note', exact: true });
  assert.ok((await page.locator('#card .card-actions > *').count()) <= 4);
  assert.match((await hlBtn.getAttribute('title')) ?? '', /Highlight only/i);
  assert.match((await noteBtn.getAttribute('title')) ?? '', /New note/i);
  await page.locator('#card .selection-more').click();
  assert.match(
    (await page
      .locator('#selectionMoreMenu')
      .getByRole('button', { name: 'Insert passage link', exact: true })
      .getAttribute('title')) ?? '',
    /without creating a new note/i
  );
  await page.keyboard.press('Escape');
  await hlBtn.click();
  await page.locator('#original .annotation-highlight').first().waitFor({ state: 'attached' });
  assert.equal((await book()).markdown, initialMarkdown);
  assert.equal((await marks()).length, 1);

  await selectPhrase(page, 'figure-6', /Block table translation/i);
  await page.locator('#card .highlight-dot[data-color="green"]').click();
  await selectPhrase(page, 'p6-b2', /KV block manager/i);
  await page.locator('#card .highlight-dot[data-color="purple"]').click();
  await page.waitForFunction(
    () => document.querySelectorAll('#original .annotation-highlight').length >= 3
  );
  const createdColors = new Set((await marks()).map(m => m.color));
  assert.deepEqual(
    createdColors,
    new Set(['yellow', 'green', 'purple']),
    '1-click color dots must persist yellow, green, and purple highlights.'
  );

  const reader = page.locator('#reader');
  const rail = page.locator('#rail');
  const marksTab = page.locator('#annotationsTab');
  await page.locator('#mobileRail').click();
  await marksTab.click();
  assert.equal(await rail.locator('.annotation-entry').count(), 3);
  await rail.locator('.annotation-color-filter[data-color-filter="purple"]').click();
  assert.equal(await rail.locator('.annotation-entry').count(), 1);
  assert.ok((await rail.locator('.annotation-entry').first().innerText()).includes('Question'));
  await rail.locator('.annotation-color-filter[data-color-filter="all"]').click();
  const search = rail.locator('.annotation-search');
  await search.fill('KV block manager');
  assert.ok(
    await search.evaluate(el => el === document.activeElement),
    'Typing in Marks search must not lose focus.'
  );
  assert.equal(await rail.locator('.annotation-entry').count(), 1);
  await search.fill('no-such-mark-xyz');
  await rail.getByText('No marks match the current filter.', { exact: true }).waitFor();
  await rail.getByRole('button', { name: 'Clear filters', exact: true }).click();
  assert.equal(await rail.locator('.annotation-entry').count(), 3);

  await page.locator('#notesTab').click();
  const presentation = rail.getByRole('combobox', { name: 'Highlight display' });
  assert.equal(
    await presentation.count(),
    1,
    'Readers can choose how highlights appear in their notebook.'
  );
  assert.equal(await presentation.inputValue(), 'inline');
  const inline = rail.locator('.notebook-highlight');
  await inline.getByText(/the mapping between logical/i).waitFor();
  await presentation.selectOption('separate');
  assert.equal(await inline.count(), 0);
  assert.equal((await book()).markdown, initialMarkdown);

  await marksTab.click();
  await rail.locator('.annotation-entry').first().click();
  await rail.getByRole('button', { name: 'Green', exact: true }).click();
  const comment = rail.getByRole('textbox', { name: 'Comment', exact: true });
  await comment.fill('Use this as evidence of block indirection.');
  await page.locator('#notebookPose').selectOption('float');
  assert.equal(await reader.getAttribute('data-notebook-pose'), 'float');
  assert.equal(await comment.inputValue(), 'Use this as evidence of block indirection.');
  await capture('Floating notebook');
  await page.locator('#notebookPose').selectOption('left');
  assert.equal(await reader.getAttribute('data-notebook-pose'), 'left');
  await rail.getByRole('button', { name: 'Save', exact: true }).click();
  await rail
    .locator('.annotation-workspace')
    .getByRole('heading', { name: 'Marks', exact: true })
    .waitFor();
  assert.equal((await marks())[0].color, 'green');
  await capture('Docked notebook');

  await rail.locator('.annotation-entry').first().click();
  await comment.fill(HIGHLIGHT_COMMENT);
  await page.reload();
  await waitLoaded(page);
  await marksTab.click();
  await rail.locator('.annotation-entry').first().click();
  assert.equal(await comment.inputValue(), HIGHLIGHT_COMMENT);
  const latest = (await marks())[0];
  await rpcAction(page, origin, 'annotation.save', {
    ...latest,
    text: 'Changed in another reader.',
    expectedUpdatedAt: latest.updatedAt
  });
  await rail.getByRole('button', { name: 'Save', exact: true }).click();
  await rail.getByText('Changed in another reader.', { exact: true }).waitFor();
  assert.equal(await comment.inputValue(), HIGHLIGHT_COMMENT);
  await rail.getByRole('button', { name: 'Keep my draft' }).click();
  await rail.getByRole('button', { name: 'Save', exact: true }).click();
  await rail
    .locator('.annotation-workspace')
    .getByRole('heading', { name: 'Marks', exact: true })
    .waitFor();
  await page.locator('#closeRail').click();
}

async function verifyPinsCitationsAndUndo(
  ctx: BrowserContext,
  page: Page,
  initialMarkdown: string,
  marks: () => Promise<Operations['annotation.list'][1]['annotations']>,
  book: () => Promise<NotebookSnapshot>,
  capture: (name: string) => Promise<void>
): Promise<{ firstHref: string; secondHref: string }> {
  const rail = page.locator('#rail');
  const marksTab = page.locator('#annotationsTab');
  await placeFigurePin(page, FIRST_PIN, 'figure-6', capture);
  assert.equal((await book()).markdown, initialMarkdown);
  await goToPage(page, 7);
  await placeFigurePin(
    page,
    'Figure 8: trace the write after sharing the initial blocks.',
    'figure-8',
    capture
  );
  assert.equal((await marks()).length, 5);
  await page.locator('#mobileRail').click();
  await marksTab.click();
  const cite = async (value: string) => {
    await rail.locator('.annotation-entry').filter({ hasText: value }).click();
    await rail.getByRole('button', { name: 'Cite in Notes' }).click();
    await rail.locator('.notebook-passage-link').last().waitFor();
  };
  await cite(FIRST_PIN);
  await marksTab.click();
  await cite('Figure 8:');
  const links = rail.locator('.notebook-passage-link');
  const firstLink = links.filter({ hasText: 'p. 6' }).first();
  const secondLink = links.filter({ hasText: 'p. 7' }).first();
  await secondLink.waitFor();
  const firstHref = (await firstLink.getAttribute('href'))!;
  const secondHref = (await secondLink.getAttribute('href'))!;
  assert.match(new URL(firstHref).searchParams.get('anchor')!, /^point-/);
  await firstLink.click();
  await page.waitForURL(url => url.searchParams.get('page') === '6');
  await waitLoaded(page);
  await page.locator('#original .annotation-pin').first().waitFor();
  await page.locator('#zoom').selectOption('1.5');
  const savedPin = (await marks()).find(n => n.kind === 'pin' && n.page === 6)!;
  const sheet = page.locator('#original .pdf-sheet');
  const paperBounds = (await sheet.boundingBox())!;
  const pinBounds = (await sheet.locator('.annotation-pin').first().boundingBox())!;
  assert.ok(
    Math.abs(
      pinBounds.x + pinBounds.width / 2 - paperBounds.x - paperBounds.width * savedPin.point!.x
    ) < 2
  );
  assert.ok(
    Math.abs(
      pinBounds.y + pinBounds.height / 2 - paperBounds.y - paperBounds.height * savedPin.point!.y
    ) < 2
  );
  await secondLink.click();
  await page.waitForURL(url => url.searchParams.get('page') === '7');
  await waitLoaded(page);
  await page.locator('#original .annotation-pin').first().waitFor();
  await page.locator('#zoom').selectOption('1');
  await marksTab.click();
  const firstEntry = rail.locator('.annotation-entry').filter({ hasText: FIRST_PIN });
  await firstEntry.click();
  const removeBtn = rail.locator('.annotation-editor-actions .annotation-remove');
  await removeBtn.waitFor({ state: 'visible' });
  const rowBoxes = await Promise.all([
    rail.locator('.annotation-editor-actions .btn.primary').boundingBox(),
    removeBtn.boundingBox()
  ]);
  assert.ok(
    rowBoxes[0] &&
      rowBoxes[1] &&
      Math.abs(rowBoxes[0].y - rowBoxes[1].y) < 12 &&
      rowBoxes[1].x > rowBoxes[0].x,
    'Remove button must align on the same row to the right of Save/Cite in Notes.'
  );
  await assertContrast(removeBtn, '.annotation-remove (light)', 4.5);
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme-switching', '');
    document.documentElement.setAttribute('data-theme', 'dark');
  });
  await assertContrast(removeBtn, '.annotation-remove (dark)', 4.5);
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-theme-switching');
  });

  const confirmRemove = async (entry: ReturnType<Page['locator']>) => {
    await rail.locator('.annotation-editor-actions .annotation-remove').click();
    await rail
      .getByText(
        'Remove this mark and its comment? Citations in your notes will still open its source.',
        { exact: true }
      )
      .waitFor();
    await rail.getByRole('button', { name: 'Remove mark', exact: true }).click();
    await entry.waitFor({ state: 'detached' });
    await page
      .locator('#toast')
      .filter({ hasText: 'Mark and comment removed.' })
      .waitFor({ state: 'visible' });
  };

  await confirmRemove(firstEntry);
  assert.equal((await marks()).length, 4);
  const revisit = await ctx.newPage();
  await revisit.goto(firstHref);
  await waitLoaded(revisit);
  assert.equal(
    new URL(revisit.url()).searchParams.get('anchor'),
    new URL(firstHref).searchParams.get('anchor')
  );
  await revisit.locator('#original .annotation-location').waitFor();
  await revisit.close();
  await page.locator('#toast').getByText('Undo', { exact: true }).click();
  await firstEntry.waitFor();
  assert.equal((await marks()).length, 5);
  assert.equal((await marks()).find(m => m.text === FIRST_PIN)?.text, FIRST_PIN);

  const hlEntry = rail.locator('.annotation-entry').filter({ hasText: HIGHLIGHT_COMMENT });
  await hlEntry.click();
  await confirmRemove(hlEntry);
  await page.locator('#toast').getByText('Undo', { exact: true }).click();
  await hlEntry.waitFor({ state: 'visible' });
  const restoredHl = (await marks()).find(
    m => m.kind === 'highlight' && m.text === HIGHLIGHT_COMMENT
  );
  assert.ok(
    restoredHl &&
      restoredHl.color === 'green' &&
      restoredHl.quote.includes('mapping between logical')
  );
  return { firstHref, secondHref };
}

test('annotations, color dots, pins, citations, undo, reading pack export, bib retry, and mobile sheet', async ({
  context: ctx,
  page,
  dshHost: { origin, authenticatedUrl }
}) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const appUrl = origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6';
  await page.goto(authenticatedUrl);
  await page.goto(appUrl);
  const marks = async () =>
    (await rpcAction(page, origin, 'annotation.list', { docId: 'pagedattention' })).annotations;
  const book = (): Promise<NotebookSnapshot> =>
    rpcAction(page, origin, 'notebook.get', {
      docId: 'pagedattention',
      title: 'PagedAttention.pdf',
      sourceUrl: appUrl
    });
  const screenshots = process.env.PAPER_READER_ANNOTATION_ARTIFACTS;
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
  }
  const capture = async (name: string) => {
    if (screenshots) {
      await page.screenshot({ path: path.join(screenshots, name + '.png') });
    }
  };
  await waitLoaded(page);
  const initialBook = await book();
  await verifyHighlightsAndConflictResolution(
    page,
    origin,
    initialBook.markdown,
    marks,
    book,
    capture
  );
  const { secondHref } = await verifyPinsCitationsAndUndo(
    ctx,
    page,
    initialBook.markdown,
    marks,
    book,
    capture
  );
  await verifyReadingPackAndBibRetry(ctx, page, origin, secondHref, marks, capture);
  assert.deepEqual(errors, []);
});
