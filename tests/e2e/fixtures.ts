import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { withHost, type HostFixture } from './host.js';

const PUBLISHER_PRELOAD = new URL('./book-reading-preload.ts', import.meta.url).href;

export interface PublisherHostOptions {
  logPrefix: string;
  publisherOrigin?: string;
  extraPreloads?: string[];
  extraEnv?: NodeJS.ProcessEnv;
}

export async function withPublisherHost<T>(
  options: PublisherHostOptions,
  callback: (host: HostFixture, logFile: string) => Promise<T>
): Promise<T> {
  const logFile = path.join(os.tmpdir(), `${options.logPrefix}-${randomUUID()}.ndjson`);
  await writeFile(logFile, '', { flag: 'wx' });
  const preloads = [...(options.extraPreloads ?? []), PUBLISHER_PRELOAD].map(
    href => '--import=' + href
  );
  try {
    return await withHost(host => callback(host, logFile), {
      NODE_OPTIONS: [process.env.NODE_OPTIONS, ...preloads].filter(Boolean).join(' '),
      PAPER_READER_E2E_PUBLISHER_FIXTURE: options.publisherOrigin,
      PAPER_READER_E2E_PUBLISHER_LOG: logFile,
      ...options.extraEnv
    });
  } finally {
    await rm(logFile, { force: true });
  }
}

export interface DshHostOptions {
  environment?: NodeJS.ProcessEnv;
  installedModelProfile?: boolean;
  modelFixture?: boolean;
}

interface TestFixtures {
  dshHost: HostFixture;
}

interface WorkerFixtures {
  dshHostOptions: DshHostOptions;
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  dshHostOptions: [{}, { option: true, scope: 'worker' }],
  // INVARIANT: Test-scoped host guarantees every spec file and test gets a clean PAPER_READER_HOME
  // when Playwright reuses workers across multiple *.spec.ts files.
  dshHost: async ({ dshHostOptions }, use) => {
    await withHost(
      async host => {
        await use(host);
      },
      dshHostOptions.environment,
      {
        installedModelProfile: dshHostOptions.installedModelProfile,
        modelFixture: dshHostOptions.modelFixture
      }
    );
  }
});

export { expect };
