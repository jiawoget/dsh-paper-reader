import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import type { DocumentInfo } from '../../src/shared/types.js';
import { bookRoot, sections, startPublisherFixture } from './book-reading-fixture.js';
import { test, withPublisherHost } from './fixtures.js';
import { assertDarkAndContrast } from './helpers/contrast.js';
import {
  assertZeroSqliteRows,
  snapshotDocSqliteCounts,
  startCompositePublisher,
  startVersatileLlmFixture
} from './helpers/fixtures.js';
import { readDownload, rpc } from './helpers/reader.js';
import {
  assertStoragePurged,
  configureLlm,
  copyCitationText,
  deleteDocInLibrary,
  importPdf,
  T4_07_WEB_HTML,
  T4_07_WEB_URL,
  withGuardedContext
} from './helpers/tier4.js';

const APP_PATH = '/api/paper-reader/app/index.html';

let openStax: Awaited<ReturnType<typeof startPublisherFixture>>;
let publisherRouter: Awaited<ReturnType<typeof startCompositePublisher>>;
let llm: Awaited<ReturnType<typeof startVersatileLlmFixture>>;

test.beforeAll(async () => {
  openStax = await startPublisherFixture();
  publisherRouter = await startCompositePublisher(
    openStax.origin,
    new Map([['/pubs/t4-07-web2/', T4_07_WEB_HTML]])
  );
  llm = await startVersatileLlmFixture('tier4-books-llm');
});

test.afterAll(async () => {
  await llm.close();
  await publisherRouter.close();
  await openStax.close();
});

async function seedSynthesisDoc(
  request: APIRequestContext,
  page: Page,
  origin: string,
  doc: { id: string; title: string; page: number; term: string }
): Promise<void> {
  const url = origin + APP_PATH + `?doc=${encodeURIComponent(doc.id)}&page=${doc.page}`;
  assert.equal(
    (
      await rpc(request, origin, 'vocab.save', {
        docId: doc.id,
        title: doc.title,
        page: doc.page,
        anchor: 'p1',
        label: 'Page ' + doc.page,
        sourceUrl: url,
        text: doc.term,
        meaning: 'meaning-' + doc.term,
        context: 'context-' + doc.term
      })
    ).status,
    200
  );
  assert.equal(
    (
      await rpc(request, origin, 'annotation.save', {
        id: randomUUID(),
        docId: doc.id,
        title: doc.title,
        page: doc.page,
        anchor: 'point-400000-400000',
        label: 'Page note',
        sourceUrl: url,
        kind: 'pin',
        color: 'purple',
        quote: '',
        text: 'mark-' + doc.term,
        point: { x: 0.4, y: 0.4 }
      })
    ).status,
    200
  );
  const nb = await rpc<{ revision: string }>(request, origin, 'notebook.get', {
    docId: doc.id,
    title: doc.title,
    page: doc.page,
    sourceUrl: url
  });
  assert.equal(
    (
      await rpc(request, origin, 'notebook.write', {
        docId: doc.id,
        title: doc.title,
        page: doc.page,
        sourceUrl: url,
        expectedRevision: nb.body.revision,
        markdown: '# Synthesis note for ' + doc.term
      })
    ).status,
    200
  );
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('#loading').waitFor({ state: 'hidden' });
  if (!(await page.locator('.paper-chat-input textarea').isVisible())) {
    await page.locator('.paper-chat-toggle').click();
  }
  const chatInput = page.getByRole('textbox', { name: 'Message about this paper', exact: true });
  await chatInput.fill('Question for ' + doc.term);
  await chatInput.press('Enter');
  await page.locator('.paper-answer').last().waitFor({ state: 'visible' });
}

test('T4-05: OpenStax multi-chapter dark Spanish, reduced motion & complete delete purge', async ({
  browser
}) => {
  await withPublisherHost(
    { logPrefix: 'paper-reader-t405-pub', publisherOrigin: publisherRouter.origin },
    async host => {
      const dbPath = path.join(host.scratch, 'reader', 'reader.sqlite');
      await withGuardedContext(
        browser,
        { tag: 'T4-05', context: { colorScheme: 'dark', reducedMotion: 'reduce' } },
        async ({ ctx, openPage }) => {
          await configureLlm(ctx, host, llm, 'Spanish');
          const opened = await rpc<{ doc: DocumentInfo }>(ctx.request, host.origin, 'web.open', {
            url: bookRoot + sections.start.slug
          });
          assert.equal(opened.status, 200);
          const bookId = opened.body.doc.id;
          const page = await openPage(host, `?doc=${encodeURIComponent(bookId)}&page=1`);
          const sheet = page.locator('.web-reading-sheet[data-side="source"]');
          await sheet.waitFor({ state: 'visible' });
          await assertDarkAndContrast(
            sheet.locator('h1, h2').first(),
            'T4-05 OpenStax dark heading',
            0.12,
            4.5
          );
          await assertDarkAndContrast(
            sheet.locator('p').first(),
            'T4-05 OpenStax dark paragraph',
            0.12,
            4.5
          );
          assert.equal(
            await page.evaluate(
              () => getComputedStyle(document.getElementById('paperScroll')!).scrollBehavior
            ),
            'auto'
          );

          const callsBeforeParallel = llm.calls.length;
          await page.locator('#parallel').click();
          const trans = page.locator('.web-reading-sheet[data-side="translation"][lang="es"]');
          await page.locator('.article-translation-bar[data-state="prompt"]').waitFor();
          await page.waitForTimeout(200);
          assert.equal(
            llm.calls.length,
            callsBeforeParallel,
            'Long section must not burn LLM calls automatically on Bilingual switch'
          );
          await page
            .locator('.article-translation-bar')
            .getByRole('button', { name: 'Translate this screen', exact: true })
            .click();
          await trans.getByText('Traducción al español:').first().waitFor();

          await page.locator('#paperScroll').focus();
          await page.keyboard.press('ArrowRight');
          await page.waitForURL(u => u.searchParams.get('page') === '2');
          await page.evaluate(() => {
            document.getElementById('paperScroll')!.scrollTop = 260;
          });
          await page.waitForTimeout(350);

          await page.locator('#mobileRail').click();
          await page.locator('#contentsTab').click();
          const section2Title = opened.body.doc.book!.sections[1].title;
          await page
            .locator('#contentsPanel [aria-current="location"]')
            .filter({ hasText: section2Title })
            .waitFor();

          await page.locator('#notesTab').click();
          await page.getByRole('textbox', { name: 'Notes Markdown', exact: true }).click();
          await page.keyboard.type('Chapter 2 study summary.');
          await page.locator('.notebook-save').click();
          await page.locator('.notebook-status[data-saved="true"]').waitFor();
          await page.locator('#closeRail').click();

          const callsBeforeBack = llm.calls.length;
          await page.locator('#paperScroll').focus();
          await page.keyboard.press('ArrowLeft');
          await page.waitForURL(u => u.searchParams.get('page') === '1');
          await trans.getByText('Traducción al español:').first().waitFor();
          assert.equal(
            llm.calls.length,
            callsBeforeBack,
            'ArrowLeft back to section 1 must hit Spanish cache with 0 extra LLM calls'
          );

          await deleteDocInLibrary(page, opened.body.doc.title);
          await page.waitForURL(u => u.searchParams.get('doc') === 'pagedattention');
          await page.locator('#loading').waitFor({ state: 'hidden' });
          await rpc(ctx.request, host.origin, 'library.purgeTrash', { docId: bookId });

          assert.equal(
            existsSync(path.join(host.scratch, 'reader', 'documents', 'book-sections', bookId)),
            false,
            'documents/book-sections/<id> must be removed'
          );
          assertZeroSqliteRows(dbPath, bookId);
          await assertStoragePurged(page, bookId);
        }
      );
    }
  );
});

test('T4-07: multi-document synthesis, collections jump, citation export & selective deletion isolation', async ({
  browser
}) => {
  await withPublisherHost(
    { logPrefix: 'paper-reader-t407-pub', publisherOrigin: publisherRouter.origin },
    async host => {
      const dbPath = path.join(host.scratch, 'reader', 'reader.sqlite');
      await withGuardedContext(
        browser,
        {
          tag: 'T4-07',
          context: {
            colorScheme: 'light',
            acceptDownloads: true,
            permissions: ['clipboard-read', 'clipboard-write']
          }
        },
        async ({ ctx, openPage }) => {
          await configureLlm(ctx, host, llm, 'Simplified Chinese');
          const pdf1 = await importPdf(
            ctx,
            host.origin,
            't4-07-pdf1.pdf',
            'Synthesis Target PDF One',
            [
              'Selective deletion must remove only target document rows while keeping sibling records intact.'
            ]
          );
          const web2Res = await rpc<{ doc: DocumentInfo }>(ctx.request, host.origin, 'web.open', {
            url: T4_07_WEB_URL
          });
          assert.equal(web2Res.status, 200);
          const web2 = web2Res.body.doc;
          const page = await openPage(host);
          const docs = [
            { id: 'pagedattention', title: 'PagedAttention.pdf', page: 6, term: 'paged-term' },
            { id: pdf1.id, title: pdf1.title, page: 1, term: 'pdf1-synthesis-term' },
            { id: web2.id, title: web2.title, page: 1, term: 'web2-isolation-term' }
          ];
          for (const doc of docs) {
            await seedSynthesisDoc(ctx.request, page, host.origin, doc);
          }

          await page.evaluate(
            ids => {
              for (const id of ids) {
                localStorage.setItem('reader.page.' + id, '1');
                localStorage.setItem('reader.tab.' + id, 'notes');
                localStorage.setItem('reader.focus.' + id + '.1', 'p-1');
              }
            },
            docs.map(d => d.id)
          );

          const beforeSample = snapshotDocSqliteCounts(dbPath, 'pagedattention');
          const beforeWeb2 = snapshotDocSqliteCounts(dbPath, web2.id);
          for (const snap of [beforeSample, beforeWeb2]) {
            assert.ok(
              snap.entries >= 1 && snap.annotations >= 1 && snap.chats >= 1 && snap.notebooks >= 1
            );
          }

          await page.locator('#more').click();
          await page
            .locator('#menu')
            .getByRole('button', { name: 'Vocabulary and history', exact: true })
            .click();
          const colDlg = page.locator('#dialog');
          await colDlg.waitFor({ state: 'visible' });
          const vTab = colDlg.getByRole('tab', { name: 'Vocabulary', exact: true });
          await vTab.focus();
          await page.keyboard.press('ArrowRight');
          await page.keyboard.press('Home');
          assert.equal(await vTab.getAttribute('aria-selected'), 'true');
          const pdf1Row = colDlg.locator('.list-row').filter({ hasText: 'pdf1-synthesis-term' });
          await pdf1Row.getByRole('button', { name: pdf1.title, exact: true }).click();
          await colDlg.waitFor({ state: 'hidden' });
          await page.waitForURL(u => u.searchParams.get('doc') === pdf1.id);

          if (!(await page.locator('#rail').isVisible())) {
            await page.locator('#mobileRail').click();
          }
          await page.locator('#refsTab').click();
          assert.ok((await copyCitationText(page, 'BibTeX')).startsWith('@'));

          await page.goto(host.origin + APP_PATH + `?doc=${encodeURIComponent(web2.id)}&page=1`, {
            waitUntil: 'domcontentloaded'
          });
          await page.locator('#loading').waitFor({ state: 'hidden' });
          if (!(await page.locator('#rail').isVisible())) {
            await page.locator('#mobileRail').click();
          }
          await page.locator('#refsTab').click();
          const [web2RisDl] = await Promise.all([
            page.waitForEvent('download'),
            page.getByRole('button', { name: 'Download .ris', exact: true }).click()
          ]);
          const web2Ris = await readDownload(web2RisDl);
          assert.ok(
            web2Ris.text.includes('AU  - Patel, Priya\n') &&
              web2Ris.text.includes('DO  - 10.1000/prs.2025.19\n')
          );

          await deleteDocInLibrary(page, pdf1.title);
          await page.locator('#closeDialog').click();
          await rpc(ctx.request, host.origin, 'library.purgeTrash', { docId: pdf1.id });

          assertZeroSqliteRows(dbPath, pdf1.id);
          assert.deepEqual(
            snapshotDocSqliteCounts(dbPath, 'pagedattention'),
            beforeSample,
            'pagedattention SQLite rows must be 100% retained'
          );
          assert.deepEqual(
            snapshotDocSqliteCounts(dbPath, web2.id),
            beforeWeb2,
            'Web #2 SQLite rows must be 100% retained'
          );
          const lsAudit = await page.evaluate(
            ({ delId, keepA, keepB }) => {
              const keys = Object.keys(localStorage);
              return {
                del: keys.filter(k => k.includes(delId)),
                keepA: keys.filter(k => k.includes(keepA)),
                keepB: keys.filter(k => k.includes(keepB))
              };
            },
            { delId: pdf1.id, keepA: 'pagedattention', keepB: web2.id }
          );
          assert.deepEqual(lsAudit.del, [], 'PDF #1 localStorage keys must be purged');
          assert.ok(
            lsAudit.keepA.length >= 3,
            'pagedattention localStorage keys must remain intact'
          );
          assert.ok(lsAudit.keepB.length >= 3, 'Web #2 localStorage keys must remain intact');

          await rpc(ctx.request, host.origin, 'library.delete', { id: web2.id });
        }
      );
    }
  );
});
