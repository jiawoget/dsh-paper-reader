export interface DiagnosticEntry {
  ts: string;
  source: string;
  summary: string;
}

export interface DiagnosticsSummary {
  version: string;
  nodeVersion: string;
  schemaUserVersion: number;
  migrationVersions: number[];
  journalMode: string;
  docCount: number;
  recentErrors: DiagnosticEntry[];
}

export function formatDiagnosticsReport(summary: DiagnosticsSummary): string {
  const lines = [
    'DSH Paper Reader Diagnostics',
    `Version: ${summary.version}`,
    `Node: ${summary.nodeVersion}`,
    `SQLite: user_version=${summary.schemaUserVersion}, migrations=[${summary.migrationVersions.join(', ')}], journal=${summary.journalMode}`,
    `Documents: ${summary.docCount}`,
    `Recent errors (${summary.recentErrors.length}):`
  ];
  if (!summary.recentErrors.length) {
    lines.push('  (none)');
  } else {
    for (const entry of summary.recentErrors) {
      lines.push(`  [${entry.ts}] ${entry.source}: ${entry.summary}`);
    }
  }
  return lines.join('\n');
}
