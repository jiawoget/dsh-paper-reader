import { readFileSync } from 'node:fs';
import type { DiagnosticEntry, DiagnosticsSummary } from '../shared/diagnostics.js';
import { isObject } from './service-types.js';

export const MAX_DIAGNOSTIC_ENTRIES = 20;

export interface SqliteDiagnosticsInfo {
  schemaUserVersion: number;
  migrationVersions: number[];
  journalMode: string;
}

interface DiagnosticsSummaryDeps {
  store: { sqliteDiagnostics(): SqliteDiagnosticsInfo };
  library: { list(): Promise<readonly unknown[]> };
  version?: string;
}

const recentEntries: DiagnosticEntry[] = [];
let cachedVersion: string | undefined;

function readPackageVersion(): string {
  if (cachedVersion !== undefined) {
    return cachedVersion;
  }
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
    );
    if (isObject(parsed) && typeof parsed.version === 'string' && parsed.version.trim()) {
      cachedVersion = parsed.version.trim();
      return cachedVersion;
    }
  } catch {}
  cachedVersion = 'unknown';
  return cachedVersion;
}

export function sanitizeDiagnosticText(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/"[^"]*"(?:\.\.\.)?\s+is not valid JSON/gi, '<json> is not valid JSON')
    .replace(
      /(["']?\bauthorization["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|(?:\b(?:Bearer|Basic|Token)\s+)?[^\s&;,'"}]+)/gi,
      '$1[redacted]'
    )
    .replace(/\b(?:(?:Bearer|Basic)\s+[^\s&;,'"}]+|sk-[A-Za-z0-9_-]{8,})/gi, '[redacted]')
    .replace(
      /(["']?(?:\b[A-Za-z0-9_-]*(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|secret|password)|\b(?:token|key))["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s&;,'"}]+)/gi,
      '$1[redacted]'
    )
    .replace(/(?!mailto:)[^\s/@:'"]+:[^\s/@'"]+@/gi, '[redacted]@')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '<email>')
    .replace(/(?:[A-Za-z]:\\|\/)[^\s'"]+/g, '<path>')
    .trim()
    .slice(0, 200);
}

export function diagnosticSummary(error: unknown): string {
  if (!isObject(error)) {
    return sanitizeDiagnosticText(String(error));
  }
  const parts: string[] = [];
  if (typeof error.code === 'string' && error.code) {
    parts.push(`code=${sanitizeDiagnosticText(error.code)}`);
  }
  if (typeof error.errcode === 'number') {
    parts.push(`errcode=${error.errcode}`);
  }
  if (typeof error.message === 'string' && error.message) {
    parts.push(sanitizeDiagnosticText(error.message));
  }
  return (parts.join(' ') || 'unknown error').slice(0, 200);
}

export function recordDiagnostic(source: string, error: unknown, context?: string): void {
  try {
    const cleanSource = sanitizeDiagnosticText(source).slice(0, 40) || 'server';
    const cleanContext = context ? sanitizeDiagnosticText(context).slice(0, 60) : '';
    const detail = diagnosticSummary(error);
    const summary = (cleanContext ? `${cleanContext}: ${detail}` : detail).slice(0, 200);
    recentEntries.push({ ts: new Date().toISOString(), source: cleanSource, summary });
    if (recentEntries.length > MAX_DIAGNOSTIC_ENTRIES) {
      recentEntries.splice(0, recentEntries.length - MAX_DIAGNOSTIC_ENTRIES);
    }
  } catch {}
}

export function listDiagnostics(): DiagnosticEntry[] {
  return recentEntries.map(entry => ({ ...entry }));
}

export function clearDiagnostics(): void {
  recentEntries.length = 0;
}

export async function buildDiagnosticsSummary({
  store,
  library,
  version
}: DiagnosticsSummaryDeps): Promise<DiagnosticsSummary> {
  const sqlite = store.sqliteDiagnostics();
  const docs = await library.list();
  return {
    version: version ?? readPackageVersion(),
    nodeVersion: process.version,
    schemaUserVersion: sqlite.schemaUserVersion,
    migrationVersions: sqlite.migrationVersions,
    journalMode: sqlite.journalMode,
    docCount: docs.length,
    recentErrors: listDiagnostics()
  };
}
