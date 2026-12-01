import assert from 'node:assert/strict';
import type { Browser, Page } from '@playwright/test';
import { test } from './fixtures.js';
import { sampleBlockZh, startBlockTranslationFixture } from './helpers/fixtures.js';
import {
  box,
  DESKTOP,
  FIGURE_QUOTE,
  figureCaption,
  focused,
  hasVisibleSourceMark,
  makeCapture,
  openDoc,
  PDF_ID,
  PHONE,
  pose,
  readerUrl,
  selectPhrase,
  snapshot,
  SOURCE_QUOTE,
  sourceRun,
  TRANSLATED_QUOTE,
  translatedRun
} from './helpers/notebook-scenarios.js';
import {
  runNotebookDockingScenario,
  runPdfReadingScenario
} from './helpers/notebook-scenarios-flows.js';
import { action as rpcAction, cardMoreAction, openCardMore } from './helpers/reader.js';
import { modelFixture } from './integration-fixtures.js';

async function withScenarioPage(
  browser: Browser,
  opts: { mobile?: boolean; locale?: string },
  run: (page: Page) => Promise<void>
): Promise<void> {
  const mobile = Boolean(opts.mobile);
  const context = await browser.newContext({
    locale: opts.locale ?? 'en-US',
    viewport: mobile ? PHONE : DESKTOP,
    hasTouch: mobile,
    isMobile: mobile
  });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await run(page);
    assert.deepEqual(pageErrors, [], 'Browser page errors');
  } finally {
    await context.close();
  }
}

test.describe('notebook scenarios', () => {
  test('pdf-reading: bilingual view, passage link, and reflow keyboard draft', async ({
    browser,
    dshHost: host
  }) => {
    const capture = await makeCapture(host);
    await withScenarioPage(browser, {}, page => runPdfReadingScenario(page, host, capture));
  });

  test('discussion: docked right/left/float, keyboard move, shared pose, and phone sheet', async ({
    browser,
    dshHost: host
  }) => {
    const model = await modelFixture();
    const capture = await makeCapture(host);
    try {
      await withScenarioPage(browser, {}, async page => {
        await openDoc(page, host);
        await rpcAction(page, host.origin, 'settings.save', {
          baseUrl: model.origin + '/v1',
          apiKey: model.key,
          model: model.model
        });
        await page.reload();
        await page.locator('#loading').waitFor({ state: 'hidden' });
        await selectPhrase(page, sourceRun(page), SOURCE_QUOTE);
        await page
          .locator('#card')
          .getByRole('button', { name: 'Ask AI', exact: true })
          .press('Enter');
        await page
          .locator('#card .selection-chat')
          .getByRole('button', { name: 'Explain', exact: true })
          .press('Enter');
        const chat = page.locator('#card .selection-chat');
        await chat.locator('.selection-answer').getByText(model.answer, { exact: true }).waitFor();
        assert.equal(model.completed(), 1, 'Explain should submit exactly one question.');
        const dock = page.locator('#selectionDock');
        const paper = page.locator('#paperScroll');
        const position = chat.getByRole('combobox', { name: 'Discussion position', exact: true });
        assert.equal(await position.inputValue(), 'right');
        const right = await box(dock);
        const readingOnLeft = await box(paper);
        assert.ok(readingOnLeft.x + readingOnLeft.width <= right.x + 1);
        await capture(page, '10-discussion-docked-right');
        const draft = chat.getByRole('textbox', {
          name: 'Message about this selection',
          exact: true
        });
        const followup = 'How does changing the mapping affect available KV space?';
        await draft.fill(followup);
        await position.selectOption('left');
        const left = await box(dock);
        const readingOnRight = await box(paper);
        assert.ok(
          left.x + left.width <= readingOnRight.x + 1,
          'The discussion should move to the left of the paper.'
        );
        assert.equal(await draft.inputValue(), followup);
        await capture(page, '11-discussion-docked-left');
        await position.selectOption('float');
        const floating = await box(dock);
        const underlay = await box(paper);
        assert.ok(
          floating.x < underlay.x + underlay.width &&
            floating.x + floating.width > underlay.x &&
            floating.y < underlay.y + underlay.height &&
            floating.y + floating.height > underlay.y,
          'The detached discussion should overlay the paper.'
        );
        await chat
          .getByRole('heading', { name: 'Reading discussion', exact: true })
          .press('ArrowLeft');
        assert.ok(
          (await box(dock)).x < floating.x,
          'The floating discussion should move with the keyboard.'
        );
        assert.equal(await draft.inputValue(), followup);
        await capture(page, '12-discussion-floating');

        await chat.getByRole('button', { name: 'Add to Notes', exact: true }).click();
        await chat.getByText('Added', { exact: true }).waitFor();
        await chat.getByRole('button', { name: 'View', exact: true }).click();
        await pose(page, 'float');
        assert.equal(
          await page.locator('#notebookPose').inputValue(),
          'float',
          'The two sidebars must share the selected desktop position.'
        );
        assert.equal(
          await position.isVisible(),
          false,
          'The notebook already provides the shared position control.'
        );
        const below = await box(dock);
        const paperAbove = await box(paper);
        assert.ok(
          below.y >= paperAbove.y + paperAbove.height - 2 && paperAbove.height > 90,
          'A passage discussion should keep the paper reachable when the notebook is open.'
        );
        assert.equal(await draft.inputValue(), followup);
        await page
          .locator('#rail .notebook-passage-link')
          .filter({ hasText: SOURCE_QUOTE })
          .last()
          .click();
        await page.getByRole('button', { name: 'Back to discussion', exact: true }).waitFor();
        await hasVisibleSourceMark(page);
        await page.getByRole('button', { name: 'Back to discussion', exact: true }).press('Enter');
        assert.equal(await draft.inputValue(), followup);
        assert.ok(await focused(draft), 'The discussion should restore focus to the follow-up.');
        await page.setViewportSize(PHONE);
        await page.locator('#reader[data-notebook-pose="sheet"]').waitFor();
        await position.waitFor({ state: 'hidden' });
        const compact = await box(dock);
        assert.ok(compact.y + compact.height <= PHONE.height + 1);
        assert.ok((await box(paper)).height > 90);
        assert.equal(await draft.inputValue(), followup);
        await capture(page, '13-phone-discussion');
        await draft.press('Enter');
        await chat.locator('.selection-answer').nth(1).waitFor();
        assert.equal(model.completed(), 2);
      });
    } finally {
      await model.close();
    }
  });

  test('notebook: inline highlights, float drag, reload persistence, and responsive poses', async ({
    browser,
    dshHost: host
  }) => {
    const capture = await makeCapture(host);
    await withScenarioPage(browser, {}, page => runNotebookDockingScenario(page, host, capture));
  });

  test('legacy-position: migrates floating layout and renders zh-CN reading controls', async ({
    browser,
    dshHost: host
  }) => {
    const capture = await makeCapture(host);
    await withScenarioPage(browser, { locale: 'zh-CN' }, async page => {
      await page.addInitScript(origin => {
        if (
          location.origin !== origin ||
          !location.pathname.endsWith('/paper-reader/app/index.html') ||
          localStorage.getItem('reader.desk.layout')
        ) {
          return;
        }
        localStorage.setItem(
          'reader.desk.layout',
          JSON.stringify({
            notebookFloating: true,
            notebookPosition: { x: 97, y: 73 },
            compactNotebookOpen: true
          })
        );
      }, host.origin);
      await openDoc(page, host);
      const position = page.getByRole('combobox', { name: '笔记位置', exact: true });
      await pose(page, 'float');
      const initial = await box(page.locator('#rail'));
      assert.ok(Math.abs(initial.x - 97) <= 1 && Math.abs(initial.y - 73) <= 1);
      await position.selectOption('left');
      await page.reload();
      await page.locator('#loading').waitFor({ state: 'hidden' });
      await pose(page, 'left');
      assert.equal(await position.inputValue(), 'left');
      await page.locator('#closeRail').click();
      const card = page.locator('#card');
      await selectPhrase(page, figureCaption(page), FIGURE_QUOTE);
      await card.getByRole('button', { name: '高亮', exact: true }).click();
      await page.locator('#original .annotation-highlight').first().waitFor({ state: 'attached' });
      await page.locator('#mobileRail').click();
      await page.locator('#notesTab').click();
      await page.locator('#highlightDisplay').selectOption('inline');
      const highlight = page
        .locator('#rail .cm-content .notebook-highlight')
        .filter({ hasText: FIGURE_QUOTE });
      await highlight.scrollIntoViewIfNeeded();
      await pose(page, 'left');
      await capture(page, '15-中文左侧内联笔记');

      await page.locator('#closeRail').click();
      await selectPhrase(page, sourceRun(page), SOURCE_QUOTE);
      await (
        await openCardMore(card)
      )
        .getByRole('button', { name: '打开双语对照', exact: true })
        .waitFor();
      await page.keyboard.press('Escape');
      await page.setViewportSize(PHONE);
      await cardMoreAction(card, '查看译文');
      await (
        await openCardMore(card)
      )
        .getByRole('button', { name: '查看原文', exact: true })
        .waitFor();
      await page.keyboard.press('Escape');
      await capture(page, '14-chinese-reading-controls');
    });
  });

  test('compact-reader: touch translation toggle, modal sheet focus trap, and pin cancel', async ({
    browser,
    dshHost: host
  }) => {
    const translator = await startBlockTranslationFixture('notebook-compact-zh', sampleBlockZh);
    const capture = await makeCapture(host);
    try {
      await withScenarioPage(browser, { mobile: true }, async page => {
        await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
        await rpcAction(page, host.origin, 'settings.save', {
          baseUrl: translator.url,
          model: translator.model
        });
        await openDoc(page, host);
        const card = page.locator('#card');
        const rail = page.locator('#rail');
        const original = page.getByRole('button', { name: 'Original', exact: true });
        const translation = page.getByRole('button', { name: 'Translation', exact: true });
        await selectPhrase(page, sourceRun(page), SOURCE_QUOTE, true);
        await cardMoreAction(card, 'Show translation', { mobile: true });
        assert.equal(await translation.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#original').isVisible(), false);
        await hasVisibleSourceMark(page, 'translated');
        assert.equal(
          await (
            await openCardMore(card, { mobile: true })
          )
            .getByRole('button', { name: 'Show translation', exact: true })
            .count(),
          0
        );
        await page.keyboard.press('Escape');
        await card.getByRole('button', { name: 'Close selection', exact: true }).tap();

        await selectPhrase(page, translatedRun(page), TRANSLATED_QUOTE, true);
        await capture(page, '07-phone-translation-selection');
        await cardMoreAction(card, 'Show original', { mobile: true });
        assert.equal(await original.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#translated').isVisible(), false);
        await hasVisibleSourceMark(page);
        assert.ok(
          await sourceRun(page).evaluate((run, quote) => {
            const text = run.firstChild as Text;
            const start = text.data.indexOf(quote);
            const range = document.createRange();
            range.setStart(text, start);
            range.setEnd(text, start + quote.length);
            const phrase = range.getBoundingClientRect();
            const x = phrase.left + phrase.width / 2;
            const y = phrase.top + phrase.height / 2;
            return [...document.querySelectorAll('#original .pdf-quote-mark')].some(node => {
              const mark = node.getBoundingClientRect();
              return x >= mark.left && x <= mark.right && y >= mark.top && y <= mark.bottom;
            });
          }, SOURCE_QUOTE),
          'Switching from Chinese should mark the matching English sentence.'
        );
        await capture(page, '07b-phone-original-context');
        await card.getByRole('button', { name: 'Write note', exact: true }).tap();
        const draft = card.getByRole('textbox', { name: 'Your note' });
        const value = 'The note remains attached to the selected Chinese wording.';
        await draft.fill(value);
        await translation.tap();
        assert.equal(await draft.inputValue(), value);
        const toggle = page.locator('#mobileRail');
        await toggle.tap();
        await pose(page, 'sheet');
        assert.equal(await rail.getAttribute('aria-modal'), 'true');
        assert.equal(
          await page.locator('.workspace').evaluate(node => (node as HTMLElement).inert),
          true
        );
        assert.equal(await page.locator('#notebookPose').isVisible(), false);
        assert.ok(await focused(page.locator('#closeRail')));
        await page.keyboard.press('Shift+Tab');
        assert.ok(
          await rail.evaluate(node => node.contains(document.activeElement)),
          'The dialog must trap focus.'
        );
        await capture(page, '08-phone-notebook-sheet');
        await page.keyboard.press('Escape');
        assert.ok(await focused(toggle), 'Closing the sheet must restore focus to its opener.');
        assert.equal(await draft.inputValue(), value);
        await card.getByRole('button', { name: 'Save note', exact: true }).tap();
        await card.getByText('Note saved.', { exact: true }).waitFor();
        const note = (await snapshot(page, host)).notes.find(entry => entry.text === value);
        assert.ok(note);
        assert.equal(new URL(note.sourceUrl).searchParams.get('targetQuote'), TRANSLATED_QUOTE);
        await page.reload();
        await page.locator('#loading').waitFor({ state: 'hidden' });
        assert.equal(
          await translation.getAttribute('aria-pressed'),
          'true',
          'The phone should retain the reading language after reload.'
        );
        await toggle.tap();
        await rail.locator('.source-chip[data-note-id=' + JSON.stringify(note.id) + ']').tap();
        await hasVisibleSourceMark(page, 'translated');
        assert.equal(await rail.isVisible(), false);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          true
        );
        await page.setViewportSize({ width: 667, height: 375 });
        await translation.waitFor();
        await toggle.tap();
        await pose(page, 'sheet');
        assert.equal(await rail.getAttribute('aria-modal'), 'true');
        await capture(page, '08b-phone-landscape-notebook');
        await page.keyboard.press('Escape');
        await page.setViewportSize(PHONE);

        const annotations = () =>
          rpcAction(page, host.origin, 'annotation.list', { docId: PDF_ID });
        const savedAnnotations = await annotations();
        await page.locator('#more').tap();
        await page.getByRole('button', { name: 'Pin on PDF', exact: true }).tap();
        await page
          .getByRole('button', { name: 'Cancel placement', exact: true, pressed: true })
          .waitFor();
        const placement = page.locator('#original .pdf-sheet .annotation-placement');
        await placement.waitFor();
        assert.equal(await original.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#translated').isVisible(), false);
        assert.equal(await page.locator('#reader').getAttribute('data-page-format'), 'pdf');
        assert.ok(await focused(placement), 'The PDF placement tool should receive focus.');
        const crosshair = placement.locator('.annotation-crosshair');
        const before = await box(crosshair);
        await page.keyboard.press('ArrowLeft');
        assert.ok((await box(crosshair)).x < before.x);
        await capture(page, '17-phone-pin-on-pdf');
        await page.keyboard.press('Escape');
        await placement.waitFor({ state: 'detached' });
        assert.equal(await page.locator('#placePin').getAttribute('aria-pressed'), 'false');
        assert.ok(await focused(page.locator('#more')));
        assert.deepEqual(
          await annotations(),
          savedAnnotations,
          'Canceling placement must preserve the saved annotations.'
        );
        assert.equal(
          await page.locator('#original .annotation-pin').count(),
          0,
          'Canceling placement must not leave an empty pin on the PDF.'
        );
      });
    } finally {
      await translator.close();
    }
  });

  test('web-article: bilingual web highlight and Marks source jump', async ({
    browser,
    dshHost: host
  }) => {
    const capture = await makeCapture(host);
    const text = 'A block ledger assigns each stream a storage slot.';
    const zh = '块账本会为每条流分配一个存储槽。';
    const title = 'Block ledger reading fixture';
    const webModel = await modelFixture(JSON.stringify({ translations: { 'p-1': zh } }), text);
    try {
      await withScenarioPage(browser, {}, async page => {
        await page.goto(host.authenticatedUrl);
        await rpcAction(page, host.origin, 'settings.save', {
          baseUrl: webModel.origin + '/v1',
          apiKey: webModel.key,
          model: webModel.model
        });
        const { doc } = await rpcAction(page, host.origin, 'web.import', {
          title,
          url: 'https://example.test/block-ledger',
          paragraphs: [text]
        });
        await page.goto(readerUrl(host, doc.id, 1));
        const source = page.locator('#original .web-reading-row[data-anchor="p-1"] p');
        const target = page.locator('#translated .web-reading-row[data-anchor="p-1"] p');
        const card = page.locator('#card');
        const rail = page.locator('#rail');
        await source.waitFor();
        assert.equal(await page.locator('#readText').isVisible(), false);
        await selectPhrase(page, source, text);
        await cardMoreAction(card, 'Open bilingual view');
        await target.filter({ hasText: zh }).waitFor();
        assert.equal(await page.locator('#translationMode').isVisible(), false);
        await card.getByRole('button', { name: 'Close selection', exact: true }).click();
        await selectPhrase(page, target, zh);
        await card.getByRole('button', { name: 'Highlight', exact: true }).click();
        await page
          .locator('#translated .annotation-highlight')
          .first()
          .waitFor({ state: 'attached' });
        await page.locator('#mobileRail').click();
        const highlight = rail.locator('.notebook-highlight').filter({ hasText: zh });
        await highlight.waitFor();
        await capture(page, '09-web-bilingual-inline-highlight');
        await page
          .getByRole('combobox', { name: 'Highlight display', exact: true })
          .selectOption('separate');
        assert.equal(await highlight.isVisible(), false);
        await rail.getByRole('tab', { name: 'Marks', exact: true }).click();
        await rail.locator('.annotation-entry').filter({ hasText: zh }).click();
        await rail.getByRole('button', { name: /Article.*Paragraph 1/ }).click();
        await page.waitForURL(
          url =>
            url.searchParams.get('anchor') === 'p-1' && url.searchParams.get('targetQuote') === zh
        );
        assert.equal(await webModel.completed(), 1);
      });
    } finally {
      await webModel.close();
    }
  });
});
