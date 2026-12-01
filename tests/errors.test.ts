import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AppError,
  ERROR_CODES,
  errorFromEnvelope,
  getErrorCode,
  isErrorCode
} from '../src/shared/errors.js';
import { askWorker, errorReply } from '../src/extension/protocol.js';
import { translateLocally } from '../src/server/local-translation.js';
import { providerFailure, send } from '../src/server/provider-http.js';
import { publicResource } from '../src/server/public-resource.js';
import { createServices } from '../src/server/services.js';
import { mountPluginRoutes } from './helpers/fixtures.js';

function tempRoot(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'paper-reader-errors-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('AppError, isErrorCode, getErrorCode, and errorFromEnvelope handle typed and untyped errors', () => {
  const err = new AppError(403, 'Denied', {
    code: ERROR_CODES.LLM_AUTH_FAILED,
    diagnostic: { kind: 'missing_weights' },
    data: { httpStatus: 403 }
  });
  assert.ok(err instanceof Error);
  assert.ok(err instanceof AppError);
  assert.equal(err.status, 403);
  assert.equal(err.code, 'LLM_AUTH_FAILED');
  assert.equal(getErrorCode(err), 'LLM_AUTH_FAILED');
  assert.deepEqual(err.data, { httpStatus: 403 });

  assert.equal(isErrorCode('ZOTERO_CONFLICT'), true);
  assert.equal(isErrorCode('NOT_A_REAL_CODE'), false);
  assert.equal(isErrorCode(null), false);
  assert.equal(getErrorCode(new Error('plain')), undefined);
  assert.equal(getErrorCode({ code: 'UNKNOWN_CODE' }), undefined);
  assert.equal(getErrorCode(null), undefined);

  const fromValid = errorFromEnvelope(502, 'Upstream 503', {
    error: 'Upstream 503',
    code: 'RESOURCE_HTTP_ERROR',
    data: { httpStatus: 503 },
    diagnostic: { detail: 'x' }
  });
  assert.equal(fromValid.status, 502);
  assert.equal(getErrorCode(fromValid), 'RESOURCE_HTTP_ERROR');
  assert.deepEqual(fromValid.data, { httpStatus: 503 });
  assert.deepEqual(fromValid.diagnostic, { detail: 'x' });

  const fromUnknown = errorFromEnvelope(400, 'Bad', {
    code: 'BOGUS',
    data: { safe: 1, nested: { secret: 'nope' } }
  });
  assert.equal(getErrorCode(fromUnknown), undefined);
  assert.deepEqual(fromUnknown.data, { safe: 1 });
  assert.equal(errorFromEnvelope(400, 'Bad', { data: ['not-object'] }).data, undefined);
});

test('extension errorReply and askWorker preserve typed ErrorCode across message round-trip', async t => {
  const reply = errorReply(
    new AppError(403, 'Model service denied access.', { code: 'LLM_AUTH_FAILED' })
  );
  assert.deepEqual(reply, {
    ok: false,
    error: 'Model service denied access.',
    code: 'LLM_AUTH_FAILED'
  });
  assert.deepEqual(errorReply(new Error('Plain failure')), {
    ok: false,
    error: 'Plain failure'
  });

  const prevChrome = (globalThis as { chrome?: unknown }).chrome;
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: { sendMessage: async () => reply }
  };
  t.after(() => {
    if (prevChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome;
    } else {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });
  await assert.rejects(
    askWorker({ type: 'action', op: 'ai', payload: { mode: 'explain', text: 'x', context: '' } }),
    err =>
      err instanceof AppError &&
      err.message === 'Model service denied access.' &&
      getErrorCode(err) === 'LLM_AUTH_FAILED'
  );
});

test('HTTP JSON and NDJSON routes serialize { error, code, diagnostic } envelopes while preserving status and messages', async t => {
  const root = tempRoot(t);
  const routes = mountPluginRoutes(t, root);
  const action = routes.get('/api/paper-reader/action')!;
  const importPdf = routes.get('/api/paper-reader/import-pdf')!;

  const badDoc = await action(
    new Request('http://dsh.internal/api/paper-reader/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'library.get', payload: { id: 'bad-id' } })
    })
  );
  assert.equal(badDoc.status, 404);
  assert.deepEqual(await badDoc.json(), {
    error: 'Invalid document ID.',
    code: 'DOC_NOT_FOUND'
  });

  const malformed = await action(
    new Request('http://dsh.internal/api/paper-reader/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json'
    })
  );
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    error: 'Invalid request format.',
    code: 'INVALID_INPUT'
  });

  const notPdf = await importPdf(
    new Request('http://dsh.internal/api/paper-reader/import-pdf', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello'
    })
  );
  assert.equal(notPdf.status, 415);
  assert.deepEqual(await notPdf.json(), {
    error: 'Choose a PDF file.',
    code: 'PDF_INVALID'
  });

  const streamRes = await action(
    new Request('http://dsh.internal/api/paper-reader/action', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/x-ndjson'
      },
      body: JSON.stringify({
        op: 'ai',
        payload: { mode: 'explain', text: 'Attention is all you need.' }
      })
    })
  );
  assert.equal(streamRes.status, 200);
  const lines = (await streamRes.text()).trim().split('\n');
  const frame = JSON.parse(lines[0]) as { error?: string; code?: string; status?: number };
  assert.equal(frame.code, 'LLM_NOT_CONFIGURED');
  assert.equal(frame.status, 503);
  assert.match(frame.error ?? '', /Connect a DSH model/);
  const rehydrated = errorFromEnvelope(frame.status ?? streamRes.status, frame.error ?? '', frame);
  assert.equal(rehydrated.status, 503);
  assert.equal(getErrorCode(rehydrated), 'LLM_NOT_CONFIGURED');
});

test('server services emit typed ErrorCode for Zotero, LLM, resource, doc, and local translation failures', async t => {
  const root = tempRoot(t);
  const offlineServices = createServices({
    root,
    fetchImpl: () => Promise.reject(new Error('ECONNREFUSED'))
  });

  await assert.rejects(
    offlineServices('zotero.collections', {}),
    err => getErrorCode(err) === 'ZOTERO_DESKTOP_OFFLINE'
  );
  const desktopStatus = await offlineServices('zotero.status', { zoteroMode: 'desktop' });
  assert.equal(desktopStatus.connected, false);
  assert.equal(desktopStatus.code, 'ZOTERO_DESKTOP_OFFLINE');

  const unconfiguredWeb = await offlineServices('zotero.status', { zoteroMode: 'web' });
  assert.equal(unconfiguredWeb.connected, false);
  assert.equal(unconfiguredWeb.code, 'ZOTERO_NOT_CONFIGURED');

  const disabledApiServices = createServices({
    root,
    fetchImpl: async () => new Response('Forbidden', { status: 403 })
  });
  await assert.rejects(
    disabledApiServices('zotero.collections', {}),
    err => getErrorCode(err) === 'ZOTERO_LOCAL_API_DISABLED'
  );

  await offlineServices('settings.save', { zoteroMode: 'web', zoteroLibraryId: '42' });
  const webAuthServices = createServices({
    root,
    fetchImpl: async () => new Response('Forbidden', { status: 403 })
  });
  await assert.rejects(
    webAuthServices('zotero.collections', {}),
    err => getErrorCode(err) === 'ZOTERO_AUTH_REQUIRED'
  );
  await assert.rejects(
    webAuthServices('zotero.collections', { library: '/users/999' }),
    err => getErrorCode(err) === 'ZOTERO_CONFLICT'
  );

  await assert.rejects(
    offlineServices('ai', { mode: 'explain', text: 'PagedAttention' }),
    err => getErrorCode(err) === 'LLM_NOT_CONFIGURED'
  );
  assert.equal(getErrorCode(providerFailure('Model service', 401)), 'LLM_AUTH_FAILED');
  assert.equal(getErrorCode(providerFailure('Model service', 429)), 'LLM_RATE_LIMITED');
  assert.equal(getErrorCode(providerFailure('Zotero', 403)), 'ZOTERO_AUTH_FAILED');
  assert.equal(getErrorCode(providerFailure('Zotero', 412)), 'ZOTERO_CONFLICT');
  await assert.rejects(
    send(
      () => Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
      'https://api.example/v1',
      {},
      'Model service',
      100
    ),
    err => getErrorCode(err) === 'LLM_TIMEOUT'
  );

  await assert.rejects(
    offlineServices('library.delete', { docId: 'pagedattention' }),
    err => getErrorCode(err) === 'DOC_PROTECTED'
  );
  await assert.rejects(
    offlineServices('doc.resources.add', { docId: 'pagedattention' }),
    err => getErrorCode(err) === 'RESOURCE_TARGET_REQUIRED'
  );
  await assert.rejects(
    offlineServices('doc.resources.add', { docId: 'pagedattention', url: 'ftp://bad.example' }),
    err => getErrorCode(err) === 'RESOURCE_INVALID_URL'
  );
  await assert.rejects(
    offlineServices('web.import', { url: 'https://example.org/empty', paragraphs: [] }),
    err => getErrorCode(err) === 'RESOURCE_UNREADABLE'
  );
  await assert.rejects(
    publicResource('http://127.0.0.1/private', 'document'),
    err => getErrorCode(err) === 'RESOURCE_FORBIDDEN_ORIGIN'
  );

  const missingWeightsDir = path.join(root, 'missing-mt-weights');
  await assert.rejects(
    translateLocally([{ id: 'p1', text: 'Hello' }], missingWeightsDir),
    err =>
      err instanceof AppError &&
      err.status === 503 &&
      getErrorCode(err) === 'LOCAL_TRANSLATION_MISSING_WEIGHTS' &&
      typeof err.diagnostic === 'object' &&
      err.diagnostic !== null &&
      (err.diagnostic as { kind?: unknown }).kind === 'missing_weights'
  );
});
