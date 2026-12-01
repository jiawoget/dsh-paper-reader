import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { action as rpcAction } from './reader.js';
import type { HostFixture } from '../host.js';

export const PDF_ID = 'pagedattention';
export const SOURCE_QUOTE = 'the mapping between logical';
export const TRANSLATED_QUOTE = '逻辑 KV 块';
export const FIGURE_QUOTE = 'Block table translation';
export const MARK_COMMENT = 'A block table is the indirection layer for the KV cache.';
export const MATCHED_NOTE = 'Read the distinction between logical and physical slots.';
export const READ_DRAFT = 'The reflowed passage has the same source as the PDF.';
export const DESKTOP = { width: 1440, height: 900 };
export const PHONE = { width: 390, height: 844 };

export function readerUrl(host: HostFixture, doc = PDF_ID, page = 6): string {
  return (
    host.origin +
    '/api/paper-reader/app/index.html?' +
    new URLSearchParams({ doc, page: String(page) })
  );
}

export function snapshot(
  page: Page,
  host: HostFixture,
  doc = PDF_ID,
  title = 'PagedAttention.pdf',
  number = 6
) {
  return rpcAction(page, host.origin, 'notebook.get', {
    docId: doc,
    title,
    sourceUrl: readerUrl(host, doc, number)
  });
}

export async function openDoc(
  page: Page,
  host: HostFixture,
  doc = PDF_ID,
  number = 6
): Promise<void> {
  await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
  await page.goto(readerUrl(host, doc, number));
  await page.locator('#loading').waitFor({ state: 'hidden' });
}

export function sourceRun(page: Page): Locator {
  return page
    .locator('#original .pdf-native-text [data-block-id="p6-b2"]')
    .filter({ hasText: SOURCE_QUOTE })
    .first();
}

export function translatedRun(page: Page): Locator {
  return page.locator('#translated .pdf-translated-text[data-block-id="p6-b2"]');
}

export function figureCaption(page: Page): Locator {
  return page
    .locator('#original .pdf-native-text [data-block-id="figure-6"]')
    .filter({ hasText: FIGURE_QUOTE })
    .first();
}

export async function selectPhrase(
  page: Page,
  run: Locator,
  phrase: string,
  touch = false
): Promise<void> {
  await run.scrollIntoViewIfNeeded();
  const points = await run.evaluate(
    (element, { phrase, touch }) => {
      const node = element.firstChild;
      if (!(node instanceof Text)) {
        throw Error('The selection fixture must be in a text node.');
      }
      const at = node.data.indexOf(phrase);
      if (at < 0) {
        throw Error('The selection fixture is missing: ' + phrase);
      }
      if (touch) {
        element.dispatchEvent(
          new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })
        );
        document.getSelection()!.setBaseAndExtent(node, at, node, at + phrase.length);
        element.dispatchEvent(
          new PointerEvent('pointercancel', { pointerType: 'touch', bubbles: true })
        );
        return;
      }
      const span = document.createRange();
      span.setStart(node, at);
      span.setEnd(node, at + phrase.length);
      const rects = [...span.getClientRects()].filter(rect => rect.width && rect.height);
      const start = rects[0];
      const end = rects.at(-1)!;
      return {
        start: { x: start.left + 0.2, y: start.top + start.height / 2 },
        end: { x: end.right - 0.2, y: end.top + end.height / 2 }
      };
    },
    { phrase, touch }
  );
  if (points) {
    await page.mouse.move(points.start.x, points.start.y);
    await page.mouse.down();
    await page.mouse.move(points.end.x, points.end.y, { steps: 12 });
    await page.mouse.up();
  }
  await page.locator('#card').waitFor();
  assert.equal(await page.evaluate(() => getSelection()?.toString().trim()), phrase);
}

export async function box(locator: Locator) {
  const result = await locator.boundingBox();
  assert.ok(result, 'An expected control or pane has no visible bounds.');
  return result;
}

export async function pose(
  page: Page,
  position: 'left' | 'right' | 'float' | 'sheet'
): Promise<void> {
  await page.locator('#reader[data-notebook-pose="' + position + '"]').waitFor();
  const rail = await box(page.locator('#rail'));
  const workspace = await box(page.locator('.workspace'));
  const reader = await box(page.locator('#reader'));
  if (position === 'left') {
    assert.ok(
      rail.x + rail.width <= workspace.x + 1,
      'The notebook must be to the left of the reading pane.'
    );
  }
  if (position === 'right') {
    assert.ok(
      workspace.x + workspace.width <= rail.x + 1,
      'The notebook must be to the right of the reading pane.'
    );
  }
  if (position === 'float' || position === 'sheet') {
    assert.ok(
      rail.x >= reader.x - 1 &&
        rail.y >= reader.y - 1 &&
        rail.x + rail.width <= reader.x + reader.width + 1 &&
        rail.y + rail.height <= reader.y + reader.height + 1,
      'The notebook must remain within the reader.'
    );
    assert.ok(
      rail.x < workspace.x + workspace.width && workspace.x < rail.x + rail.width,
      'The notebook must overlay the reading area.'
    );
  }
  if (position === 'sheet') {
    assert.ok(Math.abs(rail.y + rail.height - reader.y - reader.height) <= 2);
  }
}

export async function pageJump(page: Page, number: number): Promise<void> {
  await page.locator('#pageCount').click();
  const field = page.getByRole('spinbutton', { name: 'Page number' });
  await field.fill(String(number));
  await field.press('Enter');
  await page.waitForURL(url => url.searchParams.get('page') === String(number));
  await page.locator('#loading').waitFor({ state: 'hidden' });
}

export async function focused(locator: Locator): Promise<boolean> {
  return locator.evaluate(element => element === document.activeElement);
}

export async function hasVisibleSourceMark(page: Page, side = 'original'): Promise<void> {
  await page.waitForFunction(side => {
    const paper = document.getElementById('paperScroll')!.getBoundingClientRect();
    return [...document.getElementById(side)!.querySelectorAll('.pdf-quote-mark')].some(mark => {
      const { top, bottom, left, right, width } = mark.getBoundingClientRect();
      return (
        width > 0 &&
        top < paper.bottom &&
        bottom > paper.top &&
        left < paper.right &&
        right > paper.left
      );
    });
  }, side);
}

export async function makeCapture(host: HostFixture) {
  const directory = path.join(host.artifacts, 'reviews', 'notebook-scenarios');
  await mkdir(directory, { recursive: true });
  return (page: Page, name: string) =>
    page.screenshot({ path: path.join(directory, name + '.png') });
}
