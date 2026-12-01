import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { JournalNote, ReaderState } from '../../../src/shared/types.js';
import { sampleBlockZh } from './fixtures.js';
import { dragAnswer } from '../selection-gestures.js';

const cleanSelectionText = (value: string) =>
  value
    .replace(/(\p{L})-\r?\n(?=\p{Ll})/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();

interface SelectionExchange {
  text: string;
  context: string;
  question: string;
  answerQuote?: string;
  history: { role: string; content: string }[];
}

export async function selectDeepNetworkParagraph(
  page: Page
): Promise<{ text: string; anchor: string }> {
  const runs = page.locator('#original .pdf-native-text [data-block-id]');
  const first = runs.filter({ hasText: 'Deeper neural networks' }).first();
  await first.scrollIntoViewIfNeeded();
  const anchor = await first.getAttribute('data-block-id');
  assert.ok(anchor);
  const text = await page
    .locator('#original .pdf-native-text [data-block-id="' + anchor + '"]')
    .evaluateAll(elements => {
      const start = elements[0].firstChild;
      let end = start;
      for (const element of elements) {
        if (element.firstChild instanceof Text) {
          end = element.firstChild;
        }
      }
      if (!(start instanceof Text) || !(end instanceof Text)) {
        throw new Error('PDF text runs are missing.');
      }
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEnd(end, end.length);
      const selected = window.getSelection()!;
      selected.removeAllRanges();
      selected.addRange(range);
      elements[0].dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
      return selected.toString();
    });
  return { text: cleanSelectionText(text), anchor };
}

export function fetchReaderState(page: Page): Promise<ReaderState> {
  return page.evaluate(async () => {
    const response = await fetch('../action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'state' })
    });
    if (!response.ok) {
      throw Error('The test reader state could not be read.');
    }
    return (await response.json()) as ReaderState;
  });
}

export async function fetchNotes(page: Page): Promise<JournalNote[]> {
  return (await fetchReaderState(page)).notes;
}

export async function closeSelection(card: Locator): Promise<void> {
  const closeWorkspace = card.getByRole('button', { name: 'Close passage workspace', exact: true });
  if (await closeWorkspace.isVisible()) {
    await closeWorkspace.click();
  }
  await card.getByRole('button', { name: 'Close selection', exact: true }).click();
  await card.waitFor({ state: 'hidden' });
}

export function openSelectionNotes(card: Locator, count: number): Promise<void> {
  return card.getByRole('button', { name: 'Notes (' + count + ')', exact: true }).click();
}

export async function pickAnswer(page: Page, answerIndex: number, css: string): Promise<string> {
  const answer = page.locator('.selection-answer').nth(answerIndex);
  const text = await answer
    .locator(css)
    .first()
    .evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selected = document.getSelection()!;
      selected.removeAllRanges();
      selected.addRange(range);
      node.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
      return selected.toString();
    });
  await page.getByRole('group', { name: 'Selected answer text' }).waitFor();
  return text;
}

function chooseControlledAnswer(
  input: SelectionExchange,
  requestCount: number,
  answers: string[]
): string {
  if (input.question) {
    const idx = requestCount === 1 ? 0 : Math.min(requestCount - 2, answers.length - 1);
    return answers[idx];
  }
  if (/^abstract$/iu.test(input.text)) {
    return '\u6458\u8981';
  }
  return '\u6b8b\u5dee\u5b66\u4e60';
}

export async function controlledProvider() {
  const requests: SelectionExchange[] = [];
  const answers = [
    'A **residual block** learns the difference between the target mapping and its input.\n\n\\[ F(x) = H(x) - x \\]\n\n' +
      '- The shortcut carries the input \\(x\\).\n- Two paths are summed using `add`. See the [original paper](https://arxiv.org/abs/1512.03385) and **[34, 49]**.',
    'The shortcut preserves the input while the learned layers adjust the mapping.',
    'Changing only the residual can make an identity mapping easier to fit.',
    'The identity path passes information directly through the block.'
  ];
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const input: SelectionExchange & { blocks?: { id: string; text: string }[] } = JSON.parse(
      body.messages[1].content
    );
    if (input.blocks) {
      const translations: Record<string, string> = {};
      for (const block of input.blocks) {
        if (block.text === 'Residual learning') {
          translations[block.id] = '\u6b8b\u5dee\u5b66\u4e60';
        } else if (block.text.includes('The researchers compare a network')) {
          translations[block.id] =
            '\u66f4\u6df1\u7684\u795e\u7ecf\u7f51\u7edc\u66f4\u96be\u8bad\u7ec3\u3002\u7814\u7a76\u4eba\u5458\u6bd4\u8f83\u4e24\u79cd\u795e\u7ecf\u7f51\u7edc\u3002\u5feb\u6377\u8fde\u63a5\u4f20\u9012\u8f93\u5165\u3002';
        } else {
          translations[block.id] = sampleBlockZh(block.text);
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify({ translations }) }
            }
          ]
        })
      );
      return;
    }
    requests.push(input);
    if (requests.length === 2) {
      res.writeHead(429).end();
      return;
    }
    const answer = chooseControlledAnswer(input, requests.length, answers);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: answer } }]
      })
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = server.address();
  assert.ok(endpoint && typeof endpoint === 'object');
  return {
    requests,
    answers,
    url: 'http://127.0.0.1:' + endpoint.port + '/v1',
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      )
  };
}

export async function liveConversation(reader: Page, reviewDir: string): Promise<void> {
  const { settings, notes: existingNotes } = await fetchReaderState(reader);
  assert.equal(
    settings.aiMode,
    'dsh',
    'The installed DSH model must be available for the live conversation.'
  );
  assert.equal(settings.vaultPath, '', 'The live acceptance note belongs in the isolated reader.');
  assert.equal(existingNotes.length, 0);
  const card = reader.locator('#card');
  const prefix = 'Compare “';
  const placeholder = 'this idea';
  const suffix = '” with the plain-network baseline.';
  const initial = prefix + placeholder + suffix;
  await card.getByRole('button', { name: 'Write note' }).click();
  const editor = card.getByRole('textbox', { name: 'Your note', exact: true });
  await editor.fill(initial);
  await editor.press('Control+Home');
  for (const _ of prefix) {
    await reader.keyboard.press('ArrowRight');
  }
  for (const _ of placeholder) {
    await reader.keyboard.press('Shift+ArrowRight');
  }
  assert.deepEqual(
    await editor.evaluate((field: HTMLTextAreaElement) => [
      field.selectionStart,
      field.selectionEnd
    ]),
    [prefix.length, prefix.length + placeholder.length]
  );
  await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
  assert.equal(await card.getByRole('button', { name: /explain/i }).count(), 0);
  const input = card.getByRole('textbox', { name: 'Message about this selection' });
  await input.fill(
    'In two brief sentences, what does a residual block learn? Bold the key term and show one display equation for the residual.'
  );
  await input.press('Enter');
  const answer = card.locator('.selection-answer').first();
  const error = card.getByRole('alert');
  await Promise.race([
    answer.waitFor({ timeout: 120_000 }),
    error.waitFor({ timeout: 120_000 }).then(async () => {
      throw Error('The installed DSH model returned an error. ' + (await error.innerText()));
    })
  ]);
  const math = answer.locator('.katex-display').first();
  await math.waitFor();
  await math.scrollIntoViewIfNeeded();
  const excerpt = await dragAnswer(
    reader,
    answer
      .locator('strong')
      .filter({ hasNot: reader.locator('.katex') })
      .first()
  );
  const actions = card.getByRole('group', { name: 'Selected answer text' });
  await actions.getByRole('button', { name: 'Insert into note' }).click();
  const composed = prefix + excerpt + suffix;
  assert.equal(await editor.inputValue(), composed);
  assert.equal((await fetchNotes(reader)).length, 0);
  await editor.press('Control+z');
  assert.equal(await editor.inputValue(), initial);
  await editor.press('Control+Shift+z');
  assert.equal(await editor.inputValue(), composed);
  await editor.evaluate(
    (field: HTMLTextAreaElement, range) => field.setSelectionRange(range.start, range.end),
    { start: prefix.length, end: prefix.length + excerpt.length }
  );
  const save = card.getByRole('button', { name: 'Save note', exact: true });
  await save.scrollIntoViewIfNeeded();
  await reader.evaluate(() => document.fonts.ready);
  await reader.screenshot({
    path: path.join(reviewDir, 'selection-draft-live.png'),
    animations: 'disabled'
  });
  await save.click();
  await card.getByText('Note saved.', { exact: true }).waitFor();
  const saved = await fetchNotes(reader);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].text, composed);
  await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await actions.getByRole('button', { name: 'Ask follow-up' }).click();
  assert.equal(await card.locator('.chat-composer blockquote').innerText(), excerpt);
  await input.fill('How does this affect the identity mapping?');
  await input.press('Enter');
  await card.locator('.selection-answer').nth(1).waitFor({ timeout: 120_000 });
  assert.ok((await card.locator('.selection-answer').nth(1).innerText()).trim().length > 20);
  await reader.reload();
  const again = await selectDeepNetworkParagraph(reader);
  await openSelectionNotes(card, 1);
  await card.locator('.selection-saved-note[data-note-id="' + saved[0].id + '"]').waitFor();
  assert.deepEqual(
    (await fetchNotes(reader)).map(note => [note.id, note.text, note.quote]),
    [[saved[0].id, composed, again.text]]
  );
}

const NOTE_BODY = 'Compare the residual formulation with directly fitting the desired mapping.';
const REVISED_NOTE = NOTE_BODY + '\nCheck the plain-network baseline in Figure 1.';

export async function verifyNoteCrudAndConflict(
  reader: Page,
  card: Locator,
  selected: { text: string; anchor: string },
  localPdf: string | undefined,
  reviewDir: string
): Promise<JournalNote> {
  await card.getByRole('button', { name: 'Write note' }).click();
  const editor = card.getByRole('textbox', { name: 'Your note', exact: true });
  await editor.fill(NOTE_BODY);
  await card.getByRole('button', { name: 'Save note' }).click();
  await card.getByText('Note saved.', { exact: true }).waitFor();
  assert.equal(await editor.count(), 0, 'A saved note must leave the editor and its Save control.');
  const rail = reader.getByRole('textbox', { name: 'Notes Markdown' });
  await rail.getByText(NOTE_BODY, { exact: true }).waitFor();
  const [initial] = await fetchNotes(reader);
  assert.equal(initial.quote, selected.text);
  assert.equal(initial.anchor, selected.anchor);
  const backlink = new URL(initial.sourceUrl);
  assert.equal(backlink.searchParams.get('doc'), initial.docId);
  assert.equal(backlink.searchParams.get('page'), '1');
  assert.ok(
    backlink.searchParams.get('quote'),
    'Long passages still need a locator in their source link.'
  );
  await closeSelection(card);
  await selectDeepNetworkParagraph(reader);
  await openSelectionNotes(card, 1);
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await editor.inputValue(), NOTE_BODY);
  await editor.fill(REVISED_NOTE);
  await card.getByRole('button', { name: 'Save note' }).click();
  await rail
    .getByText('Check the plain-network baseline in Figure 1.', { exact: false })
    .first()
    .waitFor();
  const updated = await fetchNotes(reader);
  assert.deepEqual(
    updated.map(note => [note.id, note.text, note.quote]),
    [[initial.id, REVISED_NOTE, selected.text]]
  );

  const myDraft = REVISED_NOTE + '\nCompare the training curves.';
  const otherText = 'Another reader tab updated this note.';
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  await editor.fill(myDraft);
  await reader.evaluate(
    async ({ current, text }) => {
      const response = await fetch('../action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          op: 'note.save',
          payload: { ...current, text, expectedUpdatedAt: current.updatedAt }
        })
      });
      if (!response.ok) {
        throw Error('The concurrent test edit failed.');
      }
    },
    { current: updated[0], text: otherText }
  );
  await card.getByRole('button', { name: 'Save note' }).click();
  await card.getByRole('alert').getByText(otherText, { exact: true }).waitFor();
  assert.equal(await editor.inputValue(), myDraft);
  assert.equal((await fetchNotes(reader))[0].text, otherText);
  await card.getByRole('button', { name: 'Keep my draft' }).click();
  await card.getByRole('button', { name: 'Save note' }).click();
  await card.getByText('Note saved.', { exact: true }).waitFor();
  assert.deepEqual(
    (await fetchNotes(reader)).map(note => [note.id, note.text]),
    [[initial.id, myDraft]]
  );

  await card.getByRole('button', { name: 'Add another note' }).click();
  const secondNote = 'The identity shortcut makes the unchanged mapping easy to express.';
  await editor.fill(secondNote);
  await card.getByRole('button', { name: 'Save note' }).click();
  await rail.getByText(secondNote, { exact: true }).waitFor();
  assert.equal(await card.getByRole('button', { name: 'Edit', exact: true }).count(), 2);
  assert.equal(await card.getByRole('button', { name: 'Save note', exact: true }).count(), 0);
  if (localPdf) {
    await reader.screenshot({
      path: path.join(reviewDir, 'saved-selection-notes.png'),
      animations: 'disabled'
    });
  }
  const paired = reader.locator(
    '#translated .pdf-translated-text[data-block-id="' + selected.anchor + '"]'
  );
  await paired.waitFor();
  await paired.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node.firstChild!);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    node.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  });
  await openSelectionNotes(card, 2);
  await card.getByText(secondNote, { exact: true }).waitFor();
  assert.equal(
    await card.getByRole('button', { name: 'Edit', exact: true }).count(),
    2,
    'Reopening the entire paired translation must restore both saved notes.'
  );
  await rail.getByText(secondNote, { exact: true }).click();
  await reader.keyboard.press('End');
  await reader.keyboard.type(' Compare a plain block.');
  await reader.keyboard.press('Control+s');
  await card
    .locator('.selection-saved-note')
    .filter({ hasText: 'Compare a plain block.' })
    .waitFor();
  return initial;
}
