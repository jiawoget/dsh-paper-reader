import { test as base, expect } from '@playwright/test';
import { withHost, type HostFixture } from './host.js';

export interface DshHostOptions {
  environment?: NodeJS.ProcessEnv;
  installedModelProfile?: boolean;
  modelFixture?: boolean;
}

interface WorkerFixtures {
  dshHostOptions: DshHostOptions;
  dshHost: HostFixture;
}

export const test = base.extend<Record<never, never>, WorkerFixtures>({
  dshHostOptions: [{}, { option: true, scope: 'worker' }],
  dshHost: [
    async ({ dshHostOptions }, use) => {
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
    },
    { scope: 'worker' }
  ]
});

export { expect };
