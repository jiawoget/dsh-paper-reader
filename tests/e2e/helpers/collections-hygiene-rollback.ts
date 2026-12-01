import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { BrowserContext, Locator, Page, Response, Route } from '@playwright/test';
import { bookRoot, sections } from '../book-reading-fixture.js';
import type { HostFixture } from '../host.js';
import { APP_PATH } from './collections-hygiene-bulk.js';
import { countRows } from './fixtures.js';
import { assertSoftDeletedHidden, makePdf, rpc, type ErrorScope } from './reader.js';

async function openFixtureBookPage(
  context: BrowserContext,
  page: Page,
  host: HostFixture
): Promise<{ id: string; title: string }> {
  const openBookRes = await rpc<{ doc: { id: string; title: string } }>(
    context.request,
    host.origin,
    'web.open',
    { url: bookRoot + sections.start.slug }
  );
  assert.equal(openBookRes.status, 200);
  const { doc: bookDoc } = openBookRes.body;
  await page.goto(host.origin + APP_PATH + '?doc=' + bookDoc.id + '&page=2', {
    waitUntil: 'domcontentloaded'
  });
  await page.locator('#loading').waitFor({ state: 'hidden' });
  return bookDoc;
}

async function ensureNotesEditorOpen(page: Page): Promise<void> {
  if (await page.locator('#rail').isHidden()) {
    await page.locator('#mobileRail').click();
  }
  await page.locator('#notesTab').click();
  await page.locator('.reader-notebook .cm-editor').waitFor({ state: 'visible' });
}

export async function verifyActiveBookDeleteNoResurrection(
  context: BrowserContext,
  page: Page,
  host: HostFixture,
  dialog: Locator,
  dbPath: string
): Promise<void> {
  for (const suppressScrollend of [false, true]) {
    const bookDoc = await openFixtureBookPage(context, page, host);
    await page.evaluate(
      ({ id, suppress }) => {
        const scroller = document.getElementById('paperScroll')!;
        if (suppress) {
          scroller.addEventListener('scrollend', event => event.stopImmediatePropagation(), {
            capture: true
          });
        }
        scroller.scrollTop = 320;
        sessionStorage.setItem(
          'reader.selection-note-draft.' + JSON.stringify([id, 2, 'p-3', 'book quote']),
          'draft note'
        );
      },
      { id: bookDoc.id, suppress: suppressScrollend }
    );
    await page.waitForTimeout(350);
    const dbBefore = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(
        countRows(dbBefore, 'SELECT COUNT(*) AS n FROM book_positions WHERE docId=?', bookDoc.id),
        1
      );
    } finally {
      dbBefore.close();
    }
    await page.locator('#library').click();
    await dialog.waitFor({ state: 'visible' });
    await dialog.getByRole('tab', { name: 'On this device', exact: true }).click();
    const bookRow = dialog.locator('.library-device-item').filter({ hasText: bookDoc.title });
    await bookRow.getByRole('button', { name: 'Delete document', exact: true }).click();
    await page.evaluate(() => {
      document.getElementById('paperScroll')!.scrollTop += 3;
    });
    await bookRow.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await page.waitForURL(url => url.searchParams.get('doc') === 'pagedattention');
    await page.locator('#loading').waitFor({ state: 'hidden' });
    await page.locator('#closeDialog').click();
    await page.waitForTimeout(600);
    await assertSoftDeletedHidden(context.request, host.origin, bookDoc.id, 'book-purge');
    const dbAfter = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(
        countRows(dbAfter, 'SELECT COUNT(*) AS n FROM book_positions WHERE docId=?', bookDoc.id),
        0
      );
    } finally {
      dbAfter.close();
    }
    const bookStorage = await page.evaluate(
      id => ({
        local: Object.keys(localStorage).filter(k => k.includes(id)),
        session: Object.keys(sessionStorage).filter(k => k.includes(id))
      }),
      bookDoc.id
    );
    assert.deepEqual(bookStorage.local, []);
    assert.deepEqual(bookStorage.session, []);
  }
}

async function verifyBookHttp500Rollback(
  context: BrowserContext,
  page: Page,
  host: HostFixture,
  dialog: Locator,
  errorScope: ErrorScope
): Promise<void> {
  const bookDoc = await openFixtureBookPage(context, page, host);
  await ensureNotesEditorOpen(page);
  assert.equal(await page.locator('.reader-notebook .cm-editor').count(), 1);
  await page.evaluate(() => {
    document.getElementById('paperScroll')!.scrollTop = 260;
  });
  await page.waitForTimeout(350);
  const lsPlaceBefore = await page.evaluate(
    id => localStorage.getItem('reader.book-position.' + id),
    bookDoc.id
  );
  assert.ok(
    lsPlaceBefore,
    'Expected initial localStorage book position before simulated HTTP 500 delete.'
  );
  const route500 = async (route: Route) => {
    const body = route.request().postDataJSON() as { op?: string } | null;
    if (body?.op === 'library.delete') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Simulated delete failure 500' })
      });
      return;
    }
    await route.continue();
  };
  await page.route('**/api/paper-reader/action', route500);
  errorScope.allowExpected500 = true;
  try {
    await page.locator('#library').click();
    await dialog.waitFor({ state: 'visible' });
    await dialog.getByRole('tab', { name: 'On this device', exact: true }).click();
    const bookRow = dialog.locator('.library-device-item').filter({ hasText: bookDoc.title });
    await bookRow.getByRole('button', { name: 'Delete document', exact: true }).click();
    await bookRow.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await page
      .locator('#toast')
      .filter({ hasText: 'Simulated delete failure 500' })
      .waitFor({ state: 'visible' });
  } finally {
    errorScope.allowExpected500 = false;
    await page.unroute('**/api/paper-reader/action', route500);
  }
  await page.locator('#closeDialog').click();
  assert.equal(new URL(page.url()).searchParams.get('doc'), bookDoc.id);
  assert.equal(await page.locator('.reader-notebook .cm-editor').count(), 1);
  let postRollbackSaves = 0;
  const onResponse = (res: Response) => {
    if (!res.url().endsWith('/api/paper-reader/action')) {
      return;
    }
    const body = res.request().postDataJSON() as { op?: string } | null;
    if (body?.op === 'book.progress.save' && res.status() === 200) {
      postRollbackSaves++;
    }
  };
  page.on('response', onResponse);
  try {
    await page.evaluate(() => {
      document.getElementById('paperScroll')!.scrollTop = 580;
    });
    await page.waitForTimeout(450);
  } finally {
    page.off('response', onResponse);
  }
  const lsPlaceAfter = await page.evaluate(
    id => localStorage.getItem('reader.book-position.' + id),
    bookDoc.id
  );
  assert.ok(postRollbackSaves >= 1);
  assert.notEqual(lsPlaceAfter, lsPlaceBefore);
}

async function verifyPdfHttp500Rollback(
  context: BrowserContext,
  page: Page,
  host: HostFixture,
  dialog: Locator,
  errorScope: ErrorScope
): Promise<void> {
  const pdfRollback = await makePdf(context, 'Rollback Paper 500', [
    'Unique text for HTTP 500 active PDF delete rollback test.'
  ]);
  const importRollback = await context.request.post(
    host.origin + '/api/paper-reader/import-pdf?title=Rollback-500.pdf',
    { headers: { 'Content-Type': 'application/pdf' }, data: pdfRollback }
  );
  assert.equal(importRollback.status(), 200);
  const pdfDoc = ((await importRollback.json()) as { doc: { id: string } }).doc;

  await page.goto(host.origin + APP_PATH + '?doc=' + pdfDoc.id + '&page=1', {
    waitUntil: 'domcontentloaded'
  });
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await ensureNotesEditorOpen(page);

  let releaseWrite!: () => void;
  const writeGate = new Promise<void>(resolve => {
    releaseWrite = resolve;
  });
  const routePdf500 = async (route: Route) => {
    const body = route.request().postDataJSON() as { op?: string } | null;
    if (body?.op === 'library.delete') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Simulated PDF delete 500' })
      });
      return;
    }
    if (body?.op === 'notebook.write') {
      await writeGate;
    }
    await route.continue();
  };
  await page.route('**/api/paper-reader/action', routePdf500);
  const draftMarker = 'Unsaved rollback draft marker';
  errorScope.allowExpected500 = true;
  try {
    const notesEditor = page.getByRole('textbox', { name: 'Notes Markdown' });
    await notesEditor.click();
    await page.keyboard.type(draftMarker);
    const draftBefore = await page.evaluate(
      id => sessionStorage.getItem('reader.markdown-draft.' + id),
      pdfDoc.id
    );
    assert.ok(
      draftBefore?.includes(draftMarker),
      'Expected dirty Notes draft in sessionStorage before failed delete.'
    );

    await page.locator('#library').click();
    await dialog.waitFor({ state: 'visible' });
    await dialog.getByRole('tab', { name: 'On this device', exact: true }).click();
    const pdfRow = dialog.locator('.library-device-item').filter({ hasText: 'Rollback-500.pdf' });
    await pdfRow.getByRole('button', { name: 'Delete document', exact: true }).click();
    await pdfRow.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await page
      .locator('#toast')
      .filter({ hasText: 'Simulated PDF delete 500' })
      .waitFor({ state: 'visible' });
    await page.locator('#closeDialog').click();

    assert.equal(
      await page.locator('.reader-notebook .cm-editor').count(),
      1,
      'Notes editor must stay mounted after HTTP 500 active-PDF delete.'
    );
    assert.ok(
      (await page.locator('.reader-notebook .cm-content').innerText()).includes(draftMarker),
      'Unsaved Notes text must remain in CodeMirror after HTTP 500 delete.'
    );
    const draftAfter = await page.evaluate(
      id => sessionStorage.getItem('reader.markdown-draft.' + id),
      pdfDoc.id
    );
    assert.ok(
      draftAfter?.includes(draftMarker),
      'Unsaved reader.markdown-draft.<id> must remain intact in sessionStorage after HTTP 500 delete.'
    );
  } finally {
    errorScope.allowExpected500 = false;
    releaseWrite();
    await page.unroute('**/api/paper-reader/action', routePdf500);
  }

  await page.locator('#annotationsTab').click();
  await page.locator('#notesTab').click();
  await page.locator('.reader-notebook .cm-editor').waitFor({ state: 'visible' });
  assert.equal(
    await page.locator('.reader-notebook .cm-editor').count(),
    1,
    'Notes editor must remain mounted after Marks -> Notes tab bounce.'
  );
  const notesEditorAfter = page.getByRole('textbox', { name: 'Notes Markdown' });
  await notesEditorAfter.click();
  await page.keyboard.type(' + still usable');
  const finalEditorText = await page.locator('.reader-notebook .cm-content').innerText();
  assert.ok(
    finalEditorText.includes(draftMarker) && finalEditorText.includes('still usable'),
    'Notes editor must remain editable after HTTP 500 delete rollback.'
  );
}

export async function verifyHttp500DeleteRollbacks(
  context: BrowserContext,
  page: Page,
  host: HostFixture,
  dialog: Locator,
  errorScope: ErrorScope
): Promise<void> {
  await verifyBookHttp500Rollback(context, page, host, dialog, errorScope);
  await verifyPdfHttp500Rollback(context, page, host, dialog, errorScope);
}
