import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DOI_RE,
  STOPWORDS_ACADEMIC,
  STOPWORDS_EN,
  extendStopwords,
  extractSurname,
  normTitle,
  normalizeDoi,
  parseLlmJson,
  sanitizeEpmcMesh,
  sanitizeEpmcQuery,
  stripJsonFences
} from '../src/shared/academic-utils.js';
import {
  isAbortError,
  readBoundedBytes,
  readTruncatedText,
  sleepAbortable,
  withAbortTimeout
} from '../src/server/provider-http.js';
import { ServiceError } from '../src/server/service-types.js';

test('normalizeDoi handles permissive vs strict validation and security boundaries', () => {
  assert.equal(normalizeDoi('https://doi.org/10.1145/3600006.3613165'), '10.1145/3600006.3613165');
  assert.equal(normalizeDoi('http://dx.doi.org/10.1000/xyz'), '10.1000/xyz');
  assert.equal(normalizeDoi('DOI: 10.1000/xyz'), '10.1000/xyz');
  assert.equal(normalizeDoi('not-a-doi'), 'not-a-doi');
  assert.equal(normalizeDoi('   '), undefined);
  assert.equal(normalizeDoi(42), undefined);

  assert.equal(normalizeDoi('not-a-doi', { strict: true }), undefined);
  assert.equal(normalizeDoi('10.1000/a%2Fb', { strict: true }), '10.1000/a/b');
  assert.equal(normalizeDoi('10.1000/a%5Cb', { strict: true }), undefined);
  assert.equal(normalizeDoi('10.1000/a/../b', { strict: true }), undefined);
  assert.equal(normalizeDoi('10.1000/a/..', { strict: true, stripTrailingPunct: true }), undefined);
  assert.equal(normalizeDoi('10.1000/a/..%20', { strict: true }), undefined);
  assert.equal(
    normalizeDoi('10.1000/a/..%20', { strict: true, stripTrailingPunct: true }),
    undefined
  );
  assert.equal(
    normalizeDoi('10.1000/a/..%20,', { strict: true, stripTrailingPunct: true }),
    undefined
  );
  assert.equal(
    normalizeDoi('https://doi.org/10.1000/xyz.,;', { strict: true, stripTrailingPunct: true }),
    '10.1000/xyz'
  );
  assert.equal(normalizeDoi('10.1000/xyz.', { strict: true }), '10.1000/xyz.');
  assert.equal(normalizeDoi('10.1000/bad<tag>', { strict: true }), undefined);
  assert.equal(DOI_RE.test('10.48550/arXiv.2309.06180'), true);
});

test('normTitle normalizes NFKC, case, punctuation, and unicode text', () => {
  assert.equal(normTitle('Attention Is All You Need!'), 'attention is all you need');
  assert.equal(normTitle('  Ｆｕｌｌ—Width: 2024  '), 'full width 2024');
  assert.equal(normTitle('大语言模型：评测与分析'), '大语言模型 评测与分析');
  assert.equal(normTitle(undefined), '');
});

test('extractSurname preserves display casing by default and normalizes when requested', () => {
  assert.equal(extractSurname('Ashish Vaswani'), 'Vaswani');
  assert.equal(extractSurname('Vaswani, Ashish'), 'Vaswani');
  assert.equal(extractSurname('Vaswani et al.'), 'Vaswani');
  assert.equal(extractSurname("O'Brien-Smith, Jane"), "O'Brien-Smith");
  assert.equal(extractSurname("O'Brien-Smith, Jane", { normalize: true }), 'obrien-smith');
  assert.equal(extractSurname('García-López, María', { normalize: true }), 'garcía-lópez');
  assert.equal(extractSurname(''), '');
  assert.equal(extractSurname(undefined), '');
});

test('stopwords sets and extendStopwords keep base sets immutable', () => {
  assert.equal(STOPWORDS_EN.has('the'), true);
  assert.equal(STOPWORDS_EN.has('neural'), false);
  assert.equal(STOPWORDS_ACADEMIC.has('the'), true);
  assert.equal(STOPWORDS_ACADEMIC.has('neural'), true);
  assert.equal(STOPWORDS_ACADEMIC.has('clinical'), false);

  const extended = extendStopwords(STOPWORDS_EN, ['adults', 'clinical']);
  assert.equal(extended.has('adults'), true);
  assert.equal(extended.has('the'), true);
  assert.equal(STOPWORDS_EN.has('adults'), false);
});

test('stripJsonFences and parseLlmJson enforce strict vs extractObject modes', () => {
  assert.equal(stripJsonFences('```json\n{"a":1}\n```'), '{"a":1}');
  assert.equal(stripJsonFences('  ```\n[1,2]\n```  '), '[1,2]');

  assert.deepEqual(parseLlmJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseLlmJson('```json\n[1,2]\n```'), [1, 2]);
  assert.equal(parseLlmJson('Here is JSON:\n{"a":1}\nDone.'), undefined);
  assert.deepEqual(parseLlmJson('Here is JSON:\n{"a":1}\nDone.', { extractObject: true }), {
    a: 1
  });
  assert.deepEqual(
    parseLlmJson('```json\n{"code":"```ts\\nx()\\n```"}\n```', { extractObject: true }),
    { code: '```ts\nx()\n```' }
  );
  assert.equal(parseLlmJson('[1,2]', { extractObject: true }), undefined);
  assert.equal(parseLlmJson('```json\n{invalid}\n```'), undefined);
  assert.equal(parseLlmJson('   '), undefined);
});

test('sanitizeEpmcQuery and sanitizeEpmcMesh neutralize query syntax', () => {
  assert.equal(
    sanitizeEpmcQuery('(attention AND "kv cache") OR [foo:bar] || NOT baz'),
    'attention and kv cache or foo bar not baz'
  );
  assert.equal(sanitizeEpmcMesh('  "Deep\\Learning"  '), 'DeepLearning');
});

test('isAbortError matches user cancellation only and never TimeoutError', () => {
  const aborted = new AbortController();
  aborted.abort();
  const active = new AbortController();

  assert.equal(isAbortError(new Error('anything'), aborted.signal), true);
  assert.equal(isAbortError(new ServiceError(499, 'Request canceled.'), active.signal), true);
  assert.equal(isAbortError(new DOMException('Aborted', 'AbortError'), active.signal), true);
  assert.equal(isAbortError(Object.assign(new Error('x'), { name: 'AbortError' })), true);

  assert.equal(isAbortError(new DOMException('Timed out', 'TimeoutError'), active.signal), false);
  assert.equal(isAbortError(new ServiceError(504, 'Timed out'), active.signal), false);
  assert.equal(isAbortError(new Error('Network error'), active.signal), false);
});

test('sleepAbortable resolves cleanly, cleans up abort listeners, and rejects 499 on abort', async () => {
  const ac = new AbortController();
  await sleepAbortable(1, ac.signal);
  // Aborting after normal completion must not throw or leak.
  ac.abort();

  await assert.rejects(
    () => sleepAbortable(50, ac.signal),
    (err: unknown) => err instanceof ServiceError && err.status === 499
  );

  const mid = new AbortController();
  const pending = sleepAbortable(5_000, mid.signal);
  mid.abort();
  await assert.rejects(
    () => pending,
    (err: unknown) => err instanceof ServiceError && err.status === 499
  );
});

test('withAbortTimeout fires TimeoutError on timeout and propagates parent abort', async () => {
  const value = await withAbortTimeout(1_000, async () => 'ok');
  assert.equal(value, 'ok');

  let timedOutReason: unknown;
  await withAbortTimeout(10, signal => {
    return new Promise<void>(resolve => {
      signal.addEventListener(
        'abort',
        () => {
          timedOutReason = signal.reason;
          resolve();
        },
        { once: true }
      );
    });
  });
  assert.equal(timedOutReason instanceof Error && timedOutReason.name === 'TimeoutError', true);

  const parent = new AbortController();
  parent.abort(new Error('user-cancel'));
  let observedAborted = false;
  await withAbortTimeout(
    1_000,
    async signal => {
      observedAborted = signal.aborted;
    },
    parent.signal
  );
  assert.equal(observedAborted, true);
});

test('readBoundedBytes rejects overflow while readTruncatedText truncates cleanly', async () => {
  const ok = await readBoundedBytes(new Response('hello'), 10);
  assert.equal(ok.toString('utf8'), 'hello');

  await assert.rejects(
    () =>
      readBoundedBytes(
        new Request('http://127.0.0.1/upload', {
          method: 'POST',
          headers: { 'content-length': '100' },
          body: 'tiny'
        }),
        10,
        {
          checkContentLength: true,
          overflowError: () => new ServiceError(413, 'Too big')
        }
      ),
    (err: unknown) => err instanceof ServiceError && err.status === 413
  );

  await assert.rejects(() => readBoundedBytes(new Response('0123456789'), 4), /size limit/i);

  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      controller.enqueue(enc.encode('abcde'));
      controller.enqueue(enc.encode('fghij'));
      controller.enqueue(enc.encode('klmno'));
    },
    cancel() {
      canceled = true;
    }
  });
  const truncated = await readTruncatedText(new Response(stream), 7);
  assert.equal(truncated, 'abcdefg');
  assert.equal(canceled, true);

  const emptyText = await readTruncatedText(new Response(null), 10);
  assert.equal(emptyText, '');
});
