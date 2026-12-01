import type { ReviewTriageStep } from './review-triage-bar.js';

export interface ReviewStepStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
interface ReviewEntryStepContext {
  docId?: string;
  docIds?: readonly string[];
  initialStep?: ReviewTriageStep;
}

const STEP_KEY_PREFIX = 'reader.review-step.';
const defaultStorage = (): ReviewStepStorage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export const reviewStepStorageKey = (tableId: string): string => `${STEP_KEY_PREFIX}${tableId}`;
export const normalizeReviewStep = (raw: unknown): ReviewTriageStep | undefined =>
  raw === 'screening' || raw === 'extraction' ? raw : undefined;

export function readReviewStep(
  tableId: string,
  storage: ReviewStepStorage | null = defaultStorage()
): ReviewTriageStep | undefined {
  if (!tableId || !storage) {
    return undefined;
  }
  try {
    return normalizeReviewStep(storage.getItem(reviewStepStorageKey(tableId)));
  } catch {
    return undefined;
  }
}

export function writeReviewStep(
  tableId: string,
  step: ReviewTriageStep,
  storage: ReviewStepStorage | null = defaultStorage()
): boolean {
  if (!tableId || !storage) {
    return false;
  }
  try {
    storage.setItem(reviewStepStorageKey(tableId), step);
    return true;
  } catch {
    return false;
  }
}

export function resolveReviewEntryStep(
  tableId: string,
  openCtx?: ReviewEntryStepContext,
  opts: { fallbackStep?: ReviewTriageStep; storage?: ReviewStepStorage | null } = {}
): ReviewTriageStep {
  const explicit = normalizeReviewStep(openCtx?.initialStep);
  if (explicit) {
    return explicit;
  }
  if (openCtx?.docId) {
    return 'extraction';
  }
  if (openCtx?.docIds?.length) {
    return 'screening';
  }
  return (
    readReviewStep(tableId, opts.storage) ?? normalizeReviewStep(opts.fallbackStep) ?? 'screening'
  );
}

export class ReviewStepMemory {
  private readonly mem = new Map<string, ReviewTriageStep>();
  constructor(private readonly storage?: ReviewStepStorage | null) {}
  save(tableId: string, step: ReviewTriageStep): void {
    if (!tableId) {
      return;
    }
    this.mem.set(tableId, step);
    writeReviewStep(tableId, step, this.storage);
  }
  resolveEntry(tableId: string, openCtx?: ReviewEntryStepContext): ReviewTriageStep {
    const memStep = this.mem.get(tableId);
    const next = resolveReviewEntryStep(tableId, openCtx, {
      fallbackStep: memStep,
      storage: memStep ? null : this.storage
    });
    if (normalizeReviewStep(openCtx?.initialStep) || openCtx?.docId || openCtx?.docIds?.length) {
      this.save(tableId, next);
    }
    return next;
  }
  resolveRestored(raw: unknown, tableId?: string): ReviewTriageStep {
    return (
      normalizeReviewStep(raw) ??
      (tableId ? (this.mem.get(tableId) ?? readReviewStep(tableId, this.storage)) : undefined) ??
      'screening'
    );
  }
}
