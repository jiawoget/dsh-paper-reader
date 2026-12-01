import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DocPageHit, DocumentInfo, LibrarySearchHit, Settings } from '../src/shared/types.js';
import {
  buildSearchSources,
  extractTranslatedBlocks,
  searchDocument
} from '../src/reader/doc-search-index.js';
import {
  buildPageProvenance,
  formatTranslatedSearchCoverage,
  formatTranslationProvenance,
  resolveTranslationEngine
} from '../src/reader/reading-provenance.js';
import { cachedTranslationPages } from '../src/server/translation-meta.js';
import {
  applyLibrarySearchError,
  applyLibrarySearchResult,
  beginLibrarySearch,
  bumpSearchSeq,
  createLibrarySearchState,
  filterLibraryDocs,
  formatSearchLiveSummary,
  removeDocsFromSearch,
  renameDocInSearch,
  summarizeLibrarySearch
} from '../src/reader/library-search.js';
import { readPaper } from '../src/reader/paper-evidence.js';
import type { PdfDocument } from '../src/reader/pdf-view.js';
import { findTextMatches } from '../src/reader/pdf/selection.js';

function fakePdf(
  pages: { str: string; hasEOL?: boolean }[][],
  failOnce = false
): { pdf: PdfDocument; calls: number[] } {
  const calls: number[] = [];
  let shouldFail = failOnce;
  const pdf: PdfDocument = {
    pages: pages.length,
    async outline() {
      return [];
    },
    async outlinePages() {
      return [];
    },
    async cropRegion() {
      return '';
    },
    async textContent(page) {
      calls.push(page);
      if (shouldFail) {
        shouldFail = false;
        throw new Error('transient pdf read error');
      }
      return {
        items: pages[page - 1].map(item => ({ str: item.str, hasEOL: Boolean(item.hasEOL) })),
        styles: {},
        lang: null
      } as Awaited<ReturnType<PdfDocument['textContent']>>;
    },
    async metadata() {
      return {};
    },
    async render() {
      throw new Error('unused');
    },
    async destroy() {}
  };
  return { pdf, calls };
}

test('readPaper caches PDF scans in WeakMap, evicts rejected scans for retry, and preserves Web path', async () => {
  const doc: DocumentInfo = { id: 'p1', title: 'Demo', kind: 'pdf' };
  const ok = fakePdf([
    [{ str: 'Self-', hasEOL: true }, { str: 'attention works' }],
    [{ str: 'KV', hasEOL: true }, { str: 'cache waste' }]
  ]);
  const [first, second] = await Promise.all([readPaper(doc, ok.pdf), readPaper(doc, ok.pdf)]);
  assert.strictEqual(first, second);
  assert.strictEqual(second, await readPaper(doc, ok.pdf));
  assert.deepEqual(ok.calls, [1, 2]);
  assert.equal(first[0].text, 'Selfattention works');
  assert.equal(first[1].text, 'KV\ncache waste');
  const flaky = fakePdf([[{ str: 'Recovered page' }]], true);
  await assert.rejects(() => readPaper(doc, flaky.pdf), /transient pdf read error/);
  assert.equal((await readPaper(doc, flaky.pdf))[0].text, 'Recovered page');
  assert.deepEqual(flaky.calls, [1, 1]);
  assert.equal(
    (
      await readPaper({ id: 'w1', title: 'Article', kind: 'web', paragraphs: ['First paragraph'] })
    )[0].text,
    '[Paragraph 1] First paragraph'
  );
});

test('searchDocument handles cross-page PDF normalization, metacharacters, hyphens, line wraps, and boundaries', () => {
  const doc: DocumentInfo = { id: 'p2', title: 'Paper', kind: 'pdf' };
  const sources = buildSearchSources(
    doc,
    [
      { page: 1, text: 'Selfattention and O(n^2) cost [5] (p. 6) path\\to\\file in final form.' },
      { page: 2, text: 'Memory KV\ncache in a batch reduces waste. Self-attention scales well.' }
    ],
    new Map()
  );
  const hyphen = searchDocument(sources, 'self-attention');
  assert.equal(hyphen.matches.length, 2);
  assert.deepEqual(
    hyphen.groups.map(g => g.page),
    [1, 2]
  );
  assert.equal(
    hyphen.matches[0].snippet.slice(hyphen.matches[0].matchStart, hyphen.matches[0].matchEnd),
    'Selfattention'
  );
  assert.equal(
    hyphen.matches[1].snippet.slice(hyphen.matches[1].matchStart, hyphen.matches[1].matchEnd),
    'Self-attention'
  );
  for (const q of ['kv cache', '[5]', '(p. 6)', 'O(n^2)', 'path\\to\\file']) {
    assert.equal(searchDocument(sources, q).matches.length, 1);
  }
  const boundary = searchDocument(sources, 'in a');
  assert.equal(boundary.matches.length, 1);
  assert.equal(boundary.matches[0].page, 2);
  assert.equal(searchDocument(sources, '   ').matches.length, 0);
});

test('buildSearchSources indexes Web/Book paragraphs without synthetic prefixes and includes real translations only', () => {
  const doc: DocumentInfo = {
    id: 'w2',
    title: 'Web',
    kind: 'web',
    sectionPage: 3,
    paragraphs: ['Alpha intro.', 'Figure caption', 'Beta note.'],
    articleLayout: { 'p-2': { kind: 'image' } }
  };
  const translated = extractTranslatedBlocks([
    { id: 'p-1', text: 'Alpha intro.', label: 'P1', translation: '虚拟内存简介。' },
    { id: 'p-2', text: 'Figure caption', label: 'P2', translation: 'Figure caption' },
    { id: 'p-3', text: 'Beta note.', label: 'P3', translation: '   ' }
  ]);
  assert.deepEqual(translated, [{ id: 'p-1', text: '虚拟内存简介。' }]);
  const sources = buildSearchSources(doc, undefined, new Map([[3, translated]]));
  assert.equal(searchDocument(sources, 'Paragraph 1').matches.length, 0);
  assert.equal(searchDocument(sources, 'Figure caption').matches.length, 0);
  const zh = searchDocument(sources, '虚拟内存');
  assert.equal(zh.matches.length, 1);
  assert.equal(zh.matches[0].side, 'translation');
  assert.equal(zh.matches[0].blockId, 'p-1');
  assert.equal(zh.matches[0].page, 3);
});

test('findTextMatches enforces whitespace boundaries and clips multi-span hits per text node', () => {
  const single = [{ data: 'final in a box' }];
  const singleHits = findTextMatches(single, 'in a');
  assert.equal(singleHits.length, 1);
  assert.equal(single[0].data.slice(singleHits[0][0].start, singleHits[0][0].end), 'in a');
  const spans = [{ data: 'Prefix in' }, { data: 'a suffix' }];
  const splitHits = findTextMatches(spans, 'in a');
  assert.equal(splitHits.length, 1);
  assert.equal(splitHits[0].length, 2);
  assert.equal(spans[0].data.slice(splitHits[0][0].start, splitHits[0][0].end), 'in');
  assert.equal(spans[1].data.slice(splitHits[0][1].start, splitHits[0][1].end), 'a');
  const ligature = [{ data: 'ﬀ' }];
  const ligHits = findTextMatches(ligature, 'f');
  assert.equal(ligHits.length, 1);
  assert.deepEqual(ligHits[0], [{ node: ligature[0], start: 0, end: 1 }]);
});

test('library-search rejects stale sequences, syncs rename/delete across all hit groups, and gates empty state until settled', () => {
  const hit = (
    docId: string,
    docTitle: string,
    kind: LibrarySearchHit['kind'],
    snippet: string
  ): LibrarySearchHit => ({
    docId,
    docTitle,
    docKind: 'pdf',
    kind,
    snippet,
    page: 1
  });
  const pageHit = (docId: string, docTitle: string, snippet: string): DocPageHit => ({
    docId,
    docTitle,
    docKind: 'pdf',
    page: 2,
    snippet,
    score: 1
  });

  let s = beginLibrarySearch(createLibrarySearchState(), 'kv cache');
  const seq1 = s.seq;
  const pendingSummary = summarizeLibrarySearch(s, 0);
  assert.equal(pendingSummary.pending, true);
  assert.equal(pendingSummary.globalEmpty, false);
  assert.equal(formatSearchLiveSummary(pendingSummary, s.query, 'en'), '');

  s = beginLibrarySearch(s, 'attention');
  const seq2 = s.seq;
  assert.equal(applyLibrarySearchResult(s, seq1, [hit('d1', 'Old', 'note', 'stale')]), s);
  assert.equal(applyLibrarySearchError(s, seq1, 'stale error'), s);

  s = applyLibrarySearchResult(
    s,
    seq2,
    [
      hit('d1', 'Alpha Paper', 'doc', 'Alpha Paper'),
      hit('d1', 'Alpha Paper', 'note', 'attention note'),
      hit('d2', 'Beta Paper', 'mark', 'attention mark')
    ],
    [pageHit('d1', 'Alpha Paper', 'attention page')]
  );
  assert.deepEqual(
    summarizeLibrarySearch(s, 0, { excludeDocIds: new Set(['d1']) }).groups.map(g => g.kind),
    ['note', 'mark', 'page']
  );
  const noteOnly = summarizeLibrarySearch(
    applyLibrarySearchResult(beginLibrarySearch(s, 'note'), s.seq + 1, [
      hit('d1', 'Alpha Paper', 'note', 'n1'),
      hit('d2', 'Beta Paper', 'note', 'n2')
    ]),
    0
  );
  assert.deepEqual(
    noteOnly.groups.map(g => g.kind),
    ['note']
  );
  assert.equal(noteOnly.globalEmpty, false);
  assert.equal(formatSearchLiveSummary(noteOnly, 'note', 'en'), '2 note matches');
  assert.equal(formatSearchLiveSummary(noteOnly, 'note', 'zh'), '找到 2 条笔记命中');

  const renamed = renameDocInSearch(s, 'd1', 'Gamma Paper');
  assert.equal(renamed.seq, s.seq + 1);
  assert.deepEqual(
    [
      renamed.docs[0].docTitle,
      renamed.notes[0].docTitle,
      renamed.pages[0].docTitle,
      renamed.marks[0].docTitle
    ],
    ['Gamma Paper', 'Gamma Paper', 'Gamma Paper', 'Beta Paper']
  );

  const afterDel = removeDocsFromSearch(renamed, 'd1');
  assert.equal(afterDel.docs.length + afterDel.notes.length + afterDel.pages.length, 0);
  assert.equal(afterDel.marks.length, 1);
  const allGone = summarizeLibrarySearch(removeDocsFromSearch(afterDel, new Set(['d2'])), 0);
  assert.equal(allGone.globalEmpty, true);
  assert.equal(bumpSearchSeq(afterDel).seq, afterDel.seq + 1);
  assert.equal(formatSearchLiveSummary(allGone, 'attention', 'en'), 'No matches for "attention".');
  assert.equal(
    formatSearchLiveSummary(allGone, 'attention', 'zh'),
    '未找到与「attention」相关的文档、笔记或标记。'
  );

  const docs: DocumentInfo[] = [
    { id: 'd1', title: 'Beta', kind: 'pdf', meta: { status: 'done', starred: true, tags: ['ml'] } },
    { id: 'd2', title: 'Alpha', kind: 'web', meta: { status: 'unread', starred: false, tags: [] } }
  ];
  assert.deepEqual(
    filterLibraryDocs(docs, {
      query: '',
      status: 'all',
      type: 'all',
      tag: '',
      sortBy: 'title',
      order: new Map([
        ['d1', 0],
        ['d2', 1]
      ])
    }).shown.map(d => d.id),
    ['d2', 'd1']
  );
});

test('reading provenance and translated search coverage format EN/ZH engine, cache state, and partial counts', async () => {
  const localSettings: Settings = {
    hasApiKey: false,
    aiMode: 'unconfigured',
    model: '',
    baseUrl: '',
    targetLanguage: 'Simplified Chinese',
    vaultPath: '',
    hasZoteroKey: false,
    zoteroLibraryId: '',
    zoteroLibraryType: 'user',
    localTranslationAvailable: true
  };
  assert.equal(resolveTranslationEngine(undefined, localSettings, 'Simplified Chinese'), 'local');
  assert.equal(resolveTranslationEngine(undefined, localSettings, 'Japanese'), 'online');
  const bundled = buildPageProvenance(
    'bundled',
    undefined,
    localSettings,
    'Simplified Chinese',
    16
  );
  assert.deepEqual(
    [
      formatTranslationProvenance(bundled, false).text,
      formatTranslationProvenance(bundled, true).text
    ],
    ['Bundled · 16/16', '内置译文 · 16/16 页']
  );
  const cachedLocal = buildPageProvenance(
    'cache',
    { engine: 'local', cachedPages: 2 },
    localSettings,
    'Simplified Chinese',
    16
  );
  assert.deepEqual(
    [
      formatTranslationProvenance(cachedLocal, false).text,
      formatTranslationProvenance(cachedLocal, true).text
    ],
    ['Local EN→ZH · Cached · 2/16', '本地英译中 · 已缓存 · 2/16 页']
  );
  const liveOnline = buildPageProvenance(
    'live',
    { engine: 'online', cachedPages: 3 },
    localSettings,
    'Japanese',
    8
  );
  assert.deepEqual(
    [
      formatTranslationProvenance(liveOnline, false).text,
      formatTranslationProvenance(liveOnline, true).text
    ],
    ['Online model · Live · 3/8', '在线模型 · 本次翻译 · 3/8 页']
  );
  assert.equal(
    formatTranslatedSearchCoverage({
      matchCount: 2,
      translatedPages: 1,
      totalPages: 16,
      bilingual: false,
      query: 'kv cache',
      zh: false
    }),
    undefined
  );
  assert.equal(
    formatTranslatedSearchCoverage({
      matchCount: 3,
      translatedPages: 2,
      totalPages: 16,
      bilingual: false,
      query: '块表',
      zh: true
    }),
    undefined
  );
  assert.deepEqual(
    formatTranslatedSearchCoverage({
      matchCount: 0,
      translatedPages: 2,
      totalPages: 16,
      bilingual: true,
      query: 'memory',
      zh: false
    }),
    { text: '0 matches · 2/16 translated pages searched', partial: true, emptyPartial: true }
  );
  assert.deepEqual(
    formatTranslatedSearchCoverage({
      matchCount: 3,
      translatedPages: 2,
      totalPages: 16,
      bilingual: true,
      query: '块表',
      zh: true
    }),
    { text: '3 处匹配 · 已检索 2/16 页译文', partial: true, emptyPartial: false }
  );
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'tr-meta-'));
  try {
    assert.equal(await cachedTranslationPages(tmp, 'pagedattention', 'Simplified Chinese'), 0);
    await mkdir(path.join(tmp, 'translations', 'pagedattention', 'local'), { recursive: true });
    for (const file of ['1.json', '4.json', 'note.txt']) {
      await writeFile(path.join(tmp, 'translations', 'pagedattention', 'local', file), '{}');
    }
    assert.equal(
      await cachedTranslationPages(tmp, 'pagedattention', 'Simplified Chinese', 'local'),
      2
    );
    assert.equal(await cachedTranslationPages(tmp, '../bad', 'Simplified Chinese'), 0);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
