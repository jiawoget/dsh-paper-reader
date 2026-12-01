import assert from 'node:assert/strict';
import type { BrowserContext, Page } from '@playwright/test';
import type { Operations } from '../../../src/shared/types.js';
import { assertMobilePanelTargets, blockClipboard, restoreClipboard } from './dom-probes.js';
import { action as rpcAction, readDownload } from './reader.js';

export const FIRST_PIN = 'Figure 6: why does logical block zero map to physical block seven?';
export const HIGHLIGHT_COMMENT = 'Trace the mapping before comparing throughput.';

export async function waitLoaded(page: Page): Promise<void> {
  await page.locator('#loading').waitFor({ state: 'hidden' });
}

export async function verifyReadingPackAndBibRetry(
  ctx: BrowserContext,
  page: Page,
  origin: string,
  secondHref: string,
  marks: () => Promise<Operations['annotation.list'][1]['annotations']>,
  capture: (name: string) => Promise<void>
): Promise<void> {
  const reader = page.locator('#reader');
  const rail = page.locator('#rail');
  const marksTab = page.locator('#annotationsTab');
  assert.equal(
    await rail.getByRole('button', { name: 'Export to Obsidian', exact: true }).isVisible(),
    false
  );
  const packTip = rail.locator('.reading-pack-info');
  await packTip.waitFor({ state: 'visible' });
  assert.match(
    (await packTip.getAttribute('data-tip')) ?? '',
    /Standalone Markdown.*Obsidian vault/i
  );
  assert.match(
    (await rail
      .getByRole('button', { name: 'Copy Markdown', exact: true })
      .getAttribute('title')) ?? '',
    /Standalone Markdown/i
  );
  await packTip.click();
  assert.equal(await packTip.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Escape');
  assert.equal(await packTip.getAttribute('aria-expanded'), 'false');
  assert.equal(await rail.isVisible(), true);

  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const copiedPack = async (tab: '#notesTab' | '#annotationsTab') => {
    await page.locator(tab).click();
    await rail.getByRole('button', { name: 'Copy Markdown', exact: true }).click();
    await page
      .locator('#toast')
      .getByText('Markdown copied to clipboard.', { exact: true })
      .waitFor();
    return page.evaluate(() => navigator.clipboard.readText());
  };
  const fromMarks = await copiedPack('#annotationsTab');
  assert.ok(
    fromMarks.startsWith('---\n') &&
      fromMarks.includes('## Highlights & Page Notes') &&
      fromMarks.includes('### Page 6') &&
      fromMarks.includes('### Page 7')
  );
  assert.ok(fromMarks.includes(FIRST_PIN) && fromMarks.includes('Figure 8: trace the write'));
  assert.doesNotMatch(fromMarks, /localhost|127\.0\.0\.1|\/api\/paper-reader\/app\//);
  const fromNotes = await copiedPack('#notesTab');
  assert.equal(fromNotes, fromMarks);

  const [mdDownload] = await Promise.all([
    page.waitForEvent('download'),
    rail.getByRole('button', { name: 'Download .md', exact: true }).click()
  ]);
  const savedMd = await readDownload(mdDownload);
  assert.match(savedMd.filename, /^[a-z0-9]+\.md$/);
  assert.equal(savedMd.text, fromNotes);

  await blockClipboard(page);
  await rail.getByRole('button', { name: 'Copy Markdown', exact: true }).click();
  await page
    .locator('#toast')
    .getByText('Clipboard access was blocked. Use Download instead.', { exact: true })
    .waitFor();
  await restoreClipboard(page);

  const firstSaved = (await marks()).find(m => m.text === FIRST_PIN)!;
  await rpcAction(page, origin, 'annotation.delete', {
    docId: 'pagedattention',
    id: firstSaved.id,
    expectedUpdatedAt: firstSaved.updatedAt
  });
  await page.reload();
  await waitLoaded(page);
  await marksTab.click();
  const afterDelete = await copiedPack('#annotationsTab');
  assert.ok(!afterDelete.includes(FIRST_PIN) && afterDelete.includes('Figure 8: trace the write'));

  await verifyBibImportRetry(page);

  await page.locator('#parallel').click();
  assert.equal(await reader.getAttribute('data-notebook-pose'), 'left');
  await capture('Bilingual notes');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(secondHref);
  await waitLoaded(page);
  await page.locator('#mobileRail').click();
  await marksTab.click();
  await assertMobilePanelTargets(page, '#rail');
  await page.locator('#closeRail').click();
  await page.locator('#original .annotation-pin').first().click();
  await rail.getByRole('textbox', { name: 'Comment' }).waitFor();
  assert.equal(await reader.getAttribute('data-notebook-pose'), 'sheet');
  await capture('Mobile page note');
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    true
  );
}

async function verifyBibImportRetry(page: Page): Promise<void> {
  await page.locator('#library').click();
  const lib = page.getByRole('dialog');
  const bibFirst = '@article{b1, title={Receipt Alpha Paper}, year={2024}, doi={10.1000/rcpt.1}}';
  await lib.waitFor({ state: 'visible' });
  await lib.locator('.library-bulk-summary').click();
  const pickBib = async (name: string) => {
    const [p] = await Promise.all([
      page.waitForEvent('filechooser'),
      lib.getByRole('button', { name: 'Import .bib / .ris / .csv', exact: true }).click()
    ]);
    await p.setFiles({ name, mimeType: 'application/x-bibtex', buffer: Buffer.from(bibFirst) });
  };
  await pickBib('batch1.bib');
  await lib
    .locator('.library-import-row[data-import-status="imported"]')
    .filter({ hasText: 'Receipt Alpha Paper' })
    .waitFor({ state: 'visible' });

  let failOnce = true;
  await page.route('**/api/paper-reader/action', async route => {
    if (
      (route.request().postDataJSON() as { op?: string })?.op === 'library.importRefs' &&
      failOnce
    ) {
      failOnce = false;
      const data = (await (await route.fetch()).json()) as {
        created: number;
        existing: number;
        skipped: number;
        docs: unknown[];
        items: Record<string, unknown>[];
      };
      data.items.push({
        label: 'Flaky Retry Paper',
        status: 'failed',
        reason: 'Temporary storage error',
        entry: { title: 'Flaky Retry Paper', year: '2025', doi: '10.1000/rcpt.2' }
      });
      return route.fulfill({ status: 200, json: { ...data, skipped: data.skipped + 1 } });
    }
    return route.continue();
  });
  await pickBib('batch2.bib');
  await lib
    .locator('.library-import-row[data-import-status="duplicate"]')
    .filter({ hasText: 'Receipt Alpha Paper' })
    .waitFor({ state: 'visible' });
  const failedRow = lib
    .locator('.library-import-row[data-import-status="failed"]')
    .filter({ hasText: 'Flaky Retry Paper' });
  await failedRow.getByRole('button', { name: 'Retry', exact: true }).click();
  await lib
    .locator('.library-import-row[data-import-status="imported"]')
    .filter({ hasText: 'Flaky Retry Paper' })
    .waitFor({ state: 'visible' });
  await page.unroute('**/api/paper-reader/action');
  await page.keyboard.press('Escape');
  await lib.waitFor({ state: 'hidden' });
}
