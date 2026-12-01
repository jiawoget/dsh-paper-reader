import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { JournalNote } from '../../src/shared/types.js';
import { test } from './fixtures.js';
import { openCardMore } from './helpers/reader.js';
import {
  verifyLegacyNote,
  verifyRepeatedEnglish,
  verifyTranslatedTerm,
  verifyTranslateWord
} from './helpers/reader-selection-bilingual.js';
import {
  closeSelection,
  controlledProvider,
  fetchNotes,
  liveConversation,
  openSelectionNotes,
  pickAnswer,
  selectDeepNetworkParagraph,
  verifyNoteCrudAndConflict
} from './helpers/reader-selection.js';
import { openReader } from './host.js';
import { dragAnswer } from './selection-gestures.js';

const FIRST_QUESTION = 'What does the paper say is difficult about deeper networks?';
const SECOND_QUESTION = 'How does the proposed framework address that problem?';
const liveModel = process.env.PAPER_READER_LIVE_CHAT === '1';

test.use({
  viewport: { width: 1390, height: 860 },
  deviceScaleFactor: 1,
  locale: 'en-US',
  dshHostOptions: { installedModelProfile: liveModel }
});

async function verifySelectionChatMathAndExcerpts(
  reader: Page,
  card: Locator,
  selected: { text: string; anchor: string },
  initial: JournalNote,
  provider: Awaited<ReturnType<typeof controlledProvider>>
): Promise<string> {
  await reader.getByRole('button', { name: 'More actions' }).click();
  await reader.getByRole('button', { name: 'Connections', exact: true }).click();
  const dialog = reader.getByRole('dialog');
  await dialog.getByLabel('API base URL').fill('https://reader-selection-test.invalid/v1');
  await dialog.getByRole('button', { name: 'Save connections' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await selectDeepNetworkParagraph(reader);
  await card.getByRole('button', { name: 'Ask AI' }).click();
  assert.equal(
    await card
      .locator('.card-actions')
      .getByRole('button', { name: /explain/i })
      .count(),
    0,
    'Explain lives inside Ask AI rather than top-level card actions.'
  );
  assert.equal(
    await card.locator('.selection-chat .selection-explain-action').isEnabled(),
    false,
    'Built-in Explain starter stays disabled until a model is connected.'
  );
  const question = card.getByRole('textbox', { name: 'Message about this selection' });
  await question.fill(FIRST_QUESTION);
  await card.getByText(/connect a model/i).waitFor();
  assert.equal(await card.getByRole('button', { name: 'Send', exact: true }).isEnabled(), false);
  await card.getByRole('button', { name: 'Connections', exact: true }).click();
  await dialog.getByLabel('API base URL').fill(provider.url);
  await dialog.getByRole('button', { name: 'Save connections' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await question.inputValue(), FIRST_QUESTION);
  await card.getByRole('button', { name: 'Send', exact: true }).click();

  const log = card.getByRole('log', { name: 'Selection chat history' });
  await log.locator('strong').getByText('residual block', { exact: true }).waitFor();
  assert.equal(await log.locator('.katex-display').count(), 1);
  assert.equal(await log.locator('.katex').count(), 2);
  assert.equal(await log.locator('.selection-answer li').count(), 2);
  assert.equal(await log.locator('code').textContent(), 'add');
  assert.equal(
    await log.getByRole('link', { name: 'original paper' }).getAttribute('href'),
    'https://arxiv.org/abs/1512.03385'
  );
  assert.equal(await card.getByRole('button', { name: 'Translate to Chinese' }).count(), 0);
  await log.getByRole('button', { name: 'References 34, 49', exact: true }).focus();
  const references = reader.locator('.citation-preview');
  await references.getByText('Pattern recognition and neural networks', { exact: true }).waitFor();
  await references.getByText('Modern applied statistics with s-plus', { exact: true }).waitFor();
  await reader.keyboard.press('Escape');
  await references.waitFor({ state: 'hidden' });

  await question.fill(SECOND_QUESTION);
  await question.press('Enter');
  await card
    .getByRole('alert')
    .getByText(/rate-limited/)
    .waitFor();
  assert.equal(await question.inputValue(), SECOND_QUESTION);
  assert.ok(await log.getByText(FIRST_QUESTION, { exact: true }).isVisible());
  const unsent = 'Which experiment would test that explanation?';
  await question.fill(unsent);
  await card.getByRole('button', { name: 'Retry', exact: true }).click();
  await log.getByText(provider.answers[1], { exact: true }).waitFor();
  assert.equal(
    await question.inputValue(),
    unsent,
    'Retrying a failed turn must preserve a different unsent message.'
  );
  assert.equal(await log.getByText(SECOND_QUESTION, { exact: true }).count(), 1);
  assert.deepEqual(
    provider.requests.map(input => input.text),
    Array(3).fill(selected.text)
  );
  assert.ok(provider.requests[0].context.includes('Deeper neural networks'));
  assert.deepEqual(
    provider.requests.map(input => input.question),
    [FIRST_QUESTION, SECOND_QUESTION, SECOND_QUESTION]
  );
  assert.deepEqual(provider.requests[1].history, [
    { role: 'user', content: FIRST_QUESTION },
    { role: 'assistant', content: provider.answers[0] }
  ]);
  assert.deepEqual(provider.requests[2].history, provider.requests[1].history);

  const editor = card.getByRole('textbox', { name: 'Your note', exact: true });
  const unsavedNote = 'Check the optimization argument against Figure 1.';
  await openSelectionNotes(card, 2);
  await card.getByRole('button', { name: 'Add another note' }).click();
  await editor.fill(unsavedNote);
  await editor.press('End');
  await reader.keyboard.type('!');
  const peerNote = (await fetchNotes(reader))[0];
  const peerText = peerNote.text + '\nThe other tab added a reading question.';
  await reader.evaluate(
    async ({ note, text }) => {
      const response = await fetch('../action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          op: 'note.save',
          payload: { ...note, text, expectedUpdatedAt: note.updatedAt }
        })
      });
      if (!response.ok) {
        throw Error('The competing saved-note edit failed.');
      }
      window.dispatchEvent(new Event('focus'));
    },
    { note: peerNote, text: peerText }
  );
  await card
    .locator('.selection-saved-note')
    .getByText('The other tab added a reading question.', { exact: false })
    .waitFor();
  await editor.press('Control+z');
  assert.equal(
    await editor.inputValue(),
    unsavedNote,
    'Refreshing saved notes must preserve the active draft and its undo history.'
  );
  await editor.press('Control+Home');
  for (const _ of 'Check the ') {
    await reader.keyboard.press('ArrowRight');
  }
  for (const _ of 'optimization') {
    await reader.keyboard.press('Shift+ArrowRight');
  }
  assert.deepEqual(
    await editor.evaluate((field: HTMLTextAreaElement) => [
      field.selectionStart,
      field.selectionEnd
    ]),
    [10, 22]
  );
  await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const excerpt = await dragAnswer(
    reader,
    log.locator('.selection-answer').first().locator('strong').first()
  );
  const quoteBar = card.getByRole('group', { name: 'Selected answer text' });
  const countBeforeInsert = (await fetchNotes(reader)).length;
  const insert = quoteBar.getByRole('button', { name: 'Insert into note' });
  assert.ok(
    await insert.isVisible(),
    'An answer excerpt should be insertable into the active draft.'
  );
  await insert.click();
  const composed = 'Check the ' + excerpt + ' argument against Figure 1.';
  assert.equal(await editor.inputValue(), composed);
  assert.equal((await fetchNotes(reader)).length, countBeforeInsert);
  await editor.press('Control+z');
  assert.equal(await editor.inputValue(), unsavedNote);
  await editor.press('Control+Shift+z');
  assert.equal(await editor.inputValue(), composed);
  await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
  assert.equal(await card.getByRole('button', { name: 'Translate to Chinese' }).count(), 0);
  await quoteBar.getByRole('button', { name: 'Ask follow-up' }).click();
  assert.equal(await question.inputValue(), '');
  const quotedQuestion = 'Why is this easier to optimize?';
  await question.fill(quotedQuestion);
  const drafts = card.getByRole('combobox', { name: 'Question drafts' });
  await drafts.selectOption('paper');
  assert.equal(await question.inputValue(), unsent);
  await pickAnswer(reader, 0, 'strong');
  await quoteBar.getByRole('button', { name: 'Ask follow-up' }).click();
  assert.equal(await question.inputValue(), quotedQuestion);
  await question.press('Enter');
  await log.getByText(provider.answers[2], { exact: true }).waitFor();
  assert.equal(provider.requests[3].answerQuote, excerpt);
  assert.equal(provider.requests[3].text, selected.text);
  assert.equal(provider.requests[3].history.length, 4);
  assert.equal(await question.inputValue(), unsent);
  const anotherExcerpt = await pickAnswer(reader, 2, 'p');
  await quoteBar.getByRole('button', { name: 'Ask follow-up' }).click();
  await question.fill('Which path preserves the input?');
  await question.press('Enter');
  await log.getByText(provider.answers[3], { exact: true }).waitFor();
  assert.equal(provider.requests[4].answerQuote, anotherExcerpt);
  assert.ok(provider.requests[4].history[4].content.includes(excerpt));
  await openSelectionNotes(card, 2);
  await editor.evaluate((field: HTMLTextAreaElement) => {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
  await editor.press('End');
  await editor.press('Enter');
  await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await pickAnswer(reader, 0, '.katex-display .katex-html');
  await insert.click();
  const withMath = composed + '\n$$\nF(x) = H(x) - x\n$$';
  assert.equal(await editor.inputValue(), withMath);
  assert.equal((await fetchNotes(reader)).length, countBeforeInsert);
  await card.getByRole('button', { name: 'Save note', exact: true }).click();
  await card.getByText('Note saved.', { exact: true }).waitFor();
  const clipped = (await fetchNotes(reader)).filter(note => note.text === withMath);
  assert.equal(clipped.length, 1);
  assert.equal(clipped[0].sourceUrl, initial.sourceUrl);
  assert.equal((await fetchNotes(reader)).length, countBeforeInsert + 1);
  await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await pickAnswer(reader, 0, 'strong');
  await insert.click();
  assert.equal(
    await editor.inputValue(),
    excerpt,
    'Inserting with no active draft opens an editable selection note.'
  );
  await card.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal((await fetchNotes(reader)).length, countBeforeInsert + 1);
  await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await pickAnswer(reader, 0, 'strong');
  await closeSelection(card);
  await selectDeepNetworkParagraph(reader);
  if (!(await log.isVisible())) {
    await card.getByRole('button', { name: 'Ask AI' }).click();
  }
  await log.getByText(provider.answers[3], { exact: true }).waitFor();
  await openSelectionNotes(card, 3);
  await card
    .locator('.selection-saved-note')
    .filter({ hasText: composed })
    .locator('.katex-display')
    .waitFor();
  return unsent;
}

test('selection workspace notes, conflict resolution, chat math/excerpts, mobile card, and bilingual terms', async ({
  context,
  dshHost: host
}) => {
  test.setTimeout(180_000);
  const provider = await controlledProvider();
  try {
    const shell = await context.newPage();
    const pane = await openReader(shell, host.authenticatedUrl);
    const reader = await context.newPage();
    reader.setDefaultTimeout(12_000);
    const errors: string[] = [];
    reader.on('pageerror', error => errors.push(error.message));
    await reader.goto(
      await pane.locator('body').evaluate(body => body.ownerDocument.location.href)
    );
    await reader.locator('#original .pdf-native-text [data-block-id]').first().waitFor();
    const localPdf = process.env.PAPER_READER_SELECTION_PDF;
    if (liveModel) {
      assert.ok(localPdf, 'Set PAPER_READER_SELECTION_PDF for the live provider check.');
    }
    let pdf = localPdf;
    if (!pdf) {
      await reader.getByRole('button', { name: 'More actions' }).click();
      await reader.getByRole('button', { name: 'Connections', exact: true }).click();
      await reader.getByRole('dialog').getByLabel('API base URL').fill(provider.url);
      await reader.getByRole('dialog').getByRole('button', { name: 'Save connections' }).click();
      await reader.getByRole('dialog').waitFor({ state: 'hidden' });
      const fixture = await context.newPage();
      await fixture.setContent(
        '<style>@page{size:letter;margin:1in}main{width:370px;font:16px Georgia}aside{break-before:page}</style><main><h1>Residual learning</h1><p>Deeper neural networks are more difficult to train. The researchers compare a network that directly learns a mapping with another that learns a residual function. A shortcut connection carries the input forward. Their experiments compare deep residual networks against plain networks of equal depth. The discussion examines training error and the optimization of deeper architectures.</p></main><aside><h2>References</h2><p>[34] B. D. Ripley. Pattern recognition and neural networks. Cambridge university press, 1996.</p><p>[49] W. Venables and B. Ripley. Modern applied statistics with s-plus. 1999.</p></aside>'
      );
      pdf = path.join(host.scratch, 'Selection research fixture.pdf');
      await fixture.pdf({ path: pdf, preferCSSPageSize: true });
      await fixture.close();
    }
    await reader.getByRole('button', { name: 'Open library' }).click();
    const [chooser] = await Promise.all([
      reader.waitForEvent('filechooser'),
      reader.getByRole('button', { name: 'Open file' }).click()
    ]);
    await chooser.setFiles(pdf);
    await reader.getByRole('dialog').waitFor({ state: 'hidden' });
    await reader.getByRole('button', { name: 'Bilingual', exact: true }).click();
    await reader.getByRole('button', { name: 'Show notes', exact: true }).click();
    await reader.getByRole('tab', { name: 'Notes', exact: true }).click();
    const selected = await selectDeepNetworkParagraph(reader);
    assert.ok(selected.text.length > 200);
    const card = reader.locator('#card');
    await card.waitFor();
    const title = await card.getByRole('heading', { level: 2 }).innerText();
    assert.ok(
      title.length < 50 && !selected.text.startsWith(title),
      'A passage needs a short descriptive heading, separate from its quotation.'
    );
    assert.equal(
      await (await openCardMore(card)).getByRole('button', { name: 'Save word' }).count(),
      0
    );
    await reader.keyboard.press('Escape');
    const preview = card.locator('blockquote').first();
    assert.ok((await preview.innerText()).length < selected.text.length);
    await card.getByRole('button', { name: 'Show full passage' }).click();
    assert.equal(await preview.innerText(), selected.text);
    await card.getByRole('button', { name: 'Show less' }).click();
    const reviewDir = path.join(
      host.artifacts,
      liveModel ? 'reviews/reading-desk' : 'reviews/floating-workspace'
    );
    if (localPdf) {
      await mkdir(reviewDir, { recursive: true });
      await reader.waitForFunction(
        () =>
          !document.querySelector(
            '#translated .pdf-translation-state[data-state="pending"]:not([hidden]), #translated .pdf-translation-state[data-state="loading"]:not([hidden])'
          ),
        undefined,
        { timeout: 200_000 }
      );
    }
    if (liveModel) {
      await liveConversation(reader, reviewDir);
      assert.deepEqual(errors, []);
      return;
    }

    const initial = await verifyNoteCrudAndConflict(reader, card, selected, localPdf, reviewDir);
    const unsent = await verifySelectionChatMathAndExcerpts(
      reader,
      card,
      selected,
      initial,
      provider
    );

    const question = card.getByRole('textbox', { name: 'Message about this selection' });
    await reader.setViewportSize({ width: 390, height: 700 });
    await reader.getByRole('button', { name: 'Close notes', exact: true }).click();
    await reader.getByRole('button', { name: 'Original', exact: true }).click();
    await selectDeepNetworkParagraph(reader);
    await card.getByRole('button', { name: 'Ask AI' }).click();
    await card.evaluate(
      () =>
        new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    const mobile = await card.boundingBox();
    assert.ok(
      mobile &&
        mobile.x >= 0 &&
        mobile.y >= 0 &&
        mobile.x + mobile.width <= 390 &&
        mobile.y + mobile.height <= 700
    );
    assert.equal(await question.inputValue(), unsent);
    await reader.setViewportSize({ width: 1390, height: 860 });
    await reader.getByRole('button', { name: 'Bilingual', exact: true }).click();
    await reader.getByRole('button', { name: 'Show notes', exact: true }).click();
    await verifyRepeatedEnglish(reader, selected.anchor);
    await verifyTranslatedTerm(reader, selected.anchor);
    await verifyTranslateWord(reader);
    await verifyLegacyNote(reader);
    assert.deepEqual(errors, []);
  } finally {
    await provider.close();
  }
});
