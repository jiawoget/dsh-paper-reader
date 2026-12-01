import type { Browser, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { configureModelConnection, importPdfViaLibrary, requireBox } from './helpers/pdf-reader.js';
import type { HostFixture } from './host.js';
import {
  bookmarkTitles,
  outlinePdf,
  printedHeadings,
  startOutlineModel
} from './sidebar-contents-fixture.js';

const APP_ROUTE = '/api/paper-reader/app/index.html';
const DESKTOP = { width: 1440, height: 940 };
const MOBILE = { width: 390, height: 844 };
const PLAIN_TITLE = 'Study without PDF bookmarks.pdf';
const BOOK_TITLE = 'Study with PDF bookmarks.pdf';
const SCAN_TITLE = 'Image-only study scan.pdf';

const panel = (page: Page) => page.locator('#contentsPanel');
const toggle = (page: Page) => page.locator('#contentsToggle');
const generate = (page: Page) => panel(page).locator('#generateOutline');
const entry = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true });
type OutlineModel = Awaited<ReturnType<typeof startOutlineModel>>;

async function openApp(page: Page, host: HostFixture): Promise<void> {
  page.setDefaultTimeout(12_000);
  await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
  await page.goto(host.origin + APP_ROUTE, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#loading')).toBeHidden();
  await expect(page.locator('#original .pdf-sheet')).toBeVisible();
}

async function importSamplePdf(page: Page, title: string, buffer: Buffer): Promise<string> {
  await importPdfViaLibrary(page, page, { name: title, mimeType: 'application/pdf', buffer });
  await expect(page.locator('#loading')).toBeHidden();
  await expect(page.locator('#original .pdf-sheet')).toBeVisible();
  await expect(page.locator('#docTitle')).toHaveText(title);
  const docId = new URL(page.url()).searchParams.get('doc');
  expect(docId).toBeTruthy();
  return docId!;
}

async function showContents(page: Page): Promise<void> {
  if (!(await panel(page).isVisible())) {
    await toggle(page).click();
  }
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#contentsTab')).toHaveAttribute('aria-selected', 'true');
}

async function expectCurrent(item: Locator): Promise<void> {
  await expect(item).toHaveAttribute('aria-current', 'location');
}

async function expectSourcePage(page: Page, number: number): Promise<void> {
  await page.waitForURL(url => url.searchParams.get('page') === String(number));
  await expect(page.locator('#loading')).toBeHidden();
  await expect(page.locator('#pageCount')).toHaveText(`${number} / 3`);
}

async function expectHeadingVisible(page: Page, heading: string): Promise<void> {
  const text = page.locator('#original .pdf-native-text span').filter({ hasText: heading }).first();
  await expect(text).toBeVisible();
  await expect
    .poll(() =>
      text.evaluate(element => {
        const scroller = document.querySelector('#paperScroll')!.getBoundingClientRect();
        const line = element.getBoundingClientRect();
        return line.top >= scroller.top - 12 && line.bottom <= scroller.bottom;
      })
    )
    .toBe(true);
}

async function expectNestedEntry(page: Page, parent: string, child: string): Promise<void> {
  await expect(
    entry(page, parent)
      .locator('xpath=ancestor::li[1]')
      .locator('ul')
      .getByRole('button', { name: child, exact: true })
  ).toBeVisible();
}

async function verifyReloadDestination(page: Page, title: string, heading: string): Promise<void> {
  const destination = new URL(page.url()).searchParams;
  const anchor = destination.get('anchor');
  expect(anchor).toBeTruthy();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectSourcePage(page, 2);
  const restored = new URL(page.url()).searchParams;
  expect(restored.get('doc')).toBe(destination.get('doc'));
  expect(restored.get('anchor')).toBe(anchor);
  await showContents(page);
  await expectHeadingVisible(page, heading);
  await expectCurrent(entry(page, title));
}

async function verifyNativePdf(page: Page, model: OutlineModel): Promise<void> {
  await showContents(page);
  await expectCurrent(entry(page, '4.2 KV Cache Manager'));
  await page.locator('#zoom').selectOption('2');
  await page.locator('#paperScroll').evaluate(el => {
    el.scrollTop = Math.round(el.scrollHeight * 0.46);
  });
  await expectCurrent(entry(page, '4.3 Decoding with PagedAttention and vLLM'));
  await page.locator('#zoom').selectOption('1');
  await page.locator('#closeRail').click();

  await importSamplePdf(page, BOOK_TITLE, outlinePdf('bookmarked'));
  await showContents(page);
  const [opening, design, controls, findings] = bookmarkTitles;
  await expect(entry(page, opening)).toBeVisible();
  expect(await panel(page).locator('.toc-entry').count()).toBe(4);
  await expectNestedEntry(page, design, controls);
  const fold = panel(page).getByRole('button', { name: 'Subsections of ' + design, exact: true });
  await fold.press('Enter');
  await expect(entry(page, controls)).toBeHidden();
  await fold.press('Enter');
  await expect(entry(page, controls)).toBeVisible();
  expect(await generate(page).count()).toBe(0);
  expect(await panel(page).getByText('AI-generated contents', { exact: true }).count()).toBe(0);

  await entry(page, design).click();
  await expectSourcePage(page, 2);
  await expectHeadingVisible(page, printedHeadings[1].text);
  const scroll = page.locator('#paperScroll');
  const early = await scroll.evaluate(element => element.scrollTop);
  await expectCurrent(entry(page, design));

  await entry(page, controls).click();
  await expectSourcePage(page, 2);
  await expectHeadingVisible(page, printedHeadings[2].text);
  expect(await scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(early + 200);
  await expectCurrent(entry(page, controls));

  await scroll.evaluate((element, top) => {
    element.scrollTop = top + 50;
  }, early);
  await expectCurrent(entry(page, design));
  await entry(page, controls).click();
  await expectCurrent(entry(page, controls));
  await verifyReloadDestination(page, controls, printedHeadings[2].text);

  await page.locator('#closeRail').click();
  await expect(panel(page)).toBeHidden();
  await toggle(page).press('Enter');
  await expectCurrent(entry(page, controls));
  const beforeFindingsTop = await scroll.evaluate(element => element.scrollTop);
  await entry(page, findings).click();
  await expectSourcePage(page, 3);
  await expectCurrent(entry(page, findings));
  await page.locator('#jumpBack').click();
  await expectSourcePage(page, 2);
  expect(
    Math.abs((await scroll.evaluate(element => element.scrollTop)) - beforeFindingsTop)
  ).toBeLessThanOrEqual(8);
  await page.locator('#jumpForward').click();
  await expectSourcePage(page, 3);
  expect(model.received()).toBe(0);
}

async function verifyGeneratedPdf(page: Page, model: OutlineModel): Promise<string> {
  const doc = await importSamplePdf(page, PLAIN_TITLE, outlinePdf('plain'));
  await showContents(page);
  await expect(
    panel(page)
      .getByRole('status')
      .filter({ hasText: /no bookmarks/i })
  ).toBeVisible();
  expect(model.received()).toBe(0);

  await generate(page).click();
  await expect(panel(page).getByRole('button', { name: /try again/i })).toBeVisible();
  await expect(panel(page).getByRole('status')).toHaveText(/model|outline|contents/i);
  expect(await panel(page).locator('.toc-entry').count()).toBe(0);
  expect(model.received()).toBe(1);

  await generate(page).click();
  await expect(panel(page).getByText('AI-generated contents', { exact: true })).toBeVisible();
  for (const heading of printedHeadings) {
    await expect(entry(page, heading.text)).toBeVisible();
  }
  await expectNestedEntry(page, printedHeadings[1].text, printedHeadings[2].text);
  expect(model.calls).toEqual(
    Array.from({ length: 2 }, () => ({
      pages: [1, 2, 3],
      matched: printedHeadings.map(heading => heading.text)
    }))
  );

  await entry(page, printedHeadings[2].text).click();
  await expectSourcePage(page, 2);
  await expectHeadingVisible(page, printedHeadings[2].text);
  await expectCurrent(entry(page, printedHeadings[2].text));
  await page.locator('#closeRail').click();
  await expect(panel(page)).toBeHidden();
  await verifyReloadDestination(page, printedHeadings[2].text, printedHeadings[2].text);
  return doc;
}

async function expectFitsViewport(page: Page, locator: Locator): Promise<void> {
  const bounds = await requireBox(locator);
  const viewport = page.viewportSize()!;
  expect(bounds.x).toBeGreaterThanOrEqual(-1);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true
  );
}

async function verifyMobilePdf(
  browser: Browser,
  host: HostFixture,
  model: OutlineModel,
  doc: string
): Promise<void> {
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: MOBILE,
    isMobile: true,
    hasTouch: true
  });
  try {
    const page = await context.newPage();
    await openApp(page, host);
    await page.getByRole('button', { name: 'Open library', exact: true }).click();
    const library = page.getByRole('dialog', { name: 'Library', exact: true });
    await library.getByRole('tab', { name: 'On this device', exact: true }).click();
    await library.getByRole('link').filter({ hasText: PLAIN_TITLE }).click();
    await expect(library).toBeHidden();
    expect(new URL(page.url()).searchParams.get('doc')).toBe(doc);
    await expect(toggle(page)).toBeVisible();
    await expectFitsViewport(page, toggle(page));
    await showContents(page);
    await expect(panel(page).getByText('AI-generated contents', { exact: true })).toBeVisible();
    await expectFitsViewport(page, panel(page));
    await expect(page.locator('#rail')).toHaveAttribute('aria-modal', 'true');
    expect(model.received()).toBe(2);

    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('contentsToggle');

    await showContents(page);
    await entry(page, printedHeadings[3].text).click();
    await expectSourcePage(page, 3);
    await expect(panel(page)).toBeHidden();
    await expectFitsViewport(page, page.locator('#paperScroll'));

    await importSamplePdf(page, SCAN_TITLE, outlinePdf('scan'));
    await showContents(page);
    await generate(page).click();
    await expect(
      panel(page)
        .getByRole('status')
        .filter({ hasText: /no readable text.*OCR/i })
    ).toBeVisible();
    expect(await panel(page).locator('.toc-entry').count()).toBe(0);
    expect(model.received()).toBe(2);
  } finally {
    await context.close();
  }
}

test('navigates native PDF bookmarks, generates/retries AI outlines, and reopens cached mobile drawer', async ({
  browser,
  dshHost
}) => {
  const model = await startOutlineModel();
  const context = await browser.newContext({ locale: 'en-US', viewport: DESKTOP });
  try {
    const page = await context.newPage();
    await openApp(page, dshHost);
    await configureModelConnection(page, {
      baseUrl: model.baseUrl,
      model: model.model,
      apiKey: model.key
    });
    await verifyNativePdf(page, model);
    const doc = await verifyGeneratedPdf(page, model);
    await context.close();
    await verifyMobilePdf(browser, dshHost, model, doc);
  } finally {
    await context.close().catch(() => undefined);
    await model.close();
  }
});
