import assert from 'node:assert/strict';
import type { Page } from '@playwright/test';
import { assertMobilePanelTargets } from './dom-probes.js';

export async function assertLibraryA11y(page: Page): Promise<void> {
  const prevSize = page.viewportSize() ?? { width: 1440, height: 900 };
  const railOpen = await page.locator('#rail').isVisible();
  const dialog = page.locator('#dialog');
  assert.deepEqual(
    await dialog.locator('#library-url').evaluate(el => {
      const i = el as HTMLInputElement;
      return {
        val: i.value,
        invalid: i.getAttribute('aria-invalid'),
        desc: i.getAttribute('aria-describedby'),
        focused: document.activeElement === i
      };
    }),
    { val: 'ftp://invalid.example', invalid: 'true', desc: 'library-url-status', focused: true }
  );
  await dialog.getByRole('button', { name: 'Open web page', exact: true }).click();
  const desk = await dialog.evaluate(root => {
    const disc = root.querySelector<HTMLDetailsElement>('.library-bulk-disclosure')!;
    const sum = disc.querySelector('summary')!.getBoundingClientRect();
    const docLink = root.querySelector<HTMLAnchorElement>('.library-document');
    const scroll = root.querySelector<HTMLElement>('.library-scroll')!;
    return {
      open: disc.open,
      sumW: sum.width,
      sumH: sum.height,
      tag: docLink?.tagName,
      href: docLink?.getAttribute('href') ?? '',
      overscroll: getComputedStyle(scroll).overscrollBehaviorY
    };
  });
  assert.equal(desk.open, false);
  assert.ok(desk.sumW >= 24 && desk.sumH >= 24);
  assert.equal(desk.tag, 'A');
  assert.match(desk.href, /^\?doc=/);
  assert.equal(desk.overscroll, 'contain');
  await page.setViewportSize({ width: 390, height: 844 });
  const mob = await dialog.evaluate(root => ({
    tabsTop: root.querySelector('.library-tabs')!.getBoundingClientRect().top,
    importsTop: root.querySelector('.library-imports')!.getBoundingClientRect().top,
    sourceTop: root.querySelector('.library-source')!.getBoundingClientRect().top,
    discTop: root.querySelector('.library-bulk-disclosure')!.getBoundingClientRect().top,
    tabsOrder: getComputedStyle(root.querySelector('.library-tabs')!).order
  }));
  assert.equal(mob.tabsOrder, '0');
  assert.ok(
    mob.tabsTop < mob.importsTop && mob.importsTop < mob.sourceTop && mob.sourceTop < mob.discTop
  );
  await assertMobilePanelTargets(page, '#dialog');
  await page.setViewportSize(prevSize);
  const search = dialog.locator('input.search[name="libraryQuery"]');
  const urlParam = (k: string) =>
    page.evaluate(name => new URL(location.href).searchParams.get(name), k);
  await search.fill('Paged');
  assert.equal(await urlParam('libq'), 'Paged');
  assert.equal(await urlParam('doc'), 'pagedattention');
  await page.locator('#closeDialog').click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('#library').click();
  await dialog.waitFor({ state: 'visible' });
  assert.equal(await search.inputValue(), 'Paged');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#loading').waitFor({ state: 'hidden' });
  if (railOpen && (await page.locator('#rail').isHidden())) {
    await page.locator('#mobileRail').click();
    await page.locator('#rail').waitFor({ state: 'visible' });
  }
  await page.locator('#library').click();
  await dialog.waitFor({ state: 'visible' });
  await dialog.getByRole('tab', { name: 'Zotero', exact: true }).click();
  assert.equal(
    await dialog
      .locator('.library-source > .library-results')
      .evaluate(el => getComputedStyle(el).overscrollBehaviorY),
    'contain'
  );
  await dialog.getByRole('tab', { name: 'On this device', exact: true }).click();
  assert.equal(await search.inputValue(), 'Paged');
  assert.equal(await urlParam('libq'), 'Paged');
  await search.fill('');
  assert.equal(await urlParam('libq'), null);
}
