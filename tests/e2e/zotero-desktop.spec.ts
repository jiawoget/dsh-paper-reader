import { expect, test } from './fixtures.js';
import { withDesktopZoteroHost, ZOTERO_APP_ROUTE } from './helpers/zotero.js';
import { runNativeDesktopZoteroAcceptance } from './helpers/zotero-native.js';
import { fixturePdfTitle } from './web-zotero-delivery-fixture.js';

test('recovers cleanly from Zotero desktop disconnect, resumes cached local copy, avoids HTTP 503 storms, and reconnects in place', async ({
  browser
}) => {
  await withDesktopZoteroHost(
    async (host, fixture) => {
      const context = await browser.newContext({
        locale: 'en-US',
        viewport: { width: 1440, height: 900 }
      });
      try {
        const page = await context.newPage();
        const status503: string[] = [];
        page.on('response', response => {
          if (response.status() === 503) {
            status503.push(response.url());
          }
        });
        const openSample = async () => {
          await page.goto(host.origin + ZOTERO_APP_ROUTE + '?doc=pagedattention', {
            waitUntil: 'domcontentloaded'
          });
          await expect(page.locator('[data-pdf-side="source"] canvas').first()).toBeVisible();
          await expect(page.locator('#loading')).toBeHidden();
        };
        await page.goto(host.authenticatedUrl, { waitUntil: 'domcontentloaded' });
        await openSample();
        await page.getByRole('button', { name: 'Open library', exact: true }).click();
        const lib = page.getByRole('dialog', { name: 'Library', exact: true });
        await lib.getByRole('tab', { name: 'Zotero', exact: true }).click();
        await lib.getByRole('button', { name: fixturePdfTitle, exact: true }).click();
        await expect(lib).toBeHidden();
        await expect(page.locator('[data-pdf-side="source"] canvas').first()).toBeVisible();
        const zoteroDocId = new URL(page.url()).searchParams.get('doc');
        expect(Boolean(zoteroDocId && zoteroDocId !== 'pagedattention')).toBe(true);
        await page.getByRole('button', { name: 'Next page' }).click();
        await page.waitForURL(url => url.searchParams.get('page') === '2');
        await openSample();

        fixture.setOffline(true);
        await page.getByRole('button', { name: 'Open library', exact: true }).click();
        await lib.getByRole('tab', { name: 'Zotero', exact: true }).click();
        await expect(lib.getByText('Zotero desktop is not connected.')).toBeVisible();
        await lib.getByRole('button', { name: 'Zotero settings', exact: true }).click();
        const settingsDlg = page.getByRole('dialog', { name: 'Zotero connection', exact: true });
        await settingsDlg.getByRole('button', { name: 'Back to library', exact: true }).click();
        await expect(lib.getByText('Zotero desktop is not connected.')).toBeVisible();
        expect(status503, 'Disconnected Zotero flow must not emit HTTP 503 storms.').toHaveLength(
          0
        );

        const cachedRow = lib
          .locator('.zotero-cached-item')
          .filter({ hasText: fixturePdfTitle })
          .first();
        await expect(cachedRow).toBeVisible();
        await expect(cachedRow).toContainText(/Zotero copy.*p\. 2/);
        await cachedRow.getByRole('button', { name: 'Open', exact: true }).click();
        await expect(lib).toBeHidden();
        await page.waitForURL(
          url => url.searchParams.get('doc') === zoteroDocId && url.searchParams.get('page') === '2'
        );
        await expect(page.locator('[data-pdf-side="source"] canvas').first()).toBeVisible();

        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole('button', { name: 'Open library', exact: true }).click();
        await expect(lib.getByText('Zotero desktop is not connected.')).toBeVisible();
        for (const name of ['Reconnect', 'Open local library', 'Zotero settings']) {
          const box = await lib.getByRole('button', { name, exact: true }).boundingBox();
          expect(
            Boolean(box && box.width >= 44 && box.height >= 44),
            `${name} mobile touch target must be >= 44x44`
          ).toBe(true);
        }
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
        ).toBe(true);

        fixture.setOffline(false);
        await lib.getByRole('button', { name: 'Reconnect', exact: true }).click();
        await expect(lib.getByRole('button', { name: fixturePdfTitle, exact: true })).toBeVisible();
        await expect(lib).toBeVisible();
        expect(status503, 'Reconnecting in-place must not emit HTTP 503 responses.').toHaveLength(
          0
        );
      } finally {
        await context.close();
      }
    },
    { populate: true }
  );
});

test('verifies native desktop Zotero library browsing and filing when installed on Windows', async ({
  browser
}) => {
  await runNativeDesktopZoteroAcceptance(browser);
});
