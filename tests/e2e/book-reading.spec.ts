import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
  bookRoot,
  chapters,
  cmsDetailPath,
  cmsPath,
  fixtureBlog,
  fixturePassages,
  googleUrl,
  sections,
  startPublisherFixture
} from './book-reading-fixture.js';
import { until } from './extension-controls.js';
import { expect, test, withPublisherHost } from './fixtures.js';
import {
  articleParagraph,
  BLOG_NOTE,
  BOOK_MOBILE,
  BOOK_NOTES,
  BOOK_VIEWPORT,
  chapterTitle,
  chooseBookSection,
  connectVault,
  contentsPanel,
  contentsToggle,
  expectActiveSection,
  expectCurrentContentsEntry,
  expectFitsWidth,
  hideNotebook,
  launchBookContext,
  noteLine,
  openBookApp,
  openNotebookWithNote,
  originalArticle,
  pasteWebAddress,
  savePassageNote,
  showContents,
  traceBookRequests,
  verifyBookVaultFiles
} from './helpers/book-reading.js';
import type { HostFixture } from './host.js';
import { withNativeNotebook } from './native-notebook.js';

async function relativeTop(target: Locator): Promise<number> {
  return target.evaluate(
    element =>
      element.getBoundingClientRect().top -
      document.querySelector('#paperScroll')!.getBoundingClientRect().top
  );
}

function readingAnchor(page: Page): Promise<string | undefined> {
  return page.locator('#paperScroll').evaluate(scroller => {
    const line = scroller.getBoundingClientRect().top + Math.min(48, scroller.clientHeight / 8);
    return [...scroller.querySelectorAll<HTMLElement>('#original .web-reading-row')].find(
      row => row.getBoundingClientRect().bottom > line
    )?.dataset.anchor;
  });
}

async function verifyNativeVaultLinks(
  host: HostFixture,
  vault: string,
  saved: Awaited<ReturnType<typeof verifyBookVaultFiles>>
): Promise<string> {
  let activated = saved.links[0].publisher.href;
  await withNativeNotebook(host.scratch, vault, saved.second.file, async native => {
    if (!native) {
      return;
    }
    const tree = native.locator('.nav-files-container');
    for (const folder of ['Paper Reader', 'principles-finance']) {
      const row = tree
        .locator('.nav-folder-title')
        .filter({ has: native.getByText(folder, { exact: true }) })
        .first();
      const collapsed = await row
        .locator('..')
        .evaluate(element => element.classList.contains('is-collapsed'));
      if (collapsed) {
        await row.click();
      }
    }
    await tree
      .locator('.nav-file-title')
      .getByText(path.basename(saved.first.file, '.md'), { exact: true })
      .click();
    await native.bringToFront();
    const readingPane = native.locator('.workspace-split.mod-root');
    await expect(readingPane.getByText(BOOK_NOTES[0], { exact: true }).first()).toBeVisible();
    const preview = readingPane.locator('.markdown-preview-view');
    if (!(await preview.isVisible())) {
      await readingPane
        .locator('.view-actions')
        .getByLabel(/switch to reading view|切换至阅读视图/i)
        .click();
    }
    const link = preview.locator('a[href=' + JSON.stringify(activated) + ']').first();
    await expect(link).toBeVisible();
    await link.evaluate(element =>
      element.addEventListener(
        'click',
        event => {
          event.preventDefault();
          event.stopImmediatePropagation();
          document.documentElement.dataset.activatedPublisherLink = (
            element as HTMLAnchorElement
          ).href;
        },
        { capture: true, once: true }
      )
    );
    await link.click();
    activated = (await native.locator('html').getAttribute('data-activated-publisher-link')) ?? '';
    expect(activated).toBe(saved.links[0].publisher.href);
    await link
      .locator('xpath=ancestor::p[1]')
      .getByRole('link', { name: 'Library copy', exact: true })
      .click();
    const active = native.locator('.workspace-leaf.mod-active');
    await expect(
      active
        .locator('.view-header-title')
        .getByText(path.basename(saved.links[0].file, '.md'), { exact: true })
    ).toBeVisible();
    await expect(
      active.getByText(fixturePassages.first, { exact: false }).filter({ visible: true }).first()
    ).toBeVisible();
  });
  return activated;
}

async function runBookJourney(
  host: HostFixture,
  vault: string,
  trace: ReturnType<typeof traceBookRequests>,
  fixtureOrigin: string
): Promise<void> {
  const context = await launchBookContext(host, 'book-chrome');
  let saved: Awaited<ReturnType<typeof verifyBookVaultFiles>>;
  let bookId: string;
  let bookAnchor: string;
  let beforeTop: number;
  try {
    const page = context.pages()[0];
    await openBookApp(page, host);
    await pasteWebAddress(page, bookRoot);
    const landing = await expectActiveSection(page, sections.start);
    bookId = landing.doc;
    await trace.expect('Open book landing', [cmsPath, cmsDetailPath, sections.start.slug]);

    const contents = contentsPanel(page);
    await expect(contents).toBeVisible();
    await expectCurrentContentsEntry(page, sections.start.title);
    const groups = contents.locator('details');
    expect(await groups.count()).toBeGreaterThanOrEqual(3);
    expect(await contents.locator('.toc-entry').count()).toBeGreaterThanOrEqual(9);
    for (const chapter of chapters) {
      expect(
        await groups
          .locator('summary')
          .evaluateAll(
            (summaries, title) => summaries.some(summary => summary.textContent?.trim() === title),
            chapter
          )
      ).toBe(true);
    }
    await hideNotebook(page);
    await expect(contents).toBeHidden();
    await contentsToggle(page).press('Enter');
    await expect(contents).toBeVisible();
    await expect(contentsToggle(page)).toHaveAttribute('aria-expanded', 'true');
    await expectCurrentContentsEntry(page, sections.start.title);
    await trace.expect('Inspect book contents without fetching more sections', []);
    await connectVault(page, vault);

    await page.getByRole('button', { name: 'Next section', exact: true }).click();
    expect((await expectActiveSection(page, sections.first)).doc).toBe(bookId);
    await trace.expect('Next section', [sections.first.slug]);
    await savePassageNote(page, fixturePassages.first, BOOK_NOTES[0]);
    await expect(chapterTitle(page)).toHaveText(/Introduction to Finance/);
    await hideNotebook(page);
    await page.getByRole('button', { name: 'Previous section', exact: true }).click();
    await expectActiveSection(page, sections.start);
    await trace.expect('Previous cached section', []);

    const second = await chooseBookSection(page, sections.second);
    expect(second.doc).toBe(bookId);
    await trace.expect('Contents to second section', [sections.second.slug]);
    await savePassageNote(page, fixturePassages.second, BOOK_NOTES[1]);
    await expect(noteLine(page, BOOK_NOTES[0])).toBeVisible();
    await hideNotebook(page);

    const far = await chooseBookSection(page, sections.far);
    expect(far.number - second.number).toBeGreaterThanOrEqual(3);
    await trace.expect('Jump ahead with contents', [sections.far.slug]);
    const chapterTwo = await chooseBookSection(page, sections.otherChapter);
    await trace.expect('Open another publisher chapter', [sections.otherChapter.slug]);
    await savePassageNote(page, fixturePassages.otherChapter, BOOK_NOTES[2]);
    await expect(chapterTitle(page)).toHaveText(/Corporate Structure and Governance/);
    expect(await noteLine(page, BOOK_NOTES[0]).count()).toBe(0);
    expect(chapterTwo.doc).toBe(bookId);

    saved = await verifyBookVaultFiles(vault);
    const chapterUri = await page
      .getByRole('link', { name: 'Open in Obsidian', exact: true })
      .getAttribute('href');
    expect(chapterUri).toBeTruthy();
    expect(new URL(chapterUri!).searchParams.get('path')).toBe(saved.second.file);
    await hideNotebook(page);

    await chooseBookSection(page, sections.second);
    await openNotebookWithNote(page, BOOK_NOTES[0]);
    await expect(noteLine(page, BOOK_NOTES[1])).toBeVisible();
    expect(
      await page
        .locator('#rail .cm-content')
        .getByText('# ' + chapters[0], { exact: true })
        .count()
    ).toBe(0);
    const chapterOneUri = await page
      .getByRole('link', { name: 'Open in Obsidian', exact: true })
      .getAttribute('href');
    expect(new URL(chapterOneUri!).searchParams.get('path')).toBe(saved.first.file);
    await hideNotebook(page);

    const spot = articleParagraph(page, fixturePassages.resume);
    const anchor = await spot.locator('..').getAttribute('data-anchor');
    expect(anchor).toBeTruthy();
    bookAnchor = anchor!;
    await spot.evaluate(element => {
      const scroll = document.querySelector('#paperScroll')!;
      const row = element.closest('.web-reading-row')!;
      scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 36;
    });
    beforeTop = await relativeTop(spot);
    expect(await readingAnchor(page)).toBe(bookAnchor);
    await trace.expect('Return to cached section and read a paragraph', []);
  } finally {
    await context.close();
  }

  const fresh = await launchBookContext(host, 'book-chrome-fresh');
  try {
    const page = fresh.pages()[0];
    await openBookApp(page, host);
    expect(
      await page.evaluate(id => localStorage.getItem('reader.book-position.' + id), bookId)
    ).toBeNull();
    const progressRes = await page.request.post(host.origin + '/api/paper-reader/action', {
      data: { op: 'book.progress.get', payload: { docId: bookId } }
    });
    expect(progressRes.ok()).toBe(true);

    await page.getByRole('button', { name: 'Open library', exact: true }).click();
    const library = page.getByRole('dialog', { name: 'Library', exact: true });
    await library.getByRole('tab', { name: 'On this device', exact: true }).click();
    const row = library.getByRole('link', { name: /^Principles of Finance(?: |$)/ });
    await expect(row.first()).toBeVisible();
    expect(await row.count()).toBe(1);
    await row.click();
    await expect(library).toBeHidden();
    expect((await expectActiveSection(page, sections.second)).doc).toBe(bookId);

    const spot = articleParagraph(page, fixturePassages.resume);
    await expect(spot.locator('..')).toHaveAttribute('data-anchor', bookAnchor);
    await until(
      async () =>
        (await readingAnchor(page)) === bookAnchor &&
        Math.abs((await relativeTop(spot)) - beforeTop) <= 40,
      'A fresh Chrome profile must reopen at the same paragraph without browser-local state.'
    );
    await trace.expect('Reopen in fresh Chrome from device library', []);

    await page.setViewportSize(BOOK_MOBILE);
    await expectFitsWidth(page, originalArticle(page));
    await expectFitsWidth(page, contentsToggle(page));
    await expectFitsWidth(page, page.getByRole('button', { name: 'Next section', exact: true }));
    await spot.scrollIntoViewIfNeeded();
    await showContents(page);
    await expectFitsWidth(page, contentsPanel(page));
    await chooseBookSection(page, sections.first);
    await expect(contentsPanel(page)).toBeHidden();
    await trace.expect('Choose a cached book section from the narrow sidebar', []);
    await page.setViewportSize(BOOK_VIEWPORT);
    await expect(contentsPanel(page)).toBeVisible();

    await pasteWebAddress(page, bookRoot + sections.first.slug);
    expect((await expectActiveSection(page, sections.first)).doc).toBe(bookId);
    await trace.expect('Explicit section URL overrides saved reading position', []);
    await openNotebookWithNote(page, BOOK_NOTES[1]);
    const linkedNote = await noteLine(page, BOOK_NOTES[1]).getAttribute('data-note-id');
    expect(linkedNote).toBeTruthy();
    const chip = page.locator(
      '#rail .notebook-source[data-note-id=' + JSON.stringify(linkedNote) + '] .source-chip'
    );
    expect((await chip.innerText()).split(sections.second.title)).toHaveLength(2);
    await chip.click();
    await expectActiveSection(page, sections.second);
    await expect(
      originalArticle(page).locator('.is-located').filter({ hasText: fixturePassages.second })
    ).toBeVisible();
    await trace.expect('Click cross-section notebook source chip', []);

    const activated = await verifyNativeVaultLinks(host, vault, saved);
    const reopened = await fresh.newPage();
    await reopened.route(bookRoot + '**', async route => {
      const response = await fresh.request.get(
        fixtureOrigin + new URL(route.request().url()).pathname,
        { headers: { 'x-reader-e2e-original-url': route.request().url() } }
      );
      await route.fulfill({ response });
    });
    await reopened.goto(activated, { waitUntil: 'domcontentloaded' });
    const fragment = decodeURIComponent(saved.links[0].publisher.hash.slice(1));
    expect(await reopened.locator('[id=' + JSON.stringify(fragment) + ']').innerText()).toContain(
      fixturePassages.first
    );
    await trace.expect('Follow vault citation directly to the original publisher paragraph', []);
  } finally {
    await fresh.close();
  }
}

async function verifyHeadingAndFigure(page: Page, heading: string, captionText: string) {
  const contents = await showContents(page);
  await contents.getByRole('button', { name: heading, exact: true }).click();
  const target = originalArticle(page).getByRole('heading', { name: heading, exact: true });
  await until(
    () =>
      target.evaluate(element => {
        const box = element.getBoundingClientRect();
        const bounds = document.querySelector('#paperScroll')!.getBoundingClientRect();
        return box.bottom > bounds.top && box.top < bounds.bottom;
      }),
    'The outline must scroll to ' + heading + '.'
  );
  if (await contents.isVisible()) {
    await expectCurrentContentsEntry(page, heading);
  }
  const caption = originalArticle(page)
    .locator('figcaption')
    .filter({ hasText: captionText })
    .first();
  await expect(caption).toBeVisible();
  const id = await caption.getAttribute('id');
  expect(id).toBeTruthy();
  const photo = originalArticle(page)
    .locator('img[aria-describedby=' + JSON.stringify(id) + ']')
    .first();
  await photo.scrollIntoViewIfNeeded();
  await until(
    () =>
      photo.evaluate(
        (image: HTMLImageElement) => image.complete && image.naturalWidth > 1 && Boolean(image.alt)
      ),
    'The real article figure must load with its own alt text and caption.'
  );
  await photo.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
  });
  return photo;
}

async function checkGoogleStory(page: Page): Promise<Locator> {
  const story = originalArticle(page);
  await expect(story.getByRole('heading', { name: fixtureBlog.title, exact: true })).toBeVisible({
    timeout: 45_000
  });
  await expect(story.getByRole('link', { name: 'Original webpage', exact: true })).toHaveAttribute(
    'href',
    googleUrl
  );
  for (const chrome of [
    'Explore our many areas of focus',
    'Other posts of interest',
    'Privacy and Terms'
  ]) {
    expect(await story.getByText(chrome, { exact: true }).count()).toBe(0);
  }
  await verifyHeadingAndFigure(page, 'Introducing WikiProfile', fixtureBlog.wikiCaption);
  return verifyHeadingAndFigure(page, 'Why does recall fail?', fixtureBlog.whyCaption);
}

async function runBlogJourney(host: HostFixture): Promise<void> {
  const context = await launchBookContext(host, 'blog-chrome');
  try {
    const page = context.pages()[0];
    await openBookApp(page, host);
    await pasteWebAddress(page, googleUrl);
    await checkGoogleStory(page);
    const earlierHeading = originalArticle(page).getByRole('heading', {
      name: 'Introducing WikiProfile',
      exact: true
    });
    await earlierHeading.evaluate(element => {
      const scroll = document.querySelector('#paperScroll')!;
      scroll.scrollTop +=
        element.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 12;
    });
    await expectCurrentContentsEntry(page, 'Introducing WikiProfile');
    await savePassageNote(page, fixtureBlog.noteQuote, BLOG_NOTE);
    await page.locator('#rail .source-chip').first().click();
    await expect(
      originalArticle(page).locator('.is-located').filter({ hasText: fixtureBlog.noteQuote })
    ).toBeVisible();

    await page.setViewportSize(BOOK_MOBILE);
    await hideNotebook(page);
    const graphic = await checkGoogleStory(page);
    await expectFitsWidth(page, originalArticle(page));
    await expectFitsWidth(page, graphic);
  } finally {
    await context.close();
  }
}

test('reads OpenStax book sections lazily with chapter vault notes and fresh-profile resume, plus cleaned Google blog articles', async () => {
  test.setTimeout(150_000);
  const fixture = await startPublisherFixture();
  try {
    await withPublisherHost(
      { logPrefix: 'paper-reader-publisher', publisherOrigin: fixture.origin },
      async (host, logFile) => {
        const vault = path.join(host.scratch, 'Acceptance vault');
        await mkdir(path.join(vault, '.obsidian'), { recursive: true });
        const trace = traceBookRequests(logFile);
        await runBookJourney(host, vault, trace, fixture.origin);
        await runBlogJourney(host);
      }
    );
  } finally {
    await fixture.close();
  }
});
