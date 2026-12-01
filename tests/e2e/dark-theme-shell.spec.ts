import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FrameLocator } from '@playwright/test';
import { until } from './extension-controls.js';
import { test, withPublisherHost } from './fixtures.js';
import { assertContrast, assertDarkSurface } from './helpers/contrast.js';
import { DARK_ERROR_SCOPE, startHtmlFixture } from './helpers/extension-dark.js';
import { withGuardedContext } from './helpers/tier4.js';
import { openReader } from './host.js';

const project = fileURLToPath(new URL('../../', import.meta.url));

const RICH_WEB_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Dark Theme Contrast Study</title>
  <meta name="citation_title" content="Dark Theme Contrast Study">
  <meta name="citation_author" content="Lin, Wei">
  <meta name="citation_publication_date" content="2025">
</head>
<body>
  <article>
    <h1>Dark Theme Contrast Study</h1>
    <p>Paragraph one examines <a href="https://research.google/ref">semantic color tokens</a> and inline <code>color-scheme</code> across academic reading interfaces.</p>
    <p>Paragraph two verifies highlight and link contrast when a reader opens an anchored citation.</p>
    <blockquote>A blockquote must retain crisp contrast and a visible border on dark reading sheets.</blockquote>
    <pre><code>const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;</code></pre>
    <table>
      <thead><tr><th>Surface</th><th>Contrast</th></tr></thead>
      <tbody><tr><td>Reading sheet</td><td>13.84:1</td></tr></tbody>
    </table>
    <figure>
      <img alt="Sample diagram" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='60'%3E%3Crect width='120' height='60' fill='%2359358e'/%3E%3C/svg%3E">
      <figcaption>Figure 1: Caption typography must remain legible in dark mode.</figcaption>
    </figure>
  </article>
</body>
</html>`;

async function jumpFramePage(frame: FrameLocator, pageNum: string): Promise<void> {
  await frame.locator('#pageCount').click();
  await frame.locator('#pageNumber').fill(pageNum);
  await frame.locator('#pageNumber').press('Enter');
  await frame.locator('#loading').waitFor({ state: 'hidden' });
}

test('Phase 1: static CSS audit across reader and extension stylesheets', async () => {
  const publicCss = (await readdir(path.join(project, 'public')))
    .filter(name => name.endsWith('.css'))
    .sort();
  assert.ok(publicCss.includes('research.css'), 'public/research.css must be present');
  for (const name of publicCss) {
    const text = await readFile(path.join(project, 'public', name), 'utf8');
    assert.ok(
      !/0\.01ms/.test(text),
      `public/${name} must not contain banned 0.01ms reduced-motion kill`
    );
    if (name !== 'doc-search.css') {
      assert.ok(
        !/font-size:\s*([0-9]|1[01](\.[0-9]+)?)px/.test(text),
        `public/${name} must not declare sub-12px functional UI font sizes`
      );
    }
  }
  const deskCss = await readFile(path.join(project, 'public/reading-desk.css'), 'utf8');
  assert.ok(
    !deskCss.includes('.article-body'),
    'reading-desk.css must remove dead .article-body selector'
  );
  const readerCss = await readFile(path.join(project, 'public/reader.css'), 'utf8');
  assert.match(
    readerCss,
    /:root\[data-theme=["']dark["']\][\s\S]*color-scheme:\s*dark;/,
    'reader.css must set color-scheme: dark on :root[data-theme="dark"]'
  );
  const annCss = await readFile(path.join(project, 'public/annotations.css'), 'utf8');
  assert.ok(
    !annCss.includes('var(--text'),
    'annotations.css must not reference undefined var(--text)'
  );

  for (const relPath of ['extension/popup.css', 'src/extension/card-style.ts']) {
    const css = await readFile(path.join(project, relPath), 'utf8');
    assert.match(
      css,
      /@media\s*\(prefers-color-scheme:\s*dark\)/,
      `${relPath} must support prefers-color-scheme: dark`
    );
    assert.match(css, /color-scheme:\s*dark;/, `${relPath} must declare color-scheme: dark`);
    assert.ok(
      !/font-size:\s*([0-9]|1[01](\.[0-9]+)?)px/.test(css),
      `${relPath} must respect >= 12px floor`
    );
  }
});

test('Phase 2: DSH shell iframe live host body[data-ds-dark-theme] sync', async ({
  browser,
  dshHost
}) => {
  await withGuardedContext(
    browser,
    { tag: 'phase2-iframe', context: { colorScheme: 'light' }, scope: DARK_ERROR_SCOPE },
    async ({ ctx, attachGuards }) => {
      const page = await ctx.newPage();
      attachGuards(page);
      const frame: FrameLocator = await openReader(page, dshHost.authenticatedUrl);

      const readTheme = () =>
        frame.locator(':root').evaluate(el => ({
          theme: (el as HTMLElement).dataset.theme,
          scheme: getComputedStyle(el).colorScheme
        }));
      assert.deepEqual(await readTheme(), { theme: 'light', scheme: 'light' });

      await page.evaluate(() => document.body.toggleAttribute('data-ds-dark-theme', true));
      await until(
        async () => (await readTheme()).theme === 'dark',
        'Iframe did not switch to dark when host set data-ds-dark-theme'
      );
      assert.equal((await readTheme()).scheme, 'dark');
      const topDark = await assertDarkSurface(frame.locator('.topbar'), 'iframe dark topbar', 0.08);
      assert.ok(topDark.fgLum > 0.7, `Expected dark primary ink lum > 0.70, got ${topDark.fgLum}`);
      await assertContrast(frame.locator('#docTitle'), 'iframe dark #docTitle', 4.5);

      await jumpFramePage(frame, '1');
      await frame.locator('#original .pdf-citation-focus').first().focus();
      const preview = frame.locator('.citation-preview');
      await preview.waitFor({ state: 'visible' });
      await assertDarkSurface(preview, 'iframe dark .citation-preview', 0.12);
      await assertContrast(preview, 'iframe dark .citation-preview text', 4.5);

      await frame.locator('#more').click();
      await frame.getByRole('button', { name: 'Connections', exact: true }).click();
      const dialog = frame.getByRole('dialog');
      await dialog.waitFor({ state: 'visible' });
      await assertDarkSurface(dialog, 'iframe dark settingsDialog', 0.08);

      await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'));
      await until(
        async () => (await readTheme()).theme === 'light',
        'Live toggle Dark -> Light failed'
      );
      assert.equal((await readTheme()).scheme, 'light');
      await assertContrast(dialog.locator('h2'), 'iframe light settingsDialog h2', 4.5);

      const attrSequence: readonly [string, 'dark' | 'light', string][] = [
        ['', 'dark', 'Live toggle Light -> Dark failed'],
        ['false', 'light', 'Explicit data-ds-dark-theme="false" must resolve to light'],
        ['0', 'light', 'Explicit data-ds-dark-theme="0" must resolve to light'],
        ['true', 'dark', 'Explicit data-ds-dark-theme="true" must resolve to dark'],
        [' FALSE ', 'light', 'data-ds-dark-theme=" FALSE " must resolve to light'],
        [' TRUE ', 'dark', 'data-ds-dark-theme=" TRUE " must resolve to dark']
      ];
      for (const [val, expected, msg] of attrSequence) {
        await page.evaluate(v => document.body.setAttribute('data-ds-dark-theme', v), val);
        await until(async () => (await readTheme()).theme === expected, msg);
        if (val === '') {
          assert.equal((await readTheme()).scheme, 'dark');
          await assertContrast(dialog.locator('h2'), 'iframe dark settingsDialog h2', 4.5);
        }
      }
      await frame.locator('#closeDialog').click();
      await dialog.waitFor({ state: 'hidden' });

      await jumpFramePage(frame, '6');
      await frame.locator('#placePin').click();
      const figure = frame.locator('#original .pdf-figure[data-block-id="figure-6"]');
      await figure.scrollIntoViewIfNeeded();
      const figBox = (await figure.boundingBox())!;
      await page.mouse.click(figBox.x + figBox.width * 0.2, figBox.y + figBox.height * 0.35);
      const popover = frame.locator('.annotation-popover');
      await popover.waitFor({ state: 'visible' });
      await assertDarkSurface(popover, 'iframe dark .annotation-popover', 0.12);
      await assertContrast(popover.locator('h2'), 'iframe dark .annotation-popover h2', 4.5);
      await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'));
      await until(
        async () => (await readTheme()).theme === 'light',
        'Live toggle with popover open failed'
      );
      await assertContrast(popover.locator('h2'), 'iframe light .annotation-popover h2', 4.5);
    }
  );
});

test('Phase 4: .web-reading-sheet rich blocks & highlight contrast in dark mode', async ({
  browser
}) => {
  const publisher = await startHtmlFixture({ '/dark-theme-article': RICH_WEB_HTML });
  try {
    await withPublisherHost(
      { logPrefix: 'paper-reader-dark-shell-pub', publisherOrigin: publisher.origin },
      async host => {
        await withGuardedContext(
          browser,
          { tag: 'phase4-web-sheet', context: { colorScheme: 'dark' }, scope: DARK_ERROR_SCOPE },
          async ({ openPage }) => {
            const page = await openPage(host, '?doc=pagedattention&page=6');
            await page.locator('#library').click();
            const dialog = page.getByRole('dialog');
            await dialog.waitFor({ state: 'visible' });
            await dialog.getByRole('button', { name: 'Open web page', exact: true }).click();
            await dialog.locator('#library-url').fill('https://research.google/dark-theme-article');
            await dialog.getByRole('button', { name: 'Read article', exact: true }).click();
            await dialog.waitFor({ state: 'hidden' });
            const sheet = page.locator('.web-reading-sheet[data-side="source"]');
            await sheet.waitFor({ state: 'visible' });

            const articleUrl = new URL(page.url());
            articleUrl.searchParams.set('anchor', 'p-2');
            await page.goto(articleUrl.toString());
            await page.locator('#loading').waitFor({ state: 'hidden' });
            await sheet.waitFor({ state: 'visible' });

            await assertDarkSurface(sheet, '.web-reading-sheet', 0.12);
            for (const [sel, name] of [
              ['h1', 'web h1'],
              ['p', 'web p'],
              ['a', 'web link'],
              ['code', 'web inline code'],
              ['blockquote', 'web blockquote'],
              ['pre', 'web pre'],
              ['td', 'web td'],
              ['figcaption', 'web figcaption'],
              ['.is-located, .is-highlighted', 'web highlighted row']
            ] as const) {
              const el = sheet.locator(sel).first();
              await el.waitFor({ state: 'visible' });
              await assertContrast(el, name, 4.5);
            }
          }
        );
      }
    );
  } finally {
    await publisher.close();
  }
});
