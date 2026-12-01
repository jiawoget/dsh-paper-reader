import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import type { Page } from '@playwright/test';
import { action, isRecord } from './reader.js';

interface JsonReply {
  status: number;
  value?: unknown;
  headers?: Record<string, string>;
}
type JsonHandler = (request: IncomingMessage, url: URL, body: unknown) => JsonReply;

export async function startJsonFixture(handle: JsonHandler) {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const input: Buffer[] = [];
      for await (const chunk of req) {
        input.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const raw = Buffer.concat(input).toString('utf8');
      const body: unknown = raw ? JSON.parse(raw) : undefined;
      const reply = handle(req, new URL(req.url ?? '/', 'http://localhost'), body);
      res.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers });
      res.end(reply.value === undefined ? undefined : JSON.stringify(reply.value));
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Test fixture did not bind a loopback port.');
  }
  return {
    origin: 'http://127.0.0.1:' + address.port,
    close: () => closeServer(server)
  };
}

export function closeServer(server: Server): Promise<void> {
  return new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

export function countRows(db: DatabaseSync, sql: string, ...params: (string | number)[]): number {
  return Number((db.prepare(sql).get(...params) as { n: number }).n);
}

export function assertZeroSqliteRows(dbPath: string, docId: string): void {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const prefix = docId + '\u001f';
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM documents WHERE id=?', docId),
      0,
      'documents must have 0 rows'
    );
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM doc_web_content WHERE doc_id=?', docId),
      0,
      'doc_web_content must have 0 rows'
    );
    for (const table of [
      'entries',
      'annotations',
      'chat_exchanges',
      'book_positions',
      'pdf_outlines',
      'article_captures',
      'doc_pages',
      'doc_pages_fts'
    ]) {
      assert.equal(
        countRows(db, `SELECT COUNT(*) AS n FROM ${table} WHERE docId=?`, docId),
        0,
        `${table} must have 0 rows`
      );
    }
    for (const table of ['notebook_documents', 'notebook_vaults', 'notebooks']) {
      assert.equal(
        countRows(
          db,
          `SELECT COUNT(*) AS n FROM ${table} WHERE docId=? OR substr(docId,1,?)=?`,
          docId,
          prefix.length,
          prefix
        ),
        0,
        `${table} must have 0 rows`
      );
    }
    assert.equal(
      countRows(db, 'SELECT COUNT(*) AS n FROM citations WHERE identity=?', 'document/' + docId),
      0,
      'citations must have 0 rows'
    );
  } finally {
    db.close();
  }
}

export function snapshotDocSqliteCounts(
  dbPath: string,
  docId: string
): { entries: number; annotations: number; chats: number; notebooks: number } {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return {
      entries: countRows(db, 'SELECT COUNT(*) AS n FROM entries WHERE docId=?', docId),
      annotations: countRows(db, 'SELECT COUNT(*) AS n FROM annotations WHERE docId=?', docId),
      chats: countRows(db, 'SELECT COUNT(*) AS n FROM chat_exchanges WHERE docId=?', docId),
      notebooks: countRows(db, 'SELECT COUNT(*) AS n FROM notebook_documents WHERE docId=?', docId)
    };
  } finally {
    db.close();
  }
}

export async function startCompositePublisher(
  openStaxOrigin: string,
  articles: Map<string, string>
) {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const html = articles.get(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
    if (html) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
      return;
    }
    const target = new URL(req.url ?? '/', openStaxOrigin);
    const proxy = httpRequest(
      target,
      { method: req.method, headers: { ...req.headers, host: target.host } },
      up => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      }
    );
    proxy.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502).end();
      }
    });
    req.pipe(proxy);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return { origin: `http://127.0.0.1:${addr.port}`, close: () => closeServer(server) };
}

export async function startRichZoteroFixture(options?: {
  libraryId?: string;
  collectionName?: string;
  includePartial?: boolean;
}) {
  const credential = randomUUID();
  const libraryId = options?.libraryId ?? '884442';
  const collectionKey = 'CITECL42';
  const richItem = {
    key: 'RICHZT42',
    version: 3,
    links: { alternate: { href: `https://www.zotero.org/groups/${libraryId}/items/RICHZT42` } },
    meta: { creatorSummary: 'Ada Lovelace and Charles Babbage' },
    data: {
      itemType: 'journalArticle',
      title: 'Analytical Engine Memory Tables',
      date: '2024-05-10',
      DOI: '10.1000/zotero.2024.42',
      url: 'https://journal.example.org/analytical-engine',
      collections: [collectionKey]
    }
  };
  const partialItem = {
    key: 'PARTZT33',
    version: 4,
    links: { alternate: { href: `https://www.zotero.org/groups/${libraryId}/items/PARTZT33` } },
    meta: { creatorSummary: 'Grace Hopper' },
    data: {
      itemType: 'journalArticle',
      title: 'Zotero Refined Title Without DOI',
      date: '2025',
      DOI: '',
      url: '',
      collections: [collectionKey]
    }
  };
  const items = options?.includePartial ? [richItem, partialItem] : [richItem];
  const byKey = new Map(items.map(item => [item.key, item]));
  const server = await startJsonFixture((req, url) => {
    if (req.headers['zotero-api-key'] !== credential || req.headers['zotero-api-version'] !== '3') {
      return { status: 403 };
    }
    const base = '/groups/' + libraryId;
    if (url.pathname === base + '/collections') {
      return {
        status: 200,
        headers: { 'Total-Results': '1' },
        value: [
          {
            key: collectionKey,
            data: { name: options?.collectionName ?? 'Test Refs', parentCollection: false }
          }
        ]
      };
    }
    if (url.pathname === base + '/items/top') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const matched = q ? items.filter(item => item.data.title.toLowerCase().includes(q)) : items;
      return { status: 200, value: matched.length ? matched : items };
    }
    const itemMatch = new RegExp(`^${base}/items/([A-Z0-9]+)$`).exec(url.pathname);
    return itemMatch && byKey.has(itemMatch[1])
      ? { status: 200, value: byKey.get(itemMatch[1]) }
      : { status: 404 };
  });
  return { ...server, credential, libraryId, richItem, partialItem };
}

interface LlmCall {
  mode: 'blocks' | 'passage' | 'vision' | 'paper-chat';
  target: string;
  hasValidPng: boolean;
  system: string;
}

const DEFAULT_PREFIXES: Record<string, string> = {
  Japanese: '日本語訳: ',
  French: 'Traduction française : ',
  German: 'Deutsche Übersetzung: ',
  Spanish: 'Traducción al español: ',
  Korean: '한국어 번역: ',
  Portuguese: 'Tradução em português: ',
  'Brazilian Portuguese': 'Tradução PT-BR: ',
  Esperanto: 'Esperanta traduko: '
};

function sendCompletion(res: ServerResponse, content: string): void {
  res.writeHead(200, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }]
    })
  );
}

export async function startVersatileLlmFixture(model = 'e2e-llm-fixture') {
  const key = randomUUID();
  const calls: LlmCall[] = [];
  let failNextWith502 = 0;
  let holdNext = false;
  let abortedCount = 0;
  let heldArrived: (() => void) | null = null;
  let releaseHold: (() => void) | null = null;
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(403).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) {
      chunks.push(Buffer.from(c));
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!isRecord(body) || body.model !== model || !Array.isArray(body.messages)) {
      res.writeHead(400).end();
      return;
    }
    if (failNextWith502 > 0) {
      failNextWith502--;
      res
        .writeHead(502, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { message: 'Upstream 502 transient error' } }));
      return;
    }
    const messages = body.messages.filter(isRecord);
    const system = String(messages.find(m => m.role === 'system')?.content ?? '');
    const lastUser = messages.filter(m => m.role === 'user').at(-1)?.content;
    const imgPart = Array.isArray(lastUser)
      ? (lastUser.find(p => isRecord(p) && p.type === 'image_url') as
          { image_url?: { url?: string } } | undefined)
      : undefined;
    const dataUrl = imgPart?.image_url?.url ?? '';
    const hasValidPng =
      dataUrl.startsWith('data:image/png;base64,') &&
      Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64')
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (holdNext) {
      holdNext = false;
      const target = /Use ([^.]+) by default/.exec(system)?.[1]?.trim() ?? 'Unknown';
      calls.push({ mode: hasValidPng ? 'vision' : 'passage', target, hasValidPng, system });
      heldArrived?.();
      heldArrived = null;
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 15_000);
        releaseHold = () => {
          clearTimeout(timer);
          resolve();
        };
        res.once('close', () => {
          if (!res.writableEnded) {
            abortedCount++;
          }
          clearTimeout(timer);
          resolve();
        });
      });
      if (!req.destroyed && !res.writableEnded) {
        sendCompletion(res, 'Released held reply.');
      }
      return;
    }
    const blockMatch = /Translate each passage in full into ([^.]+)\./.exec(system);
    if (blockMatch) {
      const target = blockMatch[1].trim();
      calls.push({ mode: 'blocks', target, hasValidPng: false, system });
      const parsed = JSON.parse(typeof lastUser === 'string' ? lastUser : '') as {
        blocks: { id: string; text: string }[];
      };
      const translations = Object.fromEntries(
        parsed.blocks.map(block => {
          if (target === 'Simplified Chinese') {
            return [block.id, '简体中文译文：分页注意力按需映射逻辑块与物理块。'];
          }
          if (target === 'English') {
            return [block.id, block.text];
          }
          const prefix = DEFAULT_PREFIXES[target] ?? `[${target}] `;
          return [
            block.id,
            prefix + (block.text.length > 84 ? block.text.slice(0, 68) : block.text)
          ];
        })
      );
      sendCompletion(res, JSON.stringify({ translations }));
      return;
    }
    const translateMatch = /Translate into ([^.]+)\./.exec(system);
    const target = (
      translateMatch?.[1] ??
      /Use ([^.]+) by default/.exec(system)?.[1] ??
      'English'
    ).trim();
    const isPaperChat = !translateMatch && /full paper|entire paper|document/i.test(system);
    calls.push({
      mode: hasValidPng ? 'vision' : isPaperChat ? 'paper-chat' : 'passage',
      target,
      hasValidPng,
      system
    });
    const content =
      hasValidPng && target === 'German'
        ? 'Deutsche Antwort: Die Abbildung zeigt die Blockzuordnung.'
        : hasValidPng
          ? '截图解析：块表将逻辑块映射到物理显存块，避免连续分配碎片。'
          : isPaperChat
            ? '全文分析：该方案通过虚拟块表消除键值缓存内部碎片并支持前缀共享。'
            : target === 'German'
              ? 'Deutsche Übersetzung: Der Speicherblock wird dynamisch zugewiesen.'
              : `[${target}] Contextual answer for selected passage.`;
    sendCompletion(res, content);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    key,
    model,
    calls,
    setFailNextWith502: (n: number) => {
      failNextWith502 = n;
    },
    setHoldNext: (v: boolean) => {
      holdNext = v;
    },
    waitForHeldRequest: () =>
      new Promise<void>(resolve => {
        heldArrived = resolve;
      }),
    releaseHeld: () => {
      releaseHold?.();
      releaseHold = null;
    },
    getAbortedCount: () => abortedCount,
    close: () => closeServer(server)
  };
}

type ChatPart = { type: string; text?: string; image_url?: { url: string } };
type ChatEnv = { model: string; messages: { role: string; content: string | ChatPart[] }[] };
type ChatReq = {
  model: string;
  system: string;
  userText: string;
  images: string[];
  allImages: string[];
};
type ChatHandler<T> = (
  req: ChatReq,
  record: (call: T) => void
) => { status: number } | { content: string };

async function startCompletionServer(
  onBody: (req: IncomingMessage, env: ChatEnv) => { status: number } | { content: string },
  opts?: { key?: string; errorStatus?: number; onError?: (e: unknown) => void }
) {
  const server = createServer(async (req, res) => {
    const authFail =
      req.method !== 'POST' ||
      req.url !== '/v1/chat/completions' ||
      req.headers.authorization !== 'Bearer ' + opts?.key;
    if (opts?.key && authFail) {
      return void res.writeHead(403).end();
    }
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) {
        chunks.push(Buffer.from(c));
      }
      const out = onBody(req, JSON.parse(Buffer.concat(chunks).toString('utf8')) as ChatEnv);
      if ('status' in out) {
        res.writeHead(out.status).end();
      } else {
        sendCompletion(res, out.content);
      }
    } catch (e) {
      opts?.onError?.(e);
      res.writeHead(opts?.errorStatus ?? 400).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return { url: `http://127.0.0.1:${addr.port}/v1`, close: () => closeServer(server) };
}

export function sampleBlockZh(text: string): string {
  if (/block tables—the mapping between logical and physical KV blocks/i.test(text)) {
    return '将其划分为物理 KV 块（用于换出的 CPU RAM 亦同，见 §4.5）。KV 块管理器还维护块表，即每个请求的逻辑 KV 块与物理 KV 块映射。每个块表条目记录逻辑块对应的物理块及已填充槽位数。分离逻辑与物理 KV 块使 vLLM 能动态按需增长显存，无需预留。';
  }
  const nums = Array.from(new Set(text.match(/\d+(?:\.\d+)?/g) ?? [])).join(' ');
  return `本段中文译文${nums ? `（${nums}）` : ''}：已翻译内容。`;
}

export function sampleTranslationJson(blocks: readonly { id: string; text: string }[]): string {
  return JSON.stringify({
    translations: Object.fromEntries(blocks.map(b => [b.id, sampleBlockZh(b.text)]))
  });
}

export function tryReplySampleTranslation(
  res: ServerResponse,
  rawContent: unknown,
  fallback?: string
): boolean {
  if (typeof rawContent !== 'string' || !rawContent.trimStart().startsWith('{')) {
    return false;
  }
  const parsed = JSON.parse(rawContent) as { blocks?: { id: string; text: string }[] };
  if (parsed.blocks) {
    sendCompletion(res, sampleTranslationJson(parsed.blocks));
    return true;
  }
  if (fallback !== undefined) {
    sendCompletion(res, fallback);
    return true;
  }
  return false;
}

export async function withSampleTranslator<T>(
  page: Page,
  origin: string,
  model: string,
  fn: () => Promise<T>
): Promise<T> {
  const prior = (await action(page, origin, 'state', {})).settings;
  const translator = await startBlockTranslationFixture(model, sampleBlockZh);
  try {
    await action(page, origin, 'settings.save', {
      baseUrl: translator.url,
      model: translator.model
    });
    return await fn();
  } finally {
    await action(page, origin, 'settings.save', {
      baseUrl: prior.baseUrl,
      model: prior.model
    });
    await translator.close();
  }
}

export async function startBlockTranslationFixture(
  model: string,
  translate: (t: string) => string,
  strict = false
) {
  const requests: { id: string; text: string }[][] = [];
  const errors: string[] = [];
  const srv = await startCompletionServer(
    (req, body) => {
      if (strict) {
        assert.deepEqual(
          [req.method, req.url, body.model],
          ['POST', '/v1/chat/completions', model]
        );
      }
      const raw = body.messages.find(e => e.role === 'user')!.content as string;
      const { blocks } = JSON.parse(raw) as { blocks: { id: string; text: string }[] };
      if (strict) {
        assert.ok(Array.isArray(blocks) && blocks.length > 0);
      }
      requests.push(blocks);
      const translations = Object.fromEntries(blocks.map(b => [b.id, translate(b.text)]));
      return { content: JSON.stringify({ translations }) };
    },
    { onError: e => errors.push(String(e)) }
  );
  return { model, requests, errors, ...srv };
}

export async function startChatModelFixture<TCall>(
  model: string,
  handle: ChatHandler<TCall>,
  errorStatus = 400
) {
  const key = randomUUID();
  const calls: TCall[] = [];
  const imgs = (c: string | ChatPart[]) =>
    typeof c === 'string' ? [] : c.flatMap(p => (p.image_url ? [p.image_url.url] : []));
  const srv = await startCompletionServer(
    (_req, env) => {
      const sys = env.messages.find(m => m.role === 'system')?.content;
      const last = env.messages.findLast(m => m.role === 'user')?.content;
      const parts = typeof last === 'string' ? [{ type: 'text', text: last }] : (last ?? []);
      const userText = parts.map(p => (p.type === 'text' ? (p.text ?? '') : '')).join('');
      const req = {
        model: env.model,
        system: typeof sys === 'string' ? sys : '',
        userText,
        images: imgs(parts),
        allImages: env.messages.flatMap(m => imgs(m.content))
      };
      return handle(req, c => calls.push(c));
    },
    { key, errorStatus }
  );
  return { key, model, name: model, calls, ...srv };
}
