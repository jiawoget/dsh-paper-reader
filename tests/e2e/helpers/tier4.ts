import assert from 'node:assert/strict';
import type { Browser, BrowserContext, BrowserContextOptions, Page } from '@playwright/test';
import type { DocumentInfo } from '../../../src/shared/types.js';
import { until } from '../extension-controls.js';
import type { HostFixture } from '../host.js';
import {
  attachErrorGuards,
  authContext,
  makePdf,
  openReaderPage,
  resetSettings,
  type ErrorScope
} from './reader.js';

export const T4_07_WEB_URL = 'https://research.google/pubs/t4-07-web2/';

export const T4_07_WEB_HTML = `<!doctype html>
<html lang="en"><head>
  <meta charset="utf-8"><title>Selective Isolation Benchmark</title>
  <meta name="citation_title" content="Selective Isolation for Multi-Document Synthesis">
  <meta name="citation_author" content="Patel, Priya">
  <meta name="citation_author" content="Kim, Minho">
  <meta name="citation_journal_title" content="Proceedings of Reader Systems">
  <meta name="citation_publication_date" content="2025/01/18">
  <meta name="citation_doi" content="10.1000/prs.2025.19">
</head><body><article>
  <h1>Selective Isolation for Multi-Document Synthesis</h1>
  <p>Multi-document research workflows require strict deletion isolation across notes, marks, chat logs, and vocabulary records.</p>
</article></body></html>`;

export interface GuardedEnv {
  ctx: BrowserContext;
  scope: ErrorScope;
  openPage: (host: HostFixture, query?: string) => Promise<Page>;
  attachGuards: (page: Page) => void;
}

export async function withGuardedContext(
  browser: Browser,
  opts: { tag: string; context?: BrowserContextOptions; scope?: ErrorScope },
  fn: (env: GuardedEnv) => Promise<void>
): Promise<void> {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const scope: ErrorScope = { allowZotero503: true, ...opts.scope };
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    ...opts.context
  });
  try {
    const attachGuards = (page: Page) =>
      attachErrorGuards(page, opts.tag, scope, pageErrors, consoleErrors);
    const openPage = (host: HostFixture, query = '?doc=pagedattention&page=6') =>
      openReaderPage(ctx, host, query, { tag: opts.tag, scope, pageErrors, consoleErrors });
    await fn({ ctx, scope, openPage, attachGuards });
  } finally {
    await ctx.close();
  }
  assert.deepEqual(pageErrors, [], 'Unexpected pageerror events:\n' + pageErrors.join('\n'));
  assert.deepEqual(
    consoleErrors,
    [],
    'Unexpected console.error events:\n' + consoleErrors.join('\n')
  );
}

export async function configureLlm(
  ctx: BrowserContext,
  host: HostFixture,
  llm: { baseUrl: string; model: string; key: string },
  targetLanguage: string,
  extra?: Record<string, unknown>
): Promise<void> {
  await authContext(ctx, host);
  await resetSettings(ctx.request, host.origin, {
    baseUrl: llm.baseUrl,
    model: llm.model,
    apiKey: llm.key,
    targetLanguage,
    ...extra
  });
}

export async function copyCitationText(
  page: Page,
  format: 'BibTeX' | 'RIS',
  zh = false
): Promise<string> {
  const label = zh ? `复制 ${format}` : `Copy ${format}`;
  const status = zh ? `${format} 已复制到剪贴板。` : `${format} copied to clipboard.`;
  await page.getByRole('button', { name: label, exact: true }).click();
  await page.locator('.citation-export-status').filter({ hasText: status }).waitFor();
  return page.evaluate(() => navigator.clipboard.readText());
}

export async function importPdf(
  ctx: BrowserContext,
  origin: string,
  file: string,
  title: string,
  paragraphs: string[],
  twoColumn = false
): Promise<DocumentInfo> {
  const bytes = await makePdf(ctx, title, paragraphs, twoColumn);
  const res = await ctx.request.post(
    `${origin}/api/paper-reader/import-pdf?title=${encodeURIComponent(file)}`,
    {
      headers: { 'content-type': 'application/pdf' },
      data: bytes
    }
  );
  assert.equal(res.status(), 200);
  return ((await res.json()) as { doc: DocumentInfo }).doc;
}

export async function deleteDocInLibrary(
  page: Page,
  title: string,
  opts?: { zh?: boolean; alreadyOpen?: boolean }
): Promise<void> {
  const zh = opts?.zh ?? false;
  if (!opts?.alreadyOpen) {
    await page.locator('#library').click();
  }
  const dlg = page.getByRole('dialog');
  await dlg.waitFor({ state: 'visible' });
  await dlg.getByRole('tab', { name: zh ? '本机文档' : 'On this device', exact: true }).click();
  const row = dlg.locator('.library-device-item').filter({ hasText: title });
  await row.getByRole('button', { name: zh ? '删除文档' : 'Delete document', exact: true }).click();
  await row.getByRole('button', { name: zh ? '移入回收站' : 'Move to Trash', exact: true }).click();
  await page
    .locator('#toast')
    .filter({ hasText: zh ? '已移入回收站。' : 'Moved to Trash.' })
    .waitFor({ state: 'visible' });
}

export async function waitForAutoIndex(
  ctx: BrowserContext,
  openPage: () => Promise<Page>,
  docId = 'pagedattention',
  expectedPages = 16
): Promise<Page> {
  let autoIndexedPages = 0;
  const watchIndex = async (res: {
    url(): string;
    status(): number;
    request(): { postDataJSON(): unknown };
    json(): Promise<unknown>;
  }) => {
    if (!res.url().endsWith('/api/paper-reader/action') || res.status() !== 200) {
      return;
    }
    const req = res.request().postDataJSON() as {
      op?: string;
      payload?: { docId?: string };
    } | null;
    if (req?.op === 'pages.index' && req.payload?.docId === docId) {
      const body = (await res.json().catch(() => null)) as { pages?: number } | null;
      if (body?.pages) {
        autoIndexedPages = body.pages;
      }
    }
  };
  ctx.on('response', watchIndex);
  try {
    const page = await openPage();
    await until(
      () => autoIndexedPages === expectedPages,
      `Expected opening ${docId} in Reader to auto-index ${expectedPages} pages`
    );
    return page;
  } finally {
    ctx.off('response', watchIndex);
  }
}

export async function assertStoragePurged(
  page: Page,
  docId: string,
  opts?: { includeSession?: boolean }
): Promise<void> {
  const remaining = await page.evaluate(
    ({ id, includeSession }) => ({
      local: Object.keys(localStorage).filter(k => k.includes(id)),
      session: includeSession ? Object.keys(sessionStorage).filter(k => k.includes(id)) : []
    }),
    { id: docId, includeSession: Boolean(opts?.includeSession) }
  );
  assert.deepEqual(remaining.local, [], `Deleted ${docId} localStorage keys must be purged`);
  if (opts?.includeSession) {
    assert.deepEqual(remaining.session, [], `Deleted ${docId} sessionStorage keys must be purged`);
  }
}
