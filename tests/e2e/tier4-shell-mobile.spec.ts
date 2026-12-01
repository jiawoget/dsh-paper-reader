import assert from 'node:assert/strict';
import { until } from './extension-controls.js';
import { test } from './fixtures.js';
import { assertDarkAndContrast } from './helpers/contrast.js';
import { blockClipboard, restoreClipboard } from './helpers/dom-probes.js';
import { startVersatileLlmFixture } from './helpers/fixtures.js';
import { openReaderInShell, readDownload, rpc, saveTargetLanguage } from './helpers/reader.js';
import { configureLlm, copyCitationText, withGuardedContext } from './helpers/tier4.js';
import { dragBox } from './selection-gestures.js';

let llm: Awaited<ReturnType<typeof startVersatileLlmFixture>>;

test.beforeAll(async () => {
  llm = await startVersatileLlmFixture('tier4-shell-llm');
});

test.afterAll(async () => {
  await llm.close();
});

test('T4-06: pristine DSH iframe Korean gating, 502 retry, clipboard fallback & live dark toggle', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(
    browser,
    {
      tag: 'T4-06',
      context: {
        locale: 'zh-CN',
        colorScheme: 'light',
        acceptDownloads: true,
        permissions: ['clipboard-read', 'clipboard-write']
      },
      scope: { allowExpected502: false }
    },
    async ({ ctx, scope, attachGuards }) => {
      const shellPage = await ctx.newPage();
      attachGuards(shellPage);
      const iframe = await openReaderInShell(shellPage, dshHost.authenticatedUrl);
      await iframe.locator('#loading').waitFor({ state: 'hidden', timeout: 25_000 });

      await saveTargetLanguage(iframe, 'Korean', { zh: true });
      await iframe.locator('#parallel').click();
      await iframe.getByRole('group', { name: '韩语，第 6 页', exact: true }).waitFor();
      const unavailable = iframe.locator('.pdf-translation-state[data-state="unavailable"]');
      await unavailable.waitFor({ state: 'visible' });
      const guidance = (await unavailable.textContent()) ?? '';
      assert.match(guidance, /内置离线翻译仅支持简体中文|请连接翻译模型以将本页翻译为韩语/);
      const gatedRpc = await rpc(ctx.request, dshHost.origin, 'translation.page', {
        docId: 'pagedattention',
        page: 6,
        targetLanguage: 'Korean',
        blocks: [{ id: 'p1', text: 'Paged attention avoids fragmentation.' }]
      });
      assert.equal(
        gatedRpc.status,
        503,
        'Local OPUS-MT must be gated OFF for Korean when LLM is unconfigured'
      );

      await saveTargetLanguage(iframe, 'Korean', {
        zh: true,
        baseUrl: llm.baseUrl,
        model: llm.model,
        apiKey: llm.key
      });
      llm.setFailNextWith502(1);
      try {
        scope.allowExpected502 = true;
        await iframe
          .locator('.pdf-translation-state')
          .getByRole('button', { name: '重试翻译', exact: true })
          .click();
        const errState = iframe.locator('.pdf-translation-state[data-state="error"]');
        await errState.waitFor({ state: 'visible', timeout: 15_000 });
        await errState
          .getByRole('button', { name: '重试翻译', exact: true })
          .waitFor({ state: 'visible' });
      } finally {
        scope.allowExpected502 = false;
      }
      await iframe
        .locator('.pdf-translation-state[data-state="error"]')
        .getByRole('button', { name: '重试翻译', exact: true })
        .click();
      await iframe
        .locator('#translated .pdf-translated-text[lang="ko"]:visible')
        .first()
        .waitFor({ timeout: 15_000 });
      const koText = (
        await iframe.locator('#translated .pdf-translated-text[lang="ko"]:visible').allInnerTexts()
      ).join('\n');
      assert.ok(
        koText.includes('한국어 번역:'),
        'Expected Korean translation after retry: ' + koText
      );

      await iframe.locator('#mobileRail').click();
      await iframe.locator('#refsTab').click();
      await iframe.locator('.citation-export').waitFor({ state: 'visible' });
      await blockClipboard(iframe);
      await iframe.getByRole('button', { name: '复制 RIS', exact: true }).click();
      await iframe
        .locator('.citation-export-status')
        .filter({ hasText: '剪贴板权限受限，请改用下载按钮。' })
        .waitFor();
      const [risDl] = await Promise.all([
        shellPage.waitForEvent('download'),
        iframe.getByRole('button', { name: '下载 .ris', exact: true }).click()
      ]);
      const risFile = await readDownload(risDl);
      assert.equal(risFile.filename, 'kwon2023efficient.ris');
      assert.ok(
        risFile.text.startsWith('TY  - CONF\n') && risFile.text.trimEnd().endsWith('ER  -')
      );
      await restoreClipboard(iframe);

      await iframe.locator('.paper-chat-toggle').click();
      await iframe.locator('.paper-chat-input textarea').waitFor({ state: 'visible' });
      await iframe.locator('#more').click();
      await iframe.locator('#menu').getByRole('button', { name: '连接设置', exact: true }).click();
      const settingsDlg = iframe.locator('#dialog');
      await settingsDlg.waitFor({ state: 'visible' });

      const readIframeTheme = () =>
        iframe.locator('html').evaluate(el => ({
          theme: el.dataset.theme ?? '',
          scheme: getComputedStyle(el).colorScheme
        }));
      for (const dark of [true, false, true]) {
        await shellPage.evaluate(enable => {
          if (enable) {
            document.body.setAttribute('data-ds-dark-theme', '');
          } else {
            document.body.removeAttribute('data-ds-dark-theme');
          }
        }, dark);
        const expectedTheme = dark ? 'dark' : 'light';
        await until(
          async () => (await readIframeTheme()).theme === expectedTheme,
          `Iframe data-theme did not sync to ${expectedTheme}`
        );
        const state = await readIframeTheme();
        assert.ok(
          state.scheme.includes(expectedTheme),
          `Expected color-scheme ${expectedTheme}, got ${state.scheme}`
        );
      }
      await assertDarkAndContrast(
        settingsDlg.getByRole('heading', { name: '连接设置' }),
        'T4-06 live dark settingsDialog',
        0.12,
        4.5
      );
      await iframe.locator('#closeDialog').click();
      await settingsDlg.waitFor({ state: 'hidden' });
      await assertDarkAndContrast(
        iframe.locator('.paper-chat-input textarea'),
        'T4-06 live dark Paper chat',
        0.12,
        4.5
      );
    }
  );
});

test('T4-04: 390x844 mobile dark zh-CN touch screenshot Q&A, Notes & BibTeX/RIS export', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(
    browser,
    {
      tag: 'T4-04',
      context: {
        viewport: { width: 390, height: 844 },
        locale: 'zh-CN',
        colorScheme: 'dark',
        isMobile: true,
        hasTouch: true,
        acceptDownloads: true,
        permissions: ['clipboard-read', 'clipboard-write']
      }
    },
    async ({ ctx, openPage }) => {
      await configureLlm(ctx, dshHost, llm, 'Simplified Chinese');
      const page = await openPage(dshHost);
      const titleBox = await page.locator('#docTitle').boundingBox();
      assert.ok(titleBox && titleBox.width >= 64);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        true
      );
      await assertDarkAndContrast(
        page.locator('.topbar #docTitle'),
        'T4-04 mobile topbar',
        0.08,
        4.5
      );

      await page.locator('#mobileRail').click();
      await page.locator('#rail').waitFor({ state: 'visible' });
      assert.deepEqual(await page.locator('#rail .rail-head [role="tab"]').allInnerTexts(), [
        '目录',
        '笔记',
        '标记',
        '文献'
      ]);
      await page.locator('#closeRail').click();
      await page.locator('#rail').waitFor({ state: 'hidden' });

      await page.locator('#captureRegion').tap();
      await page.locator('.pdf-capture-surface').waitFor({ state: 'visible' });
      const fig = page.locator('#original .pdf-figure[data-block-id="figure-6"]');
      await fig.scrollIntoViewIfNeeded();
      const rect = (await fig.boundingBox())!;
      await dragBox(
        page,
        { x: Math.round(rect.x + rect.width * 0.12), y: Math.round(rect.y + rect.height * 0.12) },
        { x: Math.round(rect.x + rect.width * 0.78), y: Math.round(rect.y + rect.height * 0.62) },
        true
      );
      await page
        .locator('.pdf-capture-actions')
        .getByRole('button', { name: '提问', exact: true })
        .tap();
      const composer = page.locator('#card .selection-chat textarea');
      await composer.waitFor({ state: 'visible' });
      await composer.fill('图中物理块如何分配？');
      await page
        .locator('#card .selection-chat')
        .getByRole('button', { name: '发送', exact: true })
        .click();
      await page
        .locator('#card .selection-answer')
        .getByText('截图解析：块表将逻辑块映射到物理显存块')
        .waitFor();
      const visionCall = llm.calls.at(-1);
      assert.ok(
        visionCall?.hasValidPng,
        'Mobile region Q&A must deliver valid sharp-decoded PNG bytes'
      );
      const natW = await page
        .locator('#card img')
        .first()
        .evaluate(img => (img as HTMLImageElement).naturalWidth);
      assert.ok(natW > 0, 'Mobile cropped preview image must load');

      await page.locator('#card').getByRole('button', { name: '记入笔记', exact: true }).click();
      await page.locator('#card').getByText('已记入', { exact: true }).waitFor();
      await page.locator('#card').getByRole('button', { name: '收起讨论', exact: true }).click();
      await page.locator('#card').waitFor({ state: 'hidden' });

      await page.locator('#mobileRail').click();
      await page.locator('#notesTab').click();
      await page
        .locator('#rail .cm-content')
        .filter({ hasText: '块表将逻辑块映射到物理显存块' })
        .waitFor();
      await page.locator('#refsTab').click();
      assert.ok(
        (await copyCitationText(page, 'BibTeX', true)).startsWith(
          '@inproceedings{kwon2023efficient,\n'
        )
      );
      assert.ok((await copyCitationText(page, 'RIS', true)).startsWith('TY  - CONF\n'));
    }
  );
});
