import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { expect, type Page } from '@playwright/test';
import { closeServer } from './fixtures.js';
import { readDownload } from './reader.js';

export const ARTICLE_URLS = {
  academic: 'https://research.google/pubs/citation-fixture/',
  localMerge: 'https://research.google/pubs/local-merge-fixture/',
  nonAscii: 'https://research.google/pubs/non-ascii-fixture/'
};

export function startAcademicPublisherFixture() {
  const pages = new Map<string, string>([
    [
      '/pubs/citation-fixture/',
      `<!doctype html><html><head>
        <meta charset="utf-8">
        <title>Academic Fixture Site</title>
        <meta name="citation_title" content="Structured Memory Hierarchies for Long-Context Serving">
        <meta name="citation_author" content="Smith, Alice">
        <meta name="citation_author" content="Doe, Bob">
        <meta name="citation_journal_title" content="Journal of Machine Reading">
        <meta name="citation_publication_date" content="2024/05/12">
        <meta name="citation_publisher" content="Academic Press">
        <meta name="citation_doi" content="10.1000/jmr.2024.09">
        <meta name="description" content="First line of summary.&#10;ER  - &#10;Second line of summary.">
      </head><body><article>
        <h1>Structured Memory Hierarchies for Long-Context Serving</h1>
        <p>This fixture article verifies academic meta tag extraction into BibTeX and RIS citation exports.</p>
      </article></body></html>`
    ],
    [
      '/pubs/local-merge-fixture/',
      `<!doctype html><html><head>
        <meta charset="utf-8">
        <title>Local Merge Fixture</title>
        <meta name="citation_title" content="Local Metadata Preservation Paper">
        <meta name="citation_author" content="Local Author">
        <meta name="citation_journal_title" content="Systems Review">
        <meta name="citation_publication_date" content="2023">
        <meta name="citation_doi" content="10.1000/local.doi">
      </head><body><article>
        <h1>Local Metadata Preservation Paper</h1>
        <p>This fixture carries a local DOI and URL that a partial Zotero item must not clobber.</p>
      </article></body></html>`
    ],
    [
      '/pubs/non-ascii-fixture/',
      `<!doctype html><html><head>
        <meta charset="utf-8">
        <title>中文文献测试</title>
        <meta name="citation_title" content="大语言模型 100% 推理 &amp; 缓存_优化 #1 }">
        <meta name="citation_author" content="张三">
        <meta name="citation_author" content="李四">
        <meta name="citation_publication_date" content="2025">
      </head><body><article>
        <h1>大语言模型 100% 推理 &amp; 缓存_优化 #1 }</h1>
        <p>用于验证中文标题、作者与 LaTeX 特殊字符转义及 ASCII 引文键生成。</p>
      </article></body></html>`
    ],
    [
      '/abs/2401.12345',
      `<!doctype html><html><head><meta charset="utf-8"><meta name="citation_title" content="Smart Intake ArXiv Paper"><meta name="citation_author" content="Turing, Alan"><meta name="citation_date" content="2024/01/15"></head><body><article><p>ArXiv abstract body.</p></article></body></html>`
    ]
  ]);
  let arxivPdf: Buffer = Buffer.alloc(0);

  return new Promise<{
    origin: string;
    setArxivPdf: (b: Buffer) => void;
    close: () => Promise<void>;
  }>((resolve, reject) => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/pdf/2401.12345.pdf' && arxivPdf.length) {
        res.writeHead(200, { 'content-type': 'application/pdf' }).end(arxivPdf);
        return;
      }
      const html = pages.get(url.pathname);
      if (!html) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Publisher fixture failed to bind a loopback port.'));
        return;
      }
      resolve({
        origin: 'http://127.0.0.1:' + address.port,
        setArxivPdf: (b: Buffer) => {
          arxivPdf = b;
        },
        close: () => closeServer(server)
      });
    });
  });
}

export async function openReferenceTab(page: Page): Promise<void> {
  if (!(await page.locator('#rail').isVisible())) {
    await page.locator('#mobileRail').click();
    await expect(page.locator('#rail')).toBeVisible();
  }
  await page.locator('#refsTab').click();
  await expect(page.locator('.citation-export')).toBeVisible();
}

export async function waitSourcePdfReady(page: Page): Promise<void> {
  await expect(page.locator('#original [data-pdf-side="source"]').first()).toBeVisible({
    timeout: 25_000
  });
}

export async function copyCitationFormat(
  page: Page,
  format: 'BibTeX' | 'RIS',
  checkToast = false
): Promise<string> {
  await page.getByRole('button', { name: `Copy ${format}`, exact: true }).click();
  const statusText = `${format} copied to clipboard.`;
  await expect(
    page.locator('.citation-export-status').filter({ hasText: statusText })
  ).toBeVisible();
  if (checkToast) {
    await expect(page.locator('#toast').filter({ hasText: statusText })).toBeVisible();
  }
  return page.evaluate(() => navigator.clipboard.readText());
}

export async function downloadCitationFormat(page: Page, ext: '.bib' | '.ris') {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: `Download ${ext}`, exact: true }).click()
  ]);
  return readDownload(download);
}

export async function linkZoteroItem(page: Page, query: string, itemTitle: string): Promise<void> {
  await page.locator('#railBody input[aria-label="Search Zotero"]').fill(query);
  await page.getByRole('button', { name: 'Find item', exact: true }).click();
  await page.getByRole('button', { name: itemTitle, exact: true }).click();
  await page.getByRole('button', { name: 'Link this item', exact: true }).click();
  await expect(
    page.locator('#railBody').getByText('Linked reference', { exact: true })
  ).toBeVisible();
}

export async function openWebArticleViaLibrary(page: Page, url: string): Promise<void> {
  await page.locator('#library').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const openWebBtn = dialog.getByRole('button', { name: 'Open web page', exact: true });
  if ((await openWebBtn.getAttribute('aria-expanded')) !== 'true') {
    await openWebBtn.click();
  }
  await dialog.locator('#library-url').fill(url);
  await dialog.getByRole('button', { name: 'Read article', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.web-reading-sheet[data-side="source"]')).toBeVisible();
}
