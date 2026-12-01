export type BulkRefFormat = 'bibtex' | 'ris' | 'csv';

export interface BulkRefEntry {
  title: string;
  paperTitle?: string;
  authors?: string;
  venue?: string;
  year?: string;
  doi?: string;
  url?: string;
  publisher?: string;
  abstract?: string;
  tags?: string[];
}

export function neutralizeCsvFormula(value: string): string {
  return /^(?:[\t\r\n]|\s*[=+\-@])/.test(value) ? "'" + value : value;
}

export function csvCell(value: string): string {
  const safe = neutralizeCsvFormula(value);
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
