import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  cardElement,
  clickCard,
  openToolbar,
  savePopupOrigin,
  until
} from './extension-controls.js';
import { test } from './fixtures.js';
import {
  assertDarkAndContrast,
  computeElementMetrics,
  inspectShadowCardMetrics
} from './helpers/contrast.js';
import {
  measurePopupElements,
  startHtmlFixture,
  withDarkExtensionContext
} from './helpers/extension-dark.js';
import { assertZeroSqliteRows, startVersatileLlmFixture } from './helpers/fixtures.js';
import {
  attachErrorGuards,
  readDownload,
  resetSettings,
  rpc,
  type ErrorScope
} from './helpers/reader.js';
import { assertStoragePurged, copyCitationText, deleteDocInLibrary } from './helpers/tier4.js';

const EXT_ARTICLE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Extension Lifecycle Study</title>
<meta name="citation_title" content="End-to-End Academic Web Capture Study">
<meta name="citation_author" content="Wang, Mei">
<meta name="citation_journal_title" content="Journal of Web Archiving">
<meta name="citation_publication_date" content="2025/04/01">
<meta name="citation_doi" content="10.1000/jwa.2025.77">
</head><body><article>
<h1>End-to-End Academic Web Capture Study</h1>
<p>Evaluating <strong id="term">PagedAttention</strong> capture, dark reading, renaming, and full deletion.</p>
</article></body></html>`;

test('T4-03: zh-CN dark MV3 capture -> study -> BibTeX/RIS -> rename -> complete delete purge', async ({
  dshHost
}) => {
  const llm = await startVersatileLlmFixture('tier4-ext-llm');
  const extServer = await startHtmlFixture({ '/paper': EXT_ARTICLE_HTML });
  const extUrl = `http://ext-cite-t4.test:${extServer.port}/paper`;
  const dbPath = path.join(dshHost.scratch, 'reader', 'reader.sqlite');
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const scope: ErrorScope = { allowZotero503: true, allowExpected502: false };

  try {
    await withDarkExtensionContext(
      dshHost,
      {
        hostName: 'ext-cite-t4.test',
        locale: 'zh-CN',
        viewport: { width: 1440, height: 900 },
        acceptDownloads: true,
        permissions: ['clipboard-read', 'clipboard-write'],
        profilePrefix: 't4-03-ext-profile'
      },
      async (extCtx, extId) => {
        const authPage = extCtx.pages()[0] ?? (await extCtx.newPage());
        await authPage.goto(dshHost.authenticatedUrl, { waitUntil: 'domcontentloaded' });
        await resetSettings(extCtx.request, dshHost.origin, {
          baseUrl: llm.baseUrl,
          model: llm.model,
          apiKey: llm.key,
          targetLanguage: 'Simplified Chinese'
        });

        const articlePage = await extCtx.newPage();
        attachErrorGuards(articlePage, 'T4-03-article', scope, pageErrors, consoleErrors);
        await articlePage.goto(extUrl, { waitUntil: 'domcontentloaded' });

        const popup = await openToolbar(articlePage, extId);
        const rawPopup = await measurePopupElements(popup, [['body', 'body']] as const);
        assert.equal(rawPopup.lang, 'zh-CN');
        assert.ok(computeElementMetrics(rawPopup.items.body).bgLum <= 0.08);
        await savePopupOrigin(popup, dshHost.origin, {
          expandSummary: true,
          zhOnly: true,
          message: 'T4-03 popup origin save failed'
        });
        await popup.click('#toggle');
        await popup.detach();

        await articlePage.locator('#term').dblclick();
        await until(
          async () => Boolean(await cardElement(articlePage, '.card')),
          'T4-03 shadow card did not open'
        );
        const cardMetrics = await inspectShadowCardMetrics(articlePage, '.card');
        const headingMetrics = await inspectShadowCardMetrics(articlePage, 'h2');
        assert.ok(
          cardMetrics && cardMetrics.lang === 'zh-CN' && cardMetrics.colorScheme === 'dark'
        );
        assert.ok(cardMetrics.bgLum <= 0.08 && headingMetrics && headingMetrics.ratio >= 4.5);
        assert.equal(cardMetrics.translate, '翻译');
        assert.equal(cardMetrics.note, '记入笔记');

        const [readerTab] = await Promise.all([
          extCtx.waitForEvent('page'),
          clickCard(articlePage, '[data-do="open"]')
        ]);
        attachErrorGuards(readerTab, 'T4-03-reader', scope, pageErrors, consoleErrors);
        await readerTab.waitForLoadState('domcontentloaded');
        await readerTab.locator('#loading').waitFor({ state: 'hidden', timeout: 25_000 });
        const articleId = new URL(readerTab.url()).searchParams.get('doc')!;
        assert.ok(articleId && articleId !== 'pagedattention');
        assert.equal(
          await readerTab.evaluate(() => document.documentElement.dataset.theme),
          'dark'
        );
        await assertDarkAndContrast(
          readerTab.locator('.web-reading-sheet[data-side="source"] h1'),
          'T4-03 dark web sheet',
          0.12,
          4.5
        );

        assert.equal(
          (
            await rpc(extCtx.request, dshHost.origin, 'annotation.save', {
              id: randomUUID(),
              docId: articleId,
              title: 'End-to-End Academic Web Capture Study',
              page: 1,
              anchor: 'p-1',
              label: '第 1 段',
              sourceUrl: readerTab.url(),
              kind: 'highlight',
              color: 'yellow',
              quote: 'PagedAttention',
              text: '扩展抓取高亮'
            })
          ).status,
          200
        );
        await readerTab.locator('.paper-chat-toggle').click();
        const chatBox = readerTab.getByRole('textbox', { name: '对这篇文章提问', exact: true });
        await chatBox.fill('总结这篇文章的网页抓取流程。');
        await chatBox.press('Enter');
        await readerTab.locator('.paper-answer').first().waitFor({ state: 'visible' });
        await readerTab
          .locator('.paper-chat')
          .getByRole('button', { name: '记入笔记', exact: true })
          .click();
        await readerTab.locator('.paper-chat').getByText('已记入', { exact: true }).waitFor();

        await readerTab.evaluate(id => {
          localStorage.setItem('reader.page.' + id, '1');
          localStorage.setItem('reader.tab.' + id, 'notes');
          sessionStorage.setItem(
            'reader.selection-note-draft.' + JSON.stringify([id, 1, 'p-1', 'q']),
            'draft'
          );
        }, articleId);

        if (!(await readerTab.locator('#rail').isVisible())) {
          await readerTab.locator('#mobileRail').click();
        }
        await readerTab.locator('#refsTab').click();
        const extBib = await copyCitationText(readerTab, 'BibTeX', true);
        assert.ok(extBib.includes('Wang, Mei') && extBib.includes('10.1000/jwa.2025.77'), extBib);
        const [risDl] = await Promise.all([
          readerTab.waitForEvent('download'),
          readerTab.getByRole('button', { name: '下载 .ris', exact: true }).click()
        ]);
        const extRis = await readDownload(risDl);
        assert.ok(
          extRis.text.startsWith('TY  - JOUR\n') &&
            extRis.text.includes('DO  - 10.1000/jwa.2025.77\n')
        );

        await readerTab.locator('#library').click();
        const dlg = readerTab.getByRole('dialog');
        await dlg.waitFor({ state: 'visible' });
        await dlg.getByRole('tab', { name: '本机文档', exact: true }).click();
        const itemRow = dlg
          .locator('.library-device-item')
          .filter({ hasText: 'End-to-End Academic Web Capture Study' });
        await itemRow.getByRole('button', { name: '重命名文档', exact: true }).click();
        await dlg
          .getByRole('textbox', { name: '文档标题', exact: true })
          .fill('重命名后的深度研究文章');
        await dlg.getByRole('button', { name: '保存', exact: true }).click();
        await readerTab
          .locator('#docTitle')
          .filter({ hasText: '重命名后的深度研究文章' })
          .waitFor();

        await deleteDocInLibrary(readerTab, '重命名后的深度研究文章', {
          zh: true,
          alreadyOpen: true
        });
        await readerTab.waitForURL(u => u.searchParams.get('doc') === 'pagedattention');
        await readerTab.locator('#loading').waitFor({ state: 'hidden' });
        await rpc(readerTab.request, dshHost.origin, 'library.purgeTrash', { docId: articleId });

        assertZeroSqliteRows(dbPath, articleId);
        await assertStoragePurged(readerTab, articleId, { includeSession: true });
      }
    );
  } finally {
    await extServer.close();
    await llm.close();
  }
  assert.deepEqual(pageErrors, [], 'Unexpected pageerror events:\n' + pageErrors.join('\n'));
  assert.deepEqual(
    consoleErrors,
    [],
    'Unexpected console.error events:\n' + consoleErrors.join('\n')
  );
});
