import assert from 'node:assert/strict';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { parseBulkRefs } from '../../../src/server/citation-bulk.js';
import { assertMobilePanelTargets } from './dom-probes.js';
import { rpc } from './reader.js';
import type { HostFixture } from '../host.js';

export const APP_PATH = '/api/paper-reader/app/index.html';

async function removeFirstVocabRow(
  page: Page,
  panel: Locator,
  expectedRemaining: number
): Promise<void> {
  await panel
    .locator('.list-row')
    .first()
    .getByRole('button', { name: 'Remove', exact: true })
    .click();
  await page.waitForFunction(
    expected => document.querySelectorAll('#collections-panel .list-row').length === expected,
    expectedRemaining
  );
}

export async function verifyCollectionsAriaTablist(
  context: BrowserContext,
  page: Page,
  host: HostFixture
): Promise<void> {
  const sourceUrl = host.origin + APP_PATH + '?doc=pagedattention&page=6&anchor=p6-b2';
  for (const word of ['alpha-term', 'beta-term']) {
    const r = await rpc(context.request, host.origin, 'vocab.save', {
      docId: 'pagedattention',
      title:
        word === 'alpha-term'
          ? 'PagedAttention.pdf'
          : '2309_06180_Efficient_Memory_Management_PagedAttention_vLLM.pdf',
      page: 6,
      anchor: 'p6-b2',
      label: 'Page 6 · Paragraph 2',
      sourceUrl,
      text: word,
      meaning: word === 'alpha-term' ? 'Meaning for ' + word : '',
      context: 'Context for ' + word
    });
    assert.equal(r.status, 200);
  }
  const histRes = await rpc(context.request, host.origin, 'history.add', {
    docId: 'pagedattention',
    title: 'PagedAttention.pdf',
    page: 6,
    anchor: 'p6-b2',
    label: 'Page 6 · Paragraph 2',
    sourceUrl,
    text: 'alpha-term',
    meaning: 'History meaning',
    context: 'Context'
  });
  assert.equal(histRes.status, 200);

  await page.goto(host.origin + APP_PATH + '?doc=pagedattention&page=6', {
    waitUntil: 'domcontentloaded'
  });
  await page.locator('#loading').waitFor({ state: 'hidden' });

  await page.locator('#more').click();
  await page
    .locator('#menu')
    .getByRole('button', { name: 'Vocabulary and history', exact: true })
    .click();
  const dialog = page.locator('#dialog');
  await dialog.waitFor({ state: 'visible' });

  const tablist = dialog.getByRole('tablist');
  await tablist.waitFor();
  const vocabTab = dialog.getByRole('tab', { name: 'Vocabulary', exact: true });
  const historyTab = dialog.getByRole('tab', { name: 'History', exact: true });
  const panel = dialog.getByRole('tabpanel');
  await panel.waitFor();

  const panelId = await panel.getAttribute('id');
  const vocabId = await vocabTab.getAttribute('id');
  const historyId = await historyTab.getAttribute('id');
  assert.ok(panelId && vocabId && historyId);
  assert.equal(await vocabTab.getAttribute('aria-controls'), panelId);
  assert.equal(await historyTab.getAttribute('aria-controls'), panelId);
  assert.equal(await vocabTab.getAttribute('aria-selected'), 'true');
  assert.equal(await historyTab.getAttribute('aria-selected'), 'false');
  assert.equal(await vocabTab.getAttribute('tabindex'), '0');
  assert.equal(await historyTab.getAttribute('tabindex'), '-1');
  assert.equal(await panel.getAttribute('aria-labelledby'), vocabId);

  await vocabTab.focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await historyTab.getAttribute('aria-selected'), 'true');
  assert.equal(await historyTab.getAttribute('tabindex'), '0');
  assert.equal(await vocabTab.getAttribute('tabindex'), '-1');
  assert.equal(await panel.getAttribute('aria-labelledby'), historyId);
  assert.equal(await page.evaluate(() => document.activeElement?.id), historyId);

  await page.keyboard.press('ArrowRight');
  assert.equal(await vocabTab.getAttribute('aria-selected'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.id), vocabId);

  await page.keyboard.press('ArrowLeft');
  assert.equal(await historyTab.getAttribute('aria-selected'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.id), historyId);

  await page.keyboard.press('Home');
  assert.equal(await vocabTab.getAttribute('aria-selected'), 'true');
  await page.keyboard.press('End');
  assert.equal(await historyTab.getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Home');
  assert.equal(await vocabTab.getAttribute('aria-selected'), 'true');

  const search = dialog.getByRole('searchbox');
  await search.fill('alpha');
  assert.equal(await panel.locator('.list-row').count(), 1);
  await search.press('ArrowLeft');
  await search.press('ArrowRight');
  assert.equal(
    await vocabTab.getAttribute('aria-selected'),
    'true',
    'Arrow keys inside search input must not switch tabs.'
  );

  await historyTab.click();
  assert.equal(
    await search.inputValue(),
    'alpha',
    'Search query must persist across tab switches.'
  );
  assert.equal(await panel.locator('.list-row').count(), 1);
  await vocabTab.click();
  await search.fill('');
  assert.equal(await panel.locator('.list-row').count(), 2);
  assert.equal(await panel.locator('summary').count(), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await assertMobilePanelTargets(page, '#dialog');
  await page.setViewportSize({ width: 1440, height: 900 });

  await removeFirstVocabRow(page, panel, 1);
  const focusAfterFirstDelete = await page.evaluate(() => ({
    inDialog: Boolean(document.getElementById('dialog')?.contains(document.activeElement)),
    tag: document.activeElement?.tagName
  }));
  assert.equal(
    focusAfterFirstDelete.inDialog,
    true,
    'Focus must stay inside dialog after deleting a vocabulary item.'
  );
  assert.equal(focusAfterFirstDelete.tag, 'BUTTON');

  await removeFirstVocabRow(page, panel, 0);
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    vocabId,
    'Deleting last item must return focus to active tab.'
  );
  await page.locator('#closeDialog').click();
}

export async function verifySelectedExportAndReviewBatch(
  page: Page,
  dialog: Locator
): Promise<void> {
  await page.locator('#library').click();
  await dialog.waitFor({ state: 'visible' });
  await dialog.getByRole('tab', { name: 'On this device', exact: true }).click();
  await dialog.locator('.library-device-item').nth(2).waitFor({ state: 'visible' });
  const totalDocs = await dialog.locator('.library-device-item').count();
  const bulkDisc = dialog.locator('.library-bulk-disclosure');
  const expLabel = dialog.locator('.library-bulk-label');
  const expWrap = dialog.locator('.library-bulk-export');
  assert.equal(await bulkDisc.evaluate(e => (e as HTMLDetailsElement).open), false);
  await bulkDisc.locator('summary').click();
  assert.equal(await expLabel.innerText(), 'Export all');
  assert.equal(
    await expWrap.locator('button[data-format="bibtex"]').getAttribute('aria-label'),
    'Export all as BibTeX'
  );
  const checks = dialog.locator('.library-device-item .library-check');
  const pickedIds = [
    await checks.nth(0).getAttribute('data-doc-id'),
    await checks.nth(1).getAttribute('data-doc-id')
  ].filter((x): x is string => Boolean(x));
  assert.equal(pickedIds.length, 2);
  await checks.nth(0).click();
  await checks.nth(1).click();
  assert.equal(await expLabel.innerText(), 'Export selected (2)');

  const runExport = async (fmt: 'bibtex' | 'ris' | 'csv') => {
    const waitRes = page.waitForResponse(
      r =>
        r.url().endsWith('/api/paper-reader/action') &&
        (r.request().postDataJSON() as { op?: string } | null)?.op === 'library.exportRefs'
    );
    await expWrap.locator(`button[data-format="${fmt}"]`).click();
    const res = await waitRes;
    return {
      req: res.request().postDataJSON() as { payload?: { docIds?: string[] } },
      body: (await res.json()) as { count: number; content: string }
    };
  };
  for (const [fmt, lbl] of [
    ['bibtex', 'BibTeX'],
    ['ris', 'RIS'],
    ['csv', 'CSV']
  ] as const) {
    assert.equal(
      await expWrap.locator(`button[data-format="${fmt}"]`).getAttribute('aria-label'),
      `Export 2 selected items as ${lbl}`
    );
    const { req, body } = await runExport(fmt);
    assert.deepEqual(req.payload?.docIds, pickedIds);
    assert.equal(body.count, 2);
    assert.equal(parseBulkRefs(body.content, fmt).length, 2);
  }
  await page
    .locator('#toast')
    .filter({ hasText: 'Exported 2 selected items as CSV' })
    .waitFor({ state: 'visible' });
  await dialog.getByRole('tab', { name: 'Zotero', exact: true }).click();
  assert.equal(await expLabel.innerText(), 'Export all');
  await dialog.getByRole('tab', { name: 'On this device', exact: true }).click();
  await dialog.locator('.library-device-item').nth(2).waitFor({ state: 'visible' });
  await checks.nth(0).click();
  await checks.nth(1).click();
  await dialog.locator('.library-bulk-clear').click();
  assert.equal(await expLabel.innerText(), 'Export all');
  const fullExp = await runExport('bibtex');
  assert.equal(fullExp.req.payload?.docIds, undefined);
  assert.equal(fullExp.body.count, totalDocs);
  assert.equal(parseBulkRefs(fullExp.body.content, 'bibtex').length, totalDocs);

  await checks.nth(0).click();
  await checks.nth(1).click();
  await dialog.locator('.library-bulk-review-btn').click();
  await page.locator('.rt-batch-pill').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.rt-batch-label').innerText(), 'Selected batch (2)');
  await page.locator('.rt-step-btn[data-step="screening"]').click();
  assert.deepEqual(
    await page
      .locator('.rt-srow')
      .evaluateAll(els => els.map(e => (e as HTMLElement).dataset.docId ?? '').sort()),
    [...pickedIds].sort()
  );
  await page.locator('.rt-step-btn[data-step="extraction"]').click();
  await page.locator('.rt-seg-btn[data-extract-scope="all"]').click();
  assert.deepEqual(
    await page
      .locator('.rt-grid tbody tr')
      .evaluateAll(els => els.map(e => (e as HTMLElement).dataset.docId ?? '').sort()),
    [...pickedIds].sort()
  );
  await page.locator('.rt-batch-clear').click();
  await page.locator('.rt-batch-pill').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.rt-grid tbody tr').count(), totalDocs);
  await page.locator('.rw-collapse-btn').click();
}
