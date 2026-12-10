import { expect, test } from './fixtures.js';
import { importPdfViaLibrary } from './helpers/pdf-reader.js';
import { openReader } from './host.js';

test('keeps equation cells and their number on one visual line', async ({ page, dshHost }) => {
  const reader = await openReader(page, dshHost.authenticatedUrl);
  const html = `<article><h1>Aligned equations</h1><table class="ltx_eqn_table">
    <tr class="ltx_eqn_row"><td><math alttext="x"><mi>x</mi></math></td>
    <td><math alttext="=y"><mo>=</mo><mi>y</mi></math></td><td>(1)</td></tr>
    </table></article>`;
  await importPdfViaLibrary(page, reader, {
    name: 'equations.html',
    mimeType: 'text/html',
    buffer: Buffer.from(html)
  });
  const row = reader.locator('#original p[data-kind="equation"]');
  await expect(row.locator('math')).toHaveCount(2);
  const tops = await row.evaluate(element => {
    const number = document.createRange();
    number.selectNodeContents(element.lastChild!);
    return [
      ...Array.from(element.querySelectorAll('math'), math => math.getBoundingClientRect().y),
      number.getBoundingClientRect().y
    ];
  });
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(8);
});
