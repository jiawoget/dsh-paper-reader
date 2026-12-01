import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  activeSkin,
  DEFAULT_SKIN_ID,
  listSkins,
  mountSkinHost,
  notifySkinHighlight,
  notifySkinPage,
  notifySkinSheetMounted,
  onSkinChange,
  registerSheetSnapshot,
  registerSkin,
  registerSkinGlideTrack,
  runSkinLayoutTransition,
  selectSkin
} from '../src/reader/skin/host.js';
import type { SheetSnapshot, SkinDefinition, SkinPageState } from '../src/reader/skin/types.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

function createStorageMock(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    }
  };
}

function createDomStub(initialSkin = '') {
  const meta = { name: 'theme-color', content: '' };
  const dataset: Record<string, string> = { theme: 'light', ...(initialSkin ? { skin: initialSkin } : {}) };
  return {
    hidden: false,
    documentElement: { dataset },
    head: { append() {} },
    querySelector: (sel: string) => (sel === 'meta[name="theme-color"]' ? meta : null),
    createElement: () => meta,
    defaultView: { getComputedStyle: () => ({ getPropertyValue: () => '#ffffff' }) }
  };
}

describe('pluggable multi-skin host', () => {
  test('supports N skins, clean unmount before mount, exact docId replay, and fallback on unknown stored ID', () => {
    const prevDoc = globalThis.document;
    const prevStorage = globalThis.localStorage;
    const prevMatchMedia = globalThis.matchMedia;
    const dom = createDomStub();
    const storage = createStorageMock({ 'reader.skin': 'nonexistent-skin' });
    Object.defineProperty(globalThis, 'document', { value: dom, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
    Object.defineProperty(globalThis, 'matchMedia', {
      value: () => ({ matches: false }),
      configurable: true
    });

    try {
      const events: string[] = [];
      const pagesSeen: SkinPageState[] = [];
      const sheetsSeen: string[] = [];
      const highlightsSeen: string[] = [];
      let layoutHandled = false;
      let deferredApply: (() => void) | undefined;

      const skinA: SkinDefinition = {
        id: DEFAULT_SKIN_ID,
        label: () => 'Blue Ink',
        hooks: () => ({
          mount: () => events.push('ink:mount'),
          unmount: () => events.push('ink:unmount'),
          onPageChange: s => pagesSeen.push(s),
          onTransitionTo: (next, apply) => {
            events.push(`ink:transition->${next.id}`);
            deferredApply = apply;
            return true;
          }
        })
      };
      const skinB: SkinDefinition = {
        id: 'classic',
        label: () => 'Classic'
      };
      const skinC: SkinDefinition = {
        id: 'sepia-mock',
        label: () => 'Sepia Mock',
        hooks: () => ({
          mount: rt => {
            events.push(`sepia:mount:${rt.activeId}:${rt.glideTracks().length}`);
          },
          unmount: () => events.push('sepia:unmount'),
          onPageChange: s => pagesSeen.push(s),
          onSheetMounted: (_host, prev, next) => sheetsSeen.push(`${Boolean(prev)}->${Boolean(next)}`),
          onLayoutTransition: update => {
            layoutHandled = true;
            update();
            return true;
          },
          onHighlightCommit: (_range, color) => highlightsSeen.push(color),
          onGlideTrackRegistered: track => events.push(`sepia:glide:${track.currentSelector}`)
        })
      };

      registerSkin(skinA);
      registerSkin(skinB);
      registerSkin(skinC);
      assert.deepEqual(
        listSkins().map(s => s.id),
        ['ink', 'classic', 'sepia-mock']
      );

      mountSkinHost();
      assert.equal(activeSkin()?.id, DEFAULT_SKIN_ID);
      assert.equal(dom.documentElement.dataset.skin, DEFAULT_SKIN_ID);
      assert.deepEqual(events, ['ink:mount']);

      notifySkinPage({ docId: 'paper-1', page: 2, pages: 12 });
      notifySkinPage({ docId: 'paper-2', page: 2, pages: 12 });
      assert.deepEqual(pagesSeen, [
        { docId: 'paper-1', page: 2, pages: 12 },
        { docId: 'paper-2', page: 2, pages: 12 }
      ]);

      assert.equal(selectSkin('unknown-id'), false);
      assert.equal(activeSkin()?.id, DEFAULT_SKIN_ID);

      const notified: string[] = [];
      const unsub = onSkinChange(skin => notified.push(skin.id));
      assert.equal(selectSkin('sepia-mock'), true);
      assert.equal(activeSkin()?.id, DEFAULT_SKIN_ID);
      assert.ok(deferredApply);
      deferredApply();
      assert.equal(activeSkin()?.id, 'sepia-mock');
      assert.equal(storage.getItem('reader.skin'), 'sepia-mock');
      assert.equal(dom.documentElement.dataset.skin, 'sepia-mock');
      assert.deepEqual(notified, ['sepia-mock']);
      assert.deepEqual(events, ['ink:mount', 'ink:transition->sepia-mock', 'ink:unmount', 'sepia:mount:sepia-mock:0']);
      assert.deepEqual(pagesSeen.at(-1), { docId: 'paper-2', page: 2, pages: 12 });

      const fakeEl = {} as HTMLElement;
      const fakeSnap = { boxWidth: 100, boxHeight: 200 } as SheetSnapshot;
      registerSheetSnapshot(fakeEl, fakeSnap);
      registerSkinGlideTrack(fakeEl, '.active');
      notifySkinSheetMounted(fakeEl, undefined, fakeEl);
      let updated = false;
      runSkinLayoutTransition(
        () => {
          updated = true;
        },
        () => []
      );
      notifySkinHighlight({} as Range, 'green');
      assert.equal(updated, true);
      assert.equal(layoutHandled, true);
      assert.deepEqual(sheetsSeen, ['false->true']);
      assert.deepEqual(highlightsSeen, ['green']);
      assert.equal(events.at(-1), 'sepia:glide:.active');

      assert.equal(selectSkin('classic'), true);
      assert.equal(activeSkin()?.id, 'classic');
      assert.equal(events.at(-1), 'sepia:unmount');
      unsub();
    } finally {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
      Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true });
      Object.defineProperty(globalThis, 'matchMedia', { value: prevMatchMedia, configurable: true });
    }
  });
});

describe('skin build artifacts', () => {
  test('dist/web has external skin-init.js, zero inline scripts, and rewritten font URLs', () => {
    const webDir = path.join(repoRoot, 'dist/web');
    assert.ok(existsSync(path.join(webDir, 'skin-init.js')), 'dist/web/skin-init.js should exist');
    const html = readFileSync(path.join(webDir, 'index.html'), 'utf8');
    assert.match(html, /<script src="\.\/skin-init\.js"><\/script>/);
    const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gi)];
    assert.equal(inlineScripts.length, 0, 'dist/web/index.html must not contain inline <script> tags');
    const bundleCss = readFileSync(path.join(webDir, 'reader.bundle.css'), 'utf8');
    assert.ok(bundleCss.includes('url(./assets/fonts/Newsreader-'), 'rewritten Newsreader font URL missing');
    assert.ok(!bundleCss.includes('../../assets/'), 'unrewritten relative ../../assets/ URL found in bundle');
  });
});
