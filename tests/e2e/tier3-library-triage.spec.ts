import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { until } from './extension-controls.js';
import { test } from './fixtures.js';
import { authContext, rpc } from './helpers/reader.js';
import { withGuardedContext } from './helpers/tier4.js';

async function verifyShortcutsAndModal(page: Page): Promise<void> {
  const ids = [
    'library',
    'pageCount',
    'parallel',
    'contentsTab',
    'notesTab',
    'annotationsTab',
    'refsTab',
    'captureRegion',
    'mobileRail',
    'contentsToggle'
  ];
  const titles = await page.evaluate(
    list => list.map(id => document.getElementById(id)!.title),
    ids
  );
  const hints = ['(L)', '(G)', '(B)', '(C)', '(N)', '(M)', '(R)', '(S)', '(N)', '(C)'];
  for (const [idx, hint] of hints.entries()) {
    assert.ok(titles[idx].includes(hint), `Missing ${hint} in ${titles[idx]}`);
  }

  await page.locator('#paperScroll').focus();
  await page.keyboard.press('g');
  await page.locator('#pageJump').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'pageNumber');
  await page.keyboard.press('Escape');
  await page.keyboard.press('m');
  assert.equal(await page.locator('#annotationsTab').getAttribute('aria-selected'), 'true');
  await page.keyboard.press('r');
  assert.equal(await page.locator('#refsTab').getAttribute('aria-selected'), 'true');
  await page.locator('.ref-tags-host .tp-trigger').click();
  await page.locator('.tp-popover .tp-input').fill('reader-ref-tag');
  await page.locator('.tp-popover .tp-input').press('Enter');
  await page
    .locator('.ref-tags-host .tp-chip', { hasText: 'reader-ref-tag' })
    .waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await page.locator('.tp-popover').waitFor({ state: 'detached' });
  assert.equal(await page.locator('#reader').getAttribute('data-notebook-open'), 'true');
  await page.locator('#paperScroll').focus();
  await page.keyboard.press('r');
  assert.equal(await page.locator('#reader').getAttribute('data-notebook-open'), 'false');
  await page.keyboard.press('s');
  await page.locator('.pdf-capture-surface').waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await page.locator('.pdf-capture-surface').waitFor({ state: 'hidden' });
  await page.keyboard.press('Shift+?');
  await page.locator('#shortcutsDialog').waitFor({ state: 'visible' });
  const scLayout = await page.evaluate(() => {
    const dlg = document.getElementById('shortcutsDialog')!;
    const body = document.getElementById('shortcutsBody')!;
    return {
      cols: getComputedStyle(body).gridTemplateColumns.trim().split(/\s+/).length,
      fits: dlg.scrollHeight <= dlg.clientHeight + 2
    };
  });
  assert.deepEqual(scLayout, { cols: 2, fits: true });
  await page.keyboard.press('Escape');
}

async function verifyLibraryTriageAndCrossJump(page: Page, webId: string): Promise<void> {
  await page.locator('#paperScroll').focus();
  await page.keyboard.press('l');
  const dlg = page.locator('#dialog');
  await dlg.waitFor({ state: 'visible' });
  assert.ok(
    (
      await dlg
        .locator('.library-device-item')
        .filter({ hasText: 'PagedAttention.pdf' })
        .innerText()
    ).includes('p. 3 / 16')
  );
  const webItem = dlg.locator('.library-device-item').filter({ hasText: 'Zebra Long Web Article' });
  assert.match(await webItem.innerText(), /\d+%/);
  await webItem.getByRole('button', { name: 'Star document', exact: true }).click();
  await webItem.getByRole('button', { name: 'Remove star', exact: true }).waitFor();
  await webItem.locator('.library-status-btn').click();
  await webItem.locator('.library-status-btn[data-status="done"]').waitFor();
  await webItem.locator('.tp-trigger').click();
  const tpPop = dlg.locator('.tp-popover');
  await tpPop.waitFor({ state: 'visible' });
  await tpPop.locator('.tp-input').fill('systems');
  await tpPop.locator('.tp-input').press('Enter');
  await webItem.locator('.library-tag', { hasText: 'systems' }).waitFor({ state: 'visible' });
  await tpPop.locator('.tp-input').fill('ml');
  await tpPop.locator('.tp-input').press('Enter');
  await webItem.locator('.library-tag', { hasText: 'ml' }).waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await tpPop.waitFor({ state: 'detached' });
  assert.equal(await dlg.isVisible(), true);
  await dlg.locator('.library-tag-filter').selectOption('systems');
  assert.equal(await dlg.locator('.library-device-item').count(), 1);
  await dlg.locator('.library-tag-filter').selectOption('');

  const rowChecks = dlg.locator('.library-device-item .library-check');
  await rowChecks.nth(0).click();
  await rowChecks.nth(1).click();
  await dlg.locator('.library-bulk-tag-btn').click();
  await dlg.locator('.library-bulk-chip[data-tag="systems"]').click();
  await until(
    async () =>
      (await dlg.locator('.library-device-item .library-tag', { hasText: 'systems' }).count()) ===
      2,
    'Bulk chip add did not apply to both rows'
  );
  await dlg.locator('.library-bulk-mode-btn[data-mode="remove"]').click();
  await dlg.locator('.library-bulk-chip[data-tag="systems"]').click();
  await until(
    async () =>
      (await dlg.locator('.library-device-item .library-tag', { hasText: 'systems' }).count()) ===
      0,
    'Bulk chip remove did not clear tag'
  );
  await dlg.locator('.library-bulk-tag-cancel').click();
  await dlg.locator('.library-bulk-clear').click();
  await dlg.getByLabel('Filter by status').selectOption('starred');
  assert.equal(await dlg.locator('.library-device-item').count(), 1);
  await dlg.getByLabel('Filter by status').selectOption('all');
  await dlg.getByLabel('Filter by type').selectOption('web');
  assert.equal(await dlg.locator('.library-device-item').count(), 1);
  await dlg.getByLabel('Filter by type').selectOption('all');
  await dlg.getByLabel('Sort documents').selectOption('title');
  assert.ok(
    (await dlg.locator('.library-device-item').first().innerText()).includes('PagedAttention.pdf')
  );

  await dlg.getByRole('searchbox').fill('crosslib-note-sentinel');
  const noteHit = dlg.locator('.library-search-hit').filter({ hasText: 'crosslib-note-sentinel' });
  await noteHit.waitFor({ state: 'visible' });
  assert.equal(await noteHit.locator('.library-hit-kind').innerText(), 'Note');
  await noteHit.click();
  await dlg.waitFor({ state: 'hidden' });
  await page.waitForURL(url => url.searchParams.get('doc') === webId);
  assert.equal(await page.locator('#notesTab').getAttribute('aria-selected'), 'true');
  await page.locator('#rail .cm-content').click();
  await page.keyboard.type('glmr');
  assert.equal(await dlg.isVisible(), false);
  await page.locator('#closeRail').click();
}

test('W3-2 part 1: scroll restore, shortcuts, library triage, bulk tags & cross-library jump', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(browser, { tag: 'W3-2-triage' }, async ({ ctx, openPage }) => {
    await authContext(ctx, dshHost);
    const longParagraphs = Array.from(
      { length: 24 },
      (_, i) =>
        `Section ${i + 1}: Detailed long-form benchmark analysis of kv-cache memory scheduling across multiple workloads.`
    );
    const webId = (
      await rpc<{ doc: { id: string } }>(ctx.request, dshHost.origin, 'web.import', {
        title: 'Zebra Long Web Article',
        url: 'https://example.org/zebra-article',
        paragraphs: longParagraphs
      })
    ).body.doc.id;
    const webUrl =
      dshHost.origin + '/api/paper-reader/app/index.html?doc=' + webId + '&page=1&anchor=p-12';
    assert.equal(
      (
        await rpc(ctx.request, dshHost.origin, 'note.save', {
          docId: webId,
          title: 'Zebra Long Web Article',
          page: 1,
          anchor: 'p-12',
          label: 'Paragraph 12',
          sourceUrl: webUrl,
          quote: 'Section 12:',
          text: 'Unique crosslib-note-sentinel for jump test'
        })
      ).status,
      200
    );
    assert.equal(
      (
        await rpc(ctx.request, dshHost.origin, 'annotation.save', {
          id: randomUUID(),
          docId: webId,
          title: 'Zebra Long Web Article',
          page: 1,
          anchor: 'p-14',
          label: 'Paragraph 14',
          sourceUrl: webUrl,
          kind: 'highlight',
          color: 'green',
          quote: 'Section 14: Detailed',
          text: 'Unique crosslib-mark-sentinel'
        })
      ).status,
      200
    );

    const page = await openPage(dshHost, '?doc=' + webId);
    await page.evaluate(() => {
      const s = document.getElementById('paperScroll')!;
      s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.55);
    });
    await page.waitForTimeout(450);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#loading').waitFor({ state: 'hidden' });
    await until(
      async () =>
        (await page.evaluate(() => document.getElementById('paperScroll')!.scrollTop)) > 100,
      'Web scroll progress did not restore'
    );

    await page.goto(dshHost.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=3', {
      waitUntil: 'domcontentloaded'
    });
    await page.locator('#loading').waitFor({ state: 'hidden' });
    await page.evaluate(() => {
      const s = document.getElementById('paperScroll')!;
      s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.5);
    });
    await page.waitForTimeout(450);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#loading').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#pageCount').innerText(), '3 / 16');
    await until(
      async () =>
        (await page.evaluate(() => document.getElementById('paperScroll')!.scrollTop)) > 60,
      'PDF scroll progress did not restore'
    );

    await verifyShortcutsAndModal(page);
    await verifyLibraryTriageAndCrossJump(page, webId);
  });
});
