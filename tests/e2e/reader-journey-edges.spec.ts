import { open } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { expect, test } from './fixtures.js';
import { requireBox } from './helpers/pdf-reader.js';
import { cardMoreAction, selectPdfTextRun } from './helpers/reader.js';
import {
  createJourneyEdgeFixtureFiles,
  startVisionFixture,
  VISION_ANSWER
} from './helpers/reader-journey-edges.js';

const TWIN = 'Edition.pdf';
const SCAN = 'Scan.pdf';
const OVERSIZED_BYTES = 80 * 1024 * 1024 + 1;
type FixtureFiles = Awaited<ReturnType<typeof createJourneyEdgeFixtureFiles>>;

async function openLibraryTab(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Open library', exact: true }).click();
  await page.getByRole('tab', { name: 'On this device' }).click();
  await expect(page.locator('#dialog[open] .doc-row').first()).toBeVisible();
}

async function chooseFile(
  page: Page,
  file: string | { name: string; buffer: Buffer }
): Promise<void> {
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open file', exact: true }).click();
  await (
    await choosing
  ).setFiles(typeof file === 'string' ? file : { ...file, mimeType: 'application/pdf' });
}

async function waitPdfLoaded(page: Page): Promise<void> {
  await expect(page.locator('#dialog')).toBeHidden();
  await expect(page.locator('#original canvas.pdf-raster').first()).toBeVisible();
  await expect(page.locator('#loading')).toBeHidden();
}

async function verifyImports(page: Page, files: FixtureFiles, scratch: string): Promise<void> {
  const oversized = path.join(scratch, 'Oversized.pdf');
  const handle = await open(oversized, 'w');
  try {
    await handle.write(files.first);
    await handle.truncate(OVERSIZED_BYTES);
  } finally {
    await handle.close();
  }
  let posts = 0;
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/import-pdf')) {
      posts++;
    }
  });
  await openLibraryTab(page);
  await chooseFile(page, { name: 'Broken.pdf', buffer: Buffer.from('Broken research paper') });
  await expect(page.locator('#toast').filter({ hasText: /Invalid PDF/i })).toBeVisible();
  await chooseFile(page, oversized);
  await expect(
    page.locator('#toast').filter({ hasText: 'Choose a PDF of up to 80 MB.' })
  ).toBeVisible();
  expect(posts).toBe(0);
  await expect(page.locator('#pageCount')).toHaveText('6 / 16');
  expect(await page.locator('#dialog[open] .doc-row').count()).toBe(1);

  await chooseFile(page, { name: TWIN, buffer: files.first });
  await waitPdfLoaded(page);
  const idA = new URL(page.url()).searchParams.get('doc');
  await expect(
    page.locator('#original .pdf-native-text').getByText('First edition', { exact: true })
  ).toBeVisible();
  await openLibraryTab(page);
  await chooseFile(page, { name: TWIN, buffer: files.second });
  await waitPdfLoaded(page);
  const idB = new URL(page.url()).searchParams.get('doc');
  expect(idA && idB && idA !== idB).toBe(true);
  await expect(
    page.locator('#original .pdf-native-text').getByText('Second edition', { exact: true })
  ).toBeVisible();
  await openLibraryTab(page);
  const rows = page.locator('#dialog .doc-row').filter({ hasText: TWIN });
  expect(await rows.count()).toBe(2);
  for (const [id, heading] of [
    [idA, 'First edition'],
    [idB, 'Second edition'],
    [idA, 'First edition']
  ]) {
    if (!(await page.locator('#dialog').isVisible())) {
      await openLibraryTab(page);
    }
    await rows.filter({ hasNotText: 'Open' }).click();
    await waitPdfLoaded(page);
    expect(new URL(page.url()).searchParams.get('doc')).toBe(id);
    await expect(
      page.locator('#original .pdf-native-text').getByText(heading!, { exact: true })
    ).toBeVisible();
  }
  expect(posts).toBe(2);
}

async function verifyMissingCitation(page: Page): Promise<void> {
  const original = page.locator('#original');
  const match = original.getByRole('button', { name: 'Reference 1', exact: true }).first();
  await match.focus();
  await match.press('Enter');
  const tip = page.locator('.citation-preview');
  await expect(tip.getByText(/A named reference/)).toBeVisible();
  await match.press('Escape');
  await expect(tip).toBeHidden();

  const missing = original.getByRole('button', { name: 'Reference 7', exact: true }).first();
  await missing.scrollIntoViewIfNeeded();
  await page.locator('#paperScroll').evaluate(node => {
    node.scrollTop = Math.min(node.scrollHeight - node.clientHeight, 90);
  });
  const position = () =>
    page.locator('#paperScroll').evaluate(node => [node.scrollLeft, node.scrollTop]);
  const before = await position();
  expect(before[1]).toBeGreaterThan(0);
  const url = page.url();
  await missing.focus();
  expect(await position()).toEqual(before);
  await missing.press('Enter');
  await expect(tip.getByText('No matching bibliography entry.')).toBeVisible();
  await missing.press('Escape');
  await expect(tip).toBeHidden();
  expect(page.url()).toBe(url);
  expect(await position()).toEqual(before);
  await expect(missing).toBeFocused();
}

async function verifyScannedPdfAndVisionRetry(
  page: Page,
  raster: Buffer,
  model: Awaited<ReturnType<typeof startVisionFixture>>
): Promise<void> {
  await openLibraryTab(page);
  await chooseFile(page, { name: SCAN, buffer: raster });
  await waitPdfLoaded(page);
  expect(await page.locator('#original .pdf-native-text').innerText()).toBe('');
  await page.locator('#parallel').click();
  await expect(page.getByText(/This page has no selectable text/)).toBeVisible();
  await page.locator('#originalMode').click();

  const whole = page.locator('.paper-chat');
  const wholeToggle = whole.getByRole('button', { name: 'Paper chat', exact: true });
  await wholeToggle.click();
  const wholeInput = whole.getByRole('textbox');
  await wholeInput.fill('What does this paper say?');
  await wholeInput.press('Enter');
  await expect(whole.getByText(/This document has no searchable text.*OCR/)).toBeVisible();
  expect(model.model.otherCalls + model.observations.length).toBe(0);
  expect(await whole.locator('.paper-answer').count()).toBe(0);
  await wholeToggle.click();

  await page.locator('#captureRegion').click();
  await expect(page.locator('.pdf-capture-surface')).toBeVisible();
  const box = await requireBox(page.locator('#original canvas.pdf-raster'));
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.36, { steps: 10 });
  await page.mouse.up();
  await page
    .locator('.pdf-capture-actions')
    .getByRole('button', { name: 'Ask', exact: true })
    .click();

  const passage = page.locator('#card .selection-chat');
  const question = 'What colors are visible inside this crop?';
  const field = passage.getByRole('textbox');
  await field.fill(question);
  await field.press('Enter');
  const problem = passage.getByRole('alert');
  await expect(problem.getByText(/no extractable text|框内没有可提取的文字/)).toBeVisible();
  expect(await passage.locator('.selection-answer').count()).toBe(0);

  model.model.images = true;
  await problem.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(
    passage.locator('.selection-answer').getByText(VISION_ANSWER, { exact: true })
  ).toBeVisible();
  expect(await passage.locator('.selection-answer').count()).toBe(1);
  expect(model.observations).toHaveLength(2);
  expect(model.model.otherCalls).toBe(0);
  const [first, second] = model.observations;
  expect(first.bytes).toEqual(second.bytes);
  expect(second.regionText).toBe('');
  expect(second.question).toBe(question);

  const { data, info } = await sharp(second.bytes)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let red = 0;
  let blue = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] > 190 && data[i + 1] < 55 && data[i + 2] < 55) {
      red++;
    }
    if (data[i] < 40 && data[i + 1] > 60 && data[i + 2] > 140) {
      blue++;
    }
  }
  const pixels = info.width * info.height;
  expect(red / pixels).toBeGreaterThan(0.12);
  expect(blue / pixels).toBeGreaterThan(0.45);
}

async function verifyVocabularyBatchAndIntake(
  page: Page,
  files: FixtureFiles,
  origin: string
): Promise<void> {
  await openLibraryTab(page);
  const twins = page.locator('#dialog .doc-row').filter({ hasText: TWIN });
  const names = await twins.allTextContents();
  expect(names).toHaveLength(2);
  expect(names[0]).not.toBe(names[1]);
  expect(names.some(name => name.includes('1 page'))).toBe(true);
  expect(names.some(name => name.includes('2 pages'))).toBe(true);

  await page.locator('#dialog .doc-row').filter({ hasText: 'PagedAttention.pdf' }).click();
  await waitPdfLoaded(page);
  await page.getByRole('button', { name: 'Bilingual', exact: true }).click();
  await expect(
    page.locator('#translated .pdf-translated-text[data-block-id="p6-b2"]')
  ).toBeVisible();
  await selectPdfTextRun(page, /^block tables$/i);
  await expect(page.locator('#card')).toBeVisible();
  await cardMoreAction(page.locator('#card'), 'Save word');
  await expect(page.getByText('Saved to vocabulary.', { exact: true })).toBeVisible();
  await page.locator('#more').click();
  await page.getByRole('button', { name: 'Vocabulary and history', exact: true }).click();
  const modal = page.locator('#dialog');
  const query = modal.getByRole('searchbox');
  await query.fill('a missing test word');
  await expect(modal.getByText('No matching entries.')).toBeVisible();
  await query.fill('block tables');
  const row = modal.locator('.list-row').filter({ hasText: /block tables/i });
  expect(await row.count()).toBe(1);
  await row.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(modal.getByText('No matching entries.')).toBeVisible();
  await modal.getByRole('tab', { name: 'History', exact: true }).click();
  await query.fill('block tables');
  expect(await row.count()).toBe(1);
  await row.getByRole('button', { name: 'PagedAttention.pdf', exact: true }).click();
  await waitPdfLoaded(page);
  await expect(page.locator('#original .pdf-quote-mark').first()).toBeVisible();
  expect(new URL(page.url()).searchParams.get('anchor')).toBe('p6-b2');
  expect(new URL(page.url()).searchParams.get('page')).toBe('6');

  let posts = 0;
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/import-pdf')) {
      posts++;
    }
  });
  await openLibraryTab(page);
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open file', exact: true }).click();
  await (
    await choosing
  ).setFiles([
    { name: 'BatchA.pdf', mimeType: 'application/pdf', buffer: files.first },
    { name: 'skip.txt', mimeType: 'text/plain', buffer: Buffer.from('not a pdf') },
    { name: 'BatchB.pdf', mimeType: 'application/pdf', buffer: files.second }
  ]);
  const batchRow = (status: string, text: string) =>
    page.locator(`#dialog[open] .library-import-row[data-import-status="${status}"]`).filter({
      hasText: text
    });
  await expect(
    page.locator('#toast').filter({ hasText: /2 already in library; 1 failed \(skip\.txt\)\./ })
  ).toBeVisible();
  await expect(batchRow('duplicate', 'BatchA.pdf')).toBeVisible();
  await expect(
    batchRow('failed', 'skip.txt').getByRole('button', { name: 'Retry', exact: true })
  ).toBeVisible();
  await expect(batchRow('duplicate', 'BatchB.pdf')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#dialog')).toBeHidden();
  expect(posts).toBe(2);

  await page.evaluate(bytes => {
    const dt = new DataTransfer();
    const target = document.getElementById('reader')!;
    dt.items.add(new File([new Uint8Array(bytes)], 'DropC.pdf', { type: 'application/pdf' }));
    dt.items.add(new File(['bad'], 'drop.txt', { type: 'text/plain' }));
    for (const type of ['dragenter', 'drop']) {
      target.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt })
      );
    }
  }, Array.from(files.first));
  await expect(
    page.locator('#toast').filter({ hasText: /Imported 1 PDF; 1 failed \(drop\.txt\)\./ })
  ).toBeVisible();
  expect(posts).toBe(3);

  await page.goto(origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6');
  await waitPdfLoaded(page);
  const banner = page.locator('#sampleBanner');
  await expect(banner).toBeVisible();
  await expect(banner.locator('.sample-badge')).toHaveText('Sample');
  const directChooser = page.waitForEvent('filechooser');
  await banner.getByRole('button', { name: 'Open my PDF', exact: true }).click();
  await (
    await directChooser
  ).setFiles({ name: 'Direct.pdf', mimeType: 'application/pdf', buffer: files.first });
  await expect(banner).toBeHidden();
  await waitPdfLoaded(page);
  const directDocId = new URL(page.url()).searchParams.get('doc')!;
  expect(directDocId).not.toBe('pagedattention');

  await openLibraryTab(page);
  await page.locator('#dialog .doc-row').filter({ hasText: 'PagedAttention.pdf' }).click();
  await waitPdfLoaded(page);
  await expect(banner).toBeVisible();
  await openLibraryTab(page);
  await page.getByRole('button', { name: 'Open web page', exact: true }).click();
  const input = page.locator('#library-url');
  const preview = page.locator('.library-intake-preview');
  const cases = [
    ['2205.14135', 'arxiv-id', 'arXiv ID', 'HTML · PDF fallback', 'html'],
    [
      'https://arxiv.org/abs/1706.03762',
      'arxiv-abs',
      'arXiv abstract',
      'HTML · PDF fallback',
      'html'
    ],
    ['https://arxiv.org/pdf/2205.14135', 'arxiv-pdf', 'Direct PDF', 'PDF', 'pdf'],
    ['10.1371/journal.pone.0000308', 'doi', 'DOI', 'PDF · HTML fallback', '']
  ] as const;
  for (const [value, kind, chip, hint, pressed] of cases) {
    await input.fill(value);
    await expect(preview).toHaveAttribute('data-intake-kind', kind);
    await expect(preview.locator('.intake-kind-chip')).toHaveText(chip);
    await expect(preview.locator('.intake-carrier-hint')).toHaveText(hint);
    expect(await page.locator('.library-arxiv-fmt').isVisible()).toBe(Boolean(pressed));
    if (pressed) {
      await expect(
        page.locator(`.library-arxiv-fmt .arxiv-fmt-btn[data-format="${pressed}"]`)
      ).toHaveAttribute('aria-pressed', 'true');
    }
  }

  await page.route('**/api/paper-reader/action', async route => {
    if ((route.request().postDataJSON() as { op?: string }).op !== 'web.open') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        doc: { id: directDocId, kind: 'pdf', title: 'Direct.pdf', defaultPage: 1 },
        intake: {
          inputKind: 'arxiv-id',
          preferred: 'html',
          acquired: 'pdf',
          fallback: 'arxiv-html-unavailable'
        }
      })
    });
  });
  try {
    await input.fill('2205.14135');
    await page.locator('#library-url-form button[type="submit"]').click();
    await waitPdfLoaded(page);
    await expect(
      page.locator('#toast').filter({ hasText: 'arXiv ID · HTML unavailable → PDF' })
    ).toBeVisible();
    await expect(banner).toBeHidden();
  } finally {
    await page.unroute('**/api/paper-reader/action');
  }
}

test('handles invalid/oversized/duplicate imports, missing citations, scanned PDFs, vocabulary/history, drag-drop, and smart intake', async ({
  browser,
  dshHost
}) => {
  const model = await startVisionFixture();
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1440, height: 900 }
  });
  try {
    const files = await createJourneyEdgeFixtureFiles(context);
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    await page.goto(dshHost.authenticatedUrl);
    const configured = await context.request.post(dshHost.origin + '/api/paper-reader/action', {
      data: { op: 'settings.save', payload: { baseUrl: model.url, model: 'local-test-image' } }
    });
    expect(configured.ok()).toBe(true);
    await page.goto(dshHost.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6');
    await waitPdfLoaded(page);

    await verifyImports(page, files, dshHost.scratch);
    await verifyMissingCitation(page);
    await verifyScannedPdfAndVisionRetry(page, files.raster, model);
    await verifyVocabularyBatchAndIntake(page, files, dshHost.origin);
  } finally {
    await context.close();
    await model.close();
  }
});
