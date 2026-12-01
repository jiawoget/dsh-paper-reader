import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { registerPaperReaderTools, type HostToolDefinition } from '../../src/server/host-tools.js';
import { Library } from '../../src/server/library.js';
import { ReaderStore } from '../../src/server/reader-store.js';
import { ensureResearchSchema } from '../../src/server/research-store.js';
import { createServices, type ServiceOptions } from '../../src/server/services.js';

interface CleanupScope {
  after(fn: () => Promise<void>): void;
}

const cleanupStacks = new WeakMap<CleanupScope, Array<() => unknown>>();

export function onCleanup(t: CleanupScope, fn: () => unknown): void {
  let stack = cleanupStacks.get(t);
  if (!stack) {
    const hooks: Array<() => unknown> = [];
    stack = hooks;
    cleanupStacks.set(t, hooks);
    // WHY: node:test executes t.after hooks in FIFO order; draining one stack in reverse guarantees strict LIFO teardown (close DB/server/browser before rmSync).
    t.after(async () => {
      let firstError: unknown;
      let failed = false;
      for (let i = hooks.length - 1; i >= 0; i--) {
        try {
          await hooks[i]();
        } catch (err) {
          if (!failed) {
            failed = true;
            firstError = err;
          }
        }
      }
      if (failed) {
        throw firstError;
      }
    });
  }
  stack.push(fn);
}

export function createTempDir(t: TestContext, prefix = 'paper-reader-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  // WHY: Retry recursive removal to prevent transient Linux CI ENOTEMPTY races from SQLite WAL handles.
  onCleanup(t, () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

export function withEnv(t: TestContext, key: string, value: string | undefined): void {
  const prev = process.env[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
  onCleanup(t, () => {
    if (prev === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = prev;
    }
  });
}

export interface TestEnvOptions extends Omit<ServiceOptions, 'root' | 'library' | 'store'> {
  prefix?: string;
  vault?: boolean;
}

export function createTestEnv(t: TestContext, opts: TestEnvOptions = {}) {
  const { prefix = 'paper-reader-test-', vault = false, ...serviceOpts } = opts;
  const root = createTempDir(t, prefix);
  const store = new ReaderStore(root);
  onCleanup(t, () => store.close());
  const library = new Library(
    root,
    serviceOpts.readResource,
    id => store.deleteDocument(id),
    store
  );
  const act = createServices({ root, ...serviceOpts, library, store });
  const vaultPath = vault ? path.join(root, 'vault') : '';
  if (vaultPath) {
    mkdirSync(vaultPath, { recursive: true });
  }
  return { root, store, library, act, vaultPath };
}

function closeIfOpen(db: DatabaseSync): void {
  if (db.isOpen) {
    db.close();
  }
}

export function openDb(
  t: TestContext,
  root: string,
  options?: { readOnly?: boolean }
): DatabaseSync {
  const dbPath = path.join(root, 'reader.sqlite');
  const db = options ? new DatabaseSync(dbPath, options) : new DatabaseSync(dbPath);
  onCleanup(t, () => closeIfOpen(db));
  return db;
}

export function createMemoryResearchDb(t: TestContext): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  onCleanup(t, () => closeIfOpen(db));
  ensureResearchSchema(db);
  return db;
}

export function requestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

export function countRows(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): number {
  const row = db.prepare(sql).get(...params) as { n: number };
  return Number(row.n);
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });
}

export function hasHttpStatus(status: number): (err: unknown) => boolean {
  return err =>
    err instanceof Error && 'status' in err && (err as { status: number }).status === status;
}

export function miniPdf(label = 'test'): Buffer {
  return Buffer.from(`%PDF-1.7\n${label}`);
}

export function openAiCompletionResponse(content: string): Response {
  return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
}

export function openAiSystemFetch(
  onSystem: (
    system: string,
    payload: { messages: { role: string; content: string }[] }
  ) => string | Promise<string>
): typeof fetch {
  return async (_url, init) => {
    const payload = JSON.parse(String(init?.body)) as {
      messages: { role: string; content: string }[];
    };
    const system = payload.messages.find(m => m.role === 'system')?.content ?? '';
    return openAiCompletionResponse(await onSystem(system, payload));
  };
}

export function mockGlobalFetch(t: TestContext, impl: typeof fetch): void {
  const prev = globalThis.fetch;
  globalThis.fetch = impl;
  onCleanup(t, () => {
    globalThis.fetch = prev;
  });
}

export async function startLoopbackServer(
  t: TestContext,
  handler: RequestListener
): Promise<{ port: number; origin: string }> {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onCleanup(
    t,
    () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close(error => (error ? reject(error) : resolve()));
      })
  );
  const host = server.address();
  assert.ok(host && typeof host === 'object');
  return { port: host.port, origin: `http://127.0.0.1:${host.port}` };
}

export function postPluginAction(
  routes: Map<string, (req: Request) => Promise<Response>>,
  op: string,
  payload: Record<string, unknown>,
  headers?: Record<string, string>
): Promise<Response> {
  return routes.get('/api/paper-reader/action')!(
    new Request('http://dsh.internal/api/paper-reader/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ op, payload })
    })
  );
}

export interface MockStreamRequest {
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  system: string;
  messages: { content: { text?: string }[] }[];
  signal: AbortSignal;
}

export type MockStreamEvent = { type: string; text?: string; reason?: { kind: string } };

export interface MockLlmHostOptions {
  providerId?: string;
  models?: Array<Record<string, unknown>>;
  resolveModelInfo?: (provider: string, id: string) => Promise<Record<string, unknown> | undefined>;
}

export async function waitForAbort(signal?: AbortSignal): Promise<never> {
  if (signal?.aborted) {
    throw new Error('aborted');
  }
  return new Promise((_, reject) =>
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  );
}

export async function* yieldText(text: string): AsyncGenerator<MockStreamEvent> {
  yield { type: 'text-delta', text };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

export function bindHostTools(
  root: string,
  library: Library,
  opts?: { fetchFn?: typeof fetch; nowYear?: number }
): Map<string, HostToolDefinition> {
  const tools = new Map<string, HostToolDefinition>();
  registerPaperReaderTools(
    {
      inject(_s, setup) {
        setup({
          tools: {
            register(def) {
              tools.set(def.name, def);
              return () => {};
            }
          }
        });
      }
    },
    { root, library, fetchFn: opts?.fetchFn, nowYear: opts?.nowYear }
  );
  return tools;
}

export function makeStreamLlmHost(
  handler: (
    sys: string,
    payload: Record<string, unknown>,
    signal: AbortSignal,
    req: MockStreamRequest
  ) => AsyncIterable<MockStreamEvent>,
  opts: MockLlmHostOptions = {}
) {
  const providerId = opts.providerId ?? 'test-provider';
  const models = opts.models ?? [
    { id: 'test-model', name: 'Test Model', inputModalities: ['text'] }
  ];
  return {
    llm: {
      listProviders: () => [{ id: providerId }],
      listModels: async () => models,
      ...(opts.resolveModelInfo ? { resolveModelInfo: opts.resolveModelInfo } : {}),
      stream: (req: MockStreamRequest) =>
        handler(
          req.system,
          JSON.parse(req.messages[0]?.content[0]?.text || '{}') as Record<string, unknown>,
          req.signal,
          req
        )
    }
  };
}
