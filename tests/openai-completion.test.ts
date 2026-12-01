import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { completeOpenAi } from '../src/server/openai-completion.js';
import { initialSettings, ServiceError } from '../src/server/service-types.js';
import { createServices } from '../src/server/services.js';
import { getErrorCode } from '../src/shared/errors.js';

async function startServer(t: TestContext, handler: RequestListener): Promise<number> {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      )
  );
  const host = server.address();
  assert.ok(host && typeof host === 'object');
  return host.port;
}

function sseResponse(lines: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(line));
      }
      controller.close();
    }
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

test('OpenAI-compatible SSE streams incremental tokens, handles usage-only chunks without choices, and honors mid-stream abort', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-openai-sse-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let mode: 'stream' | 'abort' = 'stream';
  let seenBody: Record<string, unknown> | undefined;
  const port = await startServer(t, async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer TEST-SSE-KEY');
    const chunks: Buffer[] = [];
    for await (const c of req) {
      chunks.push(Buffer.from(c));
    }
    seenBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    const sendChunk = (payload: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    if (mode === 'stream') {
      sendChunk({
        choices: [{ delta: { role: 'assistant', content: 'First ' }, finish_reason: null }]
      });
      await new Promise(resolve => setTimeout(resolve, 10));
      sendChunk({ choices: [{ delta: { content: 'second token.' }, finish_reason: null }] });
      sendChunk({ choices: [{ delta: {}, finish_reason: 'stop' }] });
      sendChunk({ id: 'u', usage: { total_tokens: 10 } });
      res.end('data: [DONE]\n\n');
      return;
    }
    sendChunk({ choices: [{ delta: { content: 'Partial ' }, finish_reason: null }] });
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        sendChunk({
          choices: [{ delta: { content: 'should not arrive' }, finish_reason: 'stop' }]
        });
        res.end('data: [DONE]\n\n');
      }
    }, 500);
    req.on('close', () => clearTimeout(timer));
  });

  const act = createServices({ root });
  await act('settings.save', {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'TEST-SSE-KEY',
    model: 'stream-model'
  });

  const deltas: string[] = [];
  const res = await act(
    'ai',
    { mode: 'explain', text: 'KV cache', context: 'PagedAttention' },
    { onDelta: chunk => deltas.push(chunk) }
  );
  assert.deepEqual(res, { text: 'First second token.' });
  assert.deepEqual(deltas, ['First ', 'second token.']);
  assert.equal(seenBody?.stream, true);
  assert.equal(seenBody?.thinking, undefined);

  mode = 'abort';
  const controller = new AbortController();
  const partial: string[] = [];
  await assert.rejects(
    act(
      'ai',
      { mode: 'explain', text: 'KV cache', context: 'PagedAttention' },
      {
        signal: controller.signal,
        onDelta: chunk => {
          partial.push(chunk);
          controller.abort();
        }
      }
    ),
    err =>
      err instanceof ServiceError && err.status === 499 && getErrorCode(err) === 'REQUEST_ABORTED'
  );
  assert.deepEqual(partial, ['Partial ']);
});

test('OpenAI transport rejects HTTP 302 redirects and enforces SSE answer-length and raw wire-byte caps', async t => {
  const port = await startServer(t, (_req, res) => {
    res.writeHead(302, { location: 'http://127.0.0.1:1/redirected' });
    res.end();
  });
  const loopbackSettings = {
    ...initialSettings,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'redirect-test'
  };
  await assert.rejects(
    completeOpenAi(loopbackSettings, globalThis.fetch, 'sys', '{}', { maxAnswerLength: 1024 }),
    err =>
      err instanceof ServiceError &&
      err.status === 502 &&
      getErrorCode(err) === 'PROVIDER_UNREACHABLE'
  );

  // Answer length cap on SSE delta content.
  await assert.rejects(
    completeOpenAi(
      loopbackSettings,
      async () =>
        sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'a'.repeat(40) }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'b'.repeat(40) }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n'
        ]),
      'sys',
      '{}',
      { maxAnswerLength: 50 }
    ),
    err => err instanceof ServiceError && err.status === 502
  );

  // Raw wire-byte cap catches oversized keepalives / reasoning_content before LineDecoder buffers unbounded bytes.
  await assert.rejects(
    completeOpenAi(
      loopbackSettings,
      async () =>
        sseResponse([
          `: ${'keepalive '.repeat(200)}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'r'.repeat(2000), content: 'ok' }, finish_reason: 'stop' }] })}\n\n`,
          'data: [DONE]\n\n'
        ]),
      'sys',
      '{}',
      { maxAnswerLength: 1024, maxJsonBytes: 512 }
    ),
    err => err instanceof ServiceError && err.status === 502
  );
});

test('OpenAI transport maps typed LLM error codes and never injects DeepSeek host hardcodes', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'reader-openai-errors-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let seenBody: Record<string, unknown> | undefined;
  let failureMode: 'ok' | '401' | '429' | 'timeout' | 'network' = 'ok';
  const act = createServices({
    root,
    fetchImpl: async (_url, init) => {
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (failureMode === '401') {
        return new Response('Unauthorized', { status: 401 });
      }
      if (failureMode === '429') {
        return new Response('Rate limited', { status: 429 });
      }
      if (failureMode === 'timeout') {
        throw Object.assign(new Error('Request timed out'), { name: 'TimeoutError' });
      }
      if (failureMode === 'network') {
        throw new Error('ECONNREFUSED');
      }
      return Response.json({
        choices: [{ message: { content: 'Clean reply' }, finish_reason: 'stop' }]
      });
    }
  });
  await act('settings.save', {
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'DS-KEY',
    model: 'deepseek-chat'
  });
  assert.deepEqual(await act('ai', { mode: 'explain', text: 'test' }), { text: 'Clean reply' });
  assert.equal(seenBody?.stream, true);
  assert.equal(seenBody?.thinking, undefined);
  for (const [nextMode, code] of [
    ['401', 'LLM_AUTH_FAILED'],
    ['429', 'LLM_RATE_LIMITED'],
    ['timeout', 'LLM_TIMEOUT'],
    ['network', 'PROVIDER_UNREACHABLE']
  ] as const) {
    failureMode = nextMode;
    await assert.rejects(
      act('ai', { mode: 'explain', text: 'test' }),
      err => getErrorCode(err) === code
    );
  }
});
