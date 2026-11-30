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

type Token = { kind: 'id' | 'str' | 'punct'; value: string };

function lexForImports(text: string): Token[] {
  const tokens: Token[] = [];
  const tplBraces: number[] = [];
  let i = 0;
  const n = text.length;

  const readQuoted = (quote: string): string => {
    let out = '';
    i++;
    while (i < n && text[i] !== quote) {
      if (text[i] === '\\' && i + 1 < n) {
        out += text[i + 1];
        i += 2;
      } else {
        out += text[i++];
      }
    }
    if (i < n) i++;
    return out;
  };

  const skipTemplateTail = (): void => {
    while (i < n) {
      if (text[i] === '\\' && i + 1 < n) {
        i += 2;
      } else if (text[i] === '`') {
        i++;
        return;
      } else if (text[i] === '$' && text[i + 1] === '{') {
        i += 2;
        tplBraces.push(1);
        return;
      } else {
        i++;
      }
    }
  };

  while (i < n) {
    const ch = text[i];
    if (ch <= ' ') {
      i++;
    } else if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < n && text[i] !== '\n') i++;
    } else if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
    } else if (ch === "'" || ch === '"') {
      tokens.push({ kind: 'str', value: readQuoted(ch) });
    } else if (ch === '`') {
      i++;
      skipTemplateTail();
    } else if (tplBraces.length && ch === '{') {
      tplBraces[tplBraces.length - 1]++;
      tokens.push({ kind: 'punct', value: ch });
      i++;
    } else if (tplBraces.length && ch === '}') {
      tplBraces[tplBraces.length - 1]--;
      if (tplBraces[tplBraces.length - 1] === 0) {
        tplBraces.pop();
        i++;
        skipTemplateTail();
      } else {
        tokens.push({ kind: 'punct', value: ch });
        i++;
      }
    } else if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[\w$]/.test(text[i])) i++;
      tokens.push({ kind: 'id', value: text.slice(start, i) });
    } else {
      tokens.push({ kind: 'punct', value: ch });
      i++;
    }
  }
  return tokens;
}

function extractRelativeSpecifiers(source: string): string[] {
  const tokens = lexForImports(source);
  const specs: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : undefined;
    const next = tokens[i + 1];
    if (cur.kind !== 'id') continue;
    if (cur.value === 'import' && prev?.value !== '.') {
      if (next?.kind === 'str' && next.value.startsWith('.')) {
        specs.push(next.value);
      } else if (
        next?.value === '(' &&
        tokens[i + 2]?.kind === 'str' &&
        tokens[i + 2].value.startsWith('.') &&
        (tokens[i + 3]?.value === ')' || tokens[i + 3]?.value === ',')
      ) {
        specs.push(tokens[i + 2].value);
      }
    } else if (
      cur.value === 'from' &&
      prev &&
      (prev.kind === 'id' || prev.value === '}' || prev.value === '*') &&
      next?.kind === 'str' &&
      next.value.startsWith('.')
    ) {
      specs.push(next.value);
    }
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
    const source = readFileSync(path.join(root, rel), 'utf8');
    const targets = new Set<string>();
    for (const spec of extractRelativeSpecifiers(source)) {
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
