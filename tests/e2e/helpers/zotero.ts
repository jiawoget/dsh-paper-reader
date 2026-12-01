import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { saveOriginAndOpenReader, until } from '../extension-controls.js';
import { withHost, type HostFixture } from '../host.js';
import { startLibraryFixture } from '../web-zotero-delivery-fixture.js';
import { openNotebookWithNote } from './book-reading.js';

export const ZOTERO_DESKTOP_VIEWPORT = { width: 1440, height: 940 };
export const ZOTERO_MOBILE_VIEWPORT = { width: 390, height: 844 };
export const ZOTERO_APP_ROUTE = '/api/paper-reader/app/index.html';
const EXTENSION_PATH = fileURLToPath(new URL('../../../dist/extension', import.meta.url));
const FIXTURE_PRELOAD = new URL('../web-zotero-delivery-preload.ts', import.meta.url).href;

export type LibraryFixture = Awaited<ReturnType<typeof startLibraryFixture>>;

export async function withDesktopZoteroHost<T>(
  run: (host: HostFixture, fixture: LibraryFixture) => Promise<T>,
  options?: { populate?: boolean }
): Promise<T> {
  const fixture = await startLibraryFixture();
  if (options?.populate) {
    fixture.populate();
  }
  try {
    return await withHost(host => run(host, fixture), {
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + FIXTURE_PRELOAD]
        .filter(Boolean)
        .join(' '),
      PAPER_READER_TEST_DESKTOP_ZOTERO: fixture.origin
    });
  } finally {
    await fixture.close();
  }
}

export async function launchDeliveryContext(
  host: HostFixture,
  useFixture = false
): Promise<BrowserContext> {
  const args = ['--enable-unsafe-extension-debugging', '--no-proxy-server'];
  if (useFixture) {
    args.push('--host-resolver-rules=MAP reader-delivery.test 127.0.0.1');
  }
  const context = await chromium.launchPersistentContext(
    path.join(host.scratch, 'delivery-chrome'),
    {
      executablePath: host.executable,
      headless: true,
      viewport: ZOTERO_DESKTOP_VIEWPORT,
      locale: 'en-US',
      ignoreDefaultArgs: ['--disable-extensions'],
      args
    }
  );
  // SECURITY: Opening external publishers must not submit data to them; loopback writes stay allowed.
  await context.route(/^https?:\/\//, route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname !== '127.0.0.1' && !['GET', 'HEAD'].includes(request.method())) {
      return route.abort();
    }
    return route.continue();
  });
  return context;
}

export async function openDeliveryApp(page: Page, host: HostFixture): Promise<void> {
  await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
  await page.goto(host.origin + ZOTERO_APP_ROUTE, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#original .pdf-sheet').first()).toBeVisible();
  await expect(page.locator('#loading')).toBeHidden();
}

export async function openLibraryDialog(page: Page): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: 'Library', exact: true });
  if (!(await dialog.isVisible())) {
    await page.getByRole('button', { name: 'Open library', exact: true }).click();
  }
  await expect(dialog.getByRole('tab', { name: 'Zotero', exact: true })).toBeVisible({
    timeout: 6_000
  });
  return dialog;
}

export const zoteroTab = (dialog: Locator) =>
  dialog.getByRole('tab', { name: 'Zotero', exact: true });

export const deviceTab = (dialog: Locator) =>
  dialog.getByRole('tab', { name: 'On this device', exact: true });

export const libraryDocRow = (dialog: Locator, title: string) =>
  dialog
    .locator('.library-document')
    .filter({ has: dialog.page().locator('strong').getByText(title, { exact: true }) });

export const collectionSelect = (dialog: Locator) =>
  dialog.getByRole('combobox', { name: 'Collection', exact: true });

export async function configureZoteroConnection(
  page: Page,
  mode: 'desktop' | 'web',
  publicLibraryId?: string
): Promise<void> {
  const lib = await openLibraryDialog(page);
  await zoteroTab(lib).click();
  await lib.getByRole('button', { name: 'Connection settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Zotero connection', exact: true });
  await dialog.getByLabel('Zotero connection').selectOption(mode);
  if (mode === 'web' && publicLibraryId) {
    await dialog.getByLabel('Zotero library ID').fill(publicLibraryId);
    await expect(dialog.getByLabel('Zotero API key')).toHaveValue('');
  }
  await dialog.getByRole('button', { name: 'Test Zotero connection', exact: true }).click();
  await expect(
    dialog.getByText(mode === 'web' ? /Public web library connected/ : /Desktop library connected/)
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Save connection', exact: true }).click();
  await expect(dialog).toBeHidden();
}

export function requireDocId(page: Page): string {
  const id = new URL(page.url()).searchParams.get('doc');
  expect(id, 'The opened document must have a local identity.').toBeTruthy();
  return id!;
}

export async function saveScopedPassageNote(
  page: Page,
  scope: Locator,
  quote: string,
  text: string,
  section?: string
): Promise<void> {
  const closeNotes = page.getByRole('button', { name: 'Close notes', exact: true });
  if (await closeNotes.isVisible()) {
    await closeNotes.click();
  }
  await scope.scrollIntoViewIfNeeded();
  await scope.evaluate((el, value) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      const idx = current.textContent!.indexOf(value);
      if (idx >= 0) {
        document.getSelection()!.setBaseAndExtent(current, idx, current, idx + value.length);
        el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
        return;
      }
    }
    throw new Error('The source passage could not be found as selectable text.');
  }, quote);
  const card = page.locator('#card');
  if (section) {
    await expect(card.locator('.selection-location')).toHaveText(section);
  }
  await card.getByRole('button', { name: 'Write note', exact: true }).click();
  await card.getByRole('textbox', { name: 'Your note' }).fill(text);
  await card.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(
    card.locator('.selection-saved-note').getByText(text, { exact: true })
  ).toBeVisible();
  await card.getByRole('button', { name: /^Close (?:selection|passage workspace)$/ }).click();
  const collapse = card.getByRole('button', { name: 'Close selection', exact: true });
  if (await collapse.isVisible()) {
    await collapse.click();
  }
  await openNotebookWithNote(page, text);
}

export const deliveryOriginalArticle = (page: Page) =>
  page.locator('#original').getByRole('article', { name: 'Original article', exact: true });

export async function expectDeliveryArticle(
  page: Page,
  expected: { title: string; url: string; section: string }
): Promise<Locator> {
  const source = deliveryOriginalArticle(page);
  await expect(
    source.getByRole('heading', { name: expected.title, exact: true }).first()
  ).toBeVisible({ timeout: 45_000 });
  await expect(source.getByRole('heading', { name: expected.section, exact: true })).toBeVisible();
  const publisher = source.getByRole('link', { name: 'Original webpage', exact: true });
  expect((await publisher.getAttribute('href'))?.replace(/^http:/, 'https:')).toBe(
    expected.url.replace(/^http:/, 'https:')
  );
  return source;
}

export async function jumpToDeliverySection(page: Page, section: string): Promise<void> {
  const source = deliveryOriginalArticle(page);
  const contents = page.locator('#contentsPanel');
  if (!(await contents.isVisible())) {
    await page.locator('#contentsToggle').click();
  }
  await contents.getByRole('button', { name: section, exact: true }).click();
  const target = source.getByRole('heading', { name: section, exact: true });
  await until(
    () =>
      target.evaluate(element => {
        const box = element.getBoundingClientRect();
        const viewport = document.querySelector('#paperScroll')!.getBoundingClientRect();
        return box.bottom > viewport.top && box.top < viewport.bottom;
      }),
    'The contents link must scroll to the real section heading.'
  );
}

export async function pasteDeliveryAddress(page: Page, url: string): Promise<void> {
  const dialog = await openLibraryDialog(page);
  await dialog.getByRole('button', { name: 'Open web page', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Web address', exact: true }).fill(url);
  await dialog.getByRole('button', { name: 'Read article', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 45_000 });
}

export async function captureWebArticle(
  context: BrowserContext,
  host: HostFixture,
  url: string
): Promise<Page> {
  const browser = await context.browser()!.newBrowserCDPSession();
  const { id } = await browser.send('Extensions.loadUnpacked', { path: EXTENSION_PATH });
  await browser.detach();
  const publisher = await context.newPage();
  const response = await publisher.goto(url, { waitUntil: 'domcontentloaded' });
  expect(response?.ok(), 'The publisher page must open in Chrome.').toBe(true);
  const reader = await saveOriginAndOpenReader(
    context,
    publisher,
    id,
    host.origin,
    ZOTERO_APP_ROUTE
  );
  const target = new URL(reader.url());
  expect(target.origin).toBe(host.origin);
  expect(target.pathname).toBe(ZOTERO_APP_ROUTE);
  await publisher.close();
  return reader;
}

export async function reopenLibraryDocument(page: Page, title: string, id: string): Promise<void> {
  const dialog = await openLibraryDialog(page);
  await deviceTab(dialog).click();
  await libraryDocRow(dialog, title).click();
  await expect(dialog).toBeHidden();
  expect(
    requireDocId(page),
    'Reopening from the library must reuse the saved reading document.'
  ).toBe(id);
}

export function zoteroScreenshot(host: HostFixture, page: Page, name: string): Promise<Buffer> {
  return page.screenshot({
    path: path.join(host.artifacts, 'reviews', 'web-zotero', name + '.png'),
    animations: 'disabled'
  });
}
