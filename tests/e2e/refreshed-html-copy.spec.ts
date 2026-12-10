import { expect, test } from './fixtures.js';
import { importPdfViaLibrary } from './helpers/pdf-reader.js';
import { openReader } from './host.js';

test('opening a refreshed HTML copy is explicit and repeatable', async ({ browser, dshHost }) => {
  const p = await browser.newPage({ locale: 'en-US' });
  const file = {
    name: 'Calculus.html',
    mimeType: 'text/html',
    buffer: Buffer.from(
      '<article><h1>Calculus</h1><p>Compare the exact fraction <math><mfrac><mi>a</mi><mi>b</mi></mfrac></math> with its decimal expansion.</p></article>'
    )
  };
  try {
    const r = await openReader(p, dshHost.authenticatedUrl);
    await importPdfViaLibrary(p, r, file);
    const title = r.locator('#docTitle');
    await expect(title).toHaveText('Calculus');
    const id = () =>
      r.locator('body').evaluate(el => new URL(el.ownerDocument.URL).searchParams.get('doc'));
    const original = await id();
    async function choose(cancel: boolean) {
      await r.locator('#library').click();
      const details = r.locator('.library-bulk-disclosure');
      if ((await details.getAttribute('open')) === null) {
        await details.locator('summary').click();
      }
      const event = p.waitForEvent('filechooser');
      await details.getByRole('button', { name: 'Open refreshed HTML copy' }).click();
      await (await event).setFiles(cancel ? [] : file);
      if (cancel) {
        await expect(r.getByRole('dialog')).toBeVisible();
        await p.keyboard.press('Escape');
      } else {
        await expect(title).toHaveText('Calculus (refreshed copy)');
        await expect(r.getByRole('dialog')).toBeHidden();
      }
    }
    await choose(true);
    expect(await id()).toEqual(original);
    await choose(false);
    const copy = await id();
    expect(copy).not.toEqual(original);
    await choose(false);
    expect(await id()).toEqual(copy);
    await importPdfViaLibrary(p, r, file);
    await expect(title).toHaveText('Calculus');
    expect(await id()).toEqual(original);
  } finally {
    await p.close();
  }
});
