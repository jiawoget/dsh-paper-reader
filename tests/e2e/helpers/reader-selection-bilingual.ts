import assert from 'node:assert/strict';
import type { Page } from '@playwright/test';
import { cardMoreAction } from './reader.js';
import {
  closeSelection,
  fetchNotes,
  fetchReaderState,
  openSelectionNotes
} from './reader-selection.js';

export async function verifyTranslatedTerm(reader: Page, anchor: string): Promise<void> {
  const target = reader.locator('#translated .pdf-translated-text[data-block-id="' + anchor + '"]');
  await target.waitFor({ timeout: 300_000 });
  const picked = await target.evaluate(node => {
    const text = node.firstChild;
    if (!(text instanceof Text)) {
      throw Error('The imported paragraph lacks a translated text node.');
    }
    const candidates = [...text.data.matchAll(/(?=(\p{Script=Han}{4}))/gu)];
    const group =
      candidates.find(item => text.data.indexOf(item[1]) !== item.index) ??
      candidates[Math.floor(candidates.length / 3)];
    if (!group) {
      throw Error('No four-character selection was available.');
    }
    return { text: group[1], offset: group.index };
  });
  const select = async () => {
    await target.evaluate((node, pick) => {
      const range = document.createRange();
      range.setStart(node.firstChild!, pick.offset);
      range.setEnd(node.firstChild!, pick.offset + pick.text.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      node.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
    }, picked);
    await reader
      .locator('#card')
      .getByRole('heading', { name: picked.text, exact: true })
      .waitFor();
  };
  const marked = async (): Promise<boolean> =>
    target.evaluate(async (node, pick) => {
      await new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
      const range = document.createRange();
      range.setStart(node.firstChild!, pick.offset);
      range.setEnd(node.firstChild!, pick.offset + pick.text.length);
      const expected = [...range.getClientRects()].filter(r => r.width > 0.4);
      const rects = [...document.querySelectorAll('#translated .pdf-quote-mark')].map(el =>
        el.getBoundingClientRect()
      );
      const matches =
        expected.length > 0 &&
        expected.length === rects.length &&
        expected.every(
          (r, i) =>
            Math.abs(r.left - rects[i].left) < 1.5 &&
            Math.abs(r.top - rects[i].top) < 1.5 &&
            Math.abs(r.width - rects[i].width) < 1.5
        );
      if (!matches) {
        throw Error(
          JSON.stringify({ selected: pick, expected, marked: rects, location: location.search })
        );
      }
      return matches;
    }, picked);

  const card = reader.locator('#card');
  await select();
  const broadMeaning = await card.locator('.meaning:visible').allTextContents();
  await reader.evaluate(() => window.getSelection()?.removeAllRanges());
  await cardMoreAction(card, 'Locate');
  assert.deepEqual(
    {
      visibleGlossCharacters: broadMeaning.join('').length,
      exactTargetHighlighted: await marked()
    },
    { visibleGlossCharacters: 0, exactTargetHighlighted: true },
    'An unaligned four-character selection must keep the surrounding English collapsed and return to the exact translated characters.'
  );
  await select();
  await card.getByRole('button', { name: /^(Ask AI|Ask separately)$/ }).click();
  assert.ok(await card.getByRole('button', { name: 'Translate to English' }).isVisible());
  await card.getByRole('button', { name: 'Close chat' }).click();
  const details = card.locator('details').filter({ hasText: 'Original paragraph context' });
  assert.equal(await details.getAttribute('open'), null);
  await details.locator('summary').click();
  assert.ok((await details.locator('p').innerText()).length > 200);
  await details.locator('summary').click();
  await cardMoreAction(card, 'Save word');
  await card.getByRole('button', { name: 'Write note' }).click();
  await card.getByLabel('Your note', { exact: true }).fill('Revisit this Chinese term.');
  await card.getByRole('button', { name: 'Save note', exact: true }).click();
  await card.getByText('Note saved.', { exact: true }).waitFor();
  const note = (await fetchNotes(reader)).find(
    entry => entry.text === 'Revisit this Chinese term.'
  );
  assert.ok(note && note.context === picked.text && note.quote.length > 200);
  await closeSelection(card);
  await reader.getByRole('button', { name: 'Original', exact: true }).click();
  await reader.getByRole('button', { name: 'Original', exact: true, pressed: true }).waitFor();
  await reader.locator('#loading').waitFor({ state: 'hidden' });
  await reader.locator('.source-chip[data-note-id="' + note.id + '"]').click();
  await reader.waitForURL(
    url =>
      url.searchParams.get('anchor') === anchor &&
      url.searchParams.get('targetQuote') === picked.text
  );
  await reader.locator('#loading').waitFor({ state: 'hidden' });
  await reader.getByRole('button', { name: 'Bilingual', exact: true, pressed: true }).waitFor();
  await reader.locator('#translated .pdf-quote-mark').first().waitFor();
  assert.ok(
    await marked(),
    'Following a translated note from the original-only view must reveal its four characters.'
  );
  await reader.goto(note.sourceUrl);
  await target.waitFor();
  await reader.locator('#translated .pdf-quote-mark').first().waitFor();
  assert.ok(
    await marked(),
    'The saved link must repaint the target after the imported translation is loaded.'
  );
  const { vocabulary } = await fetchReaderState(reader);
  assert.equal(vocabulary.find(word => word.text === picked.text)?.meaning, '');
  await reader.getByRole('button', { name: 'More actions' }).click();
  await reader.getByRole('button', { name: 'Vocabulary and history' }).click();
  await reader
    .getByRole('dialog')
    .locator('.list-row')
    .filter({ hasText: picked.text })
    .getByRole('button', { name: note.title })
    .click();
  await reader.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.ok(await marked(), 'The vocabulary source must return to the same translated occurrence.');
}

export async function verifyRepeatedEnglish(reader: Page, anchor: string): Promise<void> {
  const card = reader.locator('#card');
  const body = 'Check this occurrence of network.';
  const rows = reader.locator('#original .pdf-native-text [data-block-id="' + anchor + '"]');
  const select = async (occurrence: number) => {
    await rows.evaluateAll((elements, wanted) => {
      let index = 0;
      for (const element of elements) {
        const node = element.firstChild;
        if (!(node instanceof Text)) {
          continue;
        }
        for (const match of node.data.matchAll(/network/giu)) {
          if (index++ !== wanted) {
            continue;
          }
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          document.getSelection()!.removeAllRanges();
          document.getSelection()!.addRange(range);
          element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
          return;
        }
      }
      throw Error('The selected paragraph needs two occurrences of the term.');
    }, occurrence);
    await card.getByRole('heading', { name: /^network$/i }).waitFor();
  };
  for (const occurrence of [0, 1]) {
    await select(occurrence);
    await card.getByRole('button', { name: 'Write note' }).click();
    await card.getByRole('textbox', { name: 'Your note' }).fill(body);
    await card.getByRole('button', { name: 'Save note' }).click();
    await card.getByText('Note saved.', { exact: true }).waitFor();
    assert.equal(await card.locator('.selection-saved-note').count(), 1);
    await closeSelection(card);
  }
  const created = (await fetchNotes(reader)).filter(note => note.text === body);
  assert.equal(created.length, 2);
  const offsets = created.map(note =>
    Number(new URL(note.sourceUrl).searchParams.get('rangeStart'))
  );
  assert.notEqual(offsets[0], offsets[1]);
  await select(0);
  await openSelectionNotes(card, 1);
  const first = offsets[0] < offsets[1] ? created[0] : created[1];
  await card.locator('.selection-saved-note[data-note-id="' + first.id + '"]').waitFor();
  assert.equal(await card.locator('.selection-saved-note').count(), 1);
}

export async function verifyTranslateWord(reader: Page): Promise<void> {
  const source = reader
    .locator('#original .pdf-native-text [data-block-id]')
    .filter({ hasText: /^(Abstract|Residual learning)$/iu })
    .first();
  const id = await source.getAttribute('data-block-id');
  const target = reader.locator('#translated .pdf-translated-text[data-block-id="' + id + '"]');
  const card = reader.locator('#card');
  for (const [index, node] of [source, target].entries()) {
    await node.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element.firstChild!);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
      element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
    });
    await card
      .getByRole('heading', { name: (await node.innerText()).trim(), exact: true })
      .waitFor();
    if (index === 0) {
      await card.getByRole('button', { name: 'Ask AI' }).click();
      assert.equal(await card.getByRole('button', { name: 'Translate to Chinese' }).count(), 0);
    }
    await cardMoreAction(card, 'Save word');
    await closeSelection(card);
  }
  const { vocabulary } = await fetchReaderState(reader);
  const term = (await target.innerText()).trim();
  assert.equal(
    vocabulary.find(word => word.text === term)?.meaning,
    (await source.innerText()).trim(),
    'A saved Chinese term must use the English counterpart even when its shared chat previously translated the English term.'
  );
}

export async function verifyLegacyNote(reader: Page): Promise<void> {
  const url = new URL(reader.url());
  url.search = new URLSearchParams({ doc: 'pagedattention', page: '6' }).toString();
  await reader.goto(url.href);
  await reader.getByRole('button', { name: 'Bilingual', exact: true }).click();
  const block = reader.locator('#translated .pdf-translated-text[data-block-id="p6-b2"]');
  await block.waitFor();
  const card = reader.locator('#card');
  const offset = 12;
  const picked = await block.evaluate((node, at) => {
    document.getSelection()?.removeAllRanges();
    node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return node.firstChild!.textContent!.slice(at, at + 20);
  }, offset);
  const original = await card.locator('.selection-counterpart p').textContent();
  assert.ok(original && original.length > 180);
  const noteText = 'Check this earlier Chinese annotation against the paper.';
  await reader.evaluate(
    async ({ text, quote, selected, at }) => {
      const source = new URL(location.href);
      source.searchParams.set('anchor', 'p6-b2');
      source.searchParams.set('quote', quote.slice(0, 240));
      source.searchParams.set('targetQuote', selected);
      source.searchParams.set('targetOffset', String(at));
      const response = await fetch('../action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          op: 'note.save',
          payload: {
            docId: 'pagedattention',
            title: 'PagedAttention.pdf',
            page: 6,
            anchor: 'p6-b2',
            label: 'Page 6 · Paragraph 2',
            text,
            quote,
            context: selected,
            sourceUrl: source.href
          }
        })
      });
      if (!response.ok) {
        throw Error('Could not seed the earlier linked note.');
      }
    },
    { text: noteText, quote: original, selected: picked, at: offset }
  );
  await reader.reload();
  await block.evaluate((node, at) => {
    const range = document.createRange();
    range.setStart(node.firstChild!, at);
    range.setEnd(node.firstChild!, at + 20);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    node.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  }, offset);
  await openSelectionNotes(card, 1);
  await card.getByText(noteText, { exact: true }).waitFor();
  const aligned = await card.locator('.selection-counterpart p').textContent();
  assert.ok(
    aligned && aligned.length < original.length,
    'This edition must now align the chosen text to a narrower English passage.'
  );
  assert.equal(await card.getByRole('button', { name: 'Edit', exact: true }).count(), 1);
  assert.equal(await card.getByRole('textbox', { name: 'Your note' }).count(), 0);
}
