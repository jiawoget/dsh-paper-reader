import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { cardElement, openToolbar, until } from '../extension-controls.js';
import type { HostFixture } from '../host.js';
import {
  computeElementMetrics,
  inspectShadowCardMetrics,
  type RawElementSample
} from './contrast.js';
import { assertNoEnBannedTerms, assertNoZhEnglishLeaks, collectChromeStrings } from './i18n.js';
import { openReaderPage, type ErrorScope } from './reader.js';

const EXTENSION_PATH = fileURLToPath(new URL('../../../dist/extension', import.meta.url));
export const SHORTCUTS_ERROR_SCOPE: ErrorScope = {
  allowZotero503: true,
  allowExpected404: true
};

export async function assertShortcutsDialogContrast(dialog: Locator): Promise<void> {
  const samples = await dialog.evaluate((): (RawElementSample & { tag: string })[] => {
    const darkRoot = document.documentElement.dataset.theme === 'dark';
    return [
      ...document.querySelectorAll(
        '#shortcutsDialog h2, #shortcutsDialog h3, #shortcutsDialog th, #shortcutsDialog td, #shortcutsDialog kbd'
      )
    ].map(el => {
      const layers: string[] = [];
      for (let cur: Element | null = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
        layers.push(getComputedStyle(cur).backgroundColor);
      }
      const s = getComputedStyle(el);
      return {
        tag: el.tagName,
        fg: s.color,
        layers,
        darkRoot,
        fontSize: parseFloat(s.fontSize) || 0,
        colorScheme: s.colorScheme
      };
    });
  });
  for (const s of samples) {
    const m = computeElementMetrics(s);
    expect(m.ratio).toBeGreaterThanOrEqual(4.5);
    expect(m.fontSize).toBeGreaterThanOrEqual(12);
  }
}

export async function dispatchImeEscapes(page: Page, selector: string): Promise<void> {
  const checked = await page.locator(selector).evaluate(target => {
    const el = target as HTMLElement;
    el.focus();
    const evComposing = new KeyboardEvent('keydown', {
      key: 'Escape',
      isComposing: true,
      bubbles: true,
      cancelable: true
    });
    el.dispatchEvent(evComposing);
    const evKeyCode229 = new KeyboardEvent('keydown', {
      key: 'Escape',
      keyCode: 229,
      bubbles: true,
      cancelable: true
    });
    el.dispatchEvent(evKeyCode229);
    return { isComposing: evComposing.isComposing, keyCode229: evKeyCode229.keyCode };
  });
  expect(checked.isComposing).toBe(true);
  expect(checked.keyCode229).toBe(229);
}

async function verifyZhReaderChromeAndModals(zhPage: Page, host: HostFixture): Promise<void> {
  expect(await zhPage.evaluate(() => document.documentElement.lang)).toBe('zh-CN');
  await expect(zhPage.locator('#mobileRail')).toHaveAttribute('aria-label', '打开笔记');
  await expect(zhPage.locator('#rail')).toHaveAttribute('aria-label', '阅读笔记');
  await expect(zhPage.locator('#closeRail')).toHaveAttribute('aria-label', '关闭笔记');
  await expect(zhPage.locator('#notesSplit')).toHaveAttribute('aria-label', '调整笔记宽度');
  await expect(zhPage.locator('#notebookPose')).toHaveAttribute('aria-label', '笔记位置');
  await expect(zhPage.locator('.paper-chat')).toHaveAttribute('aria-label', '全文问答');

  await zhPage.locator('#mobileRail').click();
  expect(await zhPage.locator('.rail-head [role="tab"]').allInnerTexts()).toEqual([
    '目录',
    '笔记',
    '标记',
    '文献'
  ]);
  await expect(zhPage.locator('.highlight-preference')).toBeHidden();
  expect(await zhPage.locator('#highlightDisplay option').allTextContents()).toEqual([
    '随笔记显示',
    '仅在标记中显示'
  ]);
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Notes tab');

  await zhPage.locator('#annotationsTab').click();
  await expect(
    zhPage.locator('.annotation-workspace').getByRole('heading', { name: '标记', exact: true })
  ).toBeVisible();
  expect((await zhPage.locator('#notebookHandle').innerText()).trim()).toBe('标记');
  await expect(zhPage.locator('.annotation-workspace')).toHaveAttribute('aria-label', '本篇标记');
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Marks tab');

  await zhPage.locator('#refsTab').click();
  await expect(zhPage.getByText('导出引文', { exact: true })).toBeVisible();
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Reference tab');

  await zhPage.locator('#contentsTab').click();
  await expect(zhPage.locator('.toc-fold').first()).toBeVisible();
  const foldLabel = await zhPage.locator('.toc-fold').first().getAttribute('aria-label');
  expect(foldLabel?.startsWith('下级目录 · ')).toBe(true);
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Contents tab');

  await zhPage.locator('.paper-chat-toggle').click();
  await expect(zhPage.getByText('请连接模型以使用全文问答。', { exact: true })).toBeVisible();
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Paper chat');
  await zhPage.locator('.paper-chat-toggle').click();

  await zhPage.locator('#closeRail').click();
  await zhPage.locator('#parallel').click();
  await zhPage.locator('#translationMode').selectOption('passage');
  expect((await zhPage.locator('#translationInfo').innerText()).trim()).toBe('第 6 页 · 第 2 段');
  await zhPage.locator('#translationMode').selectOption('page');
  await zhPage.locator('#originalMode').click();

  await zhPage.locator('#readText').click();
  const pickLabels = await zhPage
    .locator('.passage-pick')
    .evaluateAll(els => els.map(el => el.getAttribute('aria-label') || ''));
  expect(pickLabels.length).toBeGreaterThanOrEqual(6);
  for (const pickLabel of pickLabels) {
    expect(pickLabel).not.toMatch(/\b(?:Use passage|Figure|Page \d+ · Paragraph)\b/i);
  }
  expect(pickLabels.some(l => l.includes('图 6'))).toBe(true);
  expect(pickLabels.some(l => l.includes('第 6 页 · 第 2 段'))).toBe(true);
  expect(pickLabels.some(l => l.includes('图 7'))).toBe(true);

  const card = zhPage.locator('#card');
  await zhPage
    .getByRole('region', { name: '本页正文' })
    .getByRole('button', { name: /选中此段 · 图 6$/ })
    .click();
  await expect(card).toBeVisible();
  expect((await card.locator('.selection-location').innerText()).trim()).toBe('第 6 页 · 图 6');
  await zhPage.keyboard.press('Escape');

  await zhPage
    .getByRole('region', { name: '本页正文' })
    .getByRole('button', { name: /选中此段 · 第 6 页 · 第 2 段$/ })
    .click();
  await expect(card).toBeVisible();
  expect((await card.locator('.selection-location').innerText()).trim()).toBe('第 6 页 · 第 2 段');
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Selection card');
  await card.getByRole('button', { name: '记笔记', exact: true }).click();
  await expect(card.getByRole('textbox', { name: '笔记内容', exact: true })).toBeVisible();
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Selection notes');
  await card.getByRole('button', { name: '提问', exact: true }).click();
  await expect(card.getByRole('textbox', { name: '针对此选段提问', exact: true })).toBeVisible();
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Selection chat');
  await zhPage.keyboard.press('Escape');
  await zhPage.keyboard.press('Escape');
  await zhPage.locator('#readText').click();

  await zhPage.goto(host.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=7', {
    waitUntil: 'domcontentloaded'
  });
  await expect(zhPage.locator('#loading')).toBeHidden();
  await zhPage.locator('#readText').click();
  await zhPage
    .getByRole('region', { name: '本页正文' })
    .getByRole('button', { name: /选中此段 · 第 7 页 · 第 2 段$/ })
    .click();
  await expect(card).toBeVisible();
  expect((await card.locator('.selection-location').innerText()).trim()).toBe('第 7 页 · 第 2 段');
  await card.getByRole('button', { name: '高亮', exact: true }).click();
  if (await zhPage.locator('#rail').isHidden()) {
    await zhPage.locator('#mobileRail').click();
  }
  await zhPage.locator('#annotationsTab').click();
  await zhPage.locator('.annotation-entry').first().click();
  expect((await zhPage.locator('.annotation-editor .source-chip').innerText()).trim()).toBe(
    '第 7 页 · 第 2 段'
  );
  await zhPage
    .locator('.annotation-editor')
    .getByRole('button', { name: '移除', exact: true })
    .click();
  await zhPage
    .locator('.annotation-editor')
    .getByRole('button', { name: '移除标记', exact: true })
    .click();
  await zhPage.locator('#closeRail').click();
  await zhPage.locator('#readText').click();
  await zhPage.goto(host.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6', {
    waitUntil: 'domcontentloaded'
  });
  await expect(zhPage.locator('#loading')).toBeHidden();

  await zhPage.locator('#library').click();
  const modal = zhPage.locator('#dialog');
  await expect(modal).toBeVisible();
  await modal.getByRole('tab', { name: '本机文档', exact: true }).click();
  const sampleRow = modal.locator('.doc-row').filter({ hasText: 'PagedAttention.pdf' });
  await expect(sampleRow).toBeVisible();
  expect(await sampleRow.innerText()).toContain('16 页');
  await modal.getByRole('button', { name: '打开网页', exact: true }).click();
  await modal.getByLabel('网页地址', { exact: true }).fill('ftp://invalid.example');
  await modal
    .locator('#library-url-form')
    .evaluate(form =>
      (form as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }))
    );
  await expect(
    modal.getByText('请输入以 http 或 https 开头的网页地址。', { exact: true })
  ).toBeVisible();
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Library modal');
  await zhPage.locator('#closeDialog').click();

  await zhPage.locator('#more').click();
  await zhPage.locator('#menu').getByRole('button', { name: '连接设置', exact: true }).click();
  await expect(modal).toBeVisible();
  await modal
    .getByRole('combobox', { name: '翻译目标语言', exact: true })
    .selectOption('__custom__');
  const zhCustomInput = modal.getByLabel('自定义目标语言', { exact: true });
  await zhCustomInput.fill('   ');
  await modal.getByRole('button', { name: '保存连接设置', exact: true }).click();
  const zhToast = zhPage.locator('#toast');
  await expect(zhToast).toBeVisible();
  expect((await zhToast.innerText()).trim()).toBe('请输入翻译目标语言。');
  await zhCustomInput.evaluate(el => {
    const input = el as HTMLInputElement;
    input.removeAttribute('maxlength');
    input.value = 'A'.repeat(65);
  });
  await modal.getByRole('button', { name: '保存连接设置', exact: true }).click();
  await expect(zhToast).toBeVisible();
  expect((await zhToast.innerText()).trim()).toBe('翻译目标语言最多 64 个字符。');
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Connections AI tab');
  await modal.getByRole('tab', { name: 'Obsidian', exact: true }).click();
  await expect(modal.getByLabel('Obsidian 笔记库文件夹', { exact: true })).toBeVisible();
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Connections Obsidian tab');
  await modal.getByRole('tab', { name: 'Zotero', exact: true }).click();
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Connections Zotero tab');
  await zhPage.locator('#closeDialog').click();

  await zhPage.locator('#more').click();
  await zhPage.locator('#menu').getByRole('button', { name: '生词与历史', exact: true }).click();
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('tab', { name: '生词', exact: true })).toBeVisible();
  await expect(modal.getByRole('tab', { name: '历史', exact: true })).toBeVisible();
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Collections modal');
  await zhPage.locator('#closeDialog').click();

  await zhPage.locator('#more').click();
  await zhPage.locator('#menu').getByRole('button', { name: '快捷键', exact: true }).click();
  await expect(zhPage.locator('#shortcutsDialog')).toBeVisible();
  assertNoZhEnglishLeaks(await collectChromeStrings(zhPage), 'zh-CN Shortcuts modal');
  await zhPage.locator('#closeShortcuts').click();
}

export async function verifyI18nAndTerminology(browser: Browser, host: HostFixture): Promise<void> {
  const zhCtx = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 }
  });
  const zhPageErrors: string[] = [];
  const zhConsoleErrors: string[] = [];
  try {
    const zhPage = await openReaderPage(zhCtx, host, '?doc=pagedattention&page=6', {
      tag: 'F7-zh',
      scope: SHORTCUTS_ERROR_SCOPE,
      pageErrors: zhPageErrors,
      consoleErrors: zhConsoleErrors
    });
    await verifyZhReaderChromeAndModals(zhPage, host);
    expect(zhPageErrors).toEqual([]);
    expect(zhConsoleErrors).toEqual([]);
  } finally {
    await zhCtx.close();
  }

  const bareZhCtx = await browser.newContext({
    locale: 'zh',
    viewport: { width: 1280, height: 800 }
  });
  try {
    const bareZhPage = await openReaderPage(bareZhCtx, host);
    expect(await bareZhPage.evaluate(() => document.documentElement.lang)).toBe('zh-CN');
    await expect(bareZhPage.locator('#annotationsTab')).toHaveText('标记');
    await bareZhPage.locator('#parallel').click();
    await bareZhPage.locator('#translationMode').selectOption('passage');
    expect((await bareZhPage.locator('#translationInfo').innerText()).trim()).toBe(
      '第 6 页 · 第 2 段'
    );
  } finally {
    await bareZhCtx.close();
  }

  const jaCtx = await browser.newContext({
    locale: 'ja-JP',
    viewport: { width: 1280, height: 800 }
  });
  try {
    const jaPage = await openReaderPage(jaCtx, host);
    expect(await jaPage.evaluate(() => document.documentElement.lang)).toBe('en');
    await jaPage.locator('#mobileRail').click();
    for (const item of await collectChromeStrings(jaPage)) {
      expect(/\p{Script=Han}/u.test(item.text)).toBe(false);
    }
  } finally {
    await jaCtx.close();
  }

  const enCtx = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1440, height: 900 }
  });
  const enPageErrors: string[] = [];
  const enConsoleErrors: string[] = [];
  try {
    const enPage = await openReaderPage(enCtx, host, '?doc=pagedattention&page=6', {
      tag: 'F8-en',
      scope: SHORTCUTS_ERROR_SCOPE,
      pageErrors: enPageErrors,
      consoleErrors: enConsoleErrors
    });
    expect(await enPage.evaluate(() => document.documentElement.lang)).toBe('en');
    await expect(enPage.locator('#mobileRail')).toHaveAttribute('aria-label', 'Show notes');
    await expect(enPage.locator('#rail')).toHaveAttribute('aria-label', 'Reading notes');
    await expect(enPage.locator('#closeRail')).toHaveAttribute('aria-label', 'Close notes');
    await expect(enPage.locator('#notesSplit')).toHaveAttribute('aria-label', 'Resize notes');
    await expect(enPage.locator('#notebookPose')).toHaveAttribute('aria-label', 'Notes position');
    await expect(enPage.locator('.paper-chat')).toHaveAttribute('aria-label', 'Paper chat');

    await enPage.locator('#mobileRail').click();
    expect(await enPage.locator('.rail-head [role="tab"]').allInnerTexts()).toEqual([
      'Contents',
      'Notes',
      'Marks',
      'Reference'
    ]);
    await expect(enPage.locator('.highlight-preference')).toBeHidden();
    expect(await enPage.locator('#highlightDisplay option').allTextContents()).toEqual([
      'In Notes',
      'In Marks only'
    ]);
    assertNoEnBannedTerms(await collectChromeStrings(enPage), 'en-US Notes tab');

    await enPage.locator('#annotationsTab').click();
    await expect(
      enPage.locator('.annotation-workspace').getByRole('heading', { name: 'Marks', exact: true })
    ).toBeVisible();
    expect((await enPage.locator('#notebookHandle').innerText()).trim()).toBe('Marks');
    await expect(enPage.locator('.annotation-workspace')).toHaveAttribute(
      'aria-label',
      'Marks for this paper'
    );
    assertNoEnBannedTerms(await collectChromeStrings(enPage), 'en-US Marks tab');

    await enPage.locator('#refsTab').click();
    assertNoEnBannedTerms(await collectChromeStrings(enPage), 'en-US Reference tab');
    await enPage.locator('.paper-chat-toggle').click();
    assertNoEnBannedTerms(await collectChromeStrings(enPage), 'en-US Paper chat');
    await enPage.locator('.paper-chat-toggle').click();

    await enPage.locator('#more').click();
    await enPage.locator('#menu').getByRole('button', { name: 'Connections', exact: true }).click();
    assertNoEnBannedTerms(await collectChromeStrings(enPage), 'en-US Connections AI tab');
    await enPage.locator('#dialog').getByRole('tab', { name: 'Obsidian', exact: true }).click();
    await expect(
      enPage.locator('#dialog').getByLabel('Obsidian vault folder', { exact: true })
    ).toBeVisible();
    assertNoEnBannedTerms(await collectChromeStrings(enPage), 'en-US Connections Obsidian tab');
    await enPage.locator('#dialog').getByRole('tab', { name: 'Zotero', exact: true }).click();
    assertNoEnBannedTerms(await collectChromeStrings(enPage), 'en-US Connections Zotero tab');
    await enPage.locator('#closeDialog').click();

    await enPage.locator('#more').click();
    await enPage
      .locator('#menu')
      .getByRole('button', { name: 'Keyboard shortcuts', exact: true })
      .click();
    await expect(enPage.locator('#shortcutsDialog')).toBeVisible();
    assertNoEnBannedTerms(await collectChromeStrings(enPage), 'en-US Shortcuts modal');
    await enPage.locator('#closeShortcuts').click();
    expect(enPageErrors).toEqual([]);
    expect(enConsoleErrors).toEqual([]);
  } finally {
    await enCtx.close();
  }
}

export async function verifyExtensionLocale(
  host: HostFixture,
  locale: 'zh-CN' | 'en-US'
): Promise<void> {
  const articleServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><html><head><title>Locale Probe</title></head><body><article><h1>Locale Probe</h1><p><span id="term">PagedAttention</span> manages virtual KV blocks across requests.</p></article></body></html>'
    );
  });
  await new Promise<void>(resolve => articleServer.listen(0, '127.0.0.1', resolve));
  const address = articleServer.address();
  expect(address && typeof address === 'object').toBe(true);
  const articleUrl = `http://locale-probe.test:${(address as { port: number }).port}/article`;
  const profileDir = path.join(host.scratch, `ext-profile-${locale}-${randomUUID().slice(0, 6)}`);
  await mkdir(profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: host.executable,
    headless: true,
    locale,
    env: {
      ...process.env,
      LANG: locale === 'zh-CN' ? 'zh_CN.UTF-8' : 'en_US.UTF-8',
      LC_ALL: locale === 'zh-CN' ? 'zh_CN.UTF-8' : 'en_US.UTF-8'
    },
    viewport: { width: 1280, height: 800 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--lang=' + locale,
      '--enable-unsafe-extension-debugging',
      '--no-proxy-server',
      '--host-resolver-rules=MAP locale-probe.test 127.0.0.1'
    ]
  });
  try {
    const cdp = await context.browser()!.newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: EXTENSION_PATH });
    await cdp.detach();

    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(articleUrl, { waitUntil: 'domcontentloaded' });
    const popup = await openToolbar(page, id);
    expect(await popup.evaluate(() => document.documentElement.lang, null)).toBe(
      locale === 'zh-CN' ? 'zh-CN' : 'en'
    );
    await popup.click('summary');
    await popup.evaluate(origin => {
      document.querySelector<HTMLInputElement>('#origin')!.value = origin;
      document.querySelector('form')!.requestSubmit();
    }, host.origin);
    await until(
      () =>
        popup.evaluate(
          () =>
            /address was saved|地址已保存/.test(
              document.querySelector('#message')?.textContent ?? ''
            ),
          null
        ),
      'Extension popup did not save origin.'
    );
    await popup.click('#toggle');
    await popup.detach();

    await page.locator('#term').dblclick();
    await until(
      async () => Boolean(await cardElement(page, '.card')),
      'Extension selection card did not open.'
    );
    const cardInfo = await inspectShadowCardMetrics(page, '.card');
    expect(cardInfo).toBeTruthy();

    if (locale === 'zh-CN') {
      expect(cardInfo!.lang).toBe('zh-CN');
      expect(cardInfo!.ariaLabel).toBe('DSH 划词卡片');
      expect(cardInfo!.closeAria).toBe('关闭卡片');
      expect(cardInfo!.translate).toBe('翻译');
      expect(cardInfo!.note).toBe('记入笔记');
      expect(cardInfo!.hint ?? '').toMatch(/DSH 模型/);
    } else {
      expect(cardInfo!.lang).toBe('en');
      expect(cardInfo!.ariaLabel).toBe('DSH selection card');
      expect(cardInfo!.closeAria).toBe('Close card');
      expect(cardInfo!.translate).toBe('Translate');
      expect(cardInfo!.note).toBe('Add to Notes');
    }
  } finally {
    await context.close();
    articleServer.close();
    articleServer.closeAllConnections();
    await rm(profileDir, { recursive: true, force: true });
  }
}
