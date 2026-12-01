import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { bookRoot, bookTitle, fixturePassages, sections } from '../book-reading-fixture.js';
import { until } from '../extension-controls.js';
import type { HostFixture } from '../host.js';
import { markdownLinks, vaultSource, visibleMarkdown } from '../vault-links.js';

export const BOOK_VIEWPORT = { width: 1440, height: 940 };
export const BOOK_MOBILE = { width: 390, height: 844 };
const BOOK_APP_ROUTE = '/api/paper-reader/app/index.html';
export const BOOK_NOTES = [
  'Compare how firms raise funds.',
  'Revisit the treasurer’s role in the next case.',
  'List two tradeoffs when choosing a legal structure.'
];
export const BLOG_NOTE = 'Check whether alternate phrasing changes the recall gap.';

export type BookSection = { slug: string; title: string };
type PublisherRequest = { url: string; method: string; accept: string };

function readRequests(source: string): PublisherRequest[] {
  return source
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as PublisherRequest);
}

export function traceBookRequests(filename: string) {
  let seen = 0;
  return {
    async expect(action: string, expected: string[]): Promise<void> {
      const newer = readRequests(await readFile(filename, 'utf8')).slice(seen);
      seen += newer.length;
      expect(newer.every(request => request.method === 'GET')).toBe(true);
      const paths = newer
        .map(request => new URL(request.url))
        .filter(
          url =>
            url.hostname === 'openstax.org' &&
            (url.pathname.startsWith(new URL(bookRoot).pathname) ||
              url.pathname.startsWith('/apps/cms/'))
        )
        .map(url => url.pathname);
      expect(paths, action).toEqual(
        expected.map(value => (value.startsWith('/') ? value : new URL(value, bookRoot).pathname))
      );
    }
  };
}

export async function launchBookContext(
  host: HostFixture,
  profile: string,
  size = BOOK_VIEWPORT
): Promise<BrowserContext> {
  const context = await chromium.launchPersistentContext(path.join(host.scratch, profile), {
    executablePath: host.executable,
    headless: true,
    viewport: size,
    locale: 'en-US',
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--no-proxy-server']
  });
  await context.route(/^https?:\/\//, route => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
  });
  return context;
}

export async function openBookApp(page: Page, host: HostFixture): Promise<void> {
  page.setDefaultTimeout(12_000);
  await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
  await page.goto(host.origin + BOOK_APP_ROUTE, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#loading')).toBeHidden();
  await expect(
    page.locator('#original .pdf-sheet, #original .web-reading-sheet').first()
  ).toBeVisible();
}

export const originalArticle = (page: Page) =>
  page.locator('#original').getByRole('article', { name: 'Original article', exact: true });

export const articleParagraph = (page: Page, text: string) =>
  originalArticle(page)
    .locator('p')
    .filter({ hasText: new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
    .first();

export const contentsPanel = (page: Page) => page.locator('#contentsPanel');
export const contentsToggle = (page: Page) => page.locator('#contentsToggle');
export const chapterTitle = (page: Page) => page.locator('.notebook-chapter');
export const noteLine = (page: Page, value: string) =>
  page.locator('#rail .cm-line[data-note-id]').filter({ hasText: value });

export async function showContents(page: Page): Promise<Locator> {
  const contents = contentsPanel(page);
  if (!(await contents.isVisible())) {
    await contentsToggle(page).click();
  }
  await expect(contents).toBeVisible();
  return contents;
}

export async function expectCurrentContentsEntry(page: Page, title: string): Promise<void> {
  await until(
    async () =>
      (
        await contentsPanel(page).locator('.toc-entry[aria-current="location"]').allTextContents()
      ).some(text => text.trim() === title),
    'Contents must mark the current location as ' + title + '.'
  );
}

export async function pasteWebAddress(page: Page, url: string): Promise<void> {
  await page.getByRole('button', { name: 'Open library', exact: true }).click();
  const library = page.getByRole('dialog', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Open web page', exact: true }).click();
  await library.getByRole('textbox', { name: 'Web address', exact: true }).fill(url);
  await library
    .getByRole('button', {
      name: url.startsWith(bookRoot) ? 'Open book' : 'Read article',
      exact: true
    })
    .click();
  await Promise.race([
    library.waitFor({ state: 'hidden', timeout: 45_000 }),
    library
      .getByRole('link', { name: 'Open original page', exact: true })
      .waitFor({ timeout: 45_000 })
      .then(async () => {
        throw new Error(
          `The reader could not open ${url}. ${await library.locator('#library-url-form [role="status"]').innerText()}`
        );
      })
  ]);
}

export async function expectActiveSection(page: Page, section: BookSection) {
  await expect(
    originalArticle(page).getByRole('heading', { name: section.title, exact: true }).first()
  ).toBeVisible();
  const publisher = originalArticle(page).getByRole('link', {
    name: 'Access for free at OpenStax',
    exact: true
  });
  await expect(publisher).toHaveAttribute('href', bookRoot + section.slug);
  await expect(page.locator('#docTitle')).toHaveText(bookTitle);
  if (await contentsPanel(page).isVisible()) {
    await expectCurrentContentsEntry(page, section.title);
  }
  const location = new URL(page.url());
  const doc = location.searchParams.get('doc')!;
  const number = Number(location.searchParams.get('page'));
  expect(Boolean(doc) && Number.isInteger(number) && number > 0).toBe(true);
  return { doc, number };
}

export async function chooseBookSection(page: Page, section: BookSection) {
  const contents = await showContents(page);
  const group = contents
    .locator('details')
    .filter({ has: page.locator('.toc-entry').filter({ hasText: section.title }) });
  if (
    (await group.count()) &&
    !(await group.evaluate((element: HTMLDetailsElement) => element.open))
  ) {
    await group.locator('summary').click();
  }
  await contents.getByRole('button', { name: section.title, exact: true }).click();
  return expectActiveSection(page, section);
}

export async function connectVault(page: Page, folder: string): Promise<void> {
  await page.getByRole('button', { name: 'More actions', exact: true }).click();
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Connections', exact: true });
  await settings.getByRole('tab', { name: 'Obsidian', exact: true }).click();
  await settings.getByLabel('Obsidian vault folder', { exact: true }).fill(folder);
  await settings.getByRole('button', { name: 'Save connections', exact: true }).click();
  await expect(settings).toBeHidden();
}

export async function hideNotebook(page: Page): Promise<void> {
  const close = page.locator('#closeRail');
  if (await close.isVisible()) {
    await close.click();
  }
}

export async function openNotebookWithNote(page: Page, value: string): Promise<void> {
  const show = page.getByRole('button', { name: 'Show notes', exact: true });
  if (await show.isVisible()) {
    await show.click();
  }
  await page.getByRole('tab', { name: 'Notes', exact: true }).click();
  await expect(noteLine(page, value)).toBeVisible();
}

export async function savePassageNote(page: Page, quote: string, value: string): Promise<void> {
  await hideNotebook(page);
  const target = articleParagraph(page, quote);
  await target.scrollIntoViewIfNeeded();
  await target.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent!.indexOf(text);
      if (start < 0) {
        continue;
      }
      document.getSelection()!.setBaseAndExtent(node, start, node, start + text.length);
      element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
      return;
    }
    throw new Error('No selectable text for the note.');
  }, quote);
  const card = page.locator('#card');
  await card.getByRole('button', { name: 'Write note', exact: true }).click();
  await card.getByRole('textbox', { name: 'Your note' }).fill(value);
  await card.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(
    card.locator('.selection-saved-note').getByText(value, { exact: true })
  ).toBeVisible();
  await card.getByRole('button', { name: /^Close (?:selection|passage workspace)$/ }).click();
  const collapse = card.getByRole('button', { name: 'Close selection', exact: true });
  if (await collapse.isVisible()) {
    await collapse.click();
  }
  await openNotebookWithNote(page, value);
}

export async function expectFitsWidth(page: Page, target: Locator): Promise<void> {
  const bounds = await target.boundingBox();
  const width = page.viewportSize()?.width;
  expect(Boolean(bounds && width)).toBe(true);
  expect(bounds!.x).toBeGreaterThanOrEqual(-0.5);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width! + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true
  );
}

export async function verifyBookVaultFiles(vault: string) {
  const root = path.join(vault, 'Paper Reader');
  const files = (await readdir(root, { recursive: true })).filter(file => file.endsWith('.md'));
  const notebooks = await Promise.all(
    files.map(async relative => ({
      relative,
      file: path.join(root, relative),
      markdown: await readFile(path.join(root, relative), 'utf8')
    }))
  );
  const first = notebooks.find(item => item.markdown.includes(BOOK_NOTES[0]));
  const second = notebooks.find(item => item.markdown.includes(BOOK_NOTES[2]));
  expect(Boolean(first && second)).toBe(true);
  expect(path.dirname(first!.relative)).toBe('principles-finance');
  expect(path.dirname(second!.relative)).toBe('principles-finance');
  expect(first!.file).not.toBe(second!.file);
  expect(files.filter(file => path.dirname(file) === 'principles-finance').sort()).toEqual(
    [first!.relative, second!.relative].sort()
  );
  expect(path.basename(first!.file)).toContain('Introduction to Finance');
  expect(path.basename(second!.file)).toContain('Corporate Structure and Governance');
  expect(first!.markdown).toContain(BOOK_NOTES[1]);
  expect(second!.markdown).not.toContain(BOOK_NOTES[0]);
  expect(second!.markdown).not.toContain(BOOK_NOTES[1]);

  const links = await Promise.all(
    [first!, first!, second!].map(async (item, index) => {
      const quote = [fixturePassages.first, fixturePassages.second, fixturePassages.otherChapter][
        index
      ];
      const section = [sections.first, sections.second, sections.otherChapter][index];
      const destinations = markdownLinks(visibleMarkdown(item.markdown));
      const i = destinations.findIndex(link => link.label.startsWith(section.title));
      expect(i).toBeGreaterThanOrEqual(0);
      const publisher = new URL(destinations[i].target);
      expect(publisher.origin + publisher.pathname).toBe(bookRoot + section.slug);
      expect(publisher.hash).toBe(['#example-6', '#example-8', '#example-6'][index]);
      const copy = destinations[i + 1];
      expect(copy?.label).toBe('Library copy');
      const { file, fragment } = vaultSource(vault, item.file, copy.target);
      expect(fragment).toMatch(/^\^p-\d+$/u);
      const text = await readFile(file, 'utf8');
      expect(
        text.split('\n').some(line => line.endsWith(' ' + fragment) && line.includes(quote))
      ).toBe(true);
      return { publisher, copy: copy.target, file };
    })
  );
  expect(new Set(links.map(link => link.file)).size).toBe(3);
  return { first: first!, second: second!, links };
}
