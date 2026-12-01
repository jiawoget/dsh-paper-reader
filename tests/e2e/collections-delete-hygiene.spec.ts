import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { startPublisherFixture } from './book-reading-fixture.js';
import { test, withPublisherHost } from './fixtures.js';
import {
  APP_PATH,
  verifyCollectionsAriaTablist,
  verifySelectedExportAndReviewBatch
} from './helpers/collections-hygiene-bulk.js';
import {
  verifyActiveBookDeleteNoResurrection,
  verifyHttp500DeleteRollbacks
} from './helpers/collections-hygiene-rollback.js';
import { assertMobilePanelTargets } from './helpers/dom-probes.js';
import { assertZeroSqliteRows, countRows } from './helpers/fixtures.js';
import {
  assertSoftDeletedHidden,
  attachErrorGuards,
  makePdf,
  rpc,
  type ErrorScope
} from './helpers/reader.js';
import type { HostFixture } from './host.js';

async function seedLibraryDoc(
  context: BrowserContext,
  host: HostFixture,
  doc: { id: string }
): Promise<void> {
  const url = host.origin + APP_PATH + '?doc=' + doc.id + '&page=1';
  assert.equal(
    (
      await rpc(context.request, host.origin, 'vocab.save', {
        docId: doc.id,
        title: doc.id,
        page: 1,
        anchor: 'p1',
        label: 'Page 1',
        sourceUrl: url,
        text: 'term-' + doc.id.slice(0, 8),
        meaning: 'def',
        context: 'ctx'
      })
    ).status,
    200
  );
  assert.equal(
    (
      await rpc(context.request, host.origin, 'history.add', {
        docId: doc.id,
        title: doc.id,
        page: 1,
        anchor: 'p1',
        label: 'Page 1',
        sourceUrl: url,
        text: 'lookup-' + doc.id.slice(0, 8),
        meaning: 'def',
        context: 'ctx'
      })
    ).status,
    200
  );
  assert.equal(
    (
      await rpc(context.request, host.origin, 'annotation.save', {
        id: randomUUID(),
        docId: doc.id,
        title: doc.id,
        page: 1,
        anchor: 'point-500000-500000',
        label: 'Page note',
        sourceUrl: url,
        kind: 'pin',
        color: 'purple',
        quote: '',
        text: 'pin-' + doc.id.slice(0, 8),
        point: { x: 0.5, y: 0.5 }
      })
    ).status,
    200
  );
  const nb = (
    await rpc<{ revision: string }>(context.request, host.origin, 'notebook.get', {
      docId: doc.id,
      title: doc.id,
      page: 1,
      sourceUrl: url
    })
  ).body;
  assert.equal(
    (
      await rpc(context.request, host.origin, 'notebook.write', {
        docId: doc.id,
        title: doc.id,
        page: 1,
        sourceUrl: url,
        expectedRevision: nb.revision,
        markdown: '# Notes for ' + doc.id
      })
    ).status,
    200
  );
  assert.equal(
    (
      await rpc(context.request, host.origin, 'library.triage', {
        docId: doc.id,
        status: 'reading',
        starred: true,
        tags: ['hygiene']
      })
    ).status,
    200
  );
  assert.equal(
    (
      await rpc(context.request, host.origin, 'library.progress.save', {
        docId: doc.id,
        lastPage: 1,
        pageCount: 1,
        scrollFraction: 0.4
      })
    ).status,
    200
  );
}

async function verifyDeleteCascadeAndRename(
  context: BrowserContext,
  page: Page,
  host: HostFixture,
  dialog: Locator,
  dbPath: string
): Promise<void> {
  const pdfA = await makePdf(context, 'Delete Target Paper A', [
    'Unique content for document alpha deletion test.'
  ]);
  const pdfB = await makePdf(context, 'Control Paper B', [
    'Unique content for document beta control test.'
  ]);
  const importA = await context.request.post(
    host.origin + '/api/paper-reader/import-pdf?title=Alpha-Delete.pdf',
    { headers: { 'Content-Type': 'application/pdf' }, data: pdfA }
  );
  const importB = await context.request.post(
    host.origin + '/api/paper-reader/import-pdf?title=Beta-Keep.pdf',
    { headers: { 'Content-Type': 'application/pdf' }, data: pdfB }
  );
  assert.equal(importA.status(), 200);
  assert.equal(importB.status(), 200);
  const docA = ((await importA.json()) as { doc: { id: string } }).doc;
  const docB = ((await importB.json()) as { doc: { id: string } }).doc;

  for (const doc of [docA, docB]) {
    await seedLibraryDoc(context, host, doc);
  }

  await page.goto(host.origin + APP_PATH + '?doc=' + docA.id + '&page=1', {
    waitUntil: 'domcontentloaded'
  });
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await page.evaluate(
    ({ idA, idB }) => {
      for (const id of [idA, idB]) {
        localStorage.setItem('reader.page.' + id, '1');
        localStorage.setItem('reader.tab.' + id, 'notes');
        localStorage.setItem('reader.pdf-pages.' + id, '1');
        localStorage.setItem('reader.focus.' + id + '.1', 'p1-b1');
        localStorage.setItem(
          'reader.book-position.' + id,
          JSON.stringify({ page: 1, anchor: 'p1', fraction: 0, side: 'source', updated: 1 })
        );
        localStorage.setItem('reader.zotero.user:1:' + id, 'ITEMKEY');
        sessionStorage.setItem(
          'reader.selection-note-draft.' + JSON.stringify([id, 1, 'p1', 'quote']),
          'unsaved selection note'
        );
      }
    },
    { idA: docA.id, idB: docB.id }
  );

  await page.locator('#mobileRail').click();
  await page.getByRole('textbox', { name: 'Notes Markdown' }).click();
  await page.keyboard.type(' unsaved-edit-before-delete');

  await page.locator('#library').click();
  await dialog.waitFor({ state: 'visible' });
  assert.equal(
    await dialog
      .getByRole('tab', { name: 'On this device', exact: true })
      .getAttribute('aria-selected'),
    'true'
  );
  const rowA = dialog.locator('.library-device-item').filter({ hasText: 'Alpha-Delete.pdf' });
  const rowB = dialog.locator('.library-device-item').filter({ hasText: 'Beta-Keep.pdf' });
  await rowA.waitFor({ state: 'visible' });
  await page.setViewportSize({ width: 390, height: 844 });
  await assertMobilePanelTargets(page, '#dialog');
  await page.setViewportSize({ width: 1440, height: 900 });
  const tagFilter = dialog.locator('.library-tag-filter');
  await tagFilter.selectOption('hygiene');
  const delA = rowA.getByRole('button', { name: 'Delete document', exact: true });
  assert.ok((await delA.locator('path').getAttribute('d'))?.startsWith('M4 7h16'));
  await delA.click();
  await rowA
    .locator('.library-delete-impact')
    .filter({ hasText: '2 linked items: 1 highlight · 1 note' })
    .waitFor();
  await rowA.getByRole('button', { name: 'Remove from "hygiene"', exact: true }).waitFor();
  const cancelDel = rowA.getByRole('button', { name: 'Cancel', exact: true });
  assert.equal(await cancelDel.evaluate(el => document.activeElement === el), true);
  await cancelDel.click();
  assert.equal(await delA.evaluate(el => document.activeElement === el), true);
  await rowB.getByRole('button', { name: 'Delete document', exact: true }).click();
  await rowB.getByRole('button', { name: 'Remove from "hygiene"', exact: true }).click();
  await page
    .locator('#toast')
    .filter({ hasText: 'Removed from "hygiene".' })
    .waitFor({ state: 'visible' });
  await tagFilter.selectOption('');
  assert.equal(await rowB.count(), 1);
  await delA.click();
  await rowA.getByRole('button', { name: 'Move to Trash', exact: true }).click();
  await page.locator('#toast').filter({ hasText: 'Moved to Trash.' }).waitFor({ state: 'visible' });
  assert.equal(await rowA.count(), 0);
  await page.waitForURL(url => url.searchParams.get('doc') === 'pagedattention');
  await page.locator('#loading').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#docTitle').innerText(), 'PagedAttention.pdf');
  await assertSoftDeletedHidden(context.request, host.origin, docA.id);
  await page.locator('#toast').getByRole('button', { name: 'Undo', exact: true }).click();
  await page
    .locator('#toast')
    .filter({ hasText: 'Document restored.' })
    .waitFor({ state: 'visible' });
  await page.waitForURL(url => url.searchParams.get('doc') === docA.id);
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await rowA.waitFor({ state: 'visible' });
  assert.equal(
    (
      await rpc<{ annotations: unknown[] }>(context.request, host.origin, 'annotation.list', {
        docId: docA.id
      })
    ).body.annotations.length,
    1
  );
  await rowA.getByRole('button', { name: 'Delete document', exact: true }).click();
  await rowA.getByRole('button', { name: 'Move to Trash', exact: true }).click();
  await page.waitForURL(url => url.searchParams.get('doc') === 'pagedattention');
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await dialog.getByRole('button', { name: 'Trash (1)', exact: true }).click();
  const trashRowA = dialog.locator('.library-trash-item').filter({ hasText: 'Alpha-Delete.pdf' });
  await trashRowA.filter({ hasText: '1 highlight · 1 note' }).waitFor();
  await trashRowA.getByRole('button', { name: 'Restore', exact: true }).click();
  await rowA.waitFor({ state: 'visible' });
  await rowA.getByRole('button', { name: 'Delete document', exact: true }).click();
  await rowA.getByRole('button', { name: 'Move to Trash', exact: true }).click();
  await rowA.waitFor({ state: 'detached' });
  await dialog.getByRole('button', { name: 'Trash (1)', exact: true }).click();
  await trashRowA.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await page
    .locator('#toast')
    .filter({ hasText: 'Deleted permanently.' })
    .waitFor({ state: 'visible' });
  assert.equal(
    (await rpc<{ items: unknown[] }>(context.request, host.origin, 'library.listTrash')).body.items
      .length,
    0
  );
  assert.equal(existsSync(path.join(host.scratch, 'reader', 'trash', docA.id)), false);

  const listAfter = (
    await rpc<{ docs: { id: string }[] }>(context.request, host.origin, 'library.list')
  ).body;
  assert.equal(
    listAfter.docs.some(d => d.id === docA.id),
    false
  );
  assert.equal(
    listAfter.docs.some(d => d.id === docB.id),
    true
  );
  assert.equal(
    (await rpc(context.request, host.origin, 'library.get', { id: docA.id })).status,
    404
  );
  assert.equal(existsSync(path.join(host.scratch, 'reader', 'documents', docA.id + '.pdf')), false);
  assert.equal(existsSync(path.join(host.scratch, 'reader', 'documents', docB.id + '.pdf')), true);
  assertZeroSqliteRows(dbPath, docA.id);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM entries WHERE docId=?', docB.id), 2);
    assert.equal(countRows(db, 'SELECT COUNT(*) AS n FROM annotations WHERE docId=?', docB.id), 1);
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM notebook_documents WHERE docId=?', docB.id),
      1
    );
    assert.equal(
      countRows(
        db,
        'SELECT COUNT(*) AS n FROM documents WHERE id=? AND deleted_at IS NULL',
        docB.id
      ),
      1
    );
  } finally {
    db.close();
  }

  const storageAudit = await page.evaluate(
    ({ idA, idB }) => {
      const keys = Object.keys(localStorage);
      const sessionKeys = Object.keys(sessionStorage);
      return {
        remainingA: keys.filter(k => k.includes(idA)),
        remainingB: keys.filter(k => k.includes(idB)),
        remainingSessionA: sessionKeys.filter(k => k.includes(idA)),
        remainingSessionB: sessionKeys.filter(k => k.includes(idB)),
        lastDoc: localStorage.getItem('reader.last-document')
      };
    },
    { idA: docA.id, idB: docB.id }
  );
  assert.deepEqual(
    storageAudit.remainingA,
    [],
    'All localStorage keys for deleted Doc A must be purged.'
  );
  assert.ok(
    storageAudit.remainingB.length >= 6,
    'Control Doc B localStorage keys must remain intact.'
  );
  assert.deepEqual(
    storageAudit.remainingSessionA,
    [],
    'All sessionStorage draft keys (including selection-note-draft JSON key) for Doc A must be purged.'
  );
  assert.ok(
    storageAudit.remainingSessionB.some(k => k.startsWith('reader.selection-note-draft.[')),
    'Control Doc B selection-note-draft sessionStorage key must remain intact.'
  );
  assert.equal(storageAudit.lastDoc, 'pagedattention');

  assert.equal(
    (
      await rpc(context.request, host.origin, 'note.save', {
        docId: docB.id,
        title: 'Beta-Keep.pdf',
        page: 1,
        anchor: 'p1',
        label: 'Page 1',
        sourceUrl: host.origin + APP_PATH + '?doc=' + docB.id + '&page=1',
        quote: '',
        text: 'note-only-needle-e16 Beta'
      })
    ).status,
    200
  );
  const libSearch = dialog.locator('input.search[name="libraryQuery"]');
  const libStatus = dialog.locator('.library-source > .library-status');
  assert.equal(await libSearch.getAttribute('autocomplete'), 'off');
  await libSearch.fill('note-only-needle-e16');
  const noteHitB = dialog
    .locator('.library-search-hit')
    .filter({ hasText: 'note-only-needle-e16' });
  await noteHitB.waitFor({ state: 'visible' });
  assert.match((await noteHitB.getAttribute('href')) ?? '', /^\?doc=/);
  assert.equal(await libStatus.getAttribute('aria-live'), 'polite');
  assert.equal(await libStatus.innerText(), '1 note match');
  assert.equal(await dialog.locator('.library-results').innerText(), '');
  await libSearch.fill('zzz-empty-e16');
  await libStatus
    .filter({ hasText: 'No matches for "zzz-empty-e16".' })
    .waitFor({ state: 'visible' });
  assert.equal(await dialog.locator('.library-search-matches').isHidden(), true);
  await libSearch.fill('Beta');
  await noteHitB.filter({ hasText: 'Beta-Keep.pdf' }).waitFor({ state: 'visible' });
  const renameBtnB = rowB.getByRole('button', { name: 'Rename document', exact: true });
  await renameBtnB.click();
  await page.keyboard.press('Escape');
  assert.equal(await dialog.evaluate(el => (el as HTMLDialogElement).open), true);
  assert.equal(await renameBtnB.evaluate(el => document.activeElement === el), true);
  await renameBtnB.click();
  const renameIn = dialog.locator('.library-rename input[name="documentTitle"]');
  const renameErr = dialog.locator('.library-rename [role="alert"]');
  await renameIn.fill('   ');
  await dialog.locator('.library-rename button[type="submit"]').click();
  await renameErr.filter({ hasText: 'Title cannot be empty.' }).waitFor({ state: 'visible' });
  assert.equal(await renameIn.getAttribute('aria-invalid'), 'true');
  assert.equal(await renameIn.getAttribute('aria-describedby'), await renameErr.getAttribute('id'));
  assert.equal(await renameIn.evaluate(el => document.activeElement === el), true);
  await renameIn.fill('Beta-Renamed.pdf');
  assert.equal(await renameErr.isHidden(), true);
  await dialog.locator('.library-rename button[type="submit"]').click();
  await noteHitB.filter({ hasText: 'Beta-Renamed.pdf' }).waitFor({ state: 'visible' });
  const rowBRenamed = dialog
    .locator('.library-device-item')
    .filter({ hasText: 'Beta-Renamed.pdf' });
  await rowBRenamed.getByRole('button', { name: 'Delete document', exact: true }).click();
  await rowBRenamed.getByRole('button', { name: 'Move to Trash', exact: true }).click();
  await rowBRenamed.waitFor({ state: 'detached' });
  assert.equal(await dialog.locator('.library-search-hit').count(), 0);
  await libStatus.filter({ hasText: 'No matches for "Beta".' }).waitFor({ state: 'visible' });
  await libSearch.fill('');
  await dialog.locator('.doc-row').filter({ hasText: 'PagedAttention.pdf' }).waitFor();
  assert.equal(
    await dialog.getByRole('button', { name: /Delete document/ }).count(),
    0,
    'Bundled sample must never have a delete button.'
  );
  await page.locator('#closeDialog').click();
}

test('collections ARIA tablist, delete cascade hygiene, HTTP 500 rollbacks, bulk export, and RPC boundaries', async ({
  browser
}) => {
  test.setTimeout(180_000);
  const fixture = await startPublisherFixture();
  try {
    await withPublisherHost(
      { logPrefix: 'paper-reader-collections-hygiene', publisherOrigin: fixture.origin },
      async host => {
        const context = await browser.newContext({
          locale: 'en-US',
          viewport: { width: 1440, height: 900 }
        });
        try {
          const page = await context.newPage();
          const pageErrors: string[] = [];
          const consoleErrors: string[] = [];
          const errorScope: ErrorScope = {
            allowZotero503: true,
            allowExpected404: true,
            allowExpected500: false
          };
          attachErrorGuards(page, 'F9', errorScope, pageErrors, consoleErrors);
          await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });

          await verifyCollectionsAriaTablist(context, page, host);
          const dialog = page.locator('#dialog');
          const dbPath = path.join(host.scratch, 'reader', 'reader.sqlite');
          await verifyDeleteCascadeAndRename(context, page, host, dialog, dbPath);
          await verifyActiveBookDeleteNoResurrection(context, page, host, dialog, dbPath);
          await verifyHttp500DeleteRollbacks(context, page, host, dialog, errorScope);
          await verifySelectedExportAndReviewBatch(page, dialog);

          assert.equal(
            (await rpc(context.request, host.origin, 'library.delete', { id: 'pagedattention' }))
              .status,
            400
          );
          assert.equal(
            (await rpc(context.request, host.origin, 'library.delete', { id: '../escape' })).status,
            404
          );
          assert.equal(
            (await rpc(context.request, host.origin, 'library.delete', { id: 'pdf-bad' })).status,
            404
          );
          const missingId = 'pdf-' + 'f'.repeat(64);
          const missingRes = await rpc(context.request, host.origin, 'library.delete', {
            id: missingId
          });
          assert.equal(missingRes.status, 200);
          assert.deepEqual(missingRes.body, { id: missingId, deleted: false });
          assert.deepEqual(pageErrors, [], 'F9 pageerrors: ' + pageErrors.join('; '));
          assert.deepEqual(consoleErrors, [], 'F9 console errors: ' + consoleErrors.join('; '));
        } finally {
          await context.close();
        }
      }
    );
  } finally {
    await fixture.close();
  }
});
