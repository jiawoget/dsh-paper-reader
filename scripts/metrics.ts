import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { Lang, parse, type SgNode } from '@ast-grep/napi';

interface BucketMetrics {
  files: number;
  loc: number;
  statements: number;
  astNodes: number;
}

interface MetricsSnapshot {
  generatedAt: string;
  source: {
    src: BucketMetrics;
    public: BucketMetrics;
    scripts: BucketMetrics;
    tests: BucketMetrics;
    total: BucketMetrics;
  };
  bundlesGzipBytes: Record<string, number>;
}

const TS_STATEMENTS = new Set([
  'expression_statement',
  'lexical_declaration',
  'variable_declaration',
  'return_statement',
  'if_statement',
  'for_statement',
  'for_in_statement',
  'while_statement',
  'do_statement',
  'switch_statement',
  'try_statement',
  'throw_statement',
  'break_statement',
  'continue_statement',
  'debugger_statement',
  'with_statement',
  'labeled_statement',
  'function_declaration',
  'generator_function_declaration',
  'class_declaration',
  'abstract_class_declaration',
  'interface_declaration',
  'type_alias_declaration',
  'enum_declaration',
  'import_statement',
  'export_statement',
  'switch_case',
  'switch_default',
  'catch_clause',
  'method_definition'
]);

const CSS_STATEMENTS = new Set([
  'rule_set',
  'declaration',
  'media_statement',
  'keyframes_statement',
  'supports_statement',
  'import_statement',
  'at_rule'
]);

function walk(root: string, dir: string, exts: readonly string[], out: string[] = []): string[] {
  const full = path.join(root, dir);
  if (!existsSync(full)) {
    return out;
  }
  for (const name of readdirSync(full).sort()) {
    const rel = path.posix.join(dir, name);
    const abs = path.join(root, rel);
    if (statSync(abs).isDirectory()) {
      walk(root, rel, exts, out);
    } else if (exts.some(ext => name.endsWith(ext))) {
      out.push(rel);
    }
  }
  return out;
}

function lineCount(text: string): number {
  if (!text) {
    return 0;
  }
  const lines = text.split(/\r?\n/);
  return lines.at(-1) === '' ? lines.length - 1 : lines.length;
}

function countAst(
  root: SgNode,
  stmtKinds: ReadonlySet<string>
): { statements: number; astNodes: number } {
  let statements = 0;
  let astNodes = 0;
  const stack: SgNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      continue;
    }
    const kind = String(node.kind());
    if (node.isNamed() && kind !== 'comment') {
      astNodes++;
    }
    if (stmtKinds.has(kind)) {
      statements++;
    }
    for (const child of node.children()) {
      stack.push(child);
    }
  }
  return { statements, astNodes };
}

function measureBucket(root: string, files: string[], lang: Lang): BucketMetrics {
  const stmtKinds = lang === Lang.Css ? CSS_STATEMENTS : TS_STATEMENTS;
  let loc = 0;
  let statements = 0;
  let astNodes = 0;
  for (const rel of files) {
    const text = readFileSync(path.join(root, rel), 'utf8');
    loc += lineCount(text);
    const fileLang = rel.endsWith('.tsx') ? Lang.Tsx : lang;
    const parsed = countAst(parse(fileLang, text).root(), stmtKinds);
    statements += parsed.statements;
    astNodes += parsed.astNodes;
  }
  return { files: files.length, loc, statements, astNodes };
}

function sumBuckets(buckets: BucketMetrics[]): BucketMetrics {
  return buckets.reduce(
    (acc, item) => ({
      files: acc.files + item.files,
      loc: acc.loc + item.loc,
      statements: acc.statements + item.statements,
      astNodes: acc.astNodes + item.astNodes
    }),
    { files: 0, loc: 0, statements: 0, astNodes: 0 }
  );
}

function gzipBytes(absPath: string): number {
  if (!existsSync(absPath)) {
    return 0;
  }
  return gzipSync(readFileSync(absPath), { level: 9 }).length;
}

function measureBundles(root: string): Record<string, number> {
  const distDir = path.join(root, 'dist');
  if (!existsSync(distDir)) {
    throw new Error('dist/ not found. Run `npm run build` before `npm run metrics`.');
  }
  const chunkFiles = walk(root, 'dist/web/chunks', ['.js']);
  const codeChunks = chunkFiles.filter(f => !/pagedattention-page-\d+/.test(f));
  const extFiles = walk(root, 'dist/extension', ['.js', '.css']);
  const serverIndex = gzipBytes(path.join(root, 'dist/server/index.js'));
  const serverWorkers =
    gzipBytes(path.join(root, 'dist/server/local-translation-worker.js')) +
    gzipBytes(path.join(root, 'dist/server/install-translation-model.js'));
  const clientJs = gzipBytes(path.join(root, 'dist/client.js'));
  const webApp = gzipBytes(path.join(root, 'dist/web/app.js'));
  const webChunksCode = codeChunks.reduce((sum, rel) => sum + gzipBytes(path.join(root, rel)), 0);
  const webChunksAll = chunkFiles.reduce((sum, rel) => sum + gzipBytes(path.join(root, rel)), 0);
  const webCss = gzipBytes(path.join(root, 'dist/web/reader.bundle.css'));
  const extTotal = extFiles.reduce((sum, rel) => sum + gzipBytes(path.join(root, rel)), 0);
  return {
    'server/index.js': serverIndex,
    'server/workers': serverWorkers,
    'client.js': clientJs,
    'web/app.js': webApp,
    'web/chunks-code': webChunksCode,
    'web/chunks-all': webChunksAll,
    'web/reader.bundle.css': webCss,
    'extension/*': extTotal,
    total: serverIndex + serverWorkers + clientJs + webApp + webChunksAll + webCss + extTotal
  };
}

function formatDelta(cur: number, base?: number): string {
  if (base === undefined || base === 0) {
    return '—';
  }
  const diff = cur - base;
  const pct = ((diff / base) * 100).toFixed(1);
  const sign = diff > 0 ? '+' : '';
  return `${sign}${diff} (${sign}${pct}%)`;
}

function printMarkdown(current: MetricsSnapshot, baseline?: MetricsSnapshot): void {
  console.log('## 4D Anti-Gaming Metrics');
  console.log(
    '| Bucket | Files | LoC | AST Stmts | AST Nodes | LoC Delta | Stmts Delta | Nodes Delta |'
  );
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
  const keys = ['src', 'public', 'scripts', 'tests', 'total'] as const;
  for (const key of keys) {
    const cur = current.source[key];
    const base = baseline?.source[key];
    console.log(
      `| ${key} | ${cur.files} | ${cur.loc} | ${cur.statements} | ${cur.astNodes} | ${formatDelta(cur.loc, base?.loc)} | ${formatDelta(cur.statements, base?.statements)} | ${formatDelta(cur.astNodes, base?.astNodes)} |`
    );
  }
  console.log('');
  console.log('| Bundle (gzip bytes) | Current | Baseline | Delta |');
  console.log('|---|---:|---:|---:|');
  for (const [name, cur] of Object.entries(current.bundlesGzipBytes)) {
    const base = baseline?.bundlesGzipBytes[name];
    console.log(`| ${name} | ${cur} | ${base ?? '—'} | ${formatDelta(cur, base)} |`);
  }
}

function main(): void {
  const args = new Set(process.argv.slice(2));
  const root = process.cwd();
  const src = measureBucket(root, walk(root, 'src', ['.ts', '.tsx']), Lang.TypeScript);
  const pub = measureBucket(root, walk(root, 'public', ['.css']), Lang.Css);
  const scripts = measureBucket(root, walk(root, 'scripts', ['.ts']), Lang.TypeScript);
  const tests = measureBucket(root, walk(root, 'tests', ['.ts', '.tsx', '.mjs']), Lang.TypeScript);
  const snapshot: MetricsSnapshot = {
    generatedAt: new Date().toISOString(),
    source: { src, public: pub, scripts, tests, total: sumBuckets([src, pub, scripts, tests]) },
    bundlesGzipBytes: measureBundles(root)
  };
  const baselinePath = path.join(root, '.ci/metrics-baseline.json');
  if (args.has('--write-baseline')) {
    mkdirSync(path.dirname(baselinePath), { recursive: true });
    writeFileSync(baselinePath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    console.log(`Wrote baseline to ${path.relative(root, baselinePath)}`);
  }
  if (args.has('--json')) {
    console.log(JSON.stringify(snapshot, null, 2));
    return;
  }
  const baseline = existsSync(baselinePath)
    ? (JSON.parse(readFileSync(baselinePath, 'utf8')) as MetricsSnapshot)
    : undefined;
  printMarkdown(snapshot, baseline);
}

main();
