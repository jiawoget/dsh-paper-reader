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

test('check-hygiene enforces 0-cycle module graph and cross-layer boundaries', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'paper-reader-graph-'));
  try {
    for (const dir of ['src/shared', 'src/reader', 'src/server', 'src/extension'])
      mkdirSync(path.join(tmp, dir), { recursive: true });
    writeFileSync(path.join(tmp, 'src/shared/core.ts'), 'export type Id = string;\n');
    writeFileSync(
      path.join(tmp, 'src/reader/view.ts'),
      "import type { Id } from '../shared/core.js';\nexport const viewId: Id = 'v';\n"
    );
    writeFileSync(path.join(tmp, 'src/reader/entry.ts'), "import { viewId } from './view.js';\nconsole.log(viewId);\n");
    writeFileSync(
      path.join(tmp, 'src/server/svc.ts'),
      "import type { Id } from '../shared/core.js';\nexport const svcId: Id = 's';\n"
    );
    writeFileSync(path.join(tmp, 'src/server/index.ts'), "import { svcId } from './svc.js';\nconsole.log(svcId);\n");
    writeFileSync(
      path.join(tmp, 'src/extension/bg.ts'),
      "import type { Id } from '../shared/core.js';\nconst x: Id = 'e';\nconsole.log(x);\n"
    );

    const clean = runHygiene(tmp);
    assert.equal(clean.ok, true, clean.output);

    writeFileSync(
      path.join(tmp, 'src/reader/view.ts'),
      "import type { Id } from '../shared/core.js';\nimport type { entryTag } from './entry.js';\nexport const viewId: Id = 'v';\nexport type Used = typeof entryTag;\n"
    );
    writeFileSync(
      path.join(tmp, 'src/reader/entry.ts'),
      "import { viewId, type Used } from './view.js';\nexport const entryTag = 'e';\nconst u: Used = 'e';\nconsole.log(viewId, u);\n"
    );
    const typeCycle = runHygiene(tmp);
    assert.equal(typeCycle.ok, false);
    assert.match(typeCycle.output, /cycle: 2-file SCC \(src\/reader\/entry\.ts <-> src\/reader\/view\.ts\)/);

    writeFileSync(
      path.join(tmp, 'src/reader/view.ts'),
      "import type { Id } from '../shared/core.js';\nexport const viewId: Id = 'v';\n"
    );
    writeFileSync(path.join(tmp, 'src/reader/entry.ts'), "import { viewId } from './view.js';\nconsole.log(viewId);\n");
    writeFileSync(
      path.join(tmp, 'src/reader/view.ts'),
      "import { svcId } from '../server/svc.js';\nexport const viewId = svcId;\n"
    );
    const readerToServer = runHygiene(tmp);
    assert.equal(readerToServer.ok, false);
    assert.match(
      readerToServer.output,
      /layer: src\/reader\/view\.ts \(reader\) must not import src\/server\/svc\.ts \(server\)/
    );

    writeFileSync(
      path.join(tmp, 'src/reader/view.ts'),
      "import type { Id } from '../shared/core.js';\nexport const viewId: Id = 'v';\n"
    );
    writeFileSync(
      path.join(tmp, 'src/shared/core.ts'),
      "import { viewId } from '../reader/view.js';\nexport type Id = typeof viewId;\n"
    );
    const sharedToReader = runHygiene(tmp);
    assert.equal(sharedToReader.ok, false);
    assert.match(
      sharedToReader.output,
      /layer: src\/shared\/core\.ts \(shared\) must not import src\/reader\/view\.ts \(reader\)/
    );

    writeFileSync(path.join(tmp, 'src/shared/core.ts'), 'export type Id = string;\n');
    writeFileSync(
      path.join(tmp, 'src/extension/bg.ts'),
      "import { svcId } from '../server/svc.js';\nconsole.log(svcId);\n"
    );
    const extToServer = runHygiene(tmp);
    assert.equal(extToServer.ok, false);
    assert.match(
      extToServer.output,
      /layer: src\/extension\/bg\.ts \(extension\) must not import src\/server\/svc\.ts \(server\)/
    );

    writeFileSync(
      path.join(tmp, 'src/extension/bg.ts'),
      "import type { Id } from '../shared/core.js';\nconst x: Id = 'e';\nconsole.log(x);\n"
    );
    writeFileSync(
      path.join(tmp, 'src/reader/view.ts'),
      "import type { Id } from '../shared/core.js';\nexport const viewId: Id = 'v';\nexport const doc = \"use import('./entry.js') to load\";\nexport const snippet = `\\nimport { entryTag } from './entry.js';\\n`;\n"
    );
    writeFileSync(
      path.join(tmp, 'src/reader/entry.ts'),
      "import { viewId, doc, snippet } from './view.js';\nexport const entryTag = 'e';\nconsole.log(viewId, doc, snippet, entryTag);\n"
    );
    const stringSafe = runHygiene(tmp);
    assert.equal(stringSafe.ok, true, stringSafe.output);

    writeFileSync(path.join(tmp, 'src/reader/a.ts'), "export * from './b.js';\nexport const aVal = 1;\n");
    writeFileSync(
      path.join(tmp, 'src/reader/b.ts'),
      "export const bLoad = () => import('./c.js', { with: { type: 'json' } });\n"
    );
    writeFileSync(path.join(tmp, 'src/reader/c.ts'), "import { aVal } from './a.js';\nexport const cVal = aVal;\n");
    writeFileSync(
      path.join(tmp, 'src/reader/entry.ts'),
      "import { viewId, doc, snippet } from './view.js';\nimport { aVal, bLoad } from './a.js';\nimport { cVal } from './c.js';\nconsole.log(viewId, doc, snippet, aVal, bLoad, cVal);\n"
    );
    const threeCycle = runHygiene(tmp);
    assert.equal(threeCycle.ok, false);
    assert.match(
      threeCycle.output,
      /cycle: 3-file SCC \(src\/reader\/a\.ts <-> src\/reader\/b\.ts <-> src\/reader\/c\.ts\)/
    );

    writeFileSync(path.join(tmp, 'src/reader/a.ts'), 'export const aVal = 1;\n');
    writeFileSync(path.join(tmp, 'src/reader/b.ts'), 'export const bLoad = 1;\n');
    writeFileSync(
      path.join(tmp, 'src/reader/c.ts'),
      "const glob = 'src/*';\nexport const cVal = () => import('../server/svc.js');\nconst end = '*/';\nconsole.log(glob, end);\n"
    );
    writeFileSync(
      path.join(tmp, 'src/reader/entry.ts'),
      "import { viewId, doc, snippet } from './view.js';\nimport { aVal } from './a.js';\nimport { bLoad } from './b.js';\nimport { cVal } from './c.js';\nconsole.log(viewId, doc, snippet, aVal, bLoad, cVal);\n"
    );
    const globHiddenLayer = runHygiene(tmp);
    assert.equal(globHiddenLayer.ok, false);
    assert.match(
      globHiddenLayer.output,
      /layer: src\/reader\/c\.ts \(reader\) must not import src\/server\/svc\.ts \(server\)/
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
