import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { DocumentInfo, GraphPaper } from '../src/shared/types.js';
import { infoTip, researchIcon } from '../src/reader/research/icons.js';
import {
  createWorkspaceFloatCallbacks,
  PaperFloatBar,
  type PaperFloatCallbacks,
  type PaperFloatTarget
} from '../src/reader/research/paper-float-bar.js';
import type {
  InspectTarget,
  ResearchOpenContext,
  ResearchShellContext
} from '../src/reader/research/state.js';

class FakeNode extends EventTarget {
  parentElement: FakeNode | null = null;
  readonly children: FakeNode[] = [];
  get isConnected(): boolean {
    if ((this as FakeNode) === fakeDoc.body) {
      return true;
    }
    for (let cur = this.parentElement; cur; cur = cur.parentElement) {
      if (cur === fakeDoc.body) {
        return true;
      }
    }
    return false;
  }
  contains(node: FakeNode | null): boolean {
    for (let cur = node; cur; cur = cur.parentElement) {
      if (cur === this) {
        return true;
      }
    }
    return false;
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n !== 'string') {
        n.remove();
        n.parentElement = this;
        this.children.push(n);
      }
    }
  }
  remove(): void {
    if (!this.parentElement) {
      return;
    }
    const i = this.parentElement.children.indexOf(this);
    if (i >= 0) {
      this.parentElement.children.splice(i, 1);
    }
    this.parentElement = null;
  }
}

class FakeEl extends FakeNode {
  tagName: string;
  className = '';
  hidden = false;
  disabled = false;
  type = '';
  textContent = '';
  ariaLabel = '';
  title = '';
  offsetWidth = 240;
  offsetHeight = 36;
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    getPropertyValue: (k: string) => string;
  } = Object.assign({} as Record<string, string>, {
    setProperty: (k: string, v: string) => {
      this.style[k] = v;
    },
    getPropertyValue: (k: string) => this.style[k] ?? ''
  });
  rect = { left: 100, right: 500, top: 120, bottom: 200, width: 400, height: 80 };
  readonly classList = {
    add: (...cls: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      cls.forEach(c => s.add(c));
      this.className = [...s].join(' ');
    },
    remove: (...cls: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      cls.forEach(c => s.delete(c));
      this.className = [...s].join(' ');
    },
    contains: (c: string) => this.className.split(/\s+/).includes(c)
  };
  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  focus(): void {
    fakeDoc.activeElement = this;
  }
  matches(sel: string): boolean {
    return sel.includes('[data-paper-float="1"]')
      ? this.dataset.paperFloat === '1'
      : sel
          .split(',')
          .map(s => s.trim().toLowerCase())
          .includes(this.tagName.toLowerCase());
  }
  closest(sel: string): FakeEl | null {
    if (this.matches(sel)) {
      return this;
    }
    for (let cur = this.parentElement; cur; cur = cur.parentElement) {
      if (cur instanceof FakeEl && cur.matches(sel)) {
        return cur;
      }
    }
    return null;
  }
  querySelector(sel: string): FakeEl | null {
    for (const c of this.children) {
      if (c instanceof FakeEl) {
        if (c.matches(sel)) {
          return c;
        }
        const h = c.querySelector(sel);
        if (h) {
          return h;
        }
      }
    }
    return null;
  }
}

const fakeDoc = Object.assign(new EventTarget(), {
  body: new FakeEl('body'),
  activeElement: null as FakeEl | null,
  createElement: (t: string) => new FakeEl(t),
  createElementNS: (_ns: string, t: string) => new FakeEl(t)
});
const fakeWin = Object.assign(new EventTarget(), { innerWidth: 1280, innerHeight: 800 });

function installFakeDom(t: TestContext): void {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    Node: globalThis.Node,
    Element: globalThis.Element,
    innerWidth: (globalThis as Record<string, unknown>).innerWidth,
    innerHeight: (globalThis as Record<string, unknown>).innerHeight,
    navigator: globalThis.navigator
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { language: 'en-US' },
    configurable: true
  });
  Object.assign(globalThis, {
    document: fakeDoc,
    window: fakeWin,
    Node: FakeNode,
    Element: FakeEl,
    innerWidth: 1280,
    innerHeight: 800
  });
  t.after(() => {
    Object.defineProperty(globalThis, 'navigator', { value: prev.navigator, configurable: true });
    Object.assign(globalThis, {
      document: prev.document,
      window: prev.window,
      Node: prev.Node,
      Element: prev.Element,
      innerWidth: prev.innerWidth,
      innerHeight: prev.innerHeight
    });
  });
}

const noop = () => undefined;
const noopCallbacks: PaperFloatCallbacks = {
  onRead: noop,
  onAskAi: noop,
  onCitations: noop,
  onCitationMap: noop
};
const box = (left: number, top: number, width: number, height: number) => ({
  left,
  right: left + width,
  top,
  bottom: top + height,
  width,
  height
});
const makeBoxEl = (tag: string, left: number, top: number, width: number, height: number) =>
  Object.assign(document.createElement(tag), { rect: box(left, top, width, height) });

const samplePaper = (inLibrary = false): GraphPaper => ({
  id: 'W42',
  openAlexId: 'W42',
  title: 'FlashAttention',
  authors: ['Tri Dao'],
  firstAuthor: 'Tri Dao',
  lastAuthor: 'Tri Dao',
  year: 2022,
  doi: '10.48550/arXiv.2205.14135',
  source: 'openalex',
  inLibrary,
  ...(inLibrary ? { docId: 'doc-42' } : {})
});

test('researchIcon uses 24x24 REicon 1.5px stroke frame and infoTip creates accessible tooltip button', t => {
  installFakeDom(t);
  const svg = researchIcon('read');
  assert.deepEqual(
    ['width', 'height', 'viewBox', 'stroke-width', 'aria-hidden'].map(k => svg.getAttribute(k)),
    ['24', '24', '0 0 24 24', '1.5', 'true']
  );
  assert.ok((svg.children[0]?.getAttribute('d') ?? '').length > 10);
  const tip = infoTip('Explains deep search', 'Deep Search');
  Object.assign(tip, { rect: box(300, 20, 44, 44) });
  document.body.append(tip);
  assert.equal(tip.dataset.tip, 'Explains deep search');
  assert.match(tip.ariaLabel ?? '', /Deep Search/);
  assert.equal(tip.children.length, 1);
  assert.equal(tip.getAttribute('aria-expanded'), 'false');
  Object.assign(globalThis, { innerWidth: 390 });
  tip.dispatchEvent(new Event('click'));
  assert.equal(tip.classList.contains('is-open'), true);
  assert.equal(tip.getAttribute('aria-expanded'), 'true');
  assert.equal(tip.style.getPropertyValue('--tip-shift'), '-246px');
  document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(tip.classList.contains('is-open'), false);
  assert.equal(tip.getAttribute('aria-expanded'), 'false');
  tip.dispatchEvent(new Event('click'));
  assert.equal(tip.classList.contains('is-open'), true);
  document.dispatchEvent(new Event('pointerdown'));
  assert.equal(tip.classList.contains('is-open'), false);
  tip.remove();
});

test('PaperFloatBar stays hidden at rest, reveals 5 actions for external and 4 for saved papers, clamps bounds, and handles Escape/scroll', async t => {
  installFakeDom(t);
  const host = document.createElement('section');
  document.body.append(host);
  const calls: string[] = [];
  const rec = (name: string) => (target: PaperFloatTarget) => {
    calls.push(name + ':' + (target.doc?.id ?? target.paper?.id));
  };
  const bar = new PaperFloatBar(host, {
    onRead: rec('read'),
    onAskAi: rec('ask'),
    onCitations: rec('cit'),
    onCitationMap: rec('map'),
    onSave: target => {
      calls.push('save:' + target.paper?.id);
      target.inLibrary = true;
      if (target.paper) {
        target.paper.inLibrary = true;
      }
    }
  });
  const barBtns = [...bar.root.children] as HTMLButtonElement[];
  assert.equal(bar.root.hidden, true);
  assert.equal(bar.root.classList.contains('is-visible'), false);

  const extCard = makeBoxEl('article', 1120, 10, 158, 70);
  host.append(extCard);
  bar.attach(extCard, { paper: samplePaper(false) });
  assert.equal(extCard.dataset.paperFloat, '1');
  assert.equal(extCard.children.length, 0);

  bar.showFor(extCard);
  assert.equal(bar.root.hidden, false);
  assert.deepEqual(
    barBtns.filter(b => !b.hidden).map(b => b.dataset.action),
    ['read', 'ask-ai', 'citations', 'citation-map', 'save']
  );
  assert.equal(bar.root.style.left, '872px');
  assert.equal(bar.root.style.top, '18px');

  const saveBtn = barBtns.find(b => b.dataset.action === 'save')!;
  saveBtn.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.deepEqual(calls, ['save:W42']);
  assert.equal(saveBtn.hidden, true);

  const libRow = makeBoxEl('div', 60, 220, 380, 110);
  const doc: DocumentInfo = { id: 'doc-1', title: 'Attention', kind: 'pdf', defaultPage: 1 };
  host.append(libRow);
  bar.attach(libRow, { doc, inLibrary: true });
  bar.showFor(libRow);
  assert.deepEqual(
    barBtns.filter(b => !b.hidden).map(b => b.dataset.action),
    ['read', 'ask-ai', 'citations', 'citation-map']
  );
  assert.equal(bar.root.style.left, '448px');
  assert.equal(bar.root.style.top, '228px');
  Object.assign(globalThis, { innerWidth: 390 });
  bar.showFor(libRow);
  assert.equal(bar.root.style.top, '');
  assert.equal(bar.root.style.left, '');
  Object.assign(globalThis, { innerWidth: 1280 });
  bar.showFor(libRow);

  barBtns.find(b => b.dataset.action === 'ask-ai')!.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.deepEqual(calls, ['save:W42', 'ask:doc-1']);
  assert.equal(bar.root.hidden, true);

  bar.showFor(libRow);
  host.dispatchEvent(new Event('scroll'));
  assert.equal(bar.root.hidden, true);
  bar.showFor(libRow);
  barBtns[0].focus();
  host.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(bar.root.hidden, true);
  assert.strictEqual(document.activeElement, libRow);
  bar.destroy();
  assert.equal(bar.root.parentElement, null);
});

test('PaperFloatBar outside placement never overlaps hovered row across wide, compact, and narrow viewports', t => {
  installFakeDom(t);
  const host = document.createElement('section');
  document.body.append(host);
  const bar = new PaperFloatBar(host, noopCallbacks, { placement: 'outside' });
  Object.defineProperty(bar.root, 'offsetWidth', {
    get: () => (bar.root.classList.contains('is-compact') ? 150 : 320)
  });
  const row = document.createElement('div');
  const doc: DocumentInfo = { id: 'd1', title: 'P', kind: 'pdf', defaultPage: 1 };
  host.append(row);
  bar.attach(row, { doc, inLibrary: true });
  for (const [iw, ih, left, top, compact, expLeft, expTop] of [
    [1440, 900, 387, 200, false, '1061px', '210px'],
    [1024, 768, 179, 200, true, '853px', '210px'],
    [800, 768, 67, 200, null, null, '160px'],
    [800, 768, 67, 20, null, null, '80px']
  ] as const) {
    Object.assign(globalThis, { innerWidth: iw, innerHeight: ih });
    Object.assign(row, { rect: box(left, top, 666, 56) });
    bar.showFor(row);
    if (compact !== null) {
      assert.equal(bar.root.classList.contains('is-compact'), compact);
    }
    if (expLeft !== null) {
      assert.equal(bar.root.style.left, expLeft);
    }
    assert.equal(bar.root.style.top, expTop);
  }
  bar.destroy();
});

test('PaperFloatBar isolates busy target on mid-save hover and hides after busy when pointer leaves', async t => {
  installFakeDom(t);
  const host = document.createElement('section');
  document.body.append(host);
  let resolveSave!: () => void;
  const bar = new PaperFloatBar(host, {
    ...noopCallbacks,
    onSave: target =>
      new Promise<void>(r => {
        resolveSave = () => {
          target.inLibrary = true;
          if (target.paper) {
            target.paper.inLibrary = true;
          }
          r();
        };
      })
  });
  const cardA = makeBoxEl('article', 40, 80, 600, 120);
  const cardB = makeBoxEl('article', 40, 220, 600, 120);
  host.append(cardA, cardB);
  bar.attach(cardA, { paper: samplePaper(false) });
  bar.attach(cardB, {
    doc: { id: 'doc-b', title: 'B', kind: 'pdf', defaultPage: 1 },
    inLibrary: true
  });
  bar.showFor(cardA);
  assert.equal(bar.root.style.top, '160px');
  const saveBtn = ([...bar.root.children] as HTMLButtonElement[]).find(
    b => b.dataset.action === 'save'
  )!;
  saveBtn.dispatchEvent(new Event('click'));
  assert.equal(saveBtn.disabled, true);
  bar.showFor(cardB);
  assert.equal(bar.root.style.top, '160px');
  assert.equal(saveBtn.hidden, false);
  host.dispatchEvent(
    Object.assign(new Event('pointerout'), { relatedTarget: cardB, pointerType: 'mouse' })
  );
  await new Promise(r => setTimeout(r, 220));
  assert.equal(bar.root.hidden, false);
  resolveSave();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(bar.root.hidden, true);
  bar.destroy();
});

test('createWorkspaceFloatCallbacks routes Read, Ask AI, Citations, and Citation Map targets cleanly', async () => {
  const inspected: InspectTarget[] = [];
  const opened: { view: string; ctx?: ResearchOpenContext }[] = [];
  const shell: ResearchShellContext = {
    activeDocId: () => 'doc-1',
    activeTopic: () => '',
    setActiveTopic: () => undefined,
    openContext: () => undefined,
    openView: (view, ctx) => {
      opened.push({ view, ctx });
    },
    inspectInReader: async target => {
      inspected.push(target);
    },
    notifyDocumentMutated: () => undefined
  };
  const cb = createWorkspaceFloatCallbacks(() => shell);
  const localTarget: PaperFloatTarget = {
    doc: { id: 'doc-1', title: 'Local', kind: 'pdf', defaultPage: 1 },
    inLibrary: true
  };
  const extTarget: PaperFloatTarget = { paper: samplePaper(false) };
  await cb.onRead(localTarget);
  await cb.onAskAi(localTarget);
  cb.onCitations(localTarget);
  cb.onCitations(extTarget);
  cb.onCitationMap(localTarget);
  cb.onCitationMap(extTarget);
  assert.deepEqual(inspected, [
    { docId: 'doc-1', page: 1 },
    { docId: 'doc-1', page: 1, openChat: true }
  ]);
  assert.deepEqual(opened, [
    { view: 'citations', ctx: { docId: 'doc-1' } },
    {
      view: 'citations',
      ctx: {
        docId: undefined,
        doi: '10.48550/arXiv.2205.14135',
        arxivId: undefined,
        query: 'FlashAttention'
      }
    },
    { view: 'citation-map', ctx: { seedDocId: 'doc-1' } },
    { view: 'citation-map', ctx: { query: 'W42' } }
  ]);
});
