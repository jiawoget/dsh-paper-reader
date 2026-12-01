import type { Browser } from '@playwright/test';
import { bookRoot, sections, startPublisherFixture } from './book-reading-fixture.js';
import { expect, test, withPublisherHost } from './fixtures.js';
import { openReaderPage } from './helpers/reader.js';
import {
  assertShortcutsDialogContrast,
  dispatchImeEscapes,
  SHORTCUTS_ERROR_SCOPE,
  verifyExtensionLocale,
  verifyI18nAndTerminology
} from './helpers/shortcuts-i18n.js';
import type { HostFixture } from './host.js';

const APP_PATH = '/api/paper-reader/app/index.html';

async function verifyDesktopShortcutsAndSuppression(
  browser: Browser,
  host: HostFixture
): Promise<void> {
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1440, height: 900 }
  });
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  try {
    const page = await openReaderPage(context, host, '?doc=pagedattention&page=6', {
      tag: 'F6',
      scope: SHORTCUTS_ERROR_SCOPE,
      pageErrors,
      consoleErrors
    });

    const paperScroll = page.locator('#paperScroll');
    await paperScroll.focus();
    await page.keyboard.press('Shift+?');
    const dialog = page.locator('#shortcutsDialog');
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate(el => (el as HTMLDialogElement).open)).toBe(true);
    await expect(
      dialog.getByRole('heading', { name: 'Keyboard shortcuts', exact: true })
    ).toBeVisible();
    expect(await dialog.locator('table.shortcuts-table').count()).toBeGreaterThanOrEqual(4);
    await assertShortcutsDialogContrast(dialog);

    await page.keyboard.press('Shift+?');
    expect(await dialog.evaluate(el => (el as HTMLDialogElement).open)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('paperScroll');

    await page.locator('#more').click();
    await page
      .locator('#menu')
      .getByRole('button', { name: 'Keyboard shortcuts', exact: true })
      .click();
    await expect(dialog).toBeVisible();
    await page.locator('#closeShortcuts').click();
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('more');

    await paperScroll.focus();
    const zoom = page.locator('#zoom');
    await expect(zoom).toHaveValue('1');
    await page.keyboard.press('Shift++');
    await expect(zoom).toHaveValue('1.25');
    await page.keyboard.press('=');
    await expect(zoom).toHaveValue('1.5');
    await page.keyboard.press('Shift++');
    await expect(zoom).toHaveValue('2');
    await page.keyboard.press('Shift++');
    await expect(zoom).toHaveValue('2');
    await page.keyboard.press('-');
    await expect(zoom).toHaveValue('1.5');
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await expect(zoom).toHaveValue('1');
    await page.keyboard.press('-');
    await expect(zoom).toHaveValue('0.75');
    await page.keyboard.press('-');
    await expect(zoom).toHaveValue('0.75');
    await page.keyboard.press('=');

    const reader = page.locator('#reader');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');
    await page.keyboard.press('b');
    await expect(reader).toHaveAttribute('data-reading-mode', 'bilingual');
    await page.keyboard.press('b');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');

    await expect(reader).toHaveAttribute('data-notebook-open', 'false');
    await page.keyboard.press('n');
    await expect(reader).toHaveAttribute('data-notebook-open', 'true');
    await expect(page.locator('#notesTab')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('n');
    await expect(reader).toHaveAttribute('data-notebook-open', 'false');

    await page.keyboard.press('c');
    await expect(reader).toHaveAttribute('data-notebook-open', 'true');
    await expect(page.locator('#contentsTab')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('c');
    await expect(reader).toHaveAttribute('data-notebook-open', 'false');

    await paperScroll.focus();
    await expect(page.locator('#pageCount')).toHaveText('6 / 16');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#pageCount')).toHaveText('7 / 16');
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#pageCount')).toHaveText('6 / 16');

    await page.locator('#pageCount').click();
    await page.locator('#pageNumber').fill('1');
    await page.locator('#pageJump button[type="submit"]').click();
    await expect(page.locator('#pageCount')).toHaveText('1 / 16');
    await paperScroll.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#pageCount')).toHaveText('1 / 16');

    await page.locator('#pageCount').click();
    await page.locator('#pageNumber').fill('16');
    await page.locator('#pageJump button[type="submit"]').click();
    await expect(page.locator('#pageCount')).toHaveText('16 / 16');
    await paperScroll.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#pageCount')).toHaveText('16 / 16');

    await page.keyboard.press('Control+b');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');
    await page.keyboard.press('Meta+c');
    await expect(reader).toHaveAttribute('data-notebook-open', 'false');
    await page.keyboard.press('Alt+n');
    await expect(reader).toHaveAttribute('data-notebook-open', 'false');
    await page.keyboard.press('Control++');
    await expect(zoom).toHaveValue('1');
    await page.keyboard.press('Control+ArrowLeft');
    await expect(page.locator('#pageCount')).toHaveText('16 / 16');
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.locator('#pageCount')).toHaveText('1 / 16');
    await page.keyboard.press('Alt+ArrowRight');
    await expect(page.locator('#pageCount')).toHaveText('16 / 16');

    await page.locator('#pageCount').click();
    await expect(page.locator('#pageJump')).toBeVisible();
    await page.keyboard.press('b');
    await page.keyboard.press('Shift+?');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');
    expect(await dialog.evaluate(el => (el as HTMLDialogElement).open)).toBe(false);
    await page.keyboard.press('Escape');

    await page.locator('#library').click();
    await expect(page.locator('#dialog')).toBeVisible();
    await page.keyboard.press('b');
    await page.keyboard.press('Shift+?');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');
    expect(await dialog.evaluate(el => (el as HTMLDialogElement).open)).toBe(false);
    await page.locator('#closeDialog').click();

    await zoom.focus();
    await page.keyboard.press('b');
    await page.keyboard.press('Shift+?');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');
    expect(await dialog.evaluate(el => (el as HTMLDialogElement).open)).toBe(false);

    await paperScroll.focus();
    await page.keyboard.press('n');
    await page.getByRole('textbox', { name: 'Notes Markdown' }).click();
    await page.keyboard.type('bn?c+-');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');
    await expect(reader).toHaveAttribute('data-notebook-open', 'true');
    expect(await dialog.evaluate(el => (el as HTMLDialogElement).open)).toBe(false);
    await expect(zoom).toHaveValue('1');

    await page.locator('.paper-chat-toggle').click();
    const chatTextarea = page.getByRole('textbox', { name: 'Message about this paper' });
    await chatTextarea.click();
    await page.keyboard.type('b?n');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');
    expect(await dialog.evaluate(el => (el as HTMLDialogElement).open)).toBe(false);
    await expect(chatTextarea).toHaveValue('b?n');
    await page.locator('.paper-chat-toggle').click();
    await page.locator('#closeRail').click();

    await page.evaluate(() => {
      const box = document.createElement('div');
      box.id = 'test-ce';
      box.contentEditable = 'true';
      document.body.append(box);
      box.focus();
    });
    await page.keyboard.type('b?n');
    await expect(reader).toHaveAttribute('data-reading-mode', 'source');
    expect(await dialog.evaluate(el => (el as HTMLDialogElement).open)).toBe(false);
    await page.evaluate(() => document.getElementById('test-ce')?.remove());

    const bookRes = await context.request.post(host.origin + '/api/paper-reader/action', {
      data: { op: 'web.open', payload: { url: bookRoot + sections.start.slug } }
    });
    expect(bookRes.status()).toBe(200);
    const { doc: bookDoc } = (await bookRes.json()) as {
      doc: { id: string; book: { sections: { title: string }[] } };
    };
    await page.goto(`${host.origin}${APP_PATH}?doc=${bookDoc.id}&page=1`, {
      waitUntil: 'domcontentloaded'
    });
    await expect(page.locator('#loading')).toBeHidden();
    await paperScroll.focus();
    await page.keyboard.press('ArrowLeft');
    expect(new URL(page.url()).searchParams.get('page')).toBe('1');
    await page.keyboard.press('ArrowRight');
    await page.waitForURL(url => url.searchParams.get('page') === '2');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#docMeta')).toHaveText(bookDoc.book.sections[1].title);
    await paperScroll.focus();
    await page.keyboard.press('ArrowLeft');
    await page.waitForURL(url => url.searchParams.get('page') === '1');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.locator('#docMeta')).toHaveText(bookDoc.book.sections[0].title);

    const lastSection = String(bookDoc.book.sections.length);
    await page.goto(`${host.origin}${APP_PATH}?doc=${bookDoc.id}&page=${lastSection}`, {
      waitUntil: 'domcontentloaded'
    });
    await expect(page.locator('#loading')).toBeHidden();
    await paperScroll.focus();
    await page.keyboard.press('ArrowRight');
    expect(new URL(page.url()).searchParams.get('page')).toBe(lastSection);

    const webRes = await context.request.post(host.origin + '/api/paper-reader/action', {
      data: {
        op: 'web.import',
        payload: {
          title: 'Plain Web Article',
          url: 'https://example.org/plain-article',
          paragraphs: ['First paragraph.', 'Second paragraph.']
        }
      }
    });
    expect(webRes.status()).toBe(200);
    const { doc: webDoc } = (await webRes.json()) as { doc: { id: string } };
    await page.goto(`${host.origin}${APP_PATH}?doc=${webDoc.id}`, {
      waitUntil: 'domcontentloaded'
    });
    await expect(page.locator('#loading')).toBeHidden();
    await paperScroll.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    expect(new URL(page.url()).searchParams.get('doc')).toBe(webDoc.id);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }

  const mobileDark = await browser.newContext({
    locale: 'zh-CN',
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true
  });
  const mPageErrors: string[] = [];
  const mConsoleErrors: string[] = [];
  try {
    const mPage = await openReaderPage(mobileDark, host, '?doc=pagedattention&page=6', {
      tag: 'F6-mobile',
      scope: SHORTCUTS_ERROR_SCOPE,
      pageErrors: mPageErrors,
      consoleErrors: mConsoleErrors
    });
    expect(await mPage.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
    await mPage.locator('#more').click();
    await mPage.locator('#menu').getByRole('button', { name: '快捷键', exact: true }).click();
    const mDialog = mPage.locator('#shortcutsDialog');
    await expect(mDialog).toBeVisible();
    const mobileAudit = await mDialog.evaluate(() => {
      const closeRect = document.getElementById('closeShortcuts')!.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        dialogOverflow:
          document.getElementById('shortcutsDialog')!.scrollWidth -
          document.getElementById('shortcutsDialog')!.clientWidth,
        closeWidth: closeRect.width,
        closeHeight: closeRect.height
      };
    });
    expect(mobileAudit.overflow).toBeLessThanOrEqual(1);
    expect(mobileAudit.dialogOverflow).toBeLessThanOrEqual(1);
    expect(mobileAudit.closeWidth).toBeGreaterThanOrEqual(44);
    expect(mobileAudit.closeHeight).toBeGreaterThanOrEqual(44);
    await assertShortcutsDialogContrast(mDialog);
    expect(mPageErrors).toEqual([]);
    expect(mConsoleErrors).toEqual([]);
  } finally {
    await mobileDark.close();
  }
}

async function verifyImeEscapeGuards(browser: Browser, host: HostFixture): Promise<void> {
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 }
  });
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  try {
    const page = await openReaderPage(context, host, '?doc=pagedattention&page=6', {
      tag: 'IME',
      scope: SHORTCUTS_ERROR_SCOPE,
      pageErrors,
      consoleErrors
    });
    const reader = page.locator('#reader');

    await page.locator('#mobileRail').click();
    await expect(reader).toHaveAttribute('data-notebook-open', 'true');
    const cmContent = page.locator('.cm-content');
    await expect(cmContent).toBeVisible();
    await cmContent.click();
    await dispatchImeEscapes(page, '.cm-content');
    await expect(reader).toHaveAttribute('data-notebook-open', 'true');
    await page.keyboard.press('Escape');
    await expect(reader).toHaveAttribute('data-notebook-open', 'false');

    await page.locator('#readText').click();
    await page
      .getByRole('region', { name: '本页正文' })
      .getByRole('button', { name: /选中此段 · 第 6 页 · 第 2 段$/ })
      .click();
    const card = page.locator('#card');
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: '提问', exact: true }).click();
    await expect(page.locator('#card .chat-composer textarea')).toBeVisible();
    await expect(card).toHaveAttribute('data-workspace', 'chat');
    await dispatchImeEscapes(page, '#card .chat-composer textarea');
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('data-workspace', 'chat');
    await page.keyboard.press('Escape');
    expect(await card.getAttribute('data-workspace')).toBeNull();
    await page.keyboard.press('Escape');
    await expect(card).toBeHidden();
    await page.locator('#readText').click();

    const figure = page.locator('#original .pdf-figure[data-block-id="figure-6"]');
    await figure.scrollIntoViewIfNeeded();
    const bounds = (await figure.boundingBox())!;
    await page.locator('#placePin').click();
    await page.mouse.click(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.35);
    const popover = page.locator('.annotation-popover');
    await expect(popover).toBeVisible();
    await expect(page.locator('.annotation-popover textarea')).toBeVisible();
    await dispatchImeEscapes(page, '.annotation-popover textarea');
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
}

test('verifies keyboard shortcuts, IME Escape guards, EN/ZH/ja-JP i18n terminology, and extension locales', async ({
  browser
}) => {
  test.setTimeout(150_000);
  const fixture = await startPublisherFixture();
  try {
    await withPublisherHost(
      { logPrefix: 'paper-reader-shortcuts-i18n', publisherOrigin: fixture.origin },
      async host => {
        await verifyDesktopShortcutsAndSuppression(browser, host);
        await verifyImeEscapeGuards(browser, host);
        await verifyI18nAndTerminology(browser, host);
        await verifyExtensionLocale(host, 'zh-CN');
        await verifyExtensionLocale(host, 'en-US');
      }
    );
  } finally {
    await fixture.close();
  }
});
