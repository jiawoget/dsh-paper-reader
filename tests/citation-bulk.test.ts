import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DocumentInfo } from '../src/shared/types.js';
import {
  retryImportItem,
  summarizeImportReceipt,
  type BulkImportReceiptItem
} from '../src/reader/bulk-import-receipt.js';
import type { BulkRefEntry } from '../src/shared/citation-bulk.js';
import { exportBulkRefs, parseBulkRefs } from '../src/server/citation-bulk.js';
import { parseAuthors } from '../src/shared/citation-export.js';
import { Library, sample } from '../src/server/library.js';
import { ReaderStore } from '../src/server/reader-store.js';
import { createServices } from '../src/server/services.js';

test('parseBulkRefs parses BibTeX with nested braces, quotes, LaTeX escapes, and multiple entries', () => {
  const bib = `@inproceedings{kwon2023paged,
    title = {{PagedAttention}: {LLM} Serving \\& Memory},
    author = "M{\\"u}ller, J{\\'e}r{\\^o}me and Kwon, Woosuk and others",
    booktitle = {Proceedings of {SOSP}}, year = {2023}, doi = {10.1145/3600006.3613165},
    url = {https://arxiv.org/abs/2309.06180}, abstract = {Virtual memory paging for {KV} cache.}
  }
  @comment{ignored entry}
  @article{wilding2021semaglutide,
    title = "Once-Weekly Semaglutide", author = {Wilding, John and Batterham, Rachel},
    journal = {NEJM}, year = 2021, doi = "10.1056/NEJMoa2032183", abstract = "Body weight reduction."
  }`;
  const parsed: BulkRefEntry[] = parseBulkRefs(bib);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, 'PagedAttention: LLM Serving & Memory');
  assert.equal(parsed[0].authors, 'Müller, Jérôme; Kwon, Woosuk');
  assert.equal(parsed[0].venue, 'Proceedings of SOSP');
  assert.equal(parsed[0].year, '2023');
  assert.equal(parsed[0].doi, '10.1145/3600006.3613165');
  assert.equal(parsed[0].url, 'https://arxiv.org/abs/2309.06180');
  assert.equal(parsed[0].abstract, 'Virtual memory paging for KV cache.');
  assert.equal(parsed[1].venue, 'NEJM');
  assert.equal(parsed[1].year, '2021');
  const edge = parseBulkRefs(
    '@article{k1, title = {Set \\{a, b\\} and "quoted"}, doi = {10.1000/foo--bar_baz}}',
    'bibtex'
  );
  assert.equal(edge[0].title, 'Set {a, b} and "quoted"');
  assert.equal(edge[0].doi, '10.1000/foo--bar_baz');
  const macros = parseBulkRefs(
    `@string{conf = "NeurIPS"}
    @misc{m1, title = {Macro } # {Paper}, journaltitle = conf # " 2024", eprint = {2401.12345}, archivePrefix = {arXiv}, keywords = {llm; systems}}`
  );
  assert.equal(macros.length, 1);
  assert.equal(macros[0].title, 'Macro Paper');
  assert.equal(macros[0].venue, 'NeurIPS 2024');
  assert.equal(macros[0].url, 'https://arxiv.org/abs/2401.12345');
  assert.deepEqual(macros[0].tags, ['llm', 'systems']);
  const deepBraces = `@article{dos, title = ${'{'.repeat(4000)}x${'}'.repeat(4000)}}`;
  assert.deepEqual(parseBulkRefs(deepBraces, 'bibtex'), []);
  const recovered = parseBulkRefs('@article{ok, title = {Still Works}, year = {2025}}', 'bibtex');
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].title, 'Still Works');
});

test('parseBulkRefs parses multi-record RIS and RFC 4180 CSV with quotes, commas, and newlines', () => {
  const ris = [
    'TY  - JOUR',
    'TI  - Semaglutide Clinical Trial',
    'AU  - Wilding, John',
    'A1  - Batterham, Rachel',
    'PY  - 2021/03/18',
    'JF  - NEJM',
    'DO  - 10.1056/NEJMoa2032183',
    'UR  - https://www.nejm.org/doi/10.1056/NEJMoa2032183',
    'AB  - First line of abstract',
    'second line continued',
    'ER  - ',
    'TY  - CONF',
    'T1  - FlashAttention',
    'AU  - Dao, Tri',
    'Y1  - 2022',
    'T2  - NeurIPS',
    'N2  - IO-aware attention.',
    'ER  - '
  ].join('\n');
  const risParsed = parseBulkRefs(ris);
  assert.equal(risParsed.length, 2);
  assert.equal(risParsed[0].authors, 'Wilding, John; Batterham, Rachel');
  assert.equal(risParsed[0].year, '2021');
  assert.match(risParsed[0].abstract ?? '', /First line of abstract second line continued/);
  assert.equal(risParsed[1].title, 'FlashAttention');
  assert.equal(risParsed[1].venue, 'NeurIPS');

  const csv = [
    'Title,Authors,Year,Venue,DOI,URL,Abstract,Tags',
    '"Attention, ""All"" You Need","Vaswani; Shazeer",2017,"NeurIPS, 2017",10.48550/arXiv.1706.03762,https://arxiv.org/abs/1706.03762,"Line 1\nLine 2","transformers; foundational"'
  ].join('\n');
  const csvParsed = parseBulkRefs(csv, 'csv');
  assert.equal(csvParsed.length, 1);
  assert.equal(csvParsed[0].title, 'Attention, "All" You Need');
  assert.equal(csvParsed[0].venue, 'NeurIPS, 2017');
  assert.equal(csvParsed[0].abstract, 'Line 1\nLine 2');
  assert.deepEqual(csvParsed[0].tags, ['transformers', 'foundational']);
});

test('exportBulkRefs round-trips BibTeX/RIS/CSV and neutralizes CSV formula injection', () => {
  const docs: DocumentInfo[] = [
    {
      id: 'abs-1',
      kind: 'abstract',
      title: 'PagedAttention',
      paperTitle: 'PagedAttention',
      authors: 'Kwon, Woosuk; Li, Zhuohan',
      year: '2023',
      venue: 'SOSP',
      doi: '10.1145/3600006.3613165',
      url: 'https://arxiv.org/abs/2309.06180',
      abstract: 'Efficient KV cache.',
      meta: { status: 'reading', starred: true, tags: ['llm', 'serving'] }
    },
    {
      id: 'abs-2',
      kind: 'abstract',
      title: '=CMD() Injection',
      authors: '+Alice',
      venue: '-Conf',
      abstract: '@SUM(A1:A2)',
      meta: { status: 'unread', starred: false, tags: ['\tformula', '\rlead'] }
    }
  ];
  const bibRt = parseBulkRefs(exportBulkRefs([docs[0]], 'bibtex'), 'bibtex');
  assert.equal(bibRt[0].title, 'PagedAttention');
  assert.equal(bibRt[0].doi, '10.1145/3600006.3613165');
  assert.equal(bibRt[0].abstract, 'Efficient KV cache.');
  const risRt = parseBulkRefs(exportBulkRefs([docs[0]], 'ris'), 'ris');
  assert.equal(risRt[0].venue, 'SOSP');
  assert.equal(risRt[0].doi, '10.1145/3600006.3613165');

  const csvOut = exportBulkRefs(docs, 'csv');
  assert.ok(csvOut.includes("'=CMD() Injection,'+Alice,,'-Conf,,,'@SUM(A1:A2),"));
  const csvRt = parseBulkRefs(csvOut, 'csv');
  assert.deepEqual(csvRt[0].tags, ['llm', 'serving']);
  assert.equal(csvRt[1].title, "'=CMD() Injection");
  const wsCsv = exportBulkRefs(
    [
      {
        id: 'abs-3',
        kind: 'abstract',
        title: 'Normal',
        meta: { status: 'unread', starred: false, tags: [' =CMD()'] }
      },
      {
        id: 'abs-4',
        kind: 'abstract',
        title: 'Newline',
        meta: { status: 'unread', starred: false, tags: ['\n+1'] }
      }
    ],
    'csv'
  );
  assert.ok(
    wsCsv.includes("Normal,,,,,,,' =CMD()\n") && wsCsv.includes('Newline,,,,,,,"\'\n+1"\n')
  );
});

test('library.importRefs and library.exportRefs deduplicate, tag, index FTS5, and export', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-bulk-refs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, library, store });
  const bib = `@article{a1, title={Clinical GLP-1 Outcomes}, author={Smith, A.}, journal={NEJM}, year={2024}, doi={10.1056/test1}, abstract={Weight loss trial with semaglutide.}}
@article{a2, title={Sparse Attention Scaling}, author={Lee, B.}, booktitle={ICML}, year={2025}, doi={10.1145/test2}, abstract={Subquadratic attention kernel.}}`;
  const first = await act('library.importRefs', { text: bib, tag: 'survey-2025' });
  assert.equal(first.created, 2);
  assert.equal(first.existing, 0);
  assert.equal(first.skipped, 0);
  assert.deepEqual(
    first.items.map(i => i.status),
    ['imported', 'imported']
  );
  assert.ok(first.docs.every(d => d.kind === 'abstract' && d.meta?.tags.includes('survey-2025')));
  const second = await act('library.importRefs', { text: bib, tag: 'batch-2' });
  assert.equal(second.created, 0);
  assert.equal(second.existing, 2);
  assert.deepEqual(
    second.items.map(i => i.status),
    ['duplicate', 'duplicate']
  );
  assert.deepEqual(second.docs[0].meta?.tags, ['survey-2025', 'batch-2']);

  const ftsHits = (await act('pages.search', { query: 'semaglutide' })).hits;
  assert.ok(ftsHits.some(h => h.docId === first.docs[0].id && h.docKind === 'abstract'));
  const expCsv = await act('library.exportRefs', { docIds: [first.docs[0].id], format: 'csv' });
  assert.equal(expCsv.count, 1);
  assert.equal(expCsv.filename, 'paper-reader-library.csv');
  assert.match(expCsv.content, /Weight loss trial with semaglutide/);
  assert.match(expCsv.content, /survey-2025; batch-2/);
  const expBib = await act('library.exportRefs', { format: 'bibtex' });
  assert.equal(expBib.count, 3);
  assert.equal(expBib.incompleteAuthorIds, undefined);
  assert.match(expBib.content, /10\.1056\/test1/);

  const legacy = (
    await act('library.createAbstract', {
      title: 'Legacy Shorthand Paper',
      authors: 'Smith et al.',
      year: '2020'
    })
  ).doc;
  const withLegacy = await act('library.exportRefs', {
    docIds: ['pagedattention', legacy.id],
    format: 'ris'
  });
  assert.deepEqual(withLegacy.incompleteAuthorIds, [legacy.id]);
});

test('bundled pagedattention preserves all 9 ordered authors across BibTeX, RIS, CSV export and re-import round-trip', () => {
  const expected = sample.authorList ?? [];
  assert.equal(expected.length, 9);
  for (const format of ['bibtex', 'ris', 'csv'] as const) {
    const exported = exportBulkRefs([sample], format);
    if (format === 'bibtex') {
      assert.equal(exported.includes('and others'), false);
    }
    const reimported = parseBulkRefs(exported, format);
    assert.equal(reimported.length, 1);
    assert.deepEqual(parseAuthors(reimported[0].authors), expected);
  }
});

test('library.exportRefs filters strictly by docIds across BibTeX, RIS, CSV and never falls back on empty filter', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-export-scope-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ReaderStore(root);
  const library = new Library(root, undefined, id => store.deleteDocument(id));
  const act = createServices({ root, library, store });
  const a = (
    await act('library.createAbstract', {
      title: 'Selected Alpha Study',
      authors: 'Alice, A.',
      year: '2024',
      doi: '10.1000/alpha'
    })
  ).doc;
  const b = (
    await act('library.createAbstract', {
      title: 'Selected Beta Study',
      authors: 'Bob, B.',
      year: '2025',
      doi: '10.1000/beta'
    })
  ).doc;
  const c = (
    await act('library.createAbstract', {
      title: 'Unselected Gamma Study',
      authors: 'Carol, C.',
      year: '2023',
      doi: '10.1000/gamma'
    })
  ).doc;
  for (const format of ['bibtex', 'ris', 'csv'] as const) {
    const subset = await act('library.exportRefs', { format, docIds: [a.id, b.id] });
    assert.equal(subset.count, 2);
    assert.equal(parseBulkRefs(subset.content, format).length, 2);
    assert.ok(
      subset.content.includes('Selected Alpha Study') &&
        subset.content.includes('Selected Beta Study')
    );
    assert.equal(subset.content.includes('Unselected Gamma Study'), false);
    assert.equal(subset.content.includes(c.doi!), false);
    const full = await act('library.exportRefs', { format });
    assert.equal(full.count, 4);
    assert.equal(parseBulkRefs(full.content, format).length, 4);
    assert.ok(full.content.includes('Unselected Gamma Study'));
    const empty = await act('library.exportRefs', { format, docIds: [] });
    assert.equal(empty.count, 0);
    const missing = await act('library.exportRefs', { format, docIds: ['nonexistent-doc-id'] });
    assert.equal(missing.count, 0);
  }
});

test('bulk import receipt summarizes outcomes and retries a single failed item without touching siblings', async () => {
  let attempts = 0;
  let updates = 0;
  const items: BulkImportReceiptItem[] = [
    { id: '0', label: 'ok.pdf', status: 'imported' },
    { id: '1', label: 'dup.pdf', status: 'duplicate' },
    {
      id: '2',
      label: 'flaky.pdf',
      status: 'failed',
      reason: 'Temporary error',
      retry: async () => {
        attempts++;
        if (attempts === 1) {
          throw new Error('Still unavailable');
        }
        return { status: 'imported' };
      }
    }
  ];
  assert.deepEqual(summarizeImportReceipt(items), {
    imported: 1,
    duplicate: 1,
    failed: 1,
    total: 3
  });
  assert.equal((await retryImportItem(items, '0')).ok, false);
  assert.equal(
    (
      await retryImportItem(items, '2', () => {
        updates++;
      })
    ).ok,
    false
  );
  assert.deepEqual(
    [items[2].status, items[2].reason, items[2].retrying],
    ['failed', 'Still unavailable', false]
  );
  assert.equal(
    (
      await retryImportItem(items, '2', () => {
        updates++;
      })
    ).ok,
    true
  );
  assert.deepEqual([items[2].status, items[2].retry], ['imported', undefined]);
  assert.deepEqual(summarizeImportReceipt(items), {
    imported: 2,
    duplicate: 1,
    failed: 0,
    total: 3
  });
  assert.deepEqual([updates, items[0].status, items[1].status], [4, 'imported', 'duplicate']);
  let slowCalls = 0;
  let release!: () => void;
  const pending: BulkImportReceiptItem[] = [
    {
      id: 's',
      label: 'batch.bib',
      status: 'failed',
      retry: () =>
        new Promise(r => {
          slowCalls++;
          release = () => r({ status: 'imported', handled: true });
        })
    }
  ];
  const [p1, p2] = [retryImportItem(pending, 's'), retryImportItem(pending, 's')];
  release();
  assert.deepEqual(
    [slowCalls, (await p2).ok, (await p1).handled, pending[0].retrying],
    [1, false, true, false]
  );
});
