import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pagePoint,
  regionAnchor,
  readRegion,
  regionBox
} from '../src/reader/pdf/region-geometry.js';
import * as geometry from '../src/reader/pdf/region-geometry.js';
import { box } from '../src/reader/pdf/model.js';
import { serializePageRender, watchDevicePixelRatio } from '../src/reader/pdf/raster.js';
import { pngDataUrlToBlob, regionPngFilename } from '../src/reader/region-png.js';

const figurePassages = [
  {
    label: 'Figure 6',
    box: box(54, 194, 240, 17),
    illustration: box(54, 70, 240, 118)
  },
  {
    label: 'Figure 7',
    box: box(317.5, 176, 241, 26),
    illustration: box(317.5, 70, 241, 100)
  }
];

test('a cropped detail names its figure, while a rectangle across figures keeps a neutral page label', () => {
  assert.equal(
    geometry.figureAtRegion({ x: 82, y: 80, width: 95, height: 70 }, figurePassages),
    'Figure 6'
  );
  assert.equal(
    geometry.figureAtRegion({ x: 55, y: 70, width: 475, height: 115 }, figurePassages),
    undefined
  );
  assert.equal(
    geometry.figureAtRegion({ x: 82, y: 315, width: 80, height: 18 }, figurePassages),
    undefined
  );
});

test('a screenshot citation uses only an identified figure or table number', () => {
  const labels = [
    '第 6 页截图 · 图 7',
    'Page 8 screenshot · Table 12b',
    'Page 2 screenshot · Fig. 3a',
    '第 3 页截图 · 表 4',
    'Page 6 screenshot',
    '第 6 页截图',
    'Page 4 screenshot · see Figure 2',
    'Figure 2 is compared to Figure 3'
  ];
  assert.deepEqual(
    labels.map(label => geometry.screenshotFigureLabel(label)),
    ['图 7', 'Table 12b', 'Fig. 3a', '表 4', undefined, undefined, undefined, undefined]
  );
});

test('a reverse drag over a zoomed and clipped page reopens on the same PDF coordinates', () => {
  const plane = { x: -180, y: -420, width: 1200, height: 1600 };
  const a = pagePoint(420, 380, plane);
  const b = pagePoint(60, -20, plane);
  const id = regionAnchor(a, b);
  assert.equal(id, 'region-2000-2500-5000-5000');
  assert.deepEqual(regionBox(readRegion(id!)!, { x: 0, y: 0, width: 600, height: 800 }), {
    x: 120,
    y: 200,
    width: 180,
    height: 200
  });
});

test('empty, malformed and off-page saved captures cannot resolve to a different area', () => {
  assert.equal(regionAnchor({ x: 10, y: 20 }, { x: 10, y: 100 }), undefined);
  assert.deepEqual(pagePoint(-5, 5000, { x: 0, y: 0, width: 400, height: 600 }), {
    x: 0,
    y: 10000
  });
  for (const value of [
    'region-0-0-0-30',
    'region-10-4-8-30',
    'region-0-1-10001-10000',
    'region-0-1-400-500x',
    'fig-6'
  ]) {
    assert.equal(readRegion(value), undefined);
  }
});

test('pngDataUrlToBlob decodes valid PNG magic bytes and regionPngFilename sanitizes titles', async () => {
  const tinyPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const blob = pngDataUrlToBlob(tinyPng);
  assert.equal(blob.type, 'image/png');
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.throws(() => pngDataUrlToBlob('data:image/jpeg;base64,AAAA'));
  assert.equal(regionPngFilename('PagedAttention.pdf', 6), 'PagedAttention-p6-region.png');
  assert.equal(regionPngFilename('  /论文: A*B?  ', 0), '论文-A-B-p1-region.png');
  assert.equal(regionPngFilename('///', 3.8), 'paper-p3-region.png');
  assert.equal(regionPngFilename('test', Infinity), 'test-p1-region.png');
});

test('serializePageRender queues same-page renders serially and releases cleanly on abort', async () => {
  const pageA = {};
  const pageB = {};
  const order: string[] = [];
  const gate = Promise.withResolvers<void>();
  const aborted = new AbortController();

  const first = serializePageRender(pageA, async () => {
    order.push('a1-start');
    await gate.promise;
    order.push('a1-end');
    return 'one';
  });
  const cancelled = serializePageRender(
    pageA,
    async () => {
      order.push('cancelled-should-not-run');
      return 'never';
    },
    aborted.signal
  );
  const second = serializePageRender(pageA, async () => {
    order.push('a2');
    return 'two';
  });
  const other = serializePageRender(pageB, async () => {
    order.push('b1');
    return 'other';
  });

  assert.equal(await other, 'other');
  aborted.abort(new Error('cancelled'));
  await assert.rejects(cancelled, /cancelled/);
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), ['one', 'two']);
  assert.deepEqual(order, ['a1-start', 'b1', 'a1-end', 'a2']);
});

test('watchDevicePixelRatio re-arms matchMedia on DPR change and cleans up without polling', () => {
  const prevWindow = globalThis.window;
  assert.doesNotThrow(() => watchDevicePixelRatio(() => undefined)());

  let dpr = 1;
  const queries: string[] = [];
  const active = new Map<string, Set<() => void>>();
  const mockWindow = {
    get devicePixelRatio() {
      return dpr;
    },
    matchMedia(query: string) {
      queries.push(query);
      const listeners = new Set<() => void>();
      active.set(query, listeners);
      return {
        addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn)
      };
    }
  };
  Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true });
  try {
    const ac = new AbortController();
    let changes = 0;
    const dispose = watchDevicePixelRatio(() => changes++, ac.signal);
    assert.deepEqual(queries, ['(resolution: 1dppx)']);
    assert.equal(active.get('(resolution: 1dppx)')?.size, 1);

    dpr = 2;
    for (const fn of [...(active.get('(resolution: 1dppx)') ?? [])]) {
      fn();
    }
    assert.equal(changes, 1);
    assert.equal(active.get('(resolution: 1dppx)')?.size, 0);
    assert.deepEqual(queries, ['(resolution: 1dppx)', '(resolution: 2dppx)']);
    assert.equal(active.get('(resolution: 2dppx)')?.size, 1);

    dispose();
    assert.equal(active.get('(resolution: 2dppx)')?.size, 0);
    ac.abort();
  } finally {
    Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
  }
});

test('watchDevicePixelRatio handles iframe ancestor matchMedia, screen.change, dedup, and cross-origin parents', () => {
  const prevWindow = globalThis.window;
  let dpr = 1;
  const makeBus = () => {
    const active = new Map<string, Set<() => void>>();
    return {
      active,
      matchMedia(query: string) {
        let listeners = active.get(query);
        if (!listeners) {
          listeners = new Set();
          active.set(query, listeners);
        }
        return {
          addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
          removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn)
        };
      }
    };
  };
  const childBus = makeBus();
  const parentBus = makeBus();
  const screenListeners = new Set<() => void>();
  const mockWindow = {
    get devicePixelRatio() {
      return dpr;
    },
    matchMedia: childBus.matchMedia,
    parent: { matchMedia: parentBus.matchMedia },
    top: {
      get matchMedia() {
        throw new Error('Blocked cross-origin frame');
      }
    },
    screen: {
      addEventListener: (_type: string, fn: () => void) => screenListeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => screenListeners.delete(fn)
    }
  };
  Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true });
  try {
    let changes = 0;
    const dispose = watchDevicePixelRatio(() => changes++);
    assert.equal(childBus.active.get('(resolution: 1dppx)')?.size, 1);
    assert.equal(parentBus.active.get('(resolution: 1dppx)')?.size, 1);
    assert.equal(screenListeners.size, 1);

    // Unchanged DPR screen event is ignored.
    for (const fn of [...screenListeners]) {
      fn();
    }
    assert.equal(changes, 0);

    // Parent matchMedia + simultaneous child matchMedia in same epoch fire once.
    dpr = 1.5;
    const staleChild = [...(childBus.active.get('(resolution: 1dppx)') ?? [])];
    for (const fn of [...(parentBus.active.get('(resolution: 1dppx)') ?? [])]) {
      fn();
    }
    for (const fn of staleChild) {
      fn();
    }
    assert.equal(changes, 1);
    assert.equal(childBus.active.get('(resolution: 1.5dppx)')?.size, 1);
    assert.equal(parentBus.active.get('(resolution: 1.5dppx)')?.size, 1);

    // Screen change event fires when DPR updates even if matchMedia stays silent.
    dpr = 1;
    for (const fn of [...screenListeners]) {
      fn();
    }
    assert.equal(changes, 2);
    assert.equal(childBus.active.get('(resolution: 1dppx)')?.size, 1);

    dispose();
    assert.equal(childBus.active.get('(resolution: 1dppx)')?.size, 0);
    assert.equal(parentBus.active.get('(resolution: 1dppx)')?.size, 0);
    assert.equal(screenListeners.size, 0);
  } finally {
    Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
  }
});
