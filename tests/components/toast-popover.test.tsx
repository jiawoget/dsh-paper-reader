import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type * as ToastApi from '../../src/reader/ui-kit/toast.js';
import { COMPONENT_BROWSER, openComponentPage } from './browser-harness.js';

declare global {
  interface Window {
    toastApi: typeof ToastApi;
    resolvePending?: () => void;
    actionRuns: number;
  }
}

async function toastHitTest(page: Page) {
  return page.evaluate(() => {
    const toast = document.getElementById('toast');
    if (!toast) {
      return null;
    }
    const rect = toast.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const style = getComputedStyle(toast);
    return {
      parentId: toast.parentElement?.id ?? '',
      popoverOpen: toast.matches(':popover-open'),
      hitInsideToast: Boolean(hit && toast.contains(hit)),
      display: style.display,
      borderRadius: style.borderRadius,
      boxShadow: style.boxShadow,
      backgroundColor: style.backgroundColor,
      bottomGap: window.innerHeight - rect.bottom
    };
  });
}

test(
  'Top-Layer popover toast renders above modal dialogs, handles async actions, and respects skins/mobile',
  {
    skip: COMPONENT_BROWSER
      ? false
      : 'Set PAPER_READER_TEST_BROWSER to run the Chromium integration tests.'
  },
  async t => {
    const page = await openComponentPage(t, {
      origin: 'http://toast.test',
      scriptPath: '/toast.js',
      entryPoint: fileURLToPath(new URL('../../src/reader/ui-kit/toast.tsx', import.meta.url)),
      bodyHtml:
        '<dialog id="modalDialog" style="width:90vw;height:90vh;max-width:none;max-height:none"><p>Modal covering viewport</p></dialog><div id="toastRoot"></div>'
    });
    await page.evaluate(async () => {
      const modUrl = '/toast.js';
      window.toastApi = (await import(modUrl)) as typeof ToastApi;
      window.actionRuns = 0;
      window.toastApi.mountToastHost();
    });

    const initial = await toastHitTest(page);
    assert.ok(initial);
    assert.equal(initial.parentId, 'toastRoot');
    assert.equal(initial.popoverOpen, false);
    assert.equal(initial.display, 'none');

    await page.evaluate(() => {
      const dialog = document.getElementById('modalDialog') as HTMLDialogElement;
      dialog.showModal();
      window.toastApi.showToast('Saved above modal');
    });
    await page.locator('#toast').waitFor({ state: 'visible' });
    const overModal = await toastHitTest(page);
    assert.ok(overModal);
    assert.equal(overModal.parentId, 'toastRoot');
    assert.equal(overModal.popoverOpen, true);
    assert.equal(overModal.display, 'flex');
    assert.equal(overModal.hitInsideToast, true);

    await page.evaluate(() => {
      const dialog = document.getElementById('modalDialog') as HTMLDialogElement;
      dialog.close();
      window.toastApi.showToast('Initial toast');
    });
    await page.locator('#toast').filter({ hasText: 'Initial toast' }).waitFor({ state: 'visible' });
    await page.evaluate(() => {
      const dialog = document.getElementById('modalDialog') as HTMLDialogElement;
      dialog.showModal();
      window.toastApi.showToast('Re-promoted above newly opened modal');
    });
    await page
      .locator('#toast')
      .filter({ hasText: 'Re-promoted above newly opened modal' })
      .waitFor({ state: 'visible' });
    const repromoted = await toastHitTest(page);
    assert.ok(repromoted);
    assert.equal(repromoted.parentId, 'toastRoot');
    assert.equal(repromoted.popoverOpen, true);
    assert.equal(repromoted.hitInsideToast, true);
    await page.evaluate(() => {
      (document.getElementById('modalDialog') as HTMLDialogElement).close();
      window.toastApi.hideToast();
    });
    await page.locator('#toast').waitFor({ state: 'hidden' });
    assert.equal((await toastHitTest(page))?.popoverOpen, false);

    await page.evaluate(() => {
      window.toastApi.showToast('Item removed.', {
        label: 'Undo',
        run() {
          return new Promise<void>(resolve => {
            window.actionRuns += 1;
            window.resolvePending = resolve;
          });
        }
      });
    });
    const undoBtn = page.locator('#toast .toast-action');
    await undoBtn.click();
    assert.equal(await undoBtn.isDisabled(), true);
    assert.equal(await page.evaluate(() => window.actionRuns), 1);
    await page.evaluate(() => window.resolvePending?.());
    await page.locator('#toast').waitFor({ state: 'hidden' });

    await page.evaluate(() => {
      window.toastApi.showToast('Try failing action', {
        label: 'Fail',
        async run() {
          throw new Error('Restore failed');
        }
      });
    });
    await page.locator('#toast .toast-action').click();
    await page
      .locator('#toast')
      .filter({ hasText: 'Restore failed' })
      .waitFor({ state: 'visible' });

    const inkLight = await toastHitTest(page);
    assert.ok(inkLight);
    assert.equal(inkLight.borderRadius, '4px');
    assert.notEqual(inkLight.boxShadow, 'none');

    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
    });
    const inkDark = await toastHitTest(page);
    assert.ok(inkDark);
    assert.notEqual(inkDark.backgroundColor, inkLight.backgroundColor);

    await page.evaluate(() => {
      document.documentElement.dataset.skin = 'classic';
      document.documentElement.dataset.theme = 'light';
    });
    const classicLight = await toastHitTest(page);
    assert.ok(classicLight);
    assert.equal(classicLight.borderRadius, '12px');
    assert.equal(classicLight.boxShadow, 'none');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      window.toastApi.showToast('Mobile action toast', {
        label: 'Undo',
        run() {
          return undefined;
        }
      });
    });
    await page.locator('#toast .toast-action').waitFor({ state: 'visible' });
    const mobileStats = await toastHitTest(page);
    const mobileBtnBox = await page.locator('#toast .toast-action').boundingBox();
    assert.ok(mobileStats && mobileBtnBox);
    assert.ok(
      mobileStats.bottomGap >= 58,
      `Expected >=58px bottom gap, got ${mobileStats.bottomGap}`
    );
    assert.ok(
      mobileBtnBox.width >= 44,
      `Expected mobile button width >=44, got ${mobileBtnBox.width}`
    );
    assert.ok(
      mobileBtnBox.height >= 44,
      `Expected mobile button height >=44, got ${mobileBtnBox.height}`
    );
  }
);
