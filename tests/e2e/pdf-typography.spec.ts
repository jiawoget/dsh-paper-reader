import { expect, test } from './fixtures.js';
import { startBlockTranslationFixture } from './helpers/fixtures.js';
import { configureModelConnection, importPdfViaLibrary } from './helpers/pdf-reader.js';
import { openReader } from './host.js';

test('preserves a bold opening sentence and selects text across the style boundary', async ({
  page,
  dshHost
}) => {
  const translation = '实验结果。该组数据按日期排序。';
  const provider = await startBlockTranslationFixture('typography-fixture', () => translation);
  try {
    const source = await page.context().newPage();
    await source.setContent(
      '<p style="font:14pt Arial"><b>Experiment results.</b> The dataset is sorted by date.</p>'
    );
    const buffer = await source.pdf();
    await source.close();
    const reader = await openReader(page, dshHost.authenticatedUrl);
    await configureModelConnection(reader, { baseUrl: provider.url, model: provider.model });
    await importPdfViaLibrary(page, reader, {
      name: 'lab-notes.pdf',
      mimeType: 'application/pdf',
      buffer
    });
    await reader.getByRole('button', { name: 'Bilingual', exact: true }).click();
    const passage = reader
      .locator('#translated .pdf-translated-text')
      .filter({ hasText: translation });
    await expect(passage).toHaveCount(1);
    await expect(passage.locator('strong')).toHaveText('实验结果。');
    expect(await passage.textContent()).toBe(translation);
    const selected = await passage.evaluate(node => {
      const range = document.createRange();
      range.setStart(node.querySelector('strong')!.firstChild!, 2);
      range.setEnd(node.lastChild!, 3);
      const selection = node.ownerDocument.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    });
    expect(selected).toBe(translation.slice(2, 8));
  } finally {
    await provider.close();
  }
});

test('selects a heading when a drag begins just left of the first glyph', async ({
  page,
  dshHost
}) => {
  const documentPage = await page.context().newPage();
  await documentPage.setContent(
    '<p>First paragraph.</p><p><b>Second heading.</b> Body text follows.</p>'
  );
  const buffer = await documentPage.pdf();
  await documentPage.close();
  const reader = await openReader(page, dshHost.authenticatedUrl);
  await importPdfViaLibrary(page, reader, {
    name: 'heading-edge.pdf',
    mimeType: 'application/pdf',
    buffer
  });
  for (const zoom of ['Fit width', '125%']) {
    await reader.locator('#zoom').selectOption({ label: zoom });
    const heading = reader
      .locator('.pdf-native-text')
      .getByText('Second heading.', { exact: true });
    const box = await heading.boundingBox();
    if (!box) {
      throw new Error('Heading missing from text layer');
    }
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x - 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 0.3, y, { steps: 12 });
    await page.mouse.up();
    expect(
      await heading.evaluate(node => node.ownerDocument.getSelection()?.toString().trim())
    ).toBe('Second heading.');
  }
});
