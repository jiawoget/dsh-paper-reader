import { defineConfig } from '@playwright/test';
import { findBrowserExecutable } from './tests/e2e/host.js';

const executablePath = findBrowserExecutable();

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  workers: 4,
  timeout: 90_000,
  fullyParallel: false,
  reporter: 'list',
  use: {
    headless: process.env.PAPER_READER_HEADED !== '1',
    launchOptions: executablePath ? { executablePath } : undefined
  }
});
