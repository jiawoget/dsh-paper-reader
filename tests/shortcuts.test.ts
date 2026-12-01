import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installShortcuts, type ReaderShortcutActions } from '../src/reader/shortcuts.js';

type KeyOpts = Partial<
  Pick<KeyboardEvent, 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'keyCode'>
> & { key: string; code: string; target?: EventTarget };

class MockDoc extends EventTarget {
  popoverOpen = false;
  inPdfText = false;
  querySelector(sel: string) {
    return sel === ':popover-open:not([popover="manual"])' && this.popoverOpen ? {} : null;
  }
  getElementById() {
    return null;
  }
  getSelection() {
    return this.inPdfText ? { focusNode: { parentElement: { closest: () => ({}) } } } : null;
  }
}

const makeTarget = (matched: string[] = []): EventTarget => {
  const node = new EventTarget();
  return Object.assign(node, {
    closest: (sel: string) => (sel.split(',').some(p => matched.includes(p.trim())) ? node : null)
  });
};

function fireKey(doc: MockDoc, { target, ...o }: KeyOpts): boolean {
  const mods = new Set([
    o.shiftKey && 'Shift',
    o.ctrlKey && 'Control',
    o.metaKey && 'Meta',
    o.altKey && 'Alt'
  ]);
  const event = Object.assign(new Event('keydown', { cancelable: true }), {
    keyCode: 0,
    ...o,
    getModifierState: (mod: string) => mods.has(mod)
  });
  Object.defineProperty(event, 'target', { value: target ?? makeTarget() });
  doc.dispatchEvent(event);
  return event.defaultPrevented;
}

function harness() {
  const calls: string[] = [];
  const s = {
    capturing: false,
    searchOpen: false,
    menuOpen: false,
    cardOpen: false,
    drawerOpen: false,
    workspaceOpen: false
  };
  const log = (n: string) => () => void calls.push(n);
  const hit = (n: string) => () => {
    calls.push(n);
    return true;
  };
  const actions: ReaderShortcutActions = {
    isCapturing: () => s.capturing,
    isPlacingPin: () => false,
    isSearchOpen: () => s.searchOpen,
    isMenuOpen: () => s.menuOpen,
    isCardOpen: () => s.cardOpen,
    isRailModal: () => false,
    openSearch: log('openSearch'),
    closeSearch: log('closeSearch'),
    cancelCapture: log('cancelCapture'),
    closeMenu: log('closeMenu'),
    dismissDrawer: () => (s.drawerOpen ? hit('dismissDrawer')() : false),
    dismissCard: log('dismissCard'),
    openLibrary: log('openLibrary'),
    openPageJump: hit('openPageJump'),
    beginCapture: hit('beginCapture'),
    stepPage: d => hit(d > 0 ? 'next' : 'prev')(),
    stepHistory: d => void calls.push(`history:${d}`),
    toggleBilingual: log('bilingual'),
    toggleSidebar: tab => void calls.push(`sidebar:${tab}`),
    stepZoom: delta => void calls.push(`zoom:${delta}`),
    isResearchWorkspaceOpen: () => s.workspaceOpen,
    toggleResearchWorkspace: log('toggleWorkspace'),
    handleWorkspaceEscape: hit('workspaceEscape')
  };
  const doc = new MockDoc();
  return { doc, s, calls, controller: installShortcuts(actions, doc) };
}

test('tinykeys handles reading keys, zoom chords, Control++ suppression, and PDF caret guard', () => {
  const { doc, calls, controller } = harness();
  try {
    const seq: [KeyOpts, boolean][] = [
      [{ key: '?', code: 'Slash', shiftKey: true }, true],
      [{ key: '+', code: 'Equal', shiftKey: true }, true],
      [{ key: '=', code: 'Equal' }, true],
      [{ key: '+', code: 'NumpadAdd' }, true],
      [{ key: '-', code: 'Minus' }, true],
      [{ key: '+', code: 'Equal', ctrlKey: true }, false],
      [{ key: 'b', code: 'KeyB', ctrlKey: true }, false],
      ...(['b', 'n', 'c', 'm', 'r', 'l', 'g', 's'] as const).map((k): [KeyOpts, boolean] => [
        { key: k, code: `Key${k.toUpperCase()}` },
        true
      ]),
      [{ key: 'ArrowRight', code: 'ArrowRight' }, true],
      [{ key: 'ArrowLeft', code: 'ArrowLeft' }, true]
    ];
    for (const [opts, expected] of seq) {
      assert.equal(fireKey(doc, opts), expected);
    }
    doc.inPdfText = true;
    assert.equal(fireKey(doc, { key: 'ArrowRight', code: 'ArrowRight' }), false);
    assert.equal(
      calls.join(','),
      'zoom:1,zoom:1,zoom:1,zoom:-1,bilingual,sidebar:notes,sidebar:contents,sidebar:marks,sidebar:reference,openLibrary,openPageJump,beginCapture,next,prev'
    );
  } finally {
    controller.dispose();
  }
});

test('global chords, Alt+Arrow history, Escape cascade, IME/editable guards, and dispose()', () => {
  const { doc, s, calls, controller } = harness();
  const input = makeTarget(['input']);
  const cm = makeTarget(['.cm-editor']);
  const seq: [KeyOpts, boolean][] = [
    [{ key: 'r', code: 'KeyR', ctrlKey: true, shiftKey: true, target: input }, true],
    [{ key: 'f', code: 'KeyF', metaKey: true, target: input }, true],
    [{ key: 'f', code: 'KeyF', ctrlKey: true, target: cm }, false],
    [{ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }, true],
    [{ key: 'ArrowRight', code: 'ArrowRight', altKey: true }, true],
    [{ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true, target: input }, false]
  ];
  for (const [opts, expected] of seq) {
    assert.equal(fireKey(doc, opts), expected);
  }
  s.searchOpen = s.cardOpen = s.drawerOpen = s.menuOpen = s.capturing = s.workspaceOpen = true;
  for (const field of [
    'workspaceOpen',
    'capturing',
    'menuOpen',
    'drawerOpen',
    'cardOpen'
  ] as const) {
    fireKey(doc, { key: 'Escape', code: 'Escape' });
    s[field] = false;
  }
  fireKey(doc, { key: 'Escape', code: 'Escape' });
  assert.equal(fireKey(doc, { key: 'Escape', code: 'Escape', isComposing: true }), false);
  assert.equal(fireKey(doc, { key: 'Escape', code: 'Escape', keyCode: 229 }), false);
  doc.popoverOpen = true;
  assert.equal(fireKey(doc, { key: 'b', code: 'KeyB' }), false);
  doc.popoverOpen = false;
  assert.equal(
    calls.join(','),
    'toggleWorkspace,openSearch,history:back,history:forward,workspaceEscape,cancelCapture,closeMenu,dismissDrawer,dismissCard,closeSearch'
  );
  calls.length = 0;
  controller.dispose();
  assert.equal(fireKey(doc, { key: 'b', code: 'KeyB' }), false);
  assert.deepEqual(calls, []);
});
