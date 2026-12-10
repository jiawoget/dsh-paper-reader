import { expect, test } from './fixtures.js';
import { rpc } from './helpers/reader.js';

test('a collection reopens the same two documents in independently navigable panes', async ({
  page,
  dshHost
}) => {
  await page.goto(dshHost.authenticatedUrl);
  const web = (
    await rpc<{ doc: { id: string } }>(page.request, dshHost.origin, 'web.import', {
      title: 'Notes on figures',
      url: 'https://example.org/figure-notes',
      paragraphs: ['Figures have captions.', 'Cross references identify the figure.']
    })
  ).body.doc.id;
  await page.goto(dshHost.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6');
  const openLibrary = async () => {
    await page.locator('#library').click();
    await page.getByRole('tab', { name: 'On this device', exact: true }).click();
  };
  const select = async (id: string) =>
    page.locator('.library-check[data-doc-id="' + id + '"]').check();
  await openLibrary();
  await select(web);
  await select('pagedattention');
  await page.getByRole('button', { name: 'Add to collection' }).click();
  await page.getByLabel('Collection name').fill('Figures');
  await page.getByRole('button', { name: 'Add selected' }).click();
  await expect(page.locator('.library-tag-filter option:checked')).toContainText('Figures');
  await page.reload();
  await openLibrary();
  const filter = page.locator('.library-tag-filter');
  const tag = await filter.locator('option').filter({ hasText: 'Figures' }).getAttribute('value');
  await filter.selectOption(tag!);
  await select(web);
  await select('pagedattention');
  await page.getByRole('button', { name: 'Compare papers' }).click();
  const compare = page.getByRole('dialog', { name: 'Compare papers' });

  const html = compare.frameLocator('iframe[title="Notes on figures"]');
  const pdf = compare.frameLocator('iframe:not([title="Notes on figures"])');
  await expect(html.locator('#original')).toContainText('Figures have captions.');
  await expect(pdf.locator('#original .pdf-sheet')).toBeVisible();
  await pdf.locator('#next').click();
  await expect(pdf.locator('#pageCount')).toHaveText('7 / 16');
  await compare.getByRole('button', { name: 'Swap sides' }).click();
  await expect(html.locator('#original')).toContainText('Figures have captions.');
  await page.setViewportSize({ width: 390, height: 844 });
  await compare.getByRole('navigation').getByRole('button', { name: 'Notes on figures' }).click();
  await expect(html.locator('#original')).toBeVisible();
  await compare.getByRole('button', { name: 'Exit comparison' }).click();
  await expect(compare).toHaveCount(0);
  await page.setViewportSize({ width: 1420, height: 920 });
  await page.getByRole('button', { name: 'Compare papers' }).click();
  await expect(pdf.locator('#pageCount')).toHaveText('7 / 16');
});
