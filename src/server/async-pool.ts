import PQueue from 'p-queue';
import { canceledError } from './provider-http.js';

export interface MapConcurrentOptions {
  concurrency: number;
  signal?: AbortSignal;
  failFast?: boolean;
}

export async function mapConcurrent<T, R>(
  items: readonly T[],
  options: MapConcurrentOptions & { failFast: false },
  worker: (item: T, index: number, signal: AbortSignal) => Promise<R>
): Promise<(R | undefined)[]>;
export async function mapConcurrent<T, R>(
  items: readonly T[],
  options: MapConcurrentOptions,
  worker: (item: T, index: number, signal: AbortSignal) => Promise<R>
): Promise<R[]>;
export async function mapConcurrent<T, R>(
  items: readonly T[],
  options: MapConcurrentOptions,
  worker: (item: T, index: number, signal: AbortSignal) => Promise<R>
): Promise<(R | undefined)[]> {
  // INVARIANT: Check pre-abort before empty-array short-circuit so canceled callers never see silent success.
  if (options.signal?.aborted) {
    throw canceledError();
  }
  if (items.length === 0) {
    return [];
  }
  const concurrency = Math.max(1, Math.floor(options.concurrency));
  const failFast = options.failFast !== false;
  const queue = new PQueue({ concurrency });
  const runAc = new AbortController();
  const results = new Array<R | undefined>(items.length).fill(undefined);
  let hasFirstError = false;
  let firstError: unknown;
  const abortRun = () => {
    runAc.abort();
    queue.clear();
  };
  const recordFailure = (error: unknown) => {
    if (!failFast) {
      return;
    }
    if (!hasFirstError) {
      hasFirstError = true;
      firstError = error;
    }
    abortRun();
  };
  options.signal?.addEventListener('abort', abortRun, { once: true });
  try {
    const tasks = items.map((item, index) =>
      queue.add(async () => {
        if (runAc.signal.aborted) {
          return;
        }
        try {
          results[index] = await worker(item, index, runAc.signal);
        } catch (error) {
          recordFailure(error);
          throw error;
        }
      })
    );
    await Promise.allSettled(tasks);
  } finally {
    runAc.abort();
    queue.clear();
    options.signal?.removeEventListener('abort', abortRun);
  }
  if (options.signal?.aborted) {
    throw canceledError();
  }
  if (failFast && hasFirstError) {
    throw firstError;
  }
  return results;
}
