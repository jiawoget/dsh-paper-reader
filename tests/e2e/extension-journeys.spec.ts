import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import {
  cardElement,
  clickCard,
  openToolbar,
  savePopupOrigin,
  until
} from './extension-controls.js';
import { test, withPublisherHost } from './fixtures.js';
import type { HostFixture } from './host.js';

const paragraph = 'A repeated paragraph about blocks.';

function fixtureHtml(reqUrl: string | undefined, revised: boolean): string {
  if (reqUrl === '/empty') {
    return '<body><canvas></canvas></body>';
  }
  if (reqUrl === '/silent') {
    return '<title>Silent Saved Article</title><style>body{min-height:2400px;padding:40px}</style><main><h1>Silent Saved Article</h1><p>Saved without switching browser tabs.</p></main>';
  }
  const second = paragraph.replace('blocks', '<strong id="pick">blocks</strong>');
  const extra = revised ? '<p>New paragraph in the second edition.</p>' : '';
  return (
    '<title>Reader capture test</title><main><h1><span id="other-pick">Test</span> article</h1><p>' +
    paragraph +
    '</p><p>' +
    second +
    '</p>' +
    extra +
    '</main>'
  );
}

async function startJourneyFixture() {
  const pdfBytes = Buffer.concat([
    await readFile(path.resolve('public/assets/pagedattention.pdf')),
    Buffer.from('\n%ext-journey\n')
  ]);
  const state = { revised: false, rejectModel: true };
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      for await (const chunk of req) {
        void chunk;
      }
      res.writeHead(state.rejectModel ? 403 : 200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          state.rejectModel
            ? { error: 'Invalid test key' }
            : { choices: [{ message: { content: '内存块' } }] }
        )
      );
      return;
    }
    if (req.url === '/pdf/2309.06180.pdf') {
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-disposition': 'inline; filename="2309.06180.pdf"'
      });
      res.end(pdfBytes);
      return;
    }
    if (req.url === '/abs/2309.06180') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<meta name="citation_title" content="Direct ArXiv PDF Capture"><meta name="citation_author" content="Ada Lovelace"><article><p>Abstract.</p></article>'
      );
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fixtureHtml(req.url, state.revised));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    port: address.port,
    article: 'http://reading-notes.test:' + address.port,
    model: 'http://127.0.0.1:' + address.port + '/v1',
    state,
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  };
}

async function allocateOfflinePort(): Promise<number> {
  const stopped = createServer();
  await new Promise<void>(resolve => stopped.listen(0, '127.0.0.1', resolve));
  const offline = stopped.address();
  assert.ok(offline && typeof offline !== 'string');
  await new Promise<void>(resolve => stopped.close(() => resolve()));
  return offline.port;
}

async function configureOrigin(tab: Page, id: string, origin: string): Promise<void> {
  const popup = await openToolbar(tab, id);
  await savePopupOrigin(popup, origin, { message: 'Could not set the test DSH address.' });
  await popup.detach();
}

async function lookupWord(one: Page, expected: RegExp): Promise<void> {
  await one.bringToFront();
  await one.locator('#pick').dblclick();
  await until(
    async () => (await cardElement(one, 'h2'))?.text === 'blocks',
    'The lookup card did not open.'
  );
  await clickCard(one, '[data-do="translate"]');
  await until(
    async () => expected.test((await cardElement(one, '.answer'))?.text ?? ''),
    'The lookup did not report ' + expected
  );
}

async function verifyErrorsAndTabToggle(
  ctx: BrowserContext,
  host: HostFixture,
  id: string,
  one: Page,
  two: Page,
  offlinePort: number,
  fixture: Awaited<ReturnType<typeof startJourneyFixture>>
): Promise<{ reader: Page; firstDocId: string }> {
  await configureOrigin(one, id, 'http://127.0.0.1:' + offlinePort);
  let popup = await openToolbar(one, id);
  await popup.click('#toggle');
  await popup.detach();
  await lookupWord(one, /Could not reach your local DSH/);
  await configureOrigin(one, id, host.origin);
  await lookupWord(one, /sign in/i);
  const shell = await ctx.newPage();
  await shell.goto(host.authenticatedUrl);
  await ctx.request.post(host.origin + '/api/paper-reader/action', {
    data: { op: 'settings.save', payload: { baseUrl: fixture.model, model: 'extension-test' } }
  });
  await lookupWord(one, /model service denied access/i);
  fixture.state.rejectModel = false;
  await lookupWord(one, /内存块/);

  popup = await openToolbar(two, id);
  assert.equal(
    await popup.evaluate(
      () => document.querySelector('#toggle')!.getAttribute('aria-pressed'),
      null
    ),
    'false'
  );
  await popup.detach();
  popup = await openToolbar(one, id);
  await popup.click('#toggle');
  await until(
    () =>
      popup.evaluate(
        () => /are off|划词已关闭/.test(document.querySelector('#message')!.textContent!),
        null
      ),
    'Selection cards should turn off.'
  );
  await popup.detach();
  await one.locator('#pick').dblclick();
  assert.equal(await one.locator('[data-dsh-paper-reader]').count(), 0);
  popup = await openToolbar(one, id);
  await popup.click('#toggle');
  await popup.detach();
  await one.locator('#pick').dblclick();
  await until(async () => !!(await cardElement(one, 'h2')), 'The re-enabled selection must open.');
  await clickCard(one, '[data-do="note"]');
  await clickCard(one, '[data-do="submit"]');
  await until(
    async () => /Added/.test((await cardElement(one, '.status'))?.text ?? ''),
    'The blank note must save the selected text.'
  );
  const opened = ctx.waitForEvent('page');
  await clickCard(one, '[data-do="open"]');
  const reader = await opened;
  await reader.locator('#original [data-anchor="p-3"].is-highlighted').waitFor();
  const firstDocId = new URL(reader.url()).searchParams.get('doc')!;
  const state = await ctx.request.post(host.origin + '/api/paper-reader/action', {
    data: { op: 'state', payload: {} }
  });
  const notes = (await state.json()).notes as { docId: string; anchor: string; text: string }[];
  assert.ok(
    notes.some(note => note.docId === firstDocId && note.anchor === 'p-3' && note.text === 'blocks')
  );
  return { reader, firstDocId };
}

async function verifyWebpageDraftRecovery(one: Page): Promise<void> {
  await one.bringToFront();
  await one.locator('#pick').dblclick();
  await until(async () => !!(await cardElement(one, 'h2')), 'The article lookup should reopen.');
  await clickCard(one, '[data-do="followup"]');
  await clickCard(one, 'textarea');
  const unfinished = 'An unfinished question on the original website';
  await one.keyboard.insertText(unfinished);
  assert.equal((await cardElement(one, 'textarea'))?.text, unfinished);
  await one.locator('h1').click();
  const dismissed = (await one.locator('[data-dsh-paper-reader]').count()) === 0;
  await one.locator('#pick').dblclick();
  await until(
    async () => !!(await cardElement(one, 'h2')),
    'The same article word should still be selectable.'
  );
  await clickCard(one, '[data-do="followup"]');
  const restored = (await cardElement(one, 'textarea'))?.text === unfinished;
  assert.ok(
    restored,
    'Reopening the same article selection should restore its unfinished question.'
  );
  assert.equal(dismissed, false, 'An ordinary reading click should preserve the active draft.');
  await one.locator('#other-pick').dblclick();
  const otherSelection = await one.evaluate(() => getSelection()?.toString().trim());
  assert.ok(otherSelection && otherSelection !== 'blocks');
  await until(
    async () => (await cardElement(one, 'h2'))?.text === otherSelection,
    'A deliberate new selection should open its own card.'
  );
  await one.keyboard.press('Escape');
  await one.locator('[data-dsh-paper-reader]').waitFor({ state: 'detached' });
  await one.locator('#pick').dblclick();
  await until(
    async () => (await cardElement(one, 'textarea'))?.text === unfinished,
    'Returning to the original range should recover its draft.'
  );
  await clickCard(one, '[data-do="cancel"]');
  await one.locator('h1').click();
  assert.equal(await one.locator('[data-dsh-paper-reader]').count(), 0);
}

async function verifySilentSaveAndArxivCapture(
  ctx: BrowserContext,
  host: HostFixture,
  id: string,
  one: Page,
  reader: Page,
  firstDocId: string,
  offlinePort: number,
  fixture: Awaited<ReturnType<typeof startJourneyFixture>>
): Promise<void> {
  const capture = async (): Promise<string> => {
    const popup = await openToolbar(one, id);
    const opened = ctx.waitForEvent('page');
    await popup.click('#read');
    await popup.detach();
    const tab = await opened;
    await tab.locator('#original .web-reading-row').first().waitFor();
    return new URL(tab.url()).searchParams.get('doc')!;
  };
  assert.equal(await capture(), firstDocId);
  fixture.state.revised = true;
  await one.reload();
  assert.notEqual(await capture(), firstDocId);
  assert.equal(await reader.locator('#original .web-reading-row').count(), 3);

  const empty = await ctx.newPage();
  await empty.goto(fixture.article + '/empty');
  let popup = await openToolbar(empty, id);
  await popup.click('#read');
  await until(
    () =>
      popup.evaluate(
        () => /No visible article text/.test(document.querySelector('#message')!.textContent!),
        null
      ),
    'Empty articles should explain the failure.'
  );
  await popup.detach();

  const restricted = await ctx.newPage();
  await restricted.goto('chrome://settings/');
  popup = await openToolbar(restricted, id);
  await popup.click('#read');
  await until(
    () =>
      popup.evaluate(
        () => /regular webpage/.test(document.querySelector('#message')!.textContent!),
        null
      ),
    'Restricted pages should explain the failure.'
  );
  await popup.detach();

  const silentTab = await ctx.newPage();
  await silentTab.goto(fixture.article + '/silent');
  await silentTab.evaluate(() => window.scrollTo(0, 320));
  const scrollBefore = await silentTab.evaluate(() => window.scrollY);
  const tabsBeforeSilent = ctx.pages().length;
  const receiptHost = '[data-dsh-capture-receipt]';
  const assertUnmoved = async () =>
    assert.deepEqual(
      [ctx.pages().length, await silentTab.evaluate(() => window.scrollY)],
      [tabsBeforeSilent, scrollBefore]
    );
  await configureOrigin(one, id, 'http://127.0.0.1:' + offlinePort);
  popup = await openToolbar(silentTab, id);
  await popup.click('#save');
  await until(
    () =>
      popup.evaluate(
        () =>
          document.querySelector('#receipt')?.getAttribute('data-status') === 'retryable_error' &&
          /host offline/i.test(document.querySelector('#receipt-status')!.textContent!) &&
          document.querySelector<HTMLElement>('#message')!.hidden === true,
        null
      ),
    'Offline silent save must surface retryable_error without duplicate #message.'
  );
  await assertUnmoved();
  await popup.detach();
  await until(
    async () =>
      /host offline/i.test((await cardElement(silentTab, '.status', receiptHost))?.text ?? ''),
    'In-page receipt must report host offline.'
  );
  assert.deepEqual(
    [
      (await cardElement(silentTab, '.kind', receiptHost))?.text,
      (await cardElement(silentTab, '[data-do="primary"]', receiptHost))?.text
    ],
    ['HTML', 'Retry']
  );
  await configureOrigin(one, id, host.origin);
  await silentTab.bringToFront();
  await clickCard(silentTab, '[data-do="primary"]', receiptHost);
  await until(
    async () => (await cardElement(silentTab, '.status', receiptHost))?.text === 'Saved',
    'Retrying after reconnect must update in-page receipt to Saved.'
  );
  assert.deepEqual(
    [
      (await cardElement(silentTab, '.title', receiptHost))?.text,
      (await cardElement(silentTab, '[data-do="primary"]', receiptHost))?.text
    ],
    ['Silent Saved Article', 'Open']
  );
  await assertUnmoved();
  popup = await openToolbar(silentTab, id);
  await popup.click('#save');
  await until(
    () =>
      popup.evaluate(
        () =>
          document.querySelector('#receipt')?.getAttribute('data-status') === 'duplicate' &&
          /Already in library/.test(document.querySelector('#receipt-status')!.textContent!) &&
          document.querySelector<HTMLElement>('#message')!.hidden === true,
        null
      ),
    'Duplicate silent save must report Already in library without duplicate #message.'
  );
  await assertUnmoved();
  await popup.detach();
  await until(
    async () =>
      (await cardElement(silentTab, '.status', receiptHost))?.text === 'Already in library',
    'In-page receipt must update to Already in library on duplicate.'
  );
  const openedFromToast = ctx.waitForEvent('page');
  await clickCard(silentTab, '[data-do="primary"]', receiptHost);
  await (await openedFromToast).locator('#original .web-reading-row').first().waitFor();

  const arxivPdfTab = await ctx.newPage();
  await arxivPdfTab.goto('http://arxiv.org:' + fixture.port + '/pdf/2309.06180.pdf');
  popup = await openToolbar(arxivPdfTab, id);
  const pdfOpened = ctx.waitForEvent('page');
  await popup.click('#read');
  await popup.detach();
  await (await pdfOpened).locator('#docTitle').waitFor({ state: 'visible' });
  const tabsBeforePdfDup = ctx.pages().length;
  popup = await openToolbar(arxivPdfTab, id);
  await popup.click('#save');
  await until(
    () =>
      popup.evaluate(
        () =>
          document.querySelector('#receipt')?.getAttribute('data-status') === 'duplicate' &&
          document.querySelector('#receipt-kind')?.textContent === 'PDF',
        null
      ),
    'Re-saving an existing arXiv PDF must report duplicate with PDF artifact kind.'
  );
  assert.equal(ctx.pages().length, tabsBeforePdfDup);
  await popup.detach();

  const libRes = await ctx.request.post(host.origin + '/api/paper-reader/action', {
    data: { op: 'library.list', payload: {} }
  });
  const libDocs = (await libRes.json()).docs as {
    title: string;
    kind: string;
    paperTitle?: string;
  }[];
  assert.ok(libDocs.some(d => d.title === 'Silent Saved Article'));
  assert.ok(libDocs.some(d => d.kind === 'pdf' && d.paperTitle === 'Direct ArXiv PDF Capture'));
}

test('extension error states, tab toggle, draft recovery, silent save, and arXiv PDF capture', async () => {
  test.setTimeout(120_000);
  const fixture = await startJourneyFixture();
  const offlinePort = await allocateOfflinePort();
  try {
    await withPublisherHost(
      {
        logPrefix: 'paper-reader-ext-journeys',
        publisherOrigin: 'http://127.0.0.1:' + fixture.port
      },
      async host => {
        let ctx: BrowserContext | undefined;
        try {
          ctx = await chromium.launchPersistentContext(
            path.join(host.scratch, 'extension-journeys'),
            {
              executablePath: host.executable,
              headless: true,
              locale: 'en-US',
              ignoreDefaultArgs: ['--disable-extensions'],
              args: [
                '--enable-unsafe-extension-debugging',
                '--no-proxy-server',
                '--host-resolver-rules=MAP reading-notes.test 127.0.0.1, MAP arxiv.org 127.0.0.1'
              ]
            }
          );
          const cdp = await ctx.browser()!.newBrowserCDPSession();
          const { id } = await cdp.send('Extensions.loadUnpacked', {
            path: path.resolve('dist/extension')
          });
          const one = ctx.pages()[0];
          const two = await ctx.newPage();
          await one.goto(fixture.article + '/paper');
          await two.goto(fixture.article + '/other');
          const { reader, firstDocId } = await verifyErrorsAndTabToggle(
            ctx,
            host,
            id,
            one,
            two,
            offlinePort,
            fixture
          );
          await verifyWebpageDraftRecovery(one);
          await verifySilentSaveAndArxivCapture(
            ctx,
            host,
            id,
            one,
            reader,
            firstDocId,
            offlinePort,
            fixture
          );
        } finally {
          await ctx?.close();
        }
      }
    );
  } finally {
    await fixture.close();
  }
});
