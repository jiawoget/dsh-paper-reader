import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeReviewStep,
  readReviewStep,
  resolveReviewEntryStep,
  ReviewStepMemory,
  reviewStepStorageKey,
  writeReviewStep,
  type ReviewStepStorage
} from '../src/reader/research/review-step.js';

function createMemStorage(throwOn?: {
  get?: boolean;
  set?: boolean;
}): ReviewStepStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key) {
      if (throwOn?.get) {
        throw new Error('blocked');
      }
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      if (throwOn?.set) {
        throw new Error('quota');
      }
      map.set(key, value);
    }
  };
}

test('review step persistence isolates per-table progress, defaults new tables and batch handoffs to screening, and preserves re-extract entry', () => {
  const store = createMemStorage();
  assert.equal(reviewStepStorageKey('default'), 'reader.review-step.default');
  assert.equal(normalizeReviewStep('screening'), 'screening');
  assert.equal(normalizeReviewStep('extraction'), 'extraction');
  assert.equal(normalizeReviewStep('invalid'), undefined);

  assert.equal(readReviewStep('default', store), undefined);
  assert.equal(resolveReviewEntryStep('default', undefined, { storage: store }), 'screening');
  assert.equal(writeReviewStep('default', 'extraction', store), true);
  assert.equal(readReviewStep('default', store), 'extraction');
  assert.equal(resolveReviewEntryStep('default', undefined, { storage: store }), 'extraction');
  assert.equal(resolveReviewEntryStep('study-b', undefined, { storage: store }), 'screening');

  assert.equal(
    resolveReviewEntryStep('default', { docIds: ['p1', 'p2'] }, { storage: store }),
    'screening'
  );
  assert.equal(
    resolveReviewEntryStep(
      'default',
      { docIds: ['p1'], initialStep: 'extraction' },
      { storage: store }
    ),
    'extraction'
  );
  assert.equal(
    resolveReviewEntryStep('study-b', { docId: 'p1' }, { storage: store }),
    'extraction'
  );
  assert.equal(
    resolveReviewEntryStep('study-b', { initialStep: 'extraction' }, { storage: store }),
    'extraction'
  );

  store.map.set(reviewStepStorageKey('corrupt'), 'bogus');
  assert.equal(readReviewStep('corrupt', store), undefined);
  assert.equal(resolveReviewEntryStep('corrupt', undefined, { storage: store }), 'screening');
});

test('ReviewStepMemory falls back safely on quota/security errors and resolves restored steps without defaulting to extraction', () => {
  const broken = createMemStorage({ get: true, set: true });
  assert.equal(readReviewStep('t1', broken), undefined);
  assert.equal(writeReviewStep('t1', 'extraction', broken), false);

  const mem = new ReviewStepMemory(broken);
  assert.equal(mem.resolveEntry('t1'), 'screening');
  mem.save('t1', 'extraction');
  assert.equal(mem.resolveEntry('t1'), 'extraction');
  assert.equal(mem.resolveEntry('t2'), 'screening');
  assert.equal(mem.resolveEntry('t1', { docIds: ['d1'] }), 'screening');
  assert.equal(mem.resolveEntry('t1'), 'screening');
  assert.equal(mem.resolveEntry('t2', { docId: 'd2' }), 'extraction');
  assert.equal(mem.resolveEntry('t2'), 'extraction');

  assert.equal(mem.resolveRestored('extraction', 't1'), 'extraction');
  assert.equal(mem.resolveRestored(undefined, 't2'), 'extraction');
  assert.equal(mem.resolveRestored(undefined, 'brand-new'), 'screening');
  assert.equal(mem.resolveRestored('bad', undefined), 'screening');

  const quota = createMemStorage({ set: true });
  quota.map.set(reviewStepStorageKey('t-quota'), 'extraction');
  const qMem = new ReviewStepMemory(quota);
  assert.equal(qMem.resolveEntry('t-quota'), 'extraction');
  qMem.save('t-quota', 'screening');
  assert.equal(qMem.resolveEntry('t-quota'), 'screening');
  assert.equal(qMem.resolveRestored(undefined, 't-quota'), 'screening');

  const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    get() {
      throw new Error('SecurityError');
    },
    configurable: true
  });
  try {
    assert.equal(readReviewStep('sec'), undefined);
    assert.equal(writeReviewStep('sec', 'extraction'), false);
    assert.equal(resolveReviewEntryStep('sec'), 'screening');
  } finally {
    if (origDesc) {
      Object.defineProperty(globalThis, 'localStorage', origDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  }
});
