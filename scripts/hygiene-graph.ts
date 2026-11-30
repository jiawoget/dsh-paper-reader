import { readFileSync } from 'node:fs';
import path from 'node:path';

const LAYERS = new Set(['shared', 'reader', 'server', 'extension', 'client']);

export function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(?<![:\\])\/\/[^\n]*/g, '');
}

function resolveRelative(fromFile: string, specifier: string, fileSet: ReadonlySet<string>): string | undefined {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  const candidates = [base.endsWith('.js') ? base.slice(0, -3) + '.ts' : base, base, base + '.ts', base + '/index.ts'];
  return candidates.find(c => fileSet.has(c));
}

function extractRelativeSpecifiers(stripped: string): string[] {
  const specs: string[] = [];
  const patterns = [
    /^\s*import\s+['"](\.[^'"]+)['"]/gm,
    /^\s*import\s+(?:type\s+)?[\w$*,\s{}]+?\s+from\s+['"](\.[^'"]+)['"]/gm,
    /^\s*export\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+['"](\.[^'"]+)['"]/gm,
    /(?<![.\w$])import\(\s*['"](\.[^'"]+)['"]\s*\)/g
  ];
  for (const re of patterns) {
    for (const m of stripped.matchAll(re)) specs.push(m[1]);
  }
  return specs;
}

function layerOf(rel: string): string | undefined {
  const parts = rel.split('/');
  return parts.length >= 3 && parts[0] === 'src' && LAYERS.has(parts[1]) ? parts[1] : undefined;
}

function findCycles(nodes: readonly string[], adj: ReadonlyMap<string, readonly string[]>): string[][] {
  let nextIndex = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const visit = (v: string): void => {
    index.set(v, nextIndex);
    low.set(v, nextIndex);
    nextIndex++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = [];
      for (;;) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1 || (adj.get(v) ?? []).includes(v)) cycles.push(comp.sort());
    }
  };

  for (const node of nodes) if (!index.has(node)) visit(node);
  return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}

export function checkModuleGraph(root: string, srcFiles: readonly string[], failures: string[]): void {
  const fileSet = new Set(srcFiles);
  const adj = new Map<string, string[]>();

  for (const rel of srcFiles) {
    const stripped = stripComments(readFileSync(path.join(root, rel), 'utf8'));
    const targets = new Set<string>();
    for (const spec of extractRelativeSpecifiers(stripped)) {
      const resolved = resolveRelative(rel, spec, fileSet);
      if (resolved) targets.add(resolved);
    }
    const sorted = [...targets].sort();
    adj.set(rel, sorted);

    const fromLayer = layerOf(rel);
    if (!fromLayer) continue;
    for (const to of sorted) {
      const toLayer = layerOf(to);
      if (!toLayer || fromLayer === toLayer) continue;
      if (fromLayer === 'shared' || toLayer !== 'shared') {
        failures.push(`layer: ${rel} (${fromLayer}) must not import ${to} (${toLayer})`);
      }
    }
  }

  for (const comp of findCycles(srcFiles, adj)) {
    failures.push(`cycle: ${comp.length}-file SCC (${comp.join(' <-> ')})`);
  }
}
