import assert from 'node:assert/strict';
import type { Locator, Page } from '@playwright/test';
import { until } from './extension-controls.js';
import { test } from './fixtures.js';
import {
  assertBorderContrastBothThemes,
  assertContrast,
  assertDarkSurface,
  composite,
  contrastRatio,
  measureLocator,
  parseCssColor,
  relLum
} from './helpers/contrast.js';
import { DARK_ERROR_SCOPE } from './helpers/extension-dark.js';
import { withSampleTranslator } from './helpers/fixtures.js';
import { action, selectBlockTables } from './helpers/reader.js';
import { withGuardedContext } from './helpers/tier4.js';

async function checkCmSelection(
  rail: Locator,
  scheme: 'dark' | 'light',
  focused: boolean
): Promise<void> {
  const raw = await rail.locator('.notebook-writing-area').evaluate(root => {
    const sel = root.querySelector<HTMLElement>('.cm-selectionBackground')!;
    const line = root.querySelector<HTMLElement>('.cm-line')!;
    const layers: string[] = [];
    for (let cur = sel.parentElement; cur && cur.nodeType === 1; cur = cur.parentElement) {
      layers.push(getComputedStyle(cur).backgroundColor);
    }
    const darkRoot =
      document.documentElement.dataset.theme === 'dark' ||
      getComputedStyle(document.documentElement).colorScheme.includes('dark');
    return {
      selBg: getComputedStyle(sel).backgroundColor,
      lineFg: getComputedStyle(line).color,
      layers,
      darkRoot
    };
  });
  let base: [number, number, number, number] = raw.darkRoot ? [19, 22, 31, 1] : [255, 255, 255, 1];
  for (let i = raw.layers.length - 1; i >= 0; i--) {
    const layer = parseCssColor(raw.layers[i]);
    if (layer[3] > 0) {
      base = composite(layer, base);
    }
  }
  const bgRaw = parseCssColor(raw.selBg);
  const bg = bgRaw[3] < 1 ? composite(bgRaw, base) : bgRaw;
  const fgRaw = parseCssColor(raw.lineFg);
  const fg = fgRaw[3] < 1 ? composite(fgRaw, bg) : fgRaw;
  const bgLum = relLum(bg);
  const ratio = contrastRatio(relLum(fg), bgLum);
  const state = focused ? 'focused' : 'blurred';
  assert.notEqual(
    raw.selBg,
    'rgb(215, 212, 240)',
    `CM6 default selection leaked in ${scheme} (${state})`
  );
  if (scheme === 'dark') {
    assert.ok(
      bgLum < 0.1,
      `Dark CM6 ${state} selection must stay dark, got bgLum=${bgLum.toFixed(4)} (${raw.selBg})`
    );
  }
  assert.ok(
    ratio >= 4.5,
    `CM6 ${scheme} ${state} selection contrast must be >= 4.5:1, got ${ratio.toFixed(2)}:1 (${raw.selBg})`
  );
}

async function verifyRootAndReadText(page: Page): Promise<void> {
  const rootMeta = await page.evaluate(() => {
    const rules: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) {
          rules.push(rule.cssText);
        }
      } catch {
        /* ignore cross-origin sheets */
      }
    }
    return {
      theme: document.documentElement.dataset.theme,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      scrollBehavior: getComputedStyle(document.getElementById('paperScroll')!).scrollBehavior,
      hasBannedMotion: rules.some(text => text.includes('0.01ms'))
    };
  });
  assert.equal(rootMeta.theme, 'dark');
  assert.equal(rootMeta.colorScheme, 'dark');
  assert.equal(rootMeta.scrollBehavior, 'auto');
  assert.equal(
    rootMeta.hasBannedMotion,
    false,
    'document.styleSheets must not contain 0.01ms motion kill'
  );

  for (const sel of ['.topbar', '#paperScroll'] as const) {
    const m = await assertDarkSurface(page.locator(sel), sel, 0.08);
    assert.ok(m.fgLum > 0.7, `${sel}: primary ink lum ${m.fgLum} must exceed 0.70`);
    await assertContrast(page.locator(sel), sel, 4.5);
  }
  await assertContrast(page.locator('#docTitle'), '#docTitle', 4.5);
  await assertContrast(page.locator('#docMeta'), '#docMeta', 4.5);

  await page.keyboard.press('Tab');
  const focused = page.locator(':focus');
  const outlineWidth = await focused.evaluate(
    el => parseFloat(getComputedStyle(el).outlineWidth) || 0
  );
  assert.ok(outlineWidth >= 2, 'Keyboard focus must display >= 2px outline under reduced motion');
  await assertContrast(focused, 'focus ring', 3.0, 'outlineColor');

  await page.locator('#readText').click();
  const readingText = page.locator('.pdf-reading-text');
  await readingText.waitFor({ state: 'visible' });
  await assertDarkSurface(readingText, '.pdf-reading-text', 0.08);
  await assertContrast(readingText.locator('p').first(), '.pdf-reading-text p', 4.5);
  await page.locator('#readText').click();
  await page.locator('#original .pdf-sheet').waitFor({ state: 'visible' });
}

async function verifyNotebookAndCm6(page: Page, origin: string, appUrl: string): Promise<Locator> {
  await page.locator('#mobileRail').click();
  const rail = page.locator('#rail');
  await rail.waitFor({ state: 'visible' });
  await assertDarkSurface(rail, '#rail', 0.08);
  await assertContrast(rail.locator('.notebook-status'), '.notebook-status text', 4.5);
  await page.mouse.move(0, 0);
  await assertBorderContrastBothThemes(page, page.locator('#notebookPose'), '#notebookPose select');
  assert.equal(await page.locator('.highlight-preference').isVisible(), false);

  const cmContent = rail.locator('.notebook-writing-area .cm-content');
  await cmContent.waitFor({ state: 'visible' });
  await assertDarkSurface(
    rail.locator('.notebook-writing-area .cm-editor'),
    'CodeMirror .cm-editor',
    0.08
  );
  await assertContrast(
    rail.locator('.notebook-writing-area .cm-editor'),
    'CodeMirror .cm-editor text',
    4.5
  );
  await cmContent.click();
  await page.keyboard.type('# Dark Note\nSome **bold** observation.');
  const mdMarkup = rail.locator('.notebook-writing-area .md-markup').first();
  await mdMarkup.waitFor({ state: 'visible' });
  await assertContrast(mdMarkup, '.md-markup', 4.5);
  await assertContrast(
    rail.locator('.notebook-status'),
    '.notebook-status::before dot',
    3.0,
    'backgroundColor',
    '::before'
  );

  const readCursorAnim = () =>
    rail.locator('.notebook-writing-area .cm-cursorLayer').evaluate(el => {
      const s = getComputedStyle(el);
      return { name: s.animationName, duration: s.animationDuration };
    });
  assert.deepEqual(
    await readCursorAnim(),
    { name: 'none', duration: '0s' },
    'CodeMirror .cm-cursorLayer must not blink after typing under reduced motion'
  );
  await page.locator('#notebookHandle').click();
  await cmContent.click();
  assert.deepEqual(
    await readCursorAnim(),
    { name: 'none', duration: '0s' },
    'CodeMirror .cm-cursorLayer must not blink on focus under reduced motion'
  );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await until(
    async () => (await readCursorAnim()).name !== 'none',
    'Live reducedMotion -> no-preference should re-enable CM6 cursor blink'
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await until(async () => {
    const a = await readCursorAnim();
    return a.name === 'none' && a.duration === '0s';
  }, 'Live no-preference -> reducedMotion should disable CM6 cursor blink immediately');

  await page.keyboard.press('Control+a');
  await rail.locator('.notebook-writing-area .cm-selectionBackground').first().waitFor({
    state: 'visible'
  });
  await checkCmSelection(rail, 'dark', true);
  await page.locator('#notebookHandle').click();
  await checkCmSelection(rail, 'dark', false);
  await page.emulateMedia({ colorScheme: 'light' });
  await checkCmSelection(rail, 'light', false);
  await cmContent.click();
  await page.keyboard.press('Control+a');
  await checkCmSelection(rail, 'light', true);
  await page.emulateMedia({ colorScheme: 'dark' });

  const currentBook = await action(page, origin, 'notebook.get', {
    docId: 'pagedattention',
    title: 'PagedAttention.pdf',
    sourceUrl: appUrl
  });
  await action(page, origin, 'notebook.write', {
    docId: 'pagedattention',
    title: 'PagedAttention.pdf',
    sourceUrl: appUrl,
    markdown: '# External Update\nWritten from another window.',
    expectedRevision: currentBook.revision
  });
  await rail.locator('.notebook-save').click();
  const nbIssue = rail.locator('.notebook-issue');
  await nbIssue.waitFor({ state: 'visible' });
  await assertDarkSurface(nbIssue, '.notebook-issue', 0.12);
  await assertContrast(nbIssue, '.notebook-issue text', 4.5);
  await nbIssue.getByRole('button', { name: 'Compare latest' }).click();
  const nbLatest = rail.locator('.notebook-latest').first();
  await nbLatest.waitFor({ state: 'visible' });
  await assertDarkSurface(nbLatest, '.notebook-latest', 0.12);
  await assertContrast(nbLatest, '.notebook-latest text', 4.5);
  await nbIssue.getByRole('button', { name: 'Use saved file' }).click();
  return rail;
}

async function verifyCardMarksRefsAndChat(
  page: Page,
  rail: Locator,
  origin: string,
  appUrl: string
): Promise<void> {
  const card = page.locator('#card');
  await withSampleTranslator(page, origin, 'dark-a11y-zh', async () => {
    await action(page, origin, 'note.save', {
      docId: 'pagedattention',
      title: 'PagedAttention.pdf',
      page: 6,
      anchor: 'p6-b2',
      label: 'Page 6 · Paragraph 2',
      quote: 'the mapping between logical and physical KV blocks of each request',
      text: 'Dark contrast note.',
      sourceUrl: appUrl + '&anchor=p6-b2',
      insert: true
    });
    await page.getByRole('button', { name: 'Refresh notes' }).click();
    const nbSource = rail.locator('.notebook-source').first();
    await nbSource.waitFor({ state: 'visible' });
    await assertContrast(
      nbSource.locator('.source-chip').first(),
      '.notebook-source .source-chip',
      4.5
    );
    await nbSource.getByRole('button', { name: 'Show quoted passage' }).click();
    await assertContrast(nbSource.locator('.quote').first(), '.notebook-source .quote', 4.5);

    await selectBlockTables(page);
    await card.waitFor({ state: 'visible' });
    await assertDarkSurface(card, '#card', 0.08);
    await assertContrast(card.locator('.word-head h2'), '#card h2', 4.5);
    const directMeaning = card.locator('.passage-counterpart .meaning');
    await directMeaning.waitFor({ state: 'visible' });
    await assertContrast(directMeaning, '#card .passage-counterpart .meaning', 4.5);
  });

  const chatBtn = card.locator('.selection-chat-action');
  await chatBtn.waitFor({ state: 'visible' });
  await assertContrast(chatBtn, '#card .selection-chat-action', 4.5);
  await page.getByRole('button', { name: 'Highlight', exact: true }).click();
  await page.locator('#annotationsTab').click();
  const annWorkspace = rail.locator('.annotation-workspace');
  await annWorkspace.waitFor({ state: 'visible' });
  await assertDarkSurface(annWorkspace, '.annotation-workspace', 0.08);
  await assertContrast(annWorkspace.locator('h2'), '.annotation-workspace h2', 4.5);
  const annEntry = rail.locator('.annotation-entry').first();
  await annEntry.waitFor({ state: 'visible' });
  await assertContrast(annEntry.locator('strong'), '.annotation-entry strong', 4.5);
  await annEntry.click();
  await rail.getByRole('textbox', { name: 'Comment', exact: true }).fill('Local dark-mode draft.');
  const latestMark = (await action(page, origin, 'annotation.list', { docId: 'pagedattention' }))
    .annotations[0];
  await action(page, origin, 'annotation.save', {
    ...latestMark,
    text: 'Concurrent edit.',
    expectedUpdatedAt: latestMark.updatedAt
  });
  await rail.getByRole('button', { name: 'Save', exact: true }).click();
  const annError = rail.locator('.annotation-error');
  await annError.waitFor({ state: 'visible' });
  await assertContrast(annError, '.annotation-error', 4.5);
  await rail.getByRole('button', { name: 'Keep my draft' }).click();
  await rail.getByRole('button', { name: 'Save', exact: true }).click();

  await page.locator('#notesTab').click();
  await page.locator('.highlight-preference').waitFor({ state: 'visible' });
  await assertBorderContrastBothThemes(
    page,
    page.locator('#highlightDisplay'),
    '#highlightDisplay select'
  );
  await page.locator('#refsTab').click();
  const citeExport = rail.locator('.citation-export');
  await citeExport.waitFor({ state: 'visible' });
  await assertContrast(rail.locator('.trail'), '#refsTab .trail', 4.5);
  await assertDarkSurface(citeExport, '.citation-export', 0.08);
  await assertContrast(citeExport.locator('h3'), '.citation-export h3', 4.5);
  await assertContrast(citeExport.locator('.btn').first(), '.citation-export .btn', 4.5);

  await page.locator('.paper-chat-toggle').click();
  const chatTranscript = page.locator('.paper-chat-transcript');
  await chatTranscript.waitFor({ state: 'visible' });
  await assertDarkSurface(chatTranscript, '.paper-chat-transcript', 0.08);
  const chatInput = page.locator('.paper-chat-input textarea');
  await assertDarkSurface(chatInput, '.paper-chat-input textarea', 0.08);
  assert.equal((await measureLocator(chatInput)).colorScheme, 'dark');
  await assertContrast(chatInput, '.paper-chat-input textarea text', 4.5);
  await assertBorderContrastBothThemes(page, chatInput, '.paper-chat-input textarea');
  const grip = page.locator('.paper-chat-grip');
  await grip.waitFor({ state: 'visible' });
  await assertContrast(grip, '.paper-chat-grip::after (dark)', 3.0, 'backgroundColor', '::after');
  await page.emulateMedia({ colorScheme: 'light' });
  await assertContrast(grip, '.paper-chat-grip::after (light)', 3.0, 'backgroundColor', '::after');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.locator('.paper-chat-toggle').click();
}

test('Phase 3a: standalone dark surfaces, CM6 reduced-motion/selection, conflict, marks, refs & chat', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(
    browser,
    {
      tag: 'phase3a-dark',
      context: { colorScheme: 'dark', reducedMotion: 'reduce' },
      scope: DARK_ERROR_SCOPE
    },
    async ({ openPage }) => {
      const page = await openPage(dshHost, '?doc=pagedattention&page=6');
      const appUrl = dshHost.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6';
      await verifyRootAndReadText(page);
      const rail = await verifyNotebookAndCm6(page, dshHost.origin, appUrl);
      await verifyCardMarksRefsAndChat(page, rail, dshHost.origin, appUrl);
    }
  );
});
