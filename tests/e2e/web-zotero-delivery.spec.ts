import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures.js';
import { until } from './extension-controls.js';
import { withHost } from './host.js';
import { expectFitsWidth, openNotebookWithNote } from './helpers/book-reading.js';
import {
  captureWebArticle,
  collectionSelect,
  configureZoteroConnection,
  deliveryOriginalArticle,
  deviceTab,
  expectDeliveryArticle,
  jumpToDeliverySection,
  launchDeliveryContext,
  libraryDocRow,
  openDeliveryApp,
  openLibraryDialog,
  pasteDeliveryAddress,
  reopenLibraryDocument,
  requireDocId,
  saveScopedPassageNote,
  withDesktopZoteroHost,
  ZOTERO_DESKTOP_VIEWPORT,
  ZOTERO_MOBILE_VIEWPORT,
  zoteroScreenshot,
  zoteroTab
} from './helpers/zotero.js';
import { fixtureCollection, fixturePdfTitle } from './web-zotero-delivery-fixture.js';

const ARXIV = {
  url: 'https://arxiv.org/html/2404.19737v1',
  title: 'Better & Faster Large Language Models via Multi-token Prediction',
  section: '2 Method'
};
const BLOG = {
  url: 'https://go.dev/blog/slices-intro',
  title: 'Go Slices: usage and internals',
  section: 'Slice internals',
  quote: 'A slice is a descriptor of an array segment.'
};
// Public read-only library documented by Zotero's Web API docs.
const PUBLIC_LIBRARY = '475425';
const PUBLIC_COLLECTION = 'ID5R4RZ8';
const PUBLIC_ITEM_KEY = 'A52ZIF29';
const PUBLIC_ITEM_TITLE = 'creating_bibliographies [Zotero Documentation]';
const PUBLIC_ARTICLE = {
  url: 'https://www.zotero.org/support/creating_bibliographies',
  title: 'Creating Bibliographies',
  section: 'Quick Copy',
  quote: 'Simply select items in the center column'
};

async function runLiveArticleAcceptance(): Promise<void> {
  await withHost(async host => {
    const context = await launchDeliveryContext(host);
    try {
      const page = context.pages()[0];
      await openDeliveryApp(page, host);
      await pasteDeliveryAddress(page, ARXIV.url);
      const originalPaper = await expectDeliveryArticle(page, ARXIV);
      await jumpToDeliverySection(page, ARXIV.section);
      const caption = originalPaper
        .locator('figcaption')
        .filter({ hasText: /Figure 1.*Overview of multi-token prediction/ })
        .first();
      await expect(caption).toBeVisible();
      const figure = originalPaper.locator('figure img').first();
      await figure.scrollIntoViewIfNeeded();
      await until(
        () =>
          figure.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0),
        'The original arXiv figure must render, with its caption preserved.'
      );
      const captionId = await caption.getAttribute('id');
      expect(Boolean(captionId)).toBe(true);
      await expect(figure).toHaveAttribute('aria-describedby', captionId!);
      expect(await originalPaper.locator('math').count()).toBeGreaterThan(0);
      await figure.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await page.mouse.move(8, 8);
      await zoteroScreenshot(host, page, 'live-arxiv-figure-desktop');

      const reader = await captureWebArticle(context, host, BLOG.url);
      const originalBlog = await expectDeliveryArticle(reader, BLOG);
      expect(
        await originalBlog.locator('pre').filter({ hasText: 'var a [4]int' }).count()
      ).toBeGreaterThan(0);
      expect(await originalBlog.getByText('Skip to Main Content', { exact: true }).count()).toBe(0);
      const diagram = originalBlog.locator('figure img').nth(1);
      await diagram.scrollIntoViewIfNeeded();
      await until(
        () =>
          diagram.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0),
        'The Go Blog slice diagram must load from the captured page.'
      );
      await jumpToDeliverySection(reader, BLOG.section);
      const blogId = requireDocId(reader);
      const blogNote = 'Check when a re-slice shares the backing array.';
      await saveScopedPassageNote(
        reader,
        originalBlog.locator('p').filter({ hasText: BLOG.quote }),
        BLOG.quote,
        blogNote,
        BLOG.section
      );
      await reader.locator('#rail .source-chip').first().click();
      await expect(
        originalBlog.locator('.is-located').filter({ hasText: BLOG.quote })
      ).toBeVisible();
      await zoteroScreenshot(host, reader, 'live-go-blog-note-desktop');
      await reader.setViewportSize(ZOTERO_MOBILE_VIEWPORT);
      await reader.getByRole('button', { name: 'Close notes', exact: true }).click();
      await jumpToDeliverySection(reader, BLOG.section);
      await expectFitsWidth(reader, originalBlog);
      await zoteroScreenshot(host, reader, 'live-go-blog-390');
      await reopenLibraryDocument(page, BLOG.title, blogId);
      await openNotebookWithNote(page, blogNote);
      await page.locator('#rail .source-chip').first().click();
      await expect(
        deliveryOriginalArticle(page).locator('.is-located').filter({ hasText: BLOG.quote })
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });
}

async function runLiveZoteroAcceptance(): Promise<void> {
  const api = 'https://api.zotero.org/users/' + PUBLIC_LIBRARY;
  const response = await fetch(api + '/items/' + PUBLIC_ITEM_KEY, {
    headers: { 'Zotero-API-Version': '3' }
  });
  expect(response.status, 'The published example library must respond without credentials.').toBe(
    200
  );
  const item = (await response.json()) as {
    data: { title: string; collections: string[]; url: string };
  };
  expect(item.data.title).toBe(PUBLIC_ITEM_TITLE);
  expect(item.data.collections).toContain(PUBLIC_COLLECTION);
  expect(item.data.url.replace(/^http:/, 'https:')).toBe(PUBLIC_ARTICLE.url);

  await withHost(async host => {
    const context = await launchDeliveryContext(host);
    try {
      const page = context.pages()[0];
      await openDeliveryApp(page, host);
      await configureZoteroConnection(page, 'web', PUBLIC_LIBRARY);
      let dialog = await openLibraryDialog(page);
      await zoteroTab(dialog).click();
      await collectionSelect(dialog).selectOption(PUBLIC_COLLECTION);
      await expect(collectionSelect(dialog).locator('option:checked')).toContainText(
        /Zotero techy stuff/
      );
      await dialog
        .getByRole('searchbox', { name: 'Search Zotero', exact: true })
        .fill('creating_bibliographies');
      await expect(libraryDocRow(dialog, PUBLIC_ITEM_TITLE)).toBeVisible();
      await zoteroScreenshot(host, page, 'live-zotero-collection-desktop');
      await page.setViewportSize(ZOTERO_MOBILE_VIEWPORT);
      await expectFitsWidth(page, dialog);
      await expectFitsWidth(
        page,
        dialog.getByRole('searchbox', { name: 'Search Zotero', exact: true })
      );
      await expectFitsWidth(page, collectionSelect(dialog));
      await zoteroScreenshot(host, page, 'live-zotero-collection-390');
      await page.setViewportSize(ZOTERO_DESKTOP_VIEWPORT);
      await libraryDocRow(dialog, PUBLIC_ITEM_TITLE).click();
      await expect(dialog).toBeHidden({ timeout: 45_000 });
      const source = await expectDeliveryArticle(page, PUBLIC_ARTICLE);
      const referenceId = requireDocId(page);
      const referenceNote = 'Check Quick Copy before exporting the bibliography.';
      await saveScopedPassageNote(
        page,
        source.locator('p').filter({ hasText: PUBLIC_ARTICLE.quote }),
        PUBLIC_ARTICLE.quote,
        referenceNote
      );
      await reopenLibraryDocument(page, 'PagedAttention.pdf', 'pagedattention');
      dialog = await openLibraryDialog(page);
      await zoteroTab(dialog).click();
      await collectionSelect(dialog).selectOption(PUBLIC_COLLECTION);
      await dialog
        .getByRole('searchbox', { name: 'Search Zotero', exact: true })
        .fill('creating_bibliographies');
      await libraryDocRow(dialog, PUBLIC_ITEM_TITLE).click();
      await expect(dialog).toBeHidden({ timeout: 45_000 });
      expect(requireDocId(page)).toBe(referenceId);
      await openNotebookWithNote(page, referenceNote);
      await zoteroScreenshot(host, page, 'live-zotero-url-note-desktop');
    } finally {
      await context.close();
    }
  });
}

test('delivers Zotero library browsing, nested collection search, PDF/web notes, extension capture, and offline fallback', async () => {
  await mkdir(fileURLToPath(new URL('../../artifacts/reviews/web-zotero/', import.meta.url)), {
    recursive: true
  });
  const liveMode = process.env.PAPER_READER_LIVE_WEB_ZOTERO;
  if (liveMode === 'all') {
    await runLiveArticleAcceptance();
    await runLiveZoteroAcceptance();
    return;
  }
  if (liveMode === 'zotero') {
    await runLiveZoteroAcceptance();
    return;
  }

  await withDesktopZoteroHost(async (host, fixture) => {
    const fixtureArticle = fixture.article;
    const context = await launchDeliveryContext(host, true);
    try {
      const page = context.pages()[0];
      await openDeliveryApp(page, host);
      await configureZoteroConnection(page, 'desktop');
      let dialog = await openLibraryDialog(page);
      await zoteroTab(dialog).click();
      await expect(dialog.getByText(/no (?:zotero )?items/i)).toBeVisible();
      fixture.populate();
      await dialog.getByRole('button', { name: 'Refresh', exact: true }).click();
      await collectionSelect(dialog).selectOption(fixtureCollection);
      await expect(collectionSelect(dialog).locator('option:checked')).toContainText(
        /Systems.*Papers/
      );
      const search = dialog.getByRole('searchbox', { name: 'Search Zotero', exact: true });
      await search.fill('No item matches this fixture query');
      await expect(dialog.getByText(/no (?:matching|results|items match)/i)).toBeVisible();
      await search.fill('PagedAttention');
      await libraryDocRow(dialog, fixturePdfTitle).click();
      await expect(dialog).toBeHidden();
      await expect(page.locator('#original .pdf-sheet').first()).toBeVisible();
      const pdfId = requireDocId(page);
      expect(pdfId, 'The Zotero attachment imported as its own file.').not.toBe('pagedattention');
      const attachmentRequest = fixture.requests.find(request => request.path === fixture.filePath);
      expect(
        attachmentRequest,
        'Opening must read bytes from the Zotero attachment route.'
      ).toBeTruthy();
      const pdfQuote = 'Efficient Memory Management';
      const pdfNote = 'Revisit how block allocation affects KV-cache fragmentation.';
      const pdfRun = page
        .locator('#original .pdf-native-text [data-block-id]')
        .filter({ hasText: pdfQuote })
        .first();
      await saveScopedPassageNote(page, pdfRun, pdfQuote, pdfNote);
      await zoteroScreenshot(host, page, 'fixture-zotero-pdf-note-desktop');

      const reader = await captureWebArticle(context, host, fixtureArticle.url);
      await expectDeliveryArticle(reader, fixtureArticle);
      await jumpToDeliverySection(reader, fixtureArticle.section);
      const articleNote = 'Compare the number of physical blocks with current cache occupancy.';
      await saveScopedPassageNote(
        reader,
        deliveryOriginalArticle(reader).locator('p').filter({ hasText: fixtureArticle.quote }),
        fixtureArticle.quote,
        articleNote
      );
      await fixture.close();

      dialog = await openLibraryDialog(reader);
      await zoteroTab(dialog).click();
      await expect(dialog.getByText(/open zotero on this computer/i)).toBeVisible();
      await expect(deviceTab(dialog)).toBeVisible();
      await zoteroScreenshot(host, reader, 'fixture-zotero-offline-desktop');
      await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
      await reopenLibraryDocument(reader, fixturePdfTitle, pdfId);
      await openNotebookWithNote(reader, pdfNote);
      fixture.assertReadOnly();
    } finally {
      await context.close();
    }
  });
});
