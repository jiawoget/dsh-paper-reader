import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSourceLinkHref,
  parseWorkspaceHash,
  syncThemeColorMeta,
  THEME_COLORS,
  workspaceHashUrl
} from '../src/reader/shell-a11y.js';

test('parseWorkspaceHash recognizes research views, reader, and ignores unrelated hashes', () => {
  for (const view of [
    'deep-search',
    'citation-map',
    'citations',
    'review-table',
    'field-trends',
    'library-chat'
  ] as const) {
    assert.deepEqual(parseWorkspaceHash(`#research/${view}`), { mode: 'research', view });
    assert.deepEqual(parseWorkspaceHash(`research/${view}`), { mode: 'research', view });
  }
  assert.deepEqual(parseWorkspaceHash('#research'), { mode: 'research', view: 'deep-search' });
  assert.deepEqual(parseWorkspaceHash('#research/'), { mode: 'research', view: 'deep-search' });
  assert.deepEqual(parseWorkspaceHash('#reader'), { mode: 'reader' });
  assert.deepEqual(parseWorkspaceHash(''), { mode: 'reader' });
  for (const ignored of ['#doc=pagedattention', '#paperScroll', '#research/nonexistent']) {
    assert.equal(parseWorkspaceHash(ignored), null);
  }
});

test('workspaceHashUrl updates hash while preserving doc and page query parameters', () => {
  const base = 'http://127.0.0.1:3080/api/paper-reader/app/index.html?doc=pagedattention&page=6';
  assert.equal(workspaceHashUrl(base, 'citations'), base + '#research/citations');
  assert.equal(workspaceHashUrl(base + '#research/citations', 'reader'), base + '#reader');
});

test('buildSourceLinkHref produces stable native anchor URLs and upgrades stale origins', () => {
  const base = 'http://127.0.0.1:41234/api/paper-reader/app/index.html?doc=pagedattention&page=1';
  const built = new URL(
    buildSourceLinkHref(
      base,
      { docId: 'pagedattention', page: 6, anchor: 'block-tables' },
      'block tables'
    )
  );
  assert.deepEqual(
    [
      built.origin,
      built.searchParams.get('doc'),
      built.searchParams.get('page'),
      built.searchParams.get('anchor'),
      built.searchParams.get('quote')
    ],
    ['http://127.0.0.1:41234', 'pagedattention', '6', 'block-tables', 'block tables']
  );
  const upgraded = new URL(
    buildSourceLinkHref(
      base,
      {
        docId: 'paper-2',
        page: 3,
        anchor: 'p3-b1',
        sourceUrl:
          'http://127.0.0.1:29812/api/paper-reader/app/index.html?doc=paper-2&page=3&anchor=p3-b1&rangeStart=4&rangeEnd=12&reply=r1'
      },
      'fallback quote',
      { text: '译文定位' }
    )
  );
  assert.deepEqual(
    [
      upgraded.origin,
      upgraded.searchParams.get('rangeStart'),
      upgraded.searchParams.get('rangeEnd'),
      upgraded.searchParams.get('reply'),
      upgraded.searchParams.get('quote'),
      upgraded.searchParams.get('targetQuote')
    ],
    ['http://127.0.0.1:41234', '4', '12', 'r1', 'fallback quote', '译文定位']
  );
});

test('syncThemeColorMeta creates and updates meta[name="theme-color"] across themes', () => {
  const meta = { name: '', content: '' };
  let attached = false;
  let paperVar = '';
  const fakeDoc = {
    documentElement: {} as Element,
    head: {
      append() {
        attached = true;
      }
    },
    querySelector<T extends Element>() {
      return (attached ? meta : null) as T | null;
    },
    createElement() {
      return meta as HTMLMetaElement;
    },
    defaultView: { getComputedStyle: () => ({ getPropertyValue: () => paperVar }) }
  };
  syncThemeColorMeta('light', fakeDoc);
  assert.deepEqual(
    { attached, name: meta.name, content: meta.content },
    { attached: true, name: 'theme-color', content: THEME_COLORS.light }
  );
  syncThemeColorMeta('dark', fakeDoc);
  assert.equal(meta.content, THEME_COLORS.dark);
  paperVar = ' #16181f ';
  syncThemeColorMeta('dark', fakeDoc);
  assert.equal(meta.content, '#16181f');
});
