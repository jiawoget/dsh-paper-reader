import path from 'node:path';
import { expect, test } from './fixtures.js';
import { startBlockTranslationFixture } from './helpers/fixtures.js';
import {
  configureModelConnection,
  importPdfViaLibrary,
  waitReaderReady
} from './helpers/pdf-reader.js';
import { openReader } from './host.js';

test('retains valid PDF passages and retries only the failed passage', async ({
  browser,
  dshHost
}) => {
  const page = await browser.newPage({ locale: 'en-US' });
  const provider = await startBlockTranslationFixture('retry-test', () => '正确的译文。');
  try {
    const source = await browser.newPage();
    await source.setContent(
      '<style>p{margin:60px 0;font:18px serif}</style><p>Read This Chapter</p><p>Fastly</p><p>HTTP Status Codes</p><p>The request was successful.</p>'
    );
    const file = path.join(dshHost.scratch, 'Scoped retry.pdf');
    await source.pdf({ path: file });
    await source.close();
    const reader = await openReader(page, dshHost.authenticatedUrl);
    await importPdfViaLibrary(page, reader, file);
    await waitReaderReady(reader, 1);
    await configureModelConnection(reader, { baseUrl: provider.url, model: provider.model });
    const requests: string[][] = [];
    await page.route('**/api/paper-reader/action', async route => {
      const call = route.request().postDataJSON();
      if (call.op !== 'translation.page') {
        return route.continue();
      }
      const blocks: { id: string; text: string }[] = call.payload.blocks;
      requests.push(blocks.map(b => b.text));
      if (blocks.some(b => b.text.includes('Fastly'))) {
        await route.fulfill({
          status: 502,
          json: { code: 'TRANSLATION_QUALITY_FAILED', error: 'Unusable model output.' }
        });
      } else {
        await route.fulfill({
          json: {
            engine: 'online',
            translations: Object.fromEntries(blocks.map(b => [b.id, '正确的译文。']))
          }
        });
      }
    });
    await reader.locator('#parallel').click();
    await reader.getByLabel('Translation scope').selectOption('page');
    await reader.getByRole('button', { name: 'Retry passages individually' }).click();
    const retry = reader.getByRole('button', { name: 'Retry untranslated passages' });
    await expect(retry).toBeVisible();
    await expect(reader.locator('#translated .pdf-translated-text:visible')).toHaveCount(3);
    const count = requests.length;
    await retry.click();
    await expect(retry).toBeVisible();
    expect(requests.slice(count)).toEqual([['Fastly']]);
    expect(requests).toContainEqual(['Read This Chapter']);
    expect(requests).toContainEqual(['HTTP Status Codes']);
  } finally {
    await page.close();
    await provider.close();
  }
});
