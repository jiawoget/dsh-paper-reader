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
import { outlineErrorPresentation } from '../src/reader/contents.js';
import { resourceErrorText } from '../src/reader/doc-resources-panel.js';
import {
  isZoteroConnectionError,
  message,
  zoteroBrowseProblem,
  zoteroStatusText
} from '../src/reader/error-messages.js';
import { readOutlinePages } from '../src/reader/pdf/outline.js';
import { isAbortError } from '../src/reader/research/paper-intake.js';
import {
  clearLocalTranslationFailure,
  recordLocalTranslationError
} from '../src/reader/translation-recovery.js';
import { translateLocally } from '../src/server/local-translation.js';
import type { Settings } from '../src/shared/types.js';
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

function withNavigatorLanguage<T>(lang: string, run: () => T): T {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { language: lang }
  });
  try {
    return run();
  } finally {
    if (prev) {
      Object.defineProperty(globalThis, 'navigator', prev);
    } else {
      delete (globalThis as { navigator?: unknown }).navigator;
    }
  }
}

test('frontend error localization and recovery branch purely on typed ErrorCode regardless of English prose', () => {
  withNavigatorLanguage('zh-CN', () => {
    const httpErr = new AppError(502, 'Rewritten upstream failure.', {
      code: 'RESOURCE_HTTP_ERROR',
      data: { httpStatus: 429 }
    });
    assert.equal(message(httpErr), '网站返回 HTTP 429。可以打开原网页，再用浏览器扩展阅读。');
    assert.equal(
      message(new AppError(400, 'Completely different prose', { code: 'RESOURCE_INVALID_URL' })),
      '请输入有效的 http 或 https 网页地址。'
    );
    assert.equal(
      message(new AppError(502, 'Completely different prose', { code: 'TRANSLATION_INCOMPLETE' })),
      '本页译文未覆盖全部段落，请点击重试继续。'
    );
    assert.equal(
      message(new Error('The website returned HTTP 503.')),
      'The website returned HTTP 503.'
    );
    assert.equal(message(new TypeError('Failed to fetch')), '网络连接失败，请检查服务是否运行。');
    assert.equal(message(new DOMException('aborted', 'AbortError')), '请求已取消。');

    assert.equal(
      zoteroStatusText({ detail: 'Rewritten desktop message', code: 'ZOTERO_DESKTOP_OFFLINE' }),
      '请在这台电脑上打开 Zotero，再重新测试连接。'
    );
    assert.equal(
      zoteroStatusText({ detail: 'Open Zotero on this computer.' }),
      'Open Zotero on this computer.'
    );
    assert.equal(
      zoteroStatusText({ detail: 'Desktop library connected · filing authorized' }),
      '已连接本机 Zotero · 已授权写入'
    );

    assert.equal(
      zoteroBrowseProblem(
        new AppError(503, 'Rewritten offline text', { code: 'ZOTERO_DESKTOP_OFFLINE' })
      ),
      '请在这台电脑上打开 Zotero 后重新连接。'
    );
    assert.equal(
      zoteroBrowseProblem(
        new AppError(409, 'Rewritten conflict text', { code: 'ZOTERO_CONFLICT' })
      ),
      'Zotero 资料库已切换。请刷新后重新选择文献。'
    );
    assert.equal(
      zoteroBrowseProblem({ detail: 'Rewritten disabled API', code: 'ZOTERO_LOCAL_API_DISABLED' }),
      '请在 Zotero 的「设置 → 高级」中允许其他应用与 Zotero 通信后重新连接。'
    );
    assert.equal(
      isZoteroConnectionError(new AppError(503, 'Anything', { code: 'ZOTERO_DESKTOP_OFFLINE' })),
      true
    );
    assert.equal(isZoteroConnectionError(new Error('Open Zotero on this computer')), false);

    assert.deepEqual(
      outlineErrorPresentation(
        new AppError(503, 'Rewritten auth error', { code: 'LLM_AUTH_FAILED' })
      ),
      { detail: '连接 AI 模型后即可生成目录。', showConnectModel: true }
    );
    assert.deepEqual(
      outlineErrorPresentation(
        new AppError(502, 'Rewritten bad outline', { code: 'OUTLINE_INVALID' })
      ),
      { detail: '模型未能生成可定位到原文的目录。请重试。', showConnectModel: false }
    );
    assert.deepEqual(
      outlineErrorPresentation(
        new AppError(400, 'Rewritten huge PDF', { code: 'RESOURCE_TOO_LARGE' })
      ),
      { detail: '这份 PDF 页数过多，请分卷后生成目录。', showConnectModel: false }
    );
    assert.deepEqual(outlineErrorPresentation(new Error('Connect a DSH model first.')), {
      detail: 'Connect a DSH model first.',
      showConnectModel: false
    });

    assert.equal(
      resourceErrorText(new AppError(400, 'Rewritten bad url', { code: 'RESOURCE_INVALID_URL' })),
      '请输入有效的 http 或 https 链接。'
    );
    assert.equal(
      resourceErrorText(
        new AppError(400, 'Rewritten missing target', { code: 'RESOURCE_TARGET_REQUIRED' })
      ),
      '请输入链接或选择一个本地文档。'
    );
    assert.equal(
      resourceErrorText(new Error('Provide a valid HTTP(S) URL.')),
      'Provide a valid HTTP(S) URL.'
    );
  });

  withNavigatorLanguage('en-US', () => {
    assert.equal(
      zoteroBrowseProblem(
        new AppError(503, 'Rewritten offline text', { code: 'ZOTERO_DESKTOP_OFFLINE' })
      ),
      'Open Zotero on this computer, then reconnect.'
    );
    assert.deepEqual(
      outlineErrorPresentation(
        new AppError(503, 'Rewritten no model', { code: 'LLM_NOT_CONFIGURED' })
      ),
      { detail: 'Connect an AI model to generate contents.', showConnectModel: true }
    );
    assert.deepEqual(
      outlineErrorPresentation(
        new AppError(400, 'Rewritten huge PDF', { code: 'RESOURCE_TOO_LARGE' })
      ),
      {
        detail: 'Split this PDF into smaller volumes to generate contents.',
        showConnectModel: false
      }
    );
    assert.equal(
      isAbortError(new AppError(499, 'Rewritten stop', { code: 'REQUEST_ABORTED' })),
      true
    );
    assert.equal(isAbortError(new DOMException('Stopped', 'AbortError')), true);
    assert.equal(isAbortError(new Error('Request canceled.')), false);
  });

  const localSettings = {
    aiMode: 'unconfigured',
    baseUrl: '',
    model: '',
    hasApiKey: false,
    localTranslationAvailable: true
  } as Settings;
  clearLocalTranslationFailure();
  assert.equal(
    recordLocalTranslationError(
      new Error('The local translation model could not load.'),
      localSettings,
      'Simplified Chinese'
    ),
    undefined
  );
  assert.equal(
    recordLocalTranslationError(
      new AppError(503, 'Rewritten weights text', { code: 'LOCAL_TRANSLATION_MISSING_WEIGHTS' }),
      localSettings,
      'Simplified Chinese'
    )?.kind,
    'missing_weights'
  );
  clearLocalTranslationFailure();
});

test('readOutlinePages throws typed RESOURCE_TOO_LARGE when page count exceeds budget', async () => {
  await assert.rejects(
    readOutlinePages({
      numPages: 500_000,
      getPage: async () => {
        throw new Error('should not be called');
      }
    }),
    err => err instanceof AppError && getErrorCode(err) === 'RESOURCE_TOO_LARGE'
  );
});
