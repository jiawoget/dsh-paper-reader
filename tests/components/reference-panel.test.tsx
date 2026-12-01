import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { referencePanel } from '../../src/reader/reference-panel.js';
import { COMPONENT_BROWSER, openComponentPage } from './browser-harness.js';

declare global {
  interface Window {
    mountRef: (cfg: { zoteroLibraryId?: string; zoteroMode?: 'web' | 'desktop' }) => void;
    unmountRef: () => void;
    didEscapeBubble: () => boolean;
  }
}

const _typeRef: typeof referencePanel | undefined = undefined;
void _typeRef;

const HARNESS = `
import { referencePanel } from './src/reader/reference-panel.tsx';
let dispose = null;
window.mountRef = cfg => {
  dispose?.();
  const doc = {
    id: 'doc-1',
    title: 'Sample.pdf',
    paperTitle: 'Attention Is All You Need',
    authors: 'Vaswani, Ashish; Shazeer, Noam',
    venue: 'NeurIPS',
    year: '2017',
    doi: '10.5555/3295222.3295349',
    kind: 'pdf',
    defaultPage: 1
  };
  const app = {
    doc,
    page: 1,
    pageCount: 1,
    state: {
      notes: [],
      vocabulary: [],
      history: [],
      settings: {
        hasApiKey: false,
        aiMode: 'unconfigured',
        model: '',
        baseUrl: '',
        targetLanguage: 'zh-CN',
        vaultPath: '',
        hasZoteroKey: true,
        zoteroLibraryId: cfg.zoteroLibraryId ?? '',
        zoteroLibraryType: 'user',
        zoteroMode: cfg.zoteroMode
      }
    },
    navigate: async () => {},
    openDocument: async () => {},
    importFiles: async () => false,
    refresh: async () => {},
    repaintNotes: () => {},
    showNotebook: () => {},
    openNotebookSource: async () => {},
    addDiscussionScreenshot: () => {},
    discussionScreenshot: async () => '',
    resumeDiscussion: async () => {},
    notebookHighlights: () => [],
    documentMarks: () => [],
    editNotebookHighlight: () => {}
  };
  dispose = referencePanel(app, document.getElementById('railBody'));
};
window.unmountRef = () => {
  dispose?.();
  dispose = null;
};`;

test(
  'ReferencePanel honors Blue Ink skin, live metadata draft + Escape, preview tabs, Zotero picker, and clean unmount',
  { skip: COMPONENT_BROWSER ? false : 'Set PAPER_READER_TEST_BROWSER to run Chromium tests.' },
  async t => {
    const page = await openComponentPage(t, {
      origin: 'http://wave3e1b.test',
      scriptPath: '/harness.js',
      stdinContents: HARNESS,
      bodyHtml:
        '<div id="docMeta"></div><div id="rail" style="width:320px"><div id="railBody"></div></div>',
      setupRoutes: async p => {
        await p.route('http://wave3e1b.test/action', r => {
          const { op } = JSON.parse(r.request().postData() || '{}') as { op: string };
          const map: Record<string, unknown> = {
            'doc.resources.list': { resources: [], backlinks: [] },
            'library.list': { docs: [] },
            'zotero.status': { connected: true, mode: 'web', access: 'write', detail: 'Connected' },
            'zotero.get': {
              item: {
                key: 'Z1',
                title: 'Attention Paper',
                collections: ['C1'],
                webUrl: 'https://www.zotero.org/users/1/items/Z1'
              }
            },
            'zotero.collections': {
              collections: [
                { key: 'C1', name: 'Existing Col', parentCollection: null },
                { key: 'C2', name: 'New Col', parentCollection: null }
              ]
            }
          };
          return r.fulfill({
            contentType: 'application/json',
            body: JSON.stringify(map[op] ?? {})
          });
        });
      }
    });
    await page.evaluate(async () => {
      const modUrl = '/harness.js';
      await import(modUrl);
      let escaped = false;
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
          escaped = true;
        }
      });
      window.didEscapeBubble = () => escaped;
      window.mountRef({ zoteroLibraryId: '123', zoteroMode: 'web' });
    });
    await page.getByText('Linked reference').waitFor({ state: 'visible' });

    const inkAudit = await page.evaluate(() => ({
      h1Font: getComputedStyle(document.querySelector('.ref-meta-head h1')!).fontFamily,
      expBg: getComputedStyle(document.querySelector('.citation-export')!).backgroundColor
    }));
    assert.match(inkAudit.h1Font, /Newsreader/);
    assert.equal(inkAudit.expBg, 'rgba(0, 0, 0, 0)');

    await page.evaluate(() => {
      document.documentElement.dataset.skin = 'classic';
    });
    assert.notEqual(
      await page.locator('.citation-export').evaluate(e => getComputedStyle(e).backgroundColor),
      'rgba(0, 0, 0, 0)'
    );

    await page.locator('.citation-preview-toggle').click();
    await page.locator('.citation-preview-code').filter({ hasText: 'vaswani2017' }).waitFor();
    await page.locator('.citation-preview-tabs [role="tab"]').first().focus();
    await page.keyboard.press('ArrowRight');
    await page.locator('.citation-preview-code').filter({ hasText: 'TY  -' }).waitFor();

    await page.getByRole('button', { name: 'Edit metadata' }).click();
    await page.locator('.ref-meta-form input').nth(1).fill('Vaswani et al.');
    await page.locator('.citation-export-warning').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('.ref-meta-form').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.didEscapeBubble()), false);
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent?.includes('Edit metadata')),
      true
    );

    await page.getByRole('button', { name: 'Manage collections' }).click();
    assert.equal(await page.getByLabel('Existing Col').isDisabled(), true);
    assert.equal(await page.getByLabel('New Col').isDisabled(), false);

    await page.evaluate(() => window.unmountRef());
    assert.equal(await page.locator('#railBody').innerHTML(), '');
  }
);
