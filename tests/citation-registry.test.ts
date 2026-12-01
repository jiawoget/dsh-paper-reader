import assert from 'node:assert/strict';
import test from 'node:test';
import {
  enhanceCitationProse,
  registerPdfCiteLinks,
  syncPdfPlane,
  type PlaneBox
} from '../src/reader/citation-registry.js';

type Child = FakeEl | FakeText | string;

class FakeText {
  readonly nodeType = 3;
  readonly length: number;
  parentElement: FakeEl | null = null;
  constructor(public data: string) {
    this.length = data.length;
  }
  replaceWith(frag: { nodes: Child[] }) {
    const p = this.parentElement;
    const i = p ? p.childNodes.indexOf(this) : -1;
    if (p && i >= 0) {
      const next = frag.nodes.map(n => (typeof n === 'string' ? new FakeText(n) : n));
      next.forEach(n => (n.parentElement = p));
      p.childNodes.splice(i, 1, ...next);
    }
  }
}

class FakeEl {
  readonly nodeType = 1;
  className = '';
  tabIndex = 0;
  role = '';
  ariaLabel = '';
  ariaHidden: string | null = null;
  textContent = '';
  offsetWidth = 600;
  parentElement: FakeEl | null = null;
  readonly childNodes: (FakeEl | FakeText)[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  constructor(readonly tagName: string) {}
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  append(...items: Child[]) {
    for (const item of items) {
      const n = typeof item === 'string' ? new FakeText(item) : item;
      n.parentElement = this;
      this.childNodes.push(n);
    }
  }
  getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 800 });
  closest = (sel: string) => (sel.split(',').includes(this.tagName) ? this : null);
  querySelectorAll = (sel: string) =>
    sel.includes('[data-block-id]')
      ? this.childNodes.filter(
          (c): c is FakeEl => c instanceof FakeEl && Boolean(c.dataset.blockId)
        )
      : [];
}

function withFakeDom(rectOf: (n: FakeText | null) => PlaneBox, run: () => void): void {
  const prev = { document: globalThis.document, NodeFilter: globalThis.NodeFilter };
  const walk = (e: FakeEl, out: FakeText[]) =>
    e.childNodes.forEach(c => (c instanceof FakeText ? out.push(c) : walk(c, out)));
  Object.assign(globalThis, {
    NodeFilter: { SHOW_TEXT: 4 },
    document: {
      createElement: (tag: string) => new FakeEl(tag),
      createDocumentFragment() {
        const nodes: Child[] = [];
        return { nodes, append: (...xs: Child[]) => nodes.push(...xs) };
      },
      createRange: () => ({
        startContainer: null as FakeText | null,
        startOffset: 0,
        setStart(n: FakeText, off: number) {
          this.startContainer = n;
          this.startOffset = off;
        },
        setEnd() {},
        getBoundingClientRect() {
          const r = rectOf(this.startContainer);
          return { ...r, left: r.x, top: r.y };
        }
      }),
      createTreeWalker(root: FakeEl) {
        const texts: FakeText[] = [];
        walk(root, texts);
        let i = 0;
        return { nextNode: () => texts[i++] ?? null };
      }
    }
  });
  try {
    run();
  } finally {
    Object.assign(globalThis, prev);
  }
}

test('suppresses overlapping cite-links in both orderings and preserves focus identity', () => {
  const overlap: PlaneBox = { x: 104, y: 198, width: 28, height: 16 };
  const disjoint: PlaneBox = { x: 320, y: 400, width: 40, height: 16 };
  withFakeDom(
    () => ({ x: 100, y: 200, width: 32, height: 14 }),
    () => {
      for (const linksFirst of [true, false]) {
        const plane = new FakeEl('div');
        const span = Object.assign(new FakeEl('span'), { dataset: { blockId: 'p1-b1' } });
        span.append(linksFirst ? 'Prior [34, 49].' : 'Work [7].');
        plane.append(span);
        const hit = new FakeEl('button');
        const miss = new FakeEl('button');
        const links = [
          { node: hit as never, box: overlap },
          { node: miss as never, box: disjoint }
        ];
        if (linksFirst) {
          registerPdfCiteLinks(plane as never, links);
          assert.equal(hit.tabIndex, 0);
        }
        syncPdfPlane(plane as never);
        if (!linksFirst) {
          registerPdfCiteLinks(plane as never, links);
        }
        assert.deepEqual(
          [hit.tabIndex, hit.style.pointerEvents, hit.ariaHidden],
          [-1, 'none', 'true']
        );
        assert.deepEqual([miss.tabIndex, miss.ariaHidden], [0, null]);
        const focusBtn = () =>
          plane.childNodes.find(n => n instanceof FakeEl && n.className === 'pdf-citation-focus');
        const first = focusBtn();
        syncPdfPlane(plane as never);
        assert.equal(focusBtn(), first);
      }
    }
  );
});

test('unions multi-span PDF citations on same line and splits wrapped lines cleanly', () => {
  const rects = new Map<string, PlaneBox>([
    ['[', { x: 100, y: 200, width: 4, height: 14 }],
    ['34', { x: 104, y: 200, width: 14, height: 14 }],
    [', 49]', { x: 118, y: 200, width: 24, height: 14 }],
    ['[5,', { x: 480, y: 240, width: 18, height: 14 }],
    ['37]', { x: 60, y: 262, width: 18, height: 14 }]
  ]);
  withFakeDom(
    n => rects.get(n?.data ?? '') ?? { x: 0, y: 0, width: 0, height: 0 },
    () => {
      const plane = new FakeEl('div');
      for (const [blockId, parts] of [
        ['b1', ['[', '34', ', 49]']],
        ['b2', ['[5,', '37]']]
      ] as const) {
        for (const text of parts) {
          const span = Object.assign(new FakeEl('span'), { dataset: { blockId } });
          span.append(text);
          plane.append(span);
        }
      }
      const link34 = new FakeEl('button');
      const link49 = new FakeEl('button');
      const link37 = new FakeEl('button');
      registerPdfCiteLinks(plane as never, [
        { node: link34 as never, box: { x: 104, y: 200, width: 14, height: 14 } },
        { node: link49 as never, box: { x: 124, y: 200, width: 14, height: 14 } },
        { node: link37 as never, box: { x: 60, y: 262, width: 18, height: 14 } }
      ]);
      syncPdfPlane(plane as never);
      const btns = plane.childNodes.filter(
        (n): n is FakeEl => n instanceof FakeEl && n.className === 'pdf-citation-focus'
      );
      assert.equal(btns.length, 3);
      assert.match(btns[0].style.cssText, /--cite-w:42px/);
      assert.deepEqual(
        [link34, link49, link37].map(l => [l.tabIndex, l.style.pointerEvents, l.ariaHidden]),
        [
          [-1, 'none', 'true'],
          [-1, 'none', 'true'],
          [-1, 'none', 'true']
        ]
      );
      syncPdfPlane(plane as never);
      const after = plane.childNodes.filter(
        (n): n is FakeEl => n instanceof FakeEl && n.className === 'pdf-citation-focus'
      );
      assert.deepEqual(after, btns);
    }
  );
});

test('enhanceCitationProse groups prose citations and skips code subtrees', () => {
  withFakeDom(
    () => ({ x: 0, y: 0, width: 20, height: 12 }),
    () => {
      const root = new FakeEl('div');
      const p = new FakeEl('p');
      const code = new FakeEl('code');
      p.append('Compare [34, 49] and ［7–9，7；12］.');
      code.append('arr[1]');
      root.append(p, code);
      enhanceCitationProse(root as never);
      const marks = p.childNodes.filter(
        (n): n is FakeEl => n instanceof FakeEl && n.className === 'paper-citation'
      );
      assert.deepEqual(
        marks.map(m => [m.textContent, m.role, m.tabIndex, m.ariaLabel]),
        [
          ['[34, 49]', 'button', 0, 'References 34, 49'],
          ['［7–9，7；12］', 'button', 0, 'References 7, 8, 9, 12']
        ]
      );
      assert.equal(code.childNodes.length, 1);
    }
  );
});
