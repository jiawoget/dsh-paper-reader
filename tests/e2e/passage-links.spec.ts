import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { localTranslationCacheScope } from '../../src/server/local-translation-terms.js';
import type { DocumentInfo, NotebookSnapshot } from '../../src/shared/types.js';
import { expect, test } from './fixtures.js';
import { afterFrames, glyphCenter, requireBox, selectRunPhrase } from './helpers/pdf-reader.js';
import { cardMoreAction, selectPdfTextRun } from './helpers/reader.js';
import { markdownLinks, vaultSource, visibleMarkdown } from './vault-links.js';

const REFERENCE_TITLES = [
  'Pattern recognition and neural networks',
  'Modern applied statistics with s-plus'
];
const TRAINING = 'more difficult to train';
const SHORTCUT = 'input to the output [34, 49]';
const HEADER = '| Topic | Reading note |';
const FIRST_ROW = '| Training | Compare  with the baseline. |';
const SECOND_ROW = '| Shortcut | See  for the earlier method. |';
const PROSE = 'Compare this translation with the source.';
const TABLE = [PROSE, '', HEADER, '| --- | --- |', FIRST_ROW, SECOND_ROW].join('\n');

async function placeCaret(page: Page, rail: Locator, row: string, offset: number): Promise<void> {
  await rail.locator('.cm-line').filter({ hasText: row }).click();
  await page.keyboard.press('Home');
  for (let n = 0; n < offset; n++) {
    await page.keyboard.press('ArrowRight');
  }
}

async function followPassage(page: Page, link: Locator): Promise<URL> {
  const href = new URL((await link.getAttribute('href'))!);
  await link.click();
  await page.waitForURL(
    url =>
      url.pathname === href.pathname &&
      Array.from(href.searchParams).every(([key, value]) => url.searchParams.get(key) === value)
  );
  await expect(page.locator('#loading')).toBeHidden();
  const pane = href.searchParams.has('targetQuote') ? '#translated' : '#original';
  await expect(
    page
      .locator(
        `${pane} .pdf-sheet[aria-label$=", page ${href.searchParams.get('page')}"] .pdf-quote-mark`
      )
      .first()
  ).toBeVisible();
  return href;
}

async function hasExactMarker(run: Locator, value: string, pane: string): Promise<boolean> {
  return run.evaluate(
    (element, opts) => {
      const node = element.firstChild as Text;
      const start = node.data.indexOf(opts.text);
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + opts.text.length);
      const expected = Array.from(range.getClientRects()).filter(r => r.width > 0.4);
      const marks = Array.from(document.querySelectorAll(opts.pane + ' .pdf-quote-mark'), marker =>
        marker.getBoundingClientRect()
      );
      return (
        expected.length > 0 &&
        expected.every(r =>
          marks.some(
            m =>
              Math.abs(r.left - m.left) < 2 &&
              Math.abs(r.width - m.width) < 2 &&
              Math.abs(r.top - m.top) < 2
          )
        )
      );
    },
    { text: value, pane }
  );
}

async function buildSamplePdf(context: BrowserContext): Promise<Buffer> {
  const fixture = await context.newPage();
  try {
    await fixture.setContent(
      '<style>@page{size:letter;margin:1in}article+article{break-before:page}p{font:14px Georgia}</style>' +
        '<article><h1>Residual learning</h1><p>Deeper neural networks are more difficult to train.</p></article>' +
        '<article><h1>Shortcut connections</h1><p>Connect the input to the output [34, 49]. This comparison also cites [34–36].</p></article>' +
        '<article><h1>References</h1><p>[34] B. D. Ripley. Pattern recognition and neural networks. Cambridge university press, 1996.</p>' +
        '<p>[35] A. Romero. 2015. Hints for thin deep nets. In ICLR.</p><p>[36] A. Researcher. 2014. A comparison of networks. In CVPR.</p>' +
        '<p>[49] W. Venables and B. Ripley. Modern applied statistics with s-plus. 1999.</p></article>'
    );
    return await fixture.pdf({ preferCSSPageSize: true });
  } finally {
    await fixture.close();
  }
}

async function verifyCitationsAndTableLinks(
  page: Page,
  run: (value: string) => Locator
): Promise<{
  rail: Locator;
  links: Locator;
  target: Locator;
}> {
  const rail = page.getByRole('textbox', { name: 'Notes Markdown' });
  const card = page.locator('#card');
  await expect(run(TRAINING)).toBeVisible();
  await rail.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(TABLE);
  await placeCaret(page, rail, FIRST_ROW, FIRST_ROW.indexOf(' with'));
  await selectRunPhrase(run(TRAINING), TRAINING);
  await cardMoreAction(card, 'Insert passage link');
  const links = rail.locator('a.notebook-passage-link');
  await expect(links.first()).toBeVisible();
  await expect(links.nth(0)).toHaveText('p. 1 · ' + TRAINING);
  await card.getByRole('button', { name: 'Close selection' }).click();

  await placeCaret(page, rail, SECOND_ROW, SECOND_ROW.indexOf(' for the'));
  await page.getByRole('button', { name: 'Next page' }).click();
  const paperRun = run(SHORTCUT);
  const tooltip = page.locator('.citation-preview');
  const checkTitles = async () => {
    for (const refTitle of REFERENCE_TITLES) {
      await expect(tooltip.getByText(refTitle, { exact: true })).toBeVisible();
    }
    expect(await tooltip.locator('li').count()).toBe(2);
  };

  await expect(paperRun).toBeVisible();
  await page.getByRole('button', { name: 'Bilingual', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Bilingual', exact: true, pressed: true })
  ).toBeVisible();

  const firstCite = page.locator('#original .pdf-citation-focus').filter({ visible: true }).first();
  await expect(firstCite).toBeVisible();
  const citeBox = await requireBox(firstCite);
  expect(citeBox.width).toBeGreaterThanOrEqual(23.5);
  expect(citeBox.height).toBeGreaterThanOrEqual(23.5);
  await firstCite.focus();
  await expect(tooltip.locator('.citation-actions button').first()).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await tooltip.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(firstCite).toBeFocused();

  const printed = await glyphCenter(paperRun, '[34, 49]');
  await page.mouse.move(printed.x, printed.y);
  await checkTitles();
  await firstCite.click();
  await expect(tooltip.getByRole('button', { name: 'Copy', exact: true }).first()).toBeVisible();
  await tooltip
    .getByRole('button', { name: /^Jump to References \(p\. \d+\)$/ })
    .first()
    .click();
  await expect(tooltip).toBeHidden();
  await page.locator('#jumpBack').click();
  await expect(paperRun).toBeVisible();

  const target = page
    .locator('#translated .pdf-translated-text')
    .filter({ hasText: '[34, 49]' })
    .first();
  const chinese = await glyphCenter(target, '[34, 49]');
  await page.mouse.move(chinese.x, chinese.y);
  await checkTitles();

  const group = page
    .locator('#translated')
    .getByRole('button', { name: 'References 34, 35, 36', exact: true });
  await group.focus();
  await expect(tooltip.getByText('Hints for thin deep nets', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1590, height: 945 });
  await afterFrames(page);
  await expect(group).toBeFocused();
  await expect(tooltip.getByText('A comparison of networks', { exact: true })).toBeVisible();
  expect(await tooltip.locator('li').count()).toBe(3);

  await page.mouse.move(2, 2);
  await selectRunPhrase(paperRun, SHORTCUT);
  const cited = card
    .locator('.selection-excerpt')
    .getByRole('button', { name: 'References 34, 49', exact: true });
  await cited.focus();
  await checkTitles();
  await page.keyboard.press('Escape');
  await card.locator('.selection-counterpart summary').click();
  await card
    .locator('.selection-counterpart')
    .getByRole('button', { name: 'References 34, 49', exact: true })
    .first()
    .focus();
  await checkTitles();
  await page.keyboard.press('Escape');

  await cardMoreAction(card, 'Insert passage link');
  await expect(links.nth(1)).toBeVisible();
  await page.keyboard.press('Control+z');
  expect(await links.count()).toBe(1);
  await page.keyboard.press('Control+y');
  await expect(links.nth(1)).toBeVisible();
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Saved to vault', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Close selection' }).click();
  return { rail, links, target };
}

async function verifyVaultAndProseLinks(
  page: Page,
  context: BrowserContext,
  origin: string,
  vault: string,
  doc: DocumentInfo,
  address: string,
  bytes: Buffer,
  run: (value: string) => Locator,
  rail: Locator,
  links: Locator,
  target: Locator
): Promise<void> {
  const snapshot = (await (
    await context.request.post(origin + '/api/paper-reader/action', {
      data: {
        op: 'notebook.get',
        payload: { docId: doc.id, title: doc.title, sourceUrl: address }
      }
    })
  ).json()) as NotebookSnapshot;
  expect(snapshot.path?.startsWith(vault)).toBe(true);
  const raw = await readFile(snapshot.path!, 'utf8');
  const rows = visibleMarkdown(raw).split(/\r?\n/u);
  const copied = new Set<string>();
  for (const [i, [topic, quote, suffix]] of [
    ['Training', TRAINING, ' with the baseline. |'],
    ['Shortcut', SHORTCUT, ' for the earlier method. |']
  ].entries()) {
    const row = rows.find(line => line.startsWith('| ' + topic + ' |'));
    expect(row?.endsWith(suffix)).toBe(true);
    const destinations = markdownLinks(row!);
    expect(destinations).toHaveLength(1);
    expect(destinations[0].label).toBe(`p. ${i + 1} · ${quote}`);
    const copy = vaultSource(vault, snapshot.path!, destinations[0].target);
    expect(copy.fragment).toBe('page=' + (i + 1));
    copied.add(copy.file);
  }
  expect(copied.size).toBe(1);
  expect(await readFile([...copied][0])).toEqual(bytes);
  expect(
    snapshot.markdown.split(/\r?\n/u).filter(row => /^\[p\d+-[a-f\d]{8}\]: <http/u.test(row))
  ).toHaveLength(2);

  await appendFile(snapshot.path!, '\nRevisit the shortcut connections in Figure 2.\n');
  await page.reload();
  await expect(
    rail.getByText('Revisit the shortcut connections in Figure 2.', { exact: true })
  ).toBeVisible();
  for (const [n, value] of [TRAINING, SHORTCUT].entries()) {
    const href = await followPassage(page, links.nth(n));
    expect(href.searchParams.get('quote')).toBe(value);
    expect(href.searchParams.get('page')).toBe(String(n + 1));
    expect(href.searchParams.has('rangeStart') && href.searchParams.has('rangeEnd')).toBe(true);
    expect(await hasExactMarker(run(value), value, '#original')).toBe(true);
  }

  await placeCaret(page, rail, PROSE, PROSE.indexOf('this translation'));
  for (const _ of 'this translation') {
    await page.keyboard.press('Shift+ArrowRight');
  }
  await selectRunPhrase(target, '连接到输出');
  await cardMoreAction(page.locator('#card'), 'Insert passage link');
  const proseLink = rail.getByRole('link', { name: 'p. 2 · 连接到输出' });
  await expect(proseLink).toBeVisible();
  await expect(proseLink.locator('..')).toHaveText('Compare p. 2 · 连接到输出 with the source.');
  expect(await links.count()).toBe(3);
  await page.keyboard.press('Control+s');
  await expect(page.getByText('Saved to vault', { exact: true })).toBeVisible();
  expect((await followPassage(page, proseLink)).searchParams.get('targetQuote')).toBe('连接到输出');
  expect(await hasExactMarker(target, '连接到输出', '#translated')).toBe(true);
}

async function verifyA11yThemeAndRouting(
  page: Page,
  context: BrowserContext,
  origin: string
): Promise<void> {
  const skip = page.locator('#skipLink');
  await skip.focus();
  const s = await page.evaluate(() => {
    const a = document.getElementById('skipLink')!;
    const h1 = document.getElementById('docTitle')!;
    const b = document.querySelector<HTMLElement>('.btn')!;
    return {
      first: document.body.firstElementChild === a,
      vis: a.getBoundingClientRect().width > 40 && a.getBoundingClientRect().height >= 32,
      tag: h1.tagName,
      h1s: document.querySelectorAll('#reader h1').length,
      tab: document.getElementById('paperScroll')!.getAttribute('tabindex'),
      meta:
        document
          .querySelector<HTMLMetaElement>('meta[name="theme-color"]')
          ?.content.toLowerCase() ?? '',
      paper: getComputedStyle(document.documentElement)
        .getPropertyValue('--paper')
        .trim()
        .toLowerCase(),
      touch: getComputedStyle(b).touchAction,
      tr: getComputedStyle(b).transitionProperty
    };
  });
  expect(s).toMatchObject({
    first: true,
    vis: true,
    tag: 'H1',
    h1s: 1,
    tab: '-1',
    meta: s.paper,
    touch: 'manipulation'
  });
  expect(s.tr).not.toMatch(
    /\b(?:all|width|height|padding|margin|background-color|border-color|color)\b/
  );

  await skip.press('Enter');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('paperScroll');
  for (const [scheme, color] of [
    ['dark', '#10164a'],
    ['light', '#ffffff']
  ] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForFunction(
      expected =>
        document
          .querySelector<HTMLMetaElement>('meta[name="theme-color"]')
          ?.content.toLowerCase() === expected,
      color
    );
  }
  if (await page.locator('#rail').isVisible()) {
    await page.locator('#closeRail').click();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#pageCount').click();
  await expect(page.locator('#pageJump')).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.id)).not.toBe('pageNumber');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1580, height: 945 });

  const ws = page.locator('#researchWorkspace');
  await page.locator('.topbar #workspaceSwitch .rw-sw-research').click();
  await expect(ws).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#research/deep-search');
  await expect(ws.locator('.rw-nav-btn[data-view="citations"]')).toHaveAttribute(
    'href',
    '#research/citations'
  );
  await ws.locator('.rw-nav-btn[data-view="citations"]').click();
  expect(new URL(page.url()).hash).toBe('#research/citations');
  await page.goBack();
  await expect(
    ws.locator('.rw-nav-btn[data-view="deep-search"][aria-current="page"]')
  ).toBeVisible();
  await page.goForward();
  await expect(ws.locator('.rw-nav-btn[data-view="citations"][aria-current="page"]')).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(ws).toBeHidden();

  const directUrl = new URL(page.url());
  directUrl.hash = '#research/field-trends';
  await page.goto(directUrl.href);
  await expect(ws).toBeVisible();
  await expect(
    ws.locator('.rw-nav-btn[data-view="field-trends"][aria-current="page"]')
  ).toBeVisible();
  await ws.locator('.rw-collapse-btn').click();
  await expect(ws).toBeHidden();
  expect(new URL(page.url()).hash).toBe('#reader');

  await page.goto(origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6');
  await expect(page.locator('#loading')).toBeHidden();
  await selectPdfTextRun(page, /^block tables$/i, 'p6-b2');
  const card = page.locator('#card');
  await card.getByRole('button', { name: 'Write note', exact: true }).click();
  await card.getByRole('textbox', { name: 'Your note', exact: true }).fill('New-tab chip test');
  await card.getByRole('button', { name: 'Save note', exact: true }).click();
  await expect(card.getByText('Note saved.', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Close passage workspace', exact: true }).click();
  if (!(await page.locator('#rail').isVisible())) {
    await page.locator('#mobileRail').click();
  }
  const chipHref = new URL(
    (await page.locator('.notebook-source a.source-chip').first().getAttribute('href'))!
  );
  expect([
    chipHref.searchParams.get('doc'),
    chipHref.searchParams.get('page'),
    chipHref.searchParams.get('anchor')
  ]).toEqual(['pagedattention', '6', 'p6-b2']);
  const newTab = await context.newPage();
  try {
    await newTab.goto(chipHref.href);
    await expect(newTab.locator('#loading')).toBeHidden();
    expect(new URL(newTab.url()).searchParams.get('anchor')).toBe('p6-b2');
  } finally {
    await newTab.close();
  }
}

test('inserts cross-page table passage links, previews numbered citations, saves vault Markdown, and routes research views', async ({
  browser,
  dshHost
}) => {
  const context = await browser.newContext({
    locale: 'en-US',
    viewport: { width: 1580, height: 945 },
    deviceScaleFactor: 1
  });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(12_000);
    await page.goto(dshHost.authenticatedUrl);

    const bytes = await buildSamplePdf(context);
    const title = 'Residual learning and shortcut connections.pdf';
    const imported = await context.request.post(
      `${dshHost.origin}/api/paper-reader/import-pdf?title=${encodeURIComponent(title)}`,
      { headers: { 'Content-Type': 'application/pdf' }, data: bytes }
    );
    expect(imported.ok()).toBe(true);
    const { doc } = (await imported.json()) as { doc: DocumentInfo };

    const vault = path.join(dshHost.scratch, 'Passage notebook');
    const cache = path.join(
      dshHost.scratch,
      'reader',
      'translations',
      doc.id,
      localTranslationCacheScope()
    );
    await Promise.all([mkdir(vault), mkdir(cache, { recursive: true })]);
    await context.request.post(dshHost.origin + '/api/paper-reader/action', {
      data: { op: 'settings.save', payload: { vaultPath: vault } }
    });
    await writeFile(
      path.join(cache, '2.json'),
      JSON.stringify({
        'p2-b1': '捷径连接',
        'p2-b2': '将输入连接到输出 [34, 49]。这一比较还引用了 [34–36]。'
      })
    );

    const address = dshHost.origin + '/api/paper-reader/app/index.html?doc=' + doc.id;
    await page.goto(address + '&page=1');
    await page.getByRole('button', { name: 'Show notes', exact: true }).click();
    await page.getByRole('tab', { name: 'Notes', exact: true }).click();
    const run = (value: string) =>
      page.locator('#original .pdf-native-text [data-block-id]').filter({ hasText: value }).first();

    const { rail, links, target } = await verifyCitationsAndTableLinks(page, run);
    await verifyVaultAndProseLinks(
      page,
      context,
      dshHost.origin,
      vault,
      doc,
      address,
      bytes,
      run,
      rail,
      links,
      target
    );
    await verifyA11yThemeAndRouting(page, context, dshHost.origin);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
