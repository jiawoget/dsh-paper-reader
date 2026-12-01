import assert from 'node:assert/strict';
import test from 'node:test';
import PQueue from 'p-queue';
import { mapConcurrent } from '../src/server/async-pool.js';
import { ServiceError } from '../src/server/service-types.js';
import { getErrorCode } from '../src/shared/errors.js';

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const isCanceled = (err: unknown): boolean =>
  err instanceof ServiceError && err.status === 499 && getErrorCode(err) === 'REQUEST_ABORTED';

test('mapConcurrent preserves input-index order and enforces max concurrency', async () => {
  let active = 0;
  let peak = 0;
  const delays = [35, 5, 25, 10, 15, 5];

  const results = await mapConcurrent(delays, { concurrency: 2 }, async (ms, index) => {
    active++;
    peak = Math.max(peak, active);
    await delay(ms);
    active--;
    return `item-${index}:${ms}`;
  });

  assert.equal(peak, 2);
  assert.deepEqual(
    results,
    delays.map((ms, index) => `item-${index}:${ms}`)
  );
  assert.deepEqual(await mapConcurrent([], { concurrency: 3 }, async () => 'unused'), []);
});

test('mapConcurrent rejects pre-aborted empty and non-empty arrays before running workers', async () => {
  const ac = new AbortController();
  ac.abort();
  let calls = 0;

  await assert.rejects(
    mapConcurrent([], { concurrency: 2, signal: ac.signal }, async () => {
      calls++;
      return 1;
    }),
    isCanceled
  );
  await assert.rejects(
    mapConcurrent([1, 2, 3], { concurrency: 2, signal: ac.signal }, async () => {
      calls++;
      return 1;
    }),
    isCanceled
  );
  assert.equal(calls, 0);
});

test('mapConcurrent mid-flight abort clears queued items and lets active siblings finish cleanup', async () => {
  const ac = new AbortController();
  const started: number[] = [];
  const cleaned: number[] = [];
  let bothRunning!: () => void;
  const ready = new Promise<void>(resolve => {
    bothRunning = resolve;
  });

  const run = mapConcurrent(
    [0, 1, 2, 3],
    { concurrency: 2, signal: ac.signal },
    async (n, _i, sig) => {
      started.push(n);
      if (started.length === 2) {
        bothRunning();
      }
      try {
        await new Promise<void>((_, reject) => {
          sig.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
            once: true
          });
        });
      } finally {
        await delay(10);
        cleaned.push(n);
      }
      return n;
    }
  );

  await ready;
  ac.abort();
  await assert.rejects(run, isCanceled);
  assert.deepEqual(started.sort(), [0, 1]);
  assert.deepEqual(cleaned.sort(), [0, 1]);
});

test('mapConcurrent failFast: true rethrows exact original error and aborts siblings', async () => {
  const original = new ServiceError(502, 'Upstream failure');
  const started: number[] = [];
  let siblingAborted = false;
  let siblingCleaned = false;
  let bothRunning!: () => void;
  const ready = new Promise<void>(resolve => {
    bothRunning = resolve;
  });

  const run = mapConcurrent(
    [0, 1, 2, 3],
    { concurrency: 2, failFast: true },
    async (n, _i, sig) => {
      started.push(n);
      if (started.length === 2) {
        bothRunning();
      }
      if (n === 0) {
        await ready;
        throw original;
      }
      try {
        await new Promise<void>((_, reject) => {
          sig.addEventListener(
            'abort',
            () => {
              siblingAborted = true;
              reject(new DOMException('sibling aborted', 'AbortError'));
            },
            { once: true }
          );
        });
      } finally {
        await delay(10);
        siblingCleaned = true;
      }
      return n;
    }
  );

  await assert.rejects(run, err => err === original);
  assert.equal(siblingAborted, true);
  assert.equal(siblingCleaned, true);
  assert.deepEqual(started.sort(), [0, 1]);
});

test('mapConcurrent failFast: false isolates per-item failures and still honors external abort', async () => {
  const results = await mapConcurrent(
    [0, 1, 2, 3],
    { concurrency: 2, failFast: false },
    async n => {
      await delay(n === 1 ? 5 : 15);
      if (n === 1) {
        throw new Error('item-1 failed');
      }
      return n * 10;
    }
  );
  assert.deepEqual(results, [0, undefined, 20, 30]);

  const ac = new AbortController();
  const started: number[] = [];
  const abortedRun = mapConcurrent(
    [0, 1, 2, 3],
    { concurrency: 1, signal: ac.signal, failFast: false },
    async (n, _i, sig) => {
      started.push(n);
      if (n === 0) {
        ac.abort();
      }
      if (sig.aborted) {
        throw new DOMException('aborted', 'AbortError');
      }
      return n;
    }
  );
  await assert.rejects(abortedRun, isCanceled);
  assert.deepEqual(started, [0]);
});

test('PQueue strict sliding-window rate limiter enforces spacing and drops aborted waiters without burning slots', async () => {
  const interval = 60;
  const queue = new PQueue({ concurrency: 2, interval, intervalCap: 1, strict: true });
  const starts: number[] = [];
  const abortMe = new AbortController();

  const t1 = queue.add(async () => {
    starts.push(performance.now());
    return 'first';
  });
  const tAborted = queue.add(
    async () => {
      starts.push(performance.now());
      return 'never';
    },
    { signal: abortMe.signal }
  );
  const t2 = queue.add(async () => {
    starts.push(performance.now());
    return 'second';
  });

  abortMe.abort();
  await assert.rejects(tAborted, { name: 'AbortError' });
  const [r1, r2] = await Promise.all([t1, t2]);

  assert.equal(r1, 'first');
  assert.equal(r2, 'second');
  assert.equal(starts.length, 2);
  const gap = starts[1] - starts[0];
  assert.ok(
    gap >= interval - 10,
    `expected >= ${interval - 10}ms spacing, got ${gap.toFixed(1)}ms`
  );
  assert.ok(
    gap < interval * 1.85,
    `aborted waiter must not burn a rate-limit slot (gap ${gap.toFixed(1)}ms)`
  );
});
