import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DocResourcesPanel } from '../../src/reader/doc-resources-panel.js';
import { COMPONENT_BROWSER, openComponentPage } from './browser-harness.js';

declare global {
  interface Window {
    mountHarness: () => void;
    switchToDoc2: () => void;
    didEscapeBubble: () => boolean;
  }
}

const _typeRef: typeof DocResourcesPanel | undefined = undefined;
void _typeRef;

const HARNESS = `
import { render } from 'preact';
import { ReaderContents } from './src/reader/contents.tsx';
import { DocResourcesPanel } from './src/reader/doc-resources-panel.tsx';
window.mountHarness = () => {
  const contents = new ReaderContents(async () => true, () => 0, () => {});
  const inkMark = document.createElement('div');
  inkMark.className = 'ink-place';
  inkMark.setAttribute('aria-hidden', 'true');
  document.getElementById('contentsPanel').append(inkMark);
  contents.document({ id: 'a1', title: 'Sample', kind: 'article', pages: 1, paragraphs: ['Intro', 'Bg', 'Body', 'End'], articleLayout: { 'p-1': { kind: 'h1' }, 'p-2': { kind: 'h2' }, 'p-4': { kind: 'h1' } } }, 1);
  window.switchToDoc2 = () => contents.document({ id: 'a2', title: 'Plain', kind: 'article', pages: 1, paragraphs: ['Body only.'] }, 1);
  render(<DocResourcesPanel docId="d1" docs={[{ id: 'd1', title: 'Main' }, { id: 'd2', title: 'Deck.pptx' }]} onOpenDoc={() => {}} />, document.getElementById('resHost'));
};`;

test(
  'ReaderContents isolates .toc-host from .ink-place and DocResourcesPanel honors skin, Escape, and mobile targets',
  { skip: COMPONENT_BROWSER ? false : 'Set PAPER_READER_TEST_BROWSER to run Chromium tests.' },
  async t => {
    const page = await openComponentPage(t, {
      origin: 'http://wave3e1a.test',
      scriptPath: '/harness.js',
      stdinContents: HARNESS,
      bodyHtml:
        '<div id="paperScroll"><div id="original"></div><div id="translated"></div></div><div id="contentsPanel" style="height:400px;width:280px"><div class="toc-host"></div></div><div class="rt-insp-res"><div id="resHost" style="width:320px"></div></div>',
      setupRoutes: async p => {
        await p.route('http://wave3e1a.test/action', r =>
          r.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
              resources: [
                {
                  id: 's1',
                  docId: 'd1',
                  kind: 'code',
                  title: 'Repo',
                  url: 'https://github.com/org/repo',
                  status: 'suggested',
                  source: 'auto',
                  createdAt: 1,
                  updatedAt: 1
                }
              ],
              backlinks: []
            })
          })
        );
      }
    });
    await page.evaluate(async () => {
      const modUrl = '/harness.js';
      await import(modUrl);
      window.mountHarness();
    });
    await page.locator('.toc-entry').first().waitFor({ state: 'visible' });
    await page.locator('.doc-res-sug-link').waitFor({ state: 'visible' });

    const audit = await page.evaluate(() => {
      const panel = document.getElementById('contentsPanel')!;
      const top = panel.querySelector('.toc-nav > ul > li > .toc-line > .toc-entry')!;
      const active = panel.querySelector('.toc-entry[aria-current="location"]')!;
      return {
        kids: [...panel.children].map(c => c.className),
        topSize: getComputedStyle(top).fontSize,
        topFont: getComputedStyle(top).fontFamily,
        activeBg: getComputedStyle(active).backgroundColor,
        resFont: getComputedStyle(document.querySelector('.doc-res-head h3')!).fontFamily,
        resBorder: getComputedStyle(document.querySelector('.doc-res')!).borderTopWidth,
        sugDisp: getComputedStyle(document.querySelector('.doc-res-sug-link')!).display
      };
    });
    assert.deepEqual(audit.kids, ['toc-host', 'ink-place']);
    assert.equal(audit.topSize, '16px');
    assert.match(audit.topFont, /Newsreader/);
    assert.equal(audit.activeBg, 'rgba(0, 0, 0, 0)');
    assert.match(audit.resFont, /Newsreader/);
    assert.equal(audit.resBorder, '0px');
    assert.equal(audit.sugDisp, 'block');

    await page.evaluate(() => window.switchToDoc2());
    await page.locator('.toc-status').waitFor({ state: 'visible' });
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.getElementById('contentsPanel')!.children].map(c => c.className)
      ),
      ['toc-host', 'ink-place']
    );
    assert.equal(await page.locator('#contentsPanel .toc-entry').count(), 1);

    await page.evaluate(() => {
      document.documentElement.dataset.skin = 'classic';
      let escaped = false;
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
          escaped = true;
        }
      });
      window.didEscapeBubble = () => escaped;
    });
    assert.notEqual(
      await page
        .locator('.toc-entry[aria-current="location"]')
        .evaluate(e => getComputedStyle(e).backgroundColor),
      'rgba(0, 0, 0, 0)'
    );
    await page.locator('.doc-res-add-toggle').click();
    await page.locator('.doc-res-url').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('.doc-res-form').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.didEscapeBubble()), false);
    assert.equal(
      await page.evaluate(() => document.activeElement?.classList.contains('doc-res-add-toggle')),
      true
    );

    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      (await page.locator('.doc-res-find').evaluate(e => e.getBoundingClientRect().height)) >= 44
    );
  }
);
