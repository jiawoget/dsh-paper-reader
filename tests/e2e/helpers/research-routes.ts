import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { APIRequestContext, Browser, Locator, Page, Route } from '@playwright/test';
import {
  computeCitationCoverage,
  computeCitationTallies
} from '../../../src/shared/citation-coverage.js';
import type {
  CitationStance,
  CitationStatement
} from '../../../src/shared/citation-stance-types.js';
import type { HostFixture } from '../host.js';
import { closeServer } from './fixtures.js';
import { openReaderPage, rpc } from './reader.js';

type RpcPayload = Record<string, unknown>;
type RpcBody = { op?: string; payload?: RpcPayload };
export type RpcHandler = (payload: RpcPayload, route: Route, body: RpcBody) => Promise<void>;

export interface AbstractSeedSpec {
  title: string;
  authors: string;
  year: string;
  abstract: string;
  doi?: string;
  tags?: string[];
}

export async function fulfillJson(route: Route, data: unknown, status = 200): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(data)
  });
}

export async function fulfillNdjson(route: Route, frames: readonly unknown[]): Promise<void> {
  await route.fulfill({
    status: 200,
    contentType: 'application/x-ndjson',
    body: frames.map(frame => JSON.stringify(frame)).join('\n') + '\n'
  });
}

export function buildAnalyzeReply(
  target: { sciteUrl: string },
  statements: CitationStatement[],
  opts: { direction?: string; fromCache?: boolean; offline?: boolean; degraded?: string[] } = {}
) {
  const offline = opts.offline ?? false;
  const fromCache = opts.fromCache ?? false;
  return {
    target,
    direction: opts.direction ?? 'cited_by',
    tallies: computeCitationTallies(statements),
    coverage: computeCitationCoverage(statements, { offline, fromCache }),
    statements,
    sciteUrl: target.sciteUrl,
    degraded: opts.degraded ?? [],
    fromCache,
    offline
  };
}

export function buildReclassifyReply(statements: CitationStatement[], payload: RpcPayload) {
  const row = statements.find(s => s.citingKey === String(payload.citingKey ?? ''));
  if (row) {
    row.stance = payload.stance as CitationStance;
    row.manualOverride = true;
  }
  return {
    statement: row,
    tallies: computeCitationTallies(statements),
    coverage: computeCitationCoverage(statements, { hasCachedExternal: true })
  };
}

export async function routeRpc(page: Page, handlers: Record<string, RpcHandler>): Promise<void> {
  await page.route('**/api/paper-reader/action', async route => {
    const body = route.request().postDataJSON() as RpcBody;
    const handler = body.op ? handlers[body.op] : undefined;
    if (handler) {
      await handler(body.payload ?? {}, route, body);
      return;
    }
    await route.fallback();
  });
}

export function interceptSavePaperAsAbstract(): RpcHandler {
  return async (payload, route, body) => {
    assert.equal(payload.mode, 'auto');
    await route.continue({
      postData: JSON.stringify({ ...body, payload: { ...payload, mode: 'abstract' } })
    });
  };
}

export async function seedAbstractPapers(
  request: APIRequestContext,
  origin: string,
  specs: readonly AbstractSeedSpec[]
): Promise<string[]> {
  const ids: string[] = [];
  for (const spec of specs) {
    const { tags, ...payload } = spec;
    const created = await rpc<{ doc: { id: string } }>(
      request,
      origin,
      'library.createAbstract',
      payload
    );
    assert.equal(created.status, 200, `library.createAbstract failed for ${spec.title}`);
    const id = created.body.doc.id;
    if (tags?.length) {
      const triaged = await rpc(request, origin, 'library.triage', { docId: id, tags });
      assert.equal(triaged.status, 200, `library.triage failed for ${spec.title}`);
    }
    ids.push(id);
  }
  return ids;
}

export async function openWorkspaceView(page: Page, view?: string): Promise<Locator> {
  const ws = page.locator('#researchWorkspace');
  if (!(await ws.isVisible())) {
    await page.locator('.topbar #workspaceSwitch .rw-sw-research').click();
    await ws.waitFor({ state: 'visible' });
  }
  if (view) {
    await ws.locator(`.rw-nav-btn[data-view="${view}"]`).click();
  }
  return ws;
}

export async function openZhResearchDesk(browser: Browser, host: HostFixture, tag: string) {
  const [pageErrors, consoleErrors]: [string[], string[]] = [[], []];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const page = await openReaderPage(ctx, host, '?doc=pagedattention&page=5', {
    tag,
    scope: { allowZotero503: true },
    pageErrors,
    consoleErrors
  });
  return {
    ctx,
    page,
    assertClean: () => assert.deepEqual([pageErrors, consoleErrors], [[], []])
  };
}

export async function startDeepSearchStreamServer(
  c1: Record<string, unknown>,
  c2: Record<string, unknown>
): Promise<{ url: string; close: () => Promise<void> }> {
  let runCount = 0;
  const server = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'content-type, accept');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
    const runNo = ++runCount;
    const curve1 = [{ round: 1, evaluated: 12, matched: 1, newMatches: 1 }];
    res.write(
      JSON.stringify({
        type: 'progress',
        round: 1,
        totalRounds: 2,
        stage: 'score',
        evaluatedCount: 12,
        matchedCount: 1,
        newMatches: 1,
        saturationCurve: curve1,
        degraded: ['s2'],
        message: 'Round 1 scored',
        candidates: [c1]
      }) + '\n'
    );
    if (runNo <= 2) {
      const timer = setTimeout(() => res.end(), 20_000);
      req.on('close', () => clearTimeout(timer));
      return;
    }
    const curve2 = [...curve1, { round: 2, evaluated: 24, matched: 2, newMatches: 1 }];
    res.end(
      JSON.stringify({
        type: 'result',
        result: {
          query: 'Eliminate KV fragmentation',
          overview: 'Key advances include [#1] (Wu, 2024) and [#2] (Patel, 2025).',
          categories: ['Block Paging', 'Prefix Sharing'],
          candidates: [c1, c2],
          roundsCompleted: 2,
          totalEvaluated: 24,
          saturationCurve: curve2,
          degraded: ['s2'],
          aborted: false
        }
      }) + '\n'
    );
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () => closeServer(server)
  };
}
