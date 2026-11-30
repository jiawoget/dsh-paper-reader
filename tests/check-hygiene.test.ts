import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const hygieneScript = path.join(repoRoot, 'scripts/check-hygiene.ts');

function runHygiene(targetRoot: string, extraArgs: string[] = []): { ok: boolean; output: string } {
  try {
    const out = execFileSync(process.execPath, ['--import', 'tsx', hygieneScript, '--root', targetRoot, ...extraArgs], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return { ok: true, output: out };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return { ok: false, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

test('check-hygiene allows Why-only tagged comments and rejects narration comments and oversized research-workspace.css', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'paper-reader-hygiene-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: tmp });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmp });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmp });
    mkdirSync(path.join(tmp, 'src'), { recursive: true });
    mkdirSync(path.join(tmp, 'public'), { recursive: true });
    writeFileSync(path.join(tmp, 'src/a.ts'), 'export const a = 1;\n');
    writeFileSync(path.join(tmp, 'src/b.ts'), "import { a } from './a.js';\nconsole.log(a);\n");
    writeFileSync(path.join(tmp, 'public/research-workspace.css'), '.rw { display: block; }\n');
    execFileSync('git', ['add', '.'], { cwd: tmp });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: tmp });

    writeFileSync(path.join(tmp, 'src/a.ts'), '// INVARIANT: shared baseline value\nexport const a = 1;\n');
    const whyOk = runHygiene(tmp, ['--diff', 'HEAD', '--strict-diff']);
    assert.equal(whyOk.ok, true, whyOk.output);

    writeFileSync(path.join(tmp, 'src/a.ts'), '// set a to 1\nexport const a = 1;\n');
    const whatFail = runHygiene(tmp, ['--diff', 'HEAD', '--strict-diff']);
    assert.equal(whatFail.ok, false);
    assert.match(whatFail.output, /non-why comment lines/);

    writeFileSync(path.join(tmp, 'src/a.ts'), 'export const a = 1;\n');
    writeFileSync(path.join(tmp, 'public/research-workspace.css'), '.rw { display: block; }\n'.repeat(1060));
    const cssFail = runHygiene(tmp);
    assert.equal(cssFail.ok, false);
    assert.match(cssFail.output, /public\/research-workspace\.css has 1060 lines/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
