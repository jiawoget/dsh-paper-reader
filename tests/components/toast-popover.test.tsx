import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Page } from '@playwright/test';
import type * as ToastApi from '../../src/reader/ui-kit/toast.js';
import { findBrowserExecutable } from '../e2e/host.js';

declare global {
  interface Window {
    toastApi: typeof ToastApi;
    resolvePending?: () => void;
    actionRuns: number;
  }
}

const executablePath = findBrowserExecutable();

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
    skip: executablePath
      ? false
      : 'Set PAPER_READER_TEST_BROWSER to run the Chromium integration tests.'
  },
  async t => {
    const toastEntry = fileURLToPath(new URL('../../src/reader/ui-kit/toast.tsx', import.meta.url));
    const cssPath = fileURLToPath(new URL('../../dist/web/reader.bundle.css', import.meta.url));
    const [bundle, css] = await Promise.all([
      build({
        entryPoints: [toastEntry],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        jsx: 'automatic',
        jsxImportSource: 'preact',
        write: false
      }),
      readFile(cssPath, 'utf8')
    ]);
    const browser = await chromium.launch({ executablePath, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const html = `<!doctype html><html lang="en" data-skin="ink" data-theme="light">
      <head><meta charset="utf-8"><style>${css}</style></head>
      <body>
        <dialog id="modalDialog" style="width:90vw;height:90vh;max-width:none;max-height:none">
          <p>Modal covering viewport</p>
        </dialog>
        <div id="toastRoot"></div>
      </body></html>`;
    await page.route('http://toast.test/', route =>
      route.fulfill({ contentType: 'text/html', body: html })
    );
    await page.route('http://toast.test/toast.js', route =>
      route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
    );
    await page.goto('http://toast.test/');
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
