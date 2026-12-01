import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ReaderState } from '../../src/shared/types.js';
import { until } from './extension-controls.js';
import { test } from './fixtures.js';
import { inspectTranslatedBlocks } from './helpers/dom-probes.js';
import { startRichZoteroFixture, startVersatileLlmFixture } from './helpers/fixtures.js';
import { assertNoZhEnglishLeaks, collectChromeStrings } from './helpers/i18n.js';
import { readDownload, rpc, saveTargetLanguage, selectFirstPdfRun } from './helpers/reader.js';
import { configureLlm, copyCitationText, importPdf, withGuardedContext } from './helpers/tier4.js';
import { withHost } from './host.js';
import { markdownLinks, vaultSource, visibleMarkdown } from './vault-links.js';

const APP_PATH = '/api/paper-reader/app/index.html';
const ZOTERO_PRELOAD = new URL('./integration-zotero-preload.ts', import.meta.url).href;

let llm: Awaited<ReturnType<typeof startVersatileLlmFixture>>;

test.beforeAll(async () => {
  llm = await startVersatileLlmFixture('tier4-scholar-llm');
});

test.afterAll(async () => {
  await llm.close();
});

test('T4-01: zh-CN dark imported arXiv PDF deep-reading, persistence & zero EN leaks', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(
    browser,
    {
      tag: 'T4-01',
      context: {
        locale: 'zh-CN',
        colorScheme: 'dark',
        acceptDownloads: true,
        permissions: ['clipboard-read', 'clipboard-write']
      }
    },
    async ({ ctx, openPage }) => {
      await configureLlm(ctx, dshHost, llm, 'Simplified Chinese');
      const page = await openPage(dshHost);

      const arxivDoc = await importPdf(
        ctx,
        dshHost.origin,
        'T4-01-Arxiv-2401.12345.pdf',
        'arXiv:2401.12345 Paged KV Cache Scheduling',
        [
          'Virtual block tables map logical token sequences onto non-contiguous physical GPU memory blocks without pre-allocating maximum sequence lengths.',
          'Copy-on-write sharing lets parallel beam-search candidates share common prompt prefixes while isolating divergent generation trajectories cleanly.',
          'Dynamic memory reclamation returns freed blocks to the global allocator immediately when requests finish, increasing effective batch size substantially.',
          'Empirical traces across mixed-length workloads demonstrate lower tail latency and near-zero internal fragmentation under sustained serving load.'
        ],
        true
      );

      await page.goto(
        dshHost.origin + APP_PATH + `?doc=${encodeURIComponent(arxivDoc.id)}&page=1`,
        {
          waitUntil: 'domcontentloaded'
        }
      );
      await page.locator('#loading').waitFor({ state: 'hidden' });

      await page.locator('#paperScroll').focus();
      await page.keyboard.press('b');
      assert.equal(await page.locator('#reader').getAttribute('data-reading-mode'), 'bilingual');
      await page
        .locator('#translated .pdf-translated-text[lang="zh-CN"]:visible')
        .first()
        .waitFor();

      await saveTargetLanguage(page, 'Japanese', { zh: true });
      await page.locator('#translated .pdf-translated-text[lang="ja"]:visible').first().waitFor();

      const callsBeforeZhReturn = llm.calls.length;
      await saveTargetLanguage(page, 'Simplified Chinese', { zh: true });
      await page
        .locator('#translated .pdf-translated-text[lang="zh-CN"]:visible')
        .first()
        .waitFor();
      assert.equal(
        llm.calls.length,
        callsBeforeZhReturn,
        'Returning to cached Simplified Chinese must make 0 LLM calls'
      );

      await page.locator('#mobileRail').click();
      await page.locator('#rail').waitFor({ state: 'visible' });
      await page.locator('#paperScroll').focus();
      await page.keyboard.press('Shift++');
      assert.equal(await page.locator('#zoom').inputValue(), '1.25');
      const saveFont = await page
        .locator('.notebook-status')
        .evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      assert.ok(saveFont >= 12, `Expected .notebook-status >= 12px, got ${saveFont}`);
      await until(async () => {
        const m = await inspectTranslatedBlocks(page);
        return m.bodySizes.length > 0 && m.bodySizes.every(b => b.visualFont >= 11.5);
      }, 'T4-01 1440px bilingual floor >= 11.5px');
      await page.keyboard.press('-');
      assert.equal(await page.locator('#zoom').inputValue(), '1');

      await selectFirstPdfRun(page);
      await page.locator('#card').getByRole('button', { name: '高亮', exact: true }).click();
      const sheetBox = (await page.locator('#original .pdf-sheet').boundingBox())!;
      await page.locator('#placePin').click();
      await page.mouse.click(
        sheetBox.x + sheetBox.width * 0.25,
        sheetBox.y + sheetBox.height * 0.35
      );
      const popover = page.locator('.annotation-popover');
      await popover.waitFor({ state: 'visible' });
      await popover.getByRole('textbox', { name: '备注' }).fill('页边关键结论');
      await popover.getByRole('button', { name: '保存', exact: true }).click();
      await popover.waitFor({ state: 'hidden' });

      await page.locator('#annotationsTab').click();
      await until(
        async () => (await page.locator('.annotation-entry').count()) >= 2,
        'Expected both highlight and pin in 标记 tab'
      );

      await page.locator('.paper-chat-toggle').click();
      const chatBox = page.getByRole('textbox', { name: '对这篇文章提问', exact: true });
      await chatBox.fill('这篇论文的核心内存调度机制是什么？');
      await chatBox.press('Enter');
      await page.locator('.paper-answer').first().waitFor({ state: 'visible' });
      await page
        .locator('.paper-chat')
        .getByRole('button', { name: '记入笔记', exact: true })
        .click();
      await page.locator('.paper-chat').getByRole('button', { name: '查看', exact: true }).click();
      assert.equal(await page.locator('#notesTab').getAttribute('aria-selected'), 'true');
      await page.locator('#rail').getByRole('link', { name: '全文问答', exact: true }).waitFor();

      await page.locator('#refsTab').click();
      const bibClip = await copyCitationText(page, 'BibTeX', true);
      assert.ok(bibClip.startsWith('@'), bibClip);
      const [bibDl] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: '下载 .bib', exact: true }).click()
      ]);
      assert.match((await readDownload(bibDl)).filename, /^[a-z0-9]+\.bib$/);
      await copyCitationText(page, 'RIS', true);
      const [risDl] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: '下载 .ris', exact: true }).click()
      ]);
      const risFile = await readDownload(risDl);
      assert.match(risFile.filename, /^[a-z0-9]+\.ris$/);
      assert.ok(risFile.text.trimEnd().endsWith('ER  -'));

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('#loading').waitFor({ state: 'hidden' });
      assert.equal(
        (await rpc<ReaderState>(ctx.request, dshHost.origin, 'state')).body.settings.targetLanguage,
        'Simplified Chinese'
      );
      if (!(await page.locator('#rail').isVisible())) {
        await page.locator('#mobileRail').click();
      }
      await page.locator('#annotationsTab').click();
      await until(
        async () => (await page.locator('.annotation-entry').count()) >= 2,
        'Reloaded 标记 must retain 2 marks'
      );
      await page.locator('#notesTab').click();
      await page.locator('#rail').getByRole('link', { name: '全文问答', exact: true }).waitFor();
      if (!(await page.locator('.paper-answer').first().isVisible())) {
        await page.locator('.paper-chat-toggle').click();
      }
      await page.locator('.paper-answer').first().waitFor({ state: 'visible' });
      assertNoZhEnglishLeaks(
        await collectChromeStrings(page, '.citation-export-status'),
        'T4-01 reloaded zh-CN',
        ['tier', 'scholar', 'llm']
      );

      await rpc(ctx.request, dshHost.origin, 'library.delete', { id: arxivDoc.id });
    }
  );
});

test('T4-02: en-US light French + Custom language + Zotero preload + Obsidian vault export', async ({
  browser
}) => {
  const zotero = await startRichZoteroFixture({ collectionName: 'Tier4 Refs' });
  try {
    await withHost(
      async host => {
        await withGuardedContext(
          browser,
          {
            tag: 'T4-02',
            context: {
              colorScheme: 'light',
              acceptDownloads: true,
              permissions: ['clipboard-read', 'clipboard-write']
            },
            scope: { allowZotero503: false }
          },
          async ({ ctx, openPage }) => {
            const vault = path.join(host.scratch, 't4-02-vault');
            await mkdir(vault, { recursive: true });
            await configureLlm(ctx, host, llm, 'French', {
              vaultPath: vault,
              zoteroMode: 'web',
              zoteroLibraryType: 'group',
              zoteroLibraryId: zotero.libraryId,
              zoteroApiKey: zotero.credential
            });

            const scholarDoc = await importPdf(
              ctx,
              host.origin,
              't4-02-scholar.pdf',
              'Multilingual Scholar Manuscript',
              [
                'Analytical engine memory tables decouple logical allocation from physical bank placement.',
                'Portable citations link local reading archives with external Zotero bibliographic records.'
              ]
            );

            const page = await openPage(host, `?doc=${encodeURIComponent(scholarDoc.id)}&page=1`);
            await page.locator('#parallel').click();
            await page.getByRole('group', { name: 'French, page 1', exact: true }).waitFor();
            await page
              .locator('#translated .pdf-translated-text[lang="fr"]:visible')
              .first()
              .waitFor();
            assert.ok(
              (
                await page
                  .locator('#translated .pdf-translated-text[lang="fr"]:visible')
                  .allInnerTexts()
              )
                .join('\n')
                .includes('Traduction française :')
            );
            const callsAfterFr = llm.calls.length;

            await page.locator('#mobileRail').click();
            await page.locator('#refsTab').click();
            await page.locator('#railBody input[aria-label="Search Zotero"]').fill('Analytical');
            await page.getByRole('button', { name: 'Find item', exact: true }).click();
            await page
              .getByRole('button', { name: zotero.richItem.data.title, exact: true })
              .click();
            await page.getByRole('button', { name: 'Link this item', exact: true }).click();
            await page
              .locator('#railBody')
              .getByText('Linked reference', { exact: true })
              .waitFor();

            const bib = await copyCitationText(page, 'BibTeX');
            assert.ok(
              bib.startsWith('@article{lovelace2024analytical,\n') &&
                bib.includes('10.1000/zotero.2024.42'),
              bib
            );
            const [risDl] = await Promise.all([
              page.waitForEvent('download'),
              page.getByRole('button', { name: 'Download .ris', exact: true }).click()
            ]);
            const ris = await readDownload(risDl);
            assert.ok(
              ris.text.includes('AU  - Ada Lovelace\n') &&
                ris.text.includes('DO  - 10.1000/zotero.2024.42\n')
            );

            const noteCtx = {
              docId: scholarDoc.id,
              title: scholarDoc.title,
              page: 1,
              sourceUrl: page.url()
            };
            assert.equal(
              (
                await rpc(ctx.request, host.origin, 'note.save', {
                  ...noteCtx,
                  anchor: 'p1',
                  label: 'Page 1',
                  quote: 'memory tables',
                  text: 'Key observation for multilingual synthesis.',
                  insert: true
                })
              ).status,
              200
            );
            const exp = await rpc<{ path: string }>(
              ctx.request,
              host.origin,
              'obsidian.export',
              noteCtx
            );
            assert.equal(exp.status, 200);
            assert.equal(path.dirname(exp.body.path), path.join(vault, 'Paper Reader'));
            const md = visibleMarkdown(await readFile(exp.body.path, 'utf8'));
            assert.ok(md.includes('Key observation for multilingual synthesis.'));
            const links = markdownLinks(md);
            const pdfLink = links.find(l => l.target.includes('.pdf'));
            assert.ok(
              pdfLink,
              'Expected portable PDF link in Obsidian note: ' + JSON.stringify(links)
            );
            const copied = vaultSource(vault, exp.body.path, pdfLink.target);
            assert.equal(copied.fragment, 'page=1');
            assert.ok((await readFile(copied.file)).subarray(0, 5).equals(Buffer.from('%PDF-')));
            assert.ok(
              links.some(
                l => l.label === 'Zotero' && l.target === zotero.richItem.links.alternate.href
              )
            );

            await saveTargetLanguage(page, 'Brazilian Portuguese', { custom: true });
            await page
              .getByRole('group', { name: 'Brazilian Portuguese, page 1', exact: true })
              .waitFor();
            await page.locator('#translated .pdf-translated-text:visible').first().waitFor();
            const ptLang = await page
              .locator('#translated .pdf-translated-text:visible')
              .first()
              .getAttribute('lang');
            assert.ok(
              ptLang === null || ptLang === 'und',
              'Custom Brazilian Portuguese must omit lang or use und, got: ' + String(ptLang)
            );
            assert.ok(
              (await page.locator('#translated .pdf-translated-text:visible').allInnerTexts())
                .join('\n')
                .includes('Tradução PT-BR:')
            );
            assert.ok(llm.calls.length > callsAfterFr, 'Custom language must invoke LLM');

            const callsBeforeFrReturn = llm.calls.length;
            await saveTargetLanguage(page, 'French');
            await page.getByRole('group', { name: 'French, page 1', exact: true }).waitFor();
            await page
              .locator('#translated .pdf-translated-text[lang="fr"]:visible')
              .first()
              .waitFor();
            assert.equal(
              llm.calls.length,
              callsBeforeFrReturn,
              'Returning to French must hit cache with 0 repeat LLM calls'
            );

            await rpc(ctx.request, host.origin, 'library.delete', { id: scholarDoc.id });
          }
        );
      },
      {
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + ZOTERO_PRELOAD]
          .filter(Boolean)
          .join(' '),
        READER_TEST_ZOTERO_ORIGIN: zotero.origin
      }
    );
  } finally {
    await zotero.close();
  }
});
