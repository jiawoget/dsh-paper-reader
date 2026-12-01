import { readFile } from 'node:fs/promises';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Page } from '@playwright/test';
import { findBrowserExecutable } from '../e2e/host.js';

export const COMPONENT_BROWSER = findBrowserExecutable();

export async function openComponentPage(
  t: TestContext,
  opts: {
    origin: string;
    scriptPath: string;
    bodyHtml: string;
    entryPoint?: string;
    stdinContents?: string;
    setupRoutes?: (page: Page) => Promise<void>;
  }
): Promise<Page> {
  const rootDir = fileURLToPath(new URL('../../', import.meta.url));
  const cssPath = fileURLToPath(new URL('../../dist/web/reader.bundle.css', import.meta.url));
  const [bundle, css] = await Promise.all([
    build({
      ...(opts.entryPoint
        ? { entryPoints: [opts.entryPoint] }
        : { stdin: { contents: opts.stdinContents ?? '', resolveDir: rootDir, loader: 'tsx' } }),
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      jsxImportSource: 'preact',
      write: false
    }),
    readFile(cssPath, 'utf8')
  ]);
  const browser = await chromium.launch({ executablePath: COMPONENT_BROWSER, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const html = `<!doctype html><html lang="en" data-skin="ink" data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head><body>${opts.bodyHtml}</body></html>`;
  await page.route(`${opts.origin}/`, route =>
    route.fulfill({ contentType: 'text/html', body: html })
  );
  await page.route(`${opts.origin}${opts.scriptPath}`, route =>
    route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
  );
  if (opts.setupRoutes) {
    await opts.setupRoutes(page);
  }
  await page.goto(`${opts.origin}/`);
  return page;
}
