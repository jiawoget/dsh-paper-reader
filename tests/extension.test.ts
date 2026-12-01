import { strict as assert } from 'node:assert';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  artifactKindLabel,
  buildCaptureReceipt,
  buildErrorReceipt,
  isDirectPaperUrl,
  localOrigin,
  readerAddress,
  receiptActionLabel,
  receiptStatusLabel
} from '../src/extension/protocol.js';
import {
  canonicalCaptureUrl,
  captureWebImport,
  captureWebOpen,
  findExistingCaptureDoc
} from '../src/server/capture-receipt.js';
import { Library, sample } from '../src/server/library.js';
import { AppError } from '../src/shared/errors.js';
import { readArxivFormat } from '../src/server/service-types.js';

test('users can choose their local DSH port without redirecting selections to a remote host', () => {
  assert.equal(localOrigin(), 'http://127.0.0.1:29812');
  assert.equal(localOrigin(' http://localhost:10101/ '), 'http://localhost:10101');
  for (const input of [
    'https://outside.example/',
    'http://localhost.example/',
    'http://localhost@outside.example/',
    'http://user:secret@127.0.0.1',
    'file:///C:/reader',
    'http://localhost/some/route'
  ]) {
    assert.throws(() => localOrigin(input));
  }
});

test('opening a saved web quote preserves its document and paragraph using an authenticated asset route', () => {
  const url = new URL(readerAddress('http://localhost:10101', 'web #12', 'p-6'));
  assert.equal(url.origin, 'http://localhost:10101');
  assert.equal(url.pathname, '/api/paper-reader/app/index.html');
  assert.deepEqual(
    [...url.searchParams],
    [
      ['doc', 'web #12'],
      ['page', '1'],
      ['anchor', 'p-6']
    ]
  );
});

test('the unpacked extension grants permanent access only to local DSH hosts', async () => {
  const data = JSON.parse(
    await readFile(new URL('../extension/manifest.json', import.meta.url), 'utf8')
  );
  assert.equal(data.manifest_version, 3);
  assert.deepEqual(
    data.permissions.sort(),
    ['activeTab', 'contextMenus', 'scripting', 'storage'].sort()
  );
  assert.equal(data.content_scripts, undefined);
  assert.ok(data.host_permissions.length > 0);
  for (const match of data.host_permissions) {
    assert.match(match, /^(?:https?|\*):\/\/(localhost|127\.0\.0\.1|\[::1\])\/\*$/);
  }
});

test('isDirectPaperUrl detects direct PDF and arXiv paper URLs while rejecting non-paper or unsafe URLs', () => {
  for (const ok of [
    'https://example.org/paper.pdf',
    'http://127.0.0.1:8080/a/PAPER.PDF?download=1#page=2',
    'https://arxiv.org/abs/2309.06180',
    'https://arxiv.org/pdf/2309.06180v2',
    'https://export.arxiv.org/pdf/hep-th/9901001.pdf'
  ]) {
    assert.equal(isDirectPaperUrl(ok), true, ok);
  }
  for (const bad of [
    'file:///tmp/a.pdf',
    'https://user:pass@arxiv.org/abs/2309.06180',
    'https://evil-arxiv.org/abs/2309.06180',
    'https://arxiv.org/list/cs.AI/recent',
    'https://example.org/view?file=a.pdf',
    '',
    null,
    42
  ]) {
    assert.equal(isDirectPaperUrl(bad), false, String(bad));
  }
});

test('capture receipt detects canonical URL, DOI, and arXiv duplicates and reports artifact kind and offline errors', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-capture-receipt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const documents = new Library(root);
  const deps = {
    documents,
    indexDoc: async () => 0,
    scheduleDiscover: () => {},
    readArxivFormat,
    readResource: async (raw: unknown) => {
      const url = new URL(String(raw));
      const pdf = url.pathname.endsWith('.pdf');
      return {
        url,
        type: pdf ? 'application/pdf' : 'text/html',
        bytes: Buffer.from(
          pdf
            ? '%PDF-1.7\ncapture-receipt'
            : '<meta name="citation_title" content="ArXiv Paper"><article><p>Body.</p></article>'
        )
      };
    }
  };
  assert.equal(
    canonicalCaptureUrl('https://Example.org/post/?utm_source=x&fbclid=a&gclid=b&id=2#top'),
    'https://example.org/post?id=2'
  );
  const first = await captureWebImport(deps, {
    title: 'Notes',
    url: 'https://example.org/post/',
    doi: '10.1000/abc',
    paragraphs: ['Hello.'],
    dedupe: true
  });
  const dupUrl = await captureWebImport(deps, {
    title: 'Notes v2',
    url: 'https://example.org/post?utm_medium=share#p1',
    paragraphs: ['Changed.'],
    dedupe: true
  });
  assert.deepEqual(
    [first.duplicate, first.artifactKind, dupUrl.duplicate, dupUrl.doc.id, dupUrl.artifactKind],
    [false, 'html', true, first.doc.id, 'html']
  );
  assert.equal(
    findExistingCaptureDoc(
      [{ ...first.doc, url: 'https://example.org/post?id=1', doi: undefined }],
      {
        url: 'https://example.org/post?id=2'
      }
    ),
    undefined
  );
  const abs = await documents.createAbstract({
    title: 'Abstract Paper',
    doi: '10.1000/abs-only',
    abstract: 'Summary.'
  });
  const dupDoi = await captureWebImport(deps, {
    title: 'Landing',
    url: 'https://publisher.test/x',
    doi: 'https://doi.org/10.1000/ABS-ONLY',
    paragraphs: ['Teaser.'],
    dedupe: true
  });
  assert.deepEqual(
    [dupDoi.duplicate, dupDoi.doc.id, dupDoi.artifactKind],
    [true, abs.id, 'abstract']
  );
  const pdfFirst = await captureWebOpen(deps, {
    url: 'https://arxiv.org/pdf/2501.00001.pdf',
    dedupe: true
  });
  const pdfDup = await captureWebOpen(deps, {
    url: 'https://arxiv.org/abs/2501.00001',
    dedupe: true
  });
  assert.deepEqual(
    [
      pdfFirst.duplicate,
      pdfFirst.artifactKind,
      pdfDup.duplicate,
      pdfDup.doc.id,
      pdfDup.artifactKind
    ],
    [false, 'pdf', true, pdfFirst.doc.id, 'pdf']
  );
  assert.equal(findExistingCaptureDoc([sample], { url: sample.url, doi: sample.doi }), undefined);
  assert.equal(
    findExistingCaptureDoc([{ ...pdfFirst.doc, isSample: true }], { url: pdfFirst.doc.url }),
    undefined
  );
  const en = (e: string) => e;
  const zh = (_: string, z: string) => z;
  const saved = buildCaptureReceipt(pdfFirst, 'http://127.0.0.1:29812', 'Fallback');
  const dup = buildCaptureReceipt(dupDoi, 'http://127.0.0.1:29812', 'Fallback');
  const offline = buildErrorReceipt(
    new AppError(0, 'Unrelated host error wording.', { code: 'PROVIDER_UNREACHABLE' }),
    'Notes',
    'html'
  );
  const untypedOfflineText = buildErrorReceipt(
    new Error('Could not reach your local DSH.'),
    'Notes',
    'html'
  );
  assert.deepEqual(
    [
      saved.status,
      saved.artifactKind,
      receiptStatusLabel(saved, en),
      receiptActionLabel(saved, en)
    ],
    ['saved', 'pdf', 'Saved', 'Open']
  );
  assert.deepEqual(
    [
      dup.status,
      artifactKindLabel(dup.artifactKind, en),
      artifactKindLabel(dup.artifactKind, zh),
      receiptStatusLabel(dup, zh)
    ],
    ['duplicate', 'Abstract', '摘要', '文库中已有']
  );
  assert.deepEqual(
    [
      offline.status,
      offline.code,
      receiptStatusLabel(offline, en),
      receiptStatusLabel(offline, zh),
      receiptActionLabel(offline, zh),
      receiptStatusLabel(untypedOfflineText, en)
    ],
    [
      'retryable_error',
      'PROVIDER_UNREACHABLE',
      'Save failed — host offline',
      '保存失败 — 本机服务未连接',
      '重试',
      'Save failed'
    ]
  );
});
