import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const NPM_BIN = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function parseArgs(argv: string[]): { limit: number; selected: string[] } {
  let concurrency = Number(process.env.E2E_CONCURRENCY || 4);
  const selected: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if ((argv[i] === '--concurrency' || argv[i] === '-c') && argv[i + 1]) {
      concurrency = Number(argv[++i]);
    } else if (argv[i] !== '--') {
      selected.push(argv[i]);
    }
  }
  const limit = Math.max(
    1,
    Math.min(8, Number.isFinite(concurrency) ? Math.floor(concurrency) : 4)
  );
  return { limit, selected };
}

function runNpm(args: string[]): Promise<number> {
  return new Promise(resolve => {
    const npmExec = process.env.npm_execpath;
    const child = npmExec
      ? spawn(process.execPath, [npmExec, ...args], {
          cwd: process.cwd(),
          env: process.env,
          stdio: 'inherit',
          windowsHide: true
        })
      : spawn(NPM_BIN, args, {
          cwd: process.cwd(),
          env: process.env,
          shell: process.platform === 'win32',
          stdio: 'inherit',
          windowsHide: true
        });
    child.once('error', error => {
      console.error(error);
      resolve(1);
    });
    child.once('close', code => resolve(code ?? 1));
  });
}

function loadScripts(): Record<string, string> {
  const pkgPath = path.join(process.cwd(), 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
  return pkg.scripts ?? {};
}

function plainPlaywrightSpecs(command: string | undefined): string[] | null {
  if (!command?.startsWith('playwright test ')) {
    return null;
  }
  const tokens = command.slice('playwright test '.length).trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every(token => token.endsWith('.spec.ts')) ? tokens : null;
}

function resolveTargets(selected: string[]): { specs: string[]; fallbackSuites: string[] } {
  const scripts = loadScripts();
  const specs = new Set<string>();
  const fallbackSuites = new Set<string>();
  for (const item of selected) {
    if (item.endsWith('.spec.ts')) {
      specs.add(item);
      continue;
    }
    const resolved = plainPlaywrightSpecs(scripts[item]);
    if (resolved) {
      resolved.forEach(spec => specs.add(spec));
    } else {
      fallbackSuites.add(item);
    }
  }
  return { specs: [...specs], fallbackSuites: [...fallbackSuites] };
}

async function runFullSuite(limit: number): Promise<number> {
  const browserCode = await runNpm(['exec', '--', 'tsx', 'tests/browser.ts']);
  if (browserCode !== 0) {
    return browserCode;
  }
  return runNpm(['exec', '--', 'playwright', 'test', '--workers', String(limit)]);
}

async function runSelectedSuites(limit: number, selected: string[]): Promise<number> {
  const { specs, fallbackSuites } = resolveTargets(selected);
  let failed = false;
  if (specs.length > 0) {
    const code = await runNpm([
      'exec',
      '--',
      'playwright',
      'test',
      '--workers',
      String(limit),
      ...specs
    ]);
    failed = code !== 0;
  }
  for (const suite of fallbackSuites) {
    if ((await runNpm(['run', suite])) !== 0) {
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

async function main(): Promise<void> {
  const { limit, selected } = parseArgs(process.argv.slice(2));
  const started = Date.now();
  const code =
    selected.length === 0 ? await runFullSuite(limit) : await runSelectedSuites(limit, selected);
  const sec = ((Date.now() - started) / 1000).toFixed(1);
  const label = selected.length === 0 ? 'browser + all specs' : `${selected.length} target(s)`;
  console.log(`E2E ${code === 0 ? 'PASS' : 'FAIL'} (${label}) in ${sec}s [workers=${limit}]`);
  process.exit(code);
}

main();
