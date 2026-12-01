import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyLibraryFilterParams,
  docHref,
  formatReadingProgress,
  normalizeLibraryFilters,
  preserveLibraryFilterParams,
  readLibraryFilterParams
} from '../src/reader/library-url-state.js';

test('normalizeLibraryFilters validates enums and bounds text fields', () => {
  assert.deepEqual(
    normalizeLibraryFilters({
      query: 'attention',
      status: 'bogus',
      type: 'pdf',
      tag: '  systems  ',
      sortBy: 'nope'
    }),
    { query: 'attention', status: 'all', type: 'pdf', tag: 'systems', sortBy: 'recent' }
  );
  assert.equal(normalizeLibraryFilters({ query: 'x'.repeat(300) }).query.length, 256);
});

test('library filter URL params round-trip and preserve doc params and hash', () => {
  const base = new URL(
    'http://127.0.0.1:3080/api/paper-reader/app/index.html?doc=pagedattention&page=6#sec-2'
  );
  const applied = applyLibraryFilterParams(base, {
    query: 'KV cache',
    status: 'reading',
    type: 'pdf',
    tag: 'systems',
    sortBy: 'title'
  });
  assert.deepEqual(
    [applied.searchParams.get('doc'), applied.searchParams.get('page'), applied.hash],
    ['pagedattention', '6', '#sec-2']
  );
  assert.deepEqual(readLibraryFilterParams(applied), {
    query: 'KV cache',
    status: 'reading',
    type: 'pdf',
    tag: 'systems',
    sortBy: 'title'
  });
  const cleared = applyLibraryFilterParams(applied, {
    query: '  ',
    status: 'all',
    type: 'all',
    tag: '',
    sortBy: 'recent'
  });
  assert.deepEqual([cleared.search, cleared.hash], ['?doc=pagedattention&page=6', '#sec-2']);
  const preserved = preserveLibraryFilterParams(
    new URL('http://127.0.0.1:3080/api/paper-reader/app/index.html?doc=other&page=2'),
    applied.href + '&libsort=bogus'
  );
  assert.deepEqual(
    [
      preserved.searchParams.get('doc'),
      preserved.searchParams.get('libq'),
      preserved.searchParams.get('libstatus'),
      preserved.searchParams.get('libsort')
    ],
    ['other', 'KV cache', 'reading', 'title']
  );
  const sanitized = preserveLibraryFilterParams(
    new URL('http://127.0.0.1:3080/api/paper-reader/app/index.html?doc=other'),
    'http://127.0.0.1:3080/api/paper-reader/app/index.html?doc=a&libq=kv&libstatus=bogus&libsort=invalid'
  );
  assert.deepEqual(
    [
      sanitized.searchParams.get('libq'),
      sanitized.searchParams.get('libstatus'),
      sanitized.searchParams.get('libsort')
    ],
    ['kv', null, null]
  );
});

test('docHref and formatReadingProgress handle native links and locale formatting', () => {
  assert.equal(docHref('pagedattention'), '?doc=pagedattention');
  assert.equal(
    docHref('pdf-123', 4, 'p-2', 'memory'),
    '?doc=pdf-123&page=4&anchor=p-2&quote=memory'
  );
  assert.equal(docHref('pdf-123', 0), '?doc=pdf-123');
  for (const loc of ['en-US', 'fr-FR', 'zh-CN']) {
    assert.equal(
      formatReadingProgress(0.42, loc),
      new Intl.NumberFormat(loc, { style: 'percent', maximumFractionDigits: 0 }).format(0.42)
    );
  }
  assert.deepEqual(
    [formatReadingProgress(1.5, 'en-US'), formatReadingProgress(Number.NaN, 'en-US')],
    ['100%', '0%']
  );
});
