import assert from 'node:assert/strict';
import type { BrowserContext, Page } from '@playwright/test';
import { cardElement, clickCard, openToolbar, until } from './extension-controls.js';
import { test } from './fixtures.js';
import {
  assertBorderContrast,
  computeBorderMetrics,
  computeElementMetrics,
  inspectShadowCardMetrics
} from './helpers/contrast.js';
import {
  measurePopupElements,
  startHtmlFixture,
  withDarkExtensionContext
} from './helpers/extension-dark.js';

function hostPageHtml(bg: string, fg: string, title: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title>
<style>body{margin:0;padding:40px;background:${bg};color:${fg};font:17px/1.6 Georgia,serif}</style>
</head>
<body><main><h1>${title}</h1><p>This article examines <strong id="term">luminance</strong> across dark and light pages.</p></main></body>
</html>`;
}

const POPUP_SELECTORS = [
  ['body', 'body'],
  ['h1', 'h1'],
  ['message', '#message'],
  ['primary', '.primary'],
  ['secondary', '.secondary'],
  ['summary', 'summary'],
  ['origin', '#origin'],
  ['plain', '.plain']
] as const;

async function verifyShadowCardOnHost(
  context: BrowserContext,
  page: Page,
  extId: string,
  label: string,
  url: string,
  needsEnable: boolean
): Promise<void> {
  if (needsEnable) {
    await page.goto(url);
    const toggleMenu = await openToolbar(page, extId);
    await toggleMenu.click('#toggle');
    await toggleMenu.detach();
  }
  await page.locator('#term').dblclick();
  await until(
    async () => (await cardElement(page, 'h2'))?.text === 'luminance',
    `Card did not open on ${label}`
  );

  const cardBox = await inspectShadowCardMetrics(page, '.card');
  assert.ok(cardBox, `Missing .card metrics on ${label}`);
  assert.equal(cardBox.colorScheme, 'dark', `.card on ${label} must resolve dark color-scheme`);
  assert.ok(cardBox.bgLum <= 0.08, `.card on ${label} must be dark, got lum ${cardBox.bgLum}`);
  assert.ok(cardBox.borderTopWidth >= 1, `.card on ${label} must keep visible >= 1px border`);
  assert.notEqual(cardBox.boxShadow, 'none', `.card on ${label} must keep elevation shadow`);

  for (const sel of ['h2', '.hint', '.modes button', '.foot .primary', '.foot [data-do="open"]']) {
    const m = await inspectShadowCardMetrics(page, sel);
    assert.ok(m, `Missing ${sel} on ${label}`);
    assert.ok(
      m.ratio >= 4.5,
      `Dark card ${sel} on ${label}: expected >= 4.5:1, got ${m.ratio.toFixed(2)}:1`
    );
    if (sel === '.foot [data-do="open"]') {
      assert.ok(m.fontSize >= 12, `Card open link must be >= 12px, got ${m.fontSize}`);
    }
  }

  await clickCard(page, '[data-do="note"]');
  await until(
    async () => Boolean(await cardElement(page, '.editor textarea')),
    `Note textarea did not open on ${label}`
  );
  const ta = await inspectShadowCardMetrics(page, '.editor textarea');
  assert.ok(
    ta && ta.bgLum <= 0.08 && ta.ratio >= 4.5,
    `Dark card textarea on ${label} must be dark with >= 4.5:1 contrast`
  );
  assert.ok(
    ta.borderTopWidth >= 1 && ta.borderRatio >= 3.0,
    `Dark card textarea border on ${label} must have >= 3.0:1 contrast (SC 1.4.11), got ${ta.borderRatio.toFixed(2)}:1 (${ta.borderColor})`
  );

  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }]
  });
  const lightCard = await inspectShadowCardMetrics(page, '.card');
  const lightHeading = await inspectShadowCardMetrics(page, 'h2');
  const lightTa = await inspectShadowCardMetrics(page, '.editor textarea');
  assert.ok(
    lightCard && lightCard.bgLum > 0.9,
    `Light card on ${label} must render crisp white surface`
  );
  assert.ok(
    lightHeading && lightHeading.ratio >= 4.5,
    `Light card h2 on ${label} must have >= 4.5:1 contrast`
  );
  assert.ok(
    lightTa && lightTa.borderTopWidth >= 1 && lightTa.borderRatio >= 3.0,
    `Light card textarea border on ${label} must have >= 3.0:1 contrast (SC 1.4.11), got ${lightTa?.borderRatio.toFixed(2)}:1 (${lightTa?.borderColor})`
  );
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'dark' }]
  });
  await cdp.detach();
}

test('Phase 6: MV3 extension popup and closed-shadow-DOM card in dark & light modes', async ({
  dshHost
}) => {
  const extPages = await startHtmlFixture({
    '/white': hostPageHtml('#ffffff', '#181a20', 'White Host Page'),
    '/dark': hostPageHtml('#12141a', '#e8eaf2', 'Dark Host Page')
  });
  const whiteUrl = `http://contrast-host.test:${extPages.port}/white`;
  const darkUrl = `http://contrast-host.test:${extPages.port}/dark`;
  const pageErrors: string[] = [];

  try {
    await withDarkExtensionContext(
      dshHost,
      { hostName: 'contrast-host.test', profilePrefix: 'ext-dark-profile' },
      async (context, id) => {
        const page = await context.newPage();
        page.setDefaultTimeout(12_000);
        page.on('pageerror', err => pageErrors.push(err.message));
        await page.goto(whiteUrl);

        const menu = await openToolbar(page, id);
        await menu.click('summary');
        const rawPopup = await measurePopupElements(menu, POPUP_SELECTORS, '.address input');
        const popupBody = computeElementMetrics(rawPopup.items.body);
        const popupPlain = computeElementMetrics(rawPopup.items.plain);
        const originBorder = computeBorderMetrics(rawPopup.border!);
        assert.equal(rawPopup.scheme, 'dark', 'Extension popup must declare dark color-scheme');
        assert.ok(
          popupBody.bgLum <= 0.08,
          `Extension popup body must be dark, got lum ${popupBody.bgLum}`
        );
        assert.ok(
          popupPlain.fontSize >= 12,
          `Extension popup .plain must be >= 12px, got ${popupPlain.fontSize}`
        );
        for (const key of [
          'h1',
          'message',
          'primary',
          'secondary',
          'summary',
          'origin',
          'plain'
        ] as const) {
          const m = computeElementMetrics(rawPopup.items[key]);
          assert.ok(
            m.ratio >= 4.5,
            `Extension popup ${key} contrast must be >= 4.5:1, got ${m.ratio.toFixed(2)}:1`
          );
        }
        assert.ok(
          originBorder.borderWidth >= 1 && originBorder.ratio >= 3.0,
          `Extension popup .address input dark border contrast must be >= 3.0:1, got ${originBorder.ratio.toFixed(2)}:1`
        );
        await menu.click('#toggle');
        await menu.detach();

        const lightPopupPage = await context.newPage();
        try {
          await lightPopupPage.emulateMedia({ colorScheme: 'light' });
          await lightPopupPage.goto('chrome-extension://' + id + '/popup.html');
          await lightPopupPage.locator('summary').click();
          await assertBorderContrast(
            lightPopupPage.locator('.address input'),
            'extension popup .address input (light)',
            3.0
          );
        } finally {
          await lightPopupPage.close();
        }

        await verifyShadowCardOnHost(context, page, id, 'white host page', whiteUrl, false);
        await verifyShadowCardOnHost(context, page, id, 'dark host page', darkUrl, true);
      }
    );
  } finally {
    await extPages.close();
  }
  assert.deepEqual(pageErrors, [], 'Extension phase page errors: ' + pageErrors.join('; '));
});
