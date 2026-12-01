import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext } from '@playwright/test';
import type { openToolbar } from '../extension-controls.js';
import type { HostFixture } from '../host.js';
import type { RawBorderSample, RawElementSample } from './contrast.js';
import { closeServer } from './fixtures.js';
import type { ErrorScope } from './reader.js';

export const DARK_ERROR_SCOPE: ErrorScope = {
  allowZotero503: true,
  allowExpected400: true,
  allowExpected409: true
};

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const extensionDir = path.join(projectRoot, 'dist/extension');

export interface HtmlFixture {
  port: number;
  origin: string;
  close: () => Promise<void>;
}

export async function startHtmlFixture(routes: Record<string, string>): Promise<HtmlFixture> {
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const html = routes[pathname];
    if (html === undefined) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    port: addr.port,
    origin: `http://127.0.0.1:${addr.port}`,
    close: () => closeServer(server)
  };
}

export interface DarkExtensionContextOptions {
  hostName: string;
  locale?: string;
  viewport?: { width: number; height: number };
  acceptDownloads?: boolean;
  permissions?: string[];
  profilePrefix?: string;
}

export async function withDarkExtensionContext<T>(
  host: HostFixture,
  opts: DarkExtensionContextOptions,
  fn: (context: BrowserContext, extensionId: string) => Promise<T>
): Promise<T> {
  const locale = opts.locale ?? 'en-US';
  const profileDir = path.join(
    host.scratch,
    `${opts.profilePrefix ?? 'ext-dark'}-${randomUUID().slice(0, 6)}`
  );
  await mkdir(profileDir, { recursive: true });
  const args = [
    '--force-dark-mode',
    '--enable-unsafe-extension-debugging',
    '--no-proxy-server',
    `--host-resolver-rules=MAP ${opts.hostName} 127.0.0.1`
  ];
  const env =
    locale === 'zh-CN' ? { ...process.env, LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' } : undefined;
  if (locale === 'zh-CN') {
    args.push('--lang=zh-CN');
  }
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: host.executable,
    headless: process.env.PAPER_READER_HEADED !== '1',
    viewport: opts.viewport ?? { width: 1280, height: 820 },
    colorScheme: 'dark',
    locale,
    acceptDownloads: opts.acceptDownloads,
    permissions: opts.permissions,
    env,
    ignoreDefaultArgs: ['--disable-extensions'],
    args
  });
  try {
    const bcdp = await context.browser()!.newBrowserCDPSession();
    const { id } = await bcdp.send('Extensions.loadUnpacked', { path: extensionDir });
    await bcdp.detach();
    return await fn(context, id);
  } finally {
    await context.close();
    await rm(profileDir, { recursive: true, force: true });
  }
}

export async function measurePopupElements<K extends string>(
  popup: Awaited<ReturnType<typeof openToolbar>>,
  selectors: readonly (readonly [K, string])[],
  borderSelector?: string
): Promise<{
  lang: string;
  scheme: string;
  items: Record<K, RawElementSample>;
  border?: RawBorderSample;
}> {
  return popup.evaluate(
    input => {
      const darkRoot =
        document.documentElement.dataset.theme === 'dark' ||
        getComputedStyle(document.documentElement).colorScheme.includes('dark');
      const collectLayers = (el: Element) => {
        const layers: string[] = [];
        for (let cur: Element | null = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
          layers.push(getComputedStyle(cur).backgroundColor);
        }
        return layers;
      };
      const items: Record<string, RawElementSample> = {};
      for (const [key, sel] of input.selectors) {
        const el = document.querySelector<HTMLElement>(sel)!;
        const style = getComputedStyle(el);
        items[key] = {
          fg: style.color,
          layers: collectLayers(el),
          darkRoot,
          fontSize: parseFloat(style.fontSize) || 0,
          colorScheme: style.colorScheme
        };
      }
      let border: RawBorderSample | undefined;
      if (input.borderSelector) {
        const el = document.querySelector<HTMLElement>(input.borderSelector)!;
        const layers = collectLayers(el);
        const style = getComputedStyle(el);
        border = {
          fg: style.color,
          layers,
          parentLayers: el.parentElement ? layers.slice(1) : layers,
          darkRoot,
          borderTopColor: style.borderTopColor,
          borderTopWidth: parseFloat(style.borderTopWidth) || 0,
          fontSize: parseFloat(style.fontSize) || 0,
          colorScheme: style.colorScheme
        };
      }
      return {
        lang: document.documentElement.lang,
        scheme: getComputedStyle(document.documentElement).colorScheme,
        items: items as Record<K, RawElementSample>,
        border
      };
    },
    { selectors, borderSelector }
  );
}
