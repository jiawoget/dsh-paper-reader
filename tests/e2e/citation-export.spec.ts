import type { Browser, Page } from '@playwright/test';
import type { DocumentInfo } from '../../src/shared/types.js';
import { PAGED_ATTENTION_AUTHORS } from '../helpers/fixtures.js';
import { expect, test, withPublisherHost } from './fixtures.js';
import {
  ARTICLE_URLS,
  copyCitationFormat,
  downloadCitationFormat,
  linkZoteroItem,
  openReferenceTab,
  openWebArticleViaLibrary,
  startAcademicPublisherFixture,
  waitSourcePdfReady
} from './helpers/citation-export.js';
import { blockClipboard, restoreClipboard } from './helpers/dom-probes.js';
import { startRichZoteroFixture } from './helpers/fixtures.js';
import { makePdf, readDownload } from './helpers/reader.js';

const ZOTERO_PRELOAD = new URL('./integration-zotero-preload.ts', import.meta.url).href;

function attachErrorListeners(
  tag: string,
  page: Page,
  isZoteroConfigured: () => boolean,
  pageErrors: string[],
  consoleErrors: string[]
): void {
  page.on('pageerror', error => pageErrors.push(`${tag}: ${error.message}`));
  page.on('response', response => {
    if (response.status() < 400) {
      return;
    }
    const url = response.url();
    if (url.endsWith('/favicon.ico')) {
      return;
    }
    const postData = response.request().postData() ?? '';
    const expectedDesktopProbe =
      !isZoteroConfigured() && response.status() === 503 && postData.includes('"op":"zotero.get"');
    if (!expectedDesktopProbe) {
      consoleErrors.push(`${tag}: HTTP ${response.status()} ${url} (${postData.slice(0, 120)})`);
    }
  });
  page.on('console', msg => {
    if (msg.type() !== 'error') {
      return;
    }
    const loc = msg.location().url;
    if (loc.endsWith('/favicon.ico')) {
      return;
    }
    if (
      !isZoteroConfigured() &&
      msg.text().includes('503 (Service Unavailable)') &&
      loc.endsWith('/api/paper-reader/action')
    ) {
      return;
    }
    consoleErrors.push(`${tag}: ${msg.text()} (${loc})`);
  });
}

async function verifyBundledAndSparseExports(page: Page, origin: string): Promise<void> {
  await openReferenceTab(page);

  const copiedBib = await copyCitationFormat(page, 'BibTeX', true);
  expect(copiedBib.startsWith('@inproceedings{kwon2023efficient,\n')).toBe(true);
  expect(copiedBib).toContain(
    '  title = {Efficient Memory Management for Large Language Model Serving with PagedAttention},'
  );
  expect(copiedBib).toContain(`  author = {${PAGED_ATTENTION_AUTHORS.join(' and ')}},`);
  expect(copiedBib).not.toContain('and others');
  expect(copiedBib).toContain('  year = {2023},');
  expect(copiedBib).toContain('  doi = {10.1145/3600006.3613165},');
  expect(copiedBib).toContain('  eprint = {2309.06180},');
  expect(copiedBib).toContain('  archivePrefix = {arXiv}');
  expect(copiedBib).not.toContain('undefined');

  const downloadedBib = await downloadCitationFormat(page, '.bib');
  expect(downloadedBib.filename).toBe('kwon2023efficient.bib');
  expect(downloadedBib.text).toBe(copiedBib);

  const copiedRis = await copyCitationFormat(page, 'RIS', true);
  expect(copiedRis.startsWith('TY  - CONF\n')).toBe(true);
  expect(copiedRis).toContain(
    'TI  - Efficient Memory Management for Large Language Model Serving with PagedAttention\n'
  );
  expect(copiedRis.split('\n').filter(l => l.startsWith('AU  - '))).toEqual(
    PAGED_ATTENTION_AUTHORS.map(a => `AU  - ${a}`)
  );
  expect(copiedRis).toContain('PY  - 2023\n');
  expect(copiedRis).toContain('DO  - 10.1145/3600006.3613165\n');
  expect(copiedRis).toContain('UR  - https://arxiv.org/abs/2309.06180\n');
  expect(copiedRis).toContain('N1  - arXiv:2309.06180\n');
  expect(copiedRis.endsWith('ER  - ')).toBe(true);
  expect(copiedRis).not.toContain('undefined');

  const downloadedRis = await downloadCitationFormat(page, '.ris');
  expect(downloadedRis.filename).toBe('kwon2023efficient.ris');
  expect(downloadedRis.text).toBe(copiedRis);

  await blockClipboard(page);
  await page.getByRole('button', { name: 'Copy RIS', exact: true }).click();
  await expect(
    page
      .locator('.citation-export-status')
      .filter({ hasText: 'Clipboard access was blocked. Use Download instead.' })
  ).toBeVisible();
  expect((await downloadCitationFormat(page, '.ris')).text).toBe(copiedRis);
  await restoreClipboard(page);

  const pdfBytes = await makePdf(page.context(), 'Scratch Notes', [
    'Undated local draft PDF for citation export testing.'
  ]);
  const importRes = await page
    .context()
    .request.post(origin + '/api/paper-reader/import-pdf?title=notes.pdf', {
      headers: { 'content-type': 'application/pdf' },
      data: pdfBytes
    });
  expect(importRes.status()).toBe(200);
  const importedNotes = (await importRes.json()) as { doc: DocumentInfo };
  expect(importedNotes.doc.title).toBe('notes.pdf');

  await page.goto(
    `${origin}/api/paper-reader/app/index.html?doc=${encodeURIComponent(importedNotes.doc.id)}`,
    { waitUntil: 'domcontentloaded' }
  );
  await waitSourcePdfReady(page);
  await openReferenceTab(page);

  const sparseBib = await copyCitationFormat(page, 'BibTeX');
  expect(sparseBib).toBe('@misc{notes,\n  title = {notes}\n}');
  const sparseRis = await copyCitationFormat(page, 'RIS');
  expect(sparseRis).toBe('TY  - GEN\nTI  - notes\nER  - ');
  expect((await downloadCitationFormat(page, '.bib')).filename).toBe('notes.bib');
}

async function verifyZoteroWebArticlesAndMetadataEdit(
  page: Page,
  zotero: Awaited<ReturnType<typeof startRichZoteroFixture>>,
  publisher: Awaited<ReturnType<typeof startAcademicPublisherFixture>>,
  markZoteroConfigured: () => void
): Promise<void> {
  await page.getByRole('button', { name: 'Connection settings', exact: true }).click();
  const settings = page.getByRole('dialog');
  await expect(settings).toBeVisible();
  await settings.getByRole('combobox', { name: /Zotero connection/ }).selectOption('web');
  await settings.getByRole('combobox', { name: /Library type/ }).selectOption('group');
  await settings.getByLabel('Zotero library ID').fill(zotero.libraryId);
  await settings.getByLabel('Zotero API key').fill(zotero.credential);
  await settings.getByRole('button', { name: 'Save connections', exact: true }).click();
  await expect(settings).toBeHidden();
  markZoteroConfigured();

  await linkZoteroItem(page, 'Analytical', zotero.richItem.data.title);
  const enrichedBib = await copyCitationFormat(page, 'BibTeX');
  expect(enrichedBib.startsWith('@article{lovelace2024analytical,\n')).toBe(true);
  expect(enrichedBib).toContain('  title = {Analytical Engine Memory Tables},');
  expect(enrichedBib).toContain('  author = {Ada Lovelace and Charles Babbage},');
  expect(enrichedBib).toContain('  year = {2024},');
  expect(enrichedBib).toContain('  doi = {10.1000/zotero.2024.42},');
  expect(enrichedBib).toContain('  url = {https://journal.example.org/analytical-engine}');

  const enrichedRis = await downloadCitationFormat(page, '.ris');
  expect(enrichedRis.filename).toBe('lovelace2024analytical.ris');
  expect(enrichedRis.text.startsWith('TY  - JOUR\n')).toBe(true);
  expect(enrichedRis.text).toContain('AU  - Ada Lovelace\nAU  - Charles Babbage\n');
  expect(enrichedRis.text).toContain('PY  - 2024\n');
  expect(enrichedRis.text).toContain('DO  - 10.1000/zotero.2024.42\n');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitSourcePdfReady(page);
  await openReferenceTab(page);
  await expect(
    page.locator('#railBody').getByText('Linked reference', { exact: true })
  ).toBeVisible();
  expect(await copyCitationFormat(page, 'BibTeX')).toBe(enrichedBib);

  await openWebArticleViaLibrary(page, ARTICLE_URLS.academic);
  await openReferenceTab(page);
  expect((await page.locator('#railBody').textContent()) ?? '').not.toContain('undefined');
  const webBib = await copyCitationFormat(page, 'BibTeX');
  expect(webBib.startsWith('@article{smith2024structured,\n')).toBe(true);
  expect(webBib).toContain('  author = {Smith, Alice and Doe, Bob},');
  expect(webBib).toContain('  journal = {Journal of Machine Reading},');
  expect(webBib).toContain('  publisher = {Academic Press},');
  expect(webBib).toContain('  year = {2024},');
  expect(webBib).toContain('  doi = {10.1000/jmr.2024.09},');

  const webRisLines = (await copyCitationFormat(page, 'RIS')).split('\n');
  expect(webRisLines[0]).toBe('TY  - JOUR');
  for (const expectedLine of [
    'AU  - Smith, Alice',
    'AU  - Doe, Bob',
    'JO  - Journal of Machine Reading',
    'PB  - Academic Press',
    'PY  - 2024',
    'DO  - 10.1000/jmr.2024.09'
  ]) {
    expect(webRisLines).toContain(expectedLine);
  }
  expect(webRisLines.filter(line => line === 'ER  - ')).toHaveLength(1);
  expect(webRisLines.at(-1)).toBe('ER  - ');
  expect(
    webRisLines.some(
      line =>
        line.startsWith('AB  - First line of summary.') && line.includes('Second line of summary.')
    )
  ).toBe(true);

  await openWebArticleViaLibrary(page, ARTICLE_URLS.nonAscii);
  await openReferenceTab(page);
  const cjkBib = await copyCitationFormat(page, 'BibTeX');
  for (const escaped of ['100\\%', '\\&', '\\_', '\\#1', '\\textbraceright{}']) {
    expect(cjkBib).toContain(escaped);
  }
  expect((await downloadCitationFormat(page, '.bib')).filename).toMatch(/^[a-z0-9]+\.bib$/);
  expect((await downloadCitationFormat(page, '.ris')).filename).toMatch(/^[a-z0-9]+\.ris$/);

  await openWebArticleViaLibrary(page, ARTICLE_URLS.localMerge);
  await openReferenceTab(page);
  await linkZoteroItem(page, 'Without DOI', zotero.partialItem.data.title);
  const mergedBib = await copyCitationFormat(page, 'BibTeX');
  expect(mergedBib).toContain('  title = {Zotero Refined Title Without DOI},');
  expect(mergedBib).toContain('  author = {Grace Hopper},');
  expect(mergedBib).toContain('  year = {2025},');
  expect(mergedBib).toContain('  doi = {10.1000/local.doi},');
  expect(mergedBib).toContain(`  url = {${ARTICLE_URLS.localMerge}}`);
  const mergedRis = await copyCitationFormat(page, 'RIS');
  expect(mergedRis).toContain('DO  - 10.1000/local.doi\n');
  expect(mergedRis).toContain(`UR  - ${ARTICLE_URLS.localMerge}\n`);

  publisher.setArxivPdf(
    await makePdf(page.context(), 'Smart Intake ArXiv Paper', ['ArXiv intake PDF body.'])
  );
  await page.locator('#library').click();
  const intake = page.getByRole('dialog');
  await intake.getByRole('button', { name: 'Open web page', exact: true }).click();
  await intake.locator('#library-url').fill('2401.12345');
  await intake.getByRole('button', { name: 'Import paper', exact: true }).click();
  await expect(intake).toBeHidden();
  await waitSourcePdfReady(page);
  await openReferenceTab(page);
  await page.locator('.citation-preview-toggle').click();
  await expect(
    page.locator('.citation-preview-code').filter({ hasText: 'eprint = {2401.12345}' })
  ).toBeVisible();
  await page
    .locator('.citation-preview-tabs')
    .getByRole('tab', { name: 'RIS', exact: true })
    .click();
  await expect(
    page.locator('.citation-preview-code').filter({ hasText: 'N1  - arXiv:2401.12345' })
  ).toBeVisible();

  await page.getByRole('button', { name: 'Edit metadata', exact: true }).click();
  const inputs = page.locator('.ref-meta-form input');
  await expect(inputs.nth(0)).toBeFocused();
  await inputs.nth(1).fill('Turing et al.');
  await expect(page.locator('.citation-export-warning')).toBeVisible();
  for (const [i, val] of [
    'Refined ArXiv Title',
    'Turing, Alan; Church, Alonzo',
    'SOSP',
    '2025',
    '10.1145/2401.12345'
  ].entries()) {
    await inputs.nth(i).fill(val);
  }
  await expect(page.locator('.citation-export-warning')).toBeHidden();
  await expect(
    page.locator('.citation-preview-code').filter({ hasText: 'TI  - Refined ArXiv Title' })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Save metadata', exact: true }).click();
  await expect(page.locator('#toast').filter({ hasText: 'Metadata updated.' })).toBeVisible();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitSourcePdfReady(page);
  await openReferenceTab(page);
  await expect(
    page.locator('#railBody h1').filter({ hasText: 'Refined ArXiv Title' })
  ).toBeVisible();

  const metaPdf = await makePdf(page.context(), 'Local Meta Extract', [
    'Preprint arXiv:2402.54321 and doi:10.1145/9999.1 body text.'
  ]);
  await page.locator('#library').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('dialog').getByRole('button', { name: 'Open file', exact: true }).click()
  ]);
  await chooser.setFiles({ name: 'local-meta.pdf', mimeType: 'application/pdf', buffer: metaPdf });
  await expect(page.getByRole('dialog')).toBeHidden();
  await waitSourcePdfReady(page);
  await openReferenceTab(page);
  await page.locator('.citation-preview-toggle').click();
  await expect(
    page.locator('.citation-preview-code').filter({ hasText: '10.1145/9999.1' })
  ).toBeVisible();
}

async function verifyZhLocaleExport(
  browser: Browser,
  authenticatedUrl: string,
  origin: string,
  isZoteroConfigured: () => boolean,
  pageErrors: string[],
  consoleErrors: string[]
): Promise<void> {
  const zhContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    acceptDownloads: true,
    permissions: ['clipboard-read', 'clipboard-write']
  });
  try {
    const zhPage = await zhContext.newPage();
    zhPage.setDefaultTimeout(12_000);
    attachErrorListeners('zh-CN', zhPage, isZoteroConfigured, pageErrors, consoleErrors);
    await zhPage.goto(authenticatedUrl, { waitUntil: 'domcontentloaded' });
    await zhPage.goto(origin + '/api/paper-reader/app/index.html', {
      waitUntil: 'domcontentloaded'
    });
    await waitSourcePdfReady(zhPage);
    await openReferenceTab(zhPage);

    await expect(zhPage.locator('#refsTab')).toHaveText('文献');
    await expect(
      zhPage.locator('.citation-export h3').filter({ hasText: '导出引文' })
    ).toBeVisible();
    await zhPage.getByRole('button', { name: '复制 BibTeX', exact: true }).click();
    await expect(
      zhPage.locator('.citation-export-status').filter({ hasText: 'BibTeX 已复制到剪贴板。' })
    ).toBeVisible();
    await zhPage.getByRole('button', { name: '复制 RIS', exact: true }).click();
    await expect(
      zhPage.locator('.citation-export-status').filter({ hasText: 'RIS 已复制到剪贴板。' })
    ).toBeVisible();
    const [zhDownload] = await Promise.all([
      zhPage.waitForEvent('download'),
      zhPage.getByRole('button', { name: '下载 .bib', exact: true }).click()
    ]);
    expect((await readDownload(zhDownload)).filename).toBe('kwon2023efficient.bib');
    await expect(
      zhPage
        .locator('.citation-export-status')
        .filter({ hasText: '已下载 kwon2023efficient.bib。' })
    ).toBeVisible();
  } finally {
    await zhContext.close();
  }
}

test('exports BibTeX and RIS across bundled PDFs, Zotero enrichment, academic web pages, metadata editing, and zh-CN', async ({
  browser
}) => {
  test.setTimeout(120_000);
  const publisher = await startAcademicPublisherFixture();
  const zotero = await startRichZoteroFixture({
    libraryId: '884421',
    collectionName: 'Citation Export Tests',
    includePartial: true
  });
  try {
    await withPublisherHost(
      {
        logPrefix: 'paper-reader-citation-pub',
        publisherOrigin: publisher.origin,
        extraPreloads: [ZOTERO_PRELOAD],
        extraEnv: { READER_TEST_ZOTERO_ORIGIN: zotero.origin }
      },
      async host => {
        const pageErrors: string[] = [];
        const consoleErrors: string[] = [];
        let zoteroConfigured = false;
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          locale: 'en-US',
          acceptDownloads: true,
          permissions: ['clipboard-read', 'clipboard-write']
        });
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(12_000);
          attachErrorListeners('en-US', page, () => zoteroConfigured, pageErrors, consoleErrors);
          await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
          await page.goto(host.origin + '/api/paper-reader/app/index.html', {
            waitUntil: 'domcontentloaded'
          });
          await waitSourcePdfReady(page);

          await verifyBundledAndSparseExports(page, host.origin);
          await verifyZoteroWebArticlesAndMetadataEdit(page, zotero, publisher, () => {
            zoteroConfigured = true;
          });
        } finally {
          await context.close();
        }
        await verifyZhLocaleExport(
          browser,
          host.authenticatedUrl,
          host.origin,
          () => zoteroConfigured,
          pageErrors,
          consoleErrors
        );
        expect(pageErrors).toEqual([]);
        expect(consoleErrors).toEqual([]);
      }
    );
  } finally {
    await zotero.close();
    await publisher.close();
  }
});
