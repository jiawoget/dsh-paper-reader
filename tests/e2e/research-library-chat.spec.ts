import assert from 'node:assert/strict';
import type { Locator, Page } from '@playwright/test';
import { test } from './fixtures.js';
import { assertMobilePanelTargets } from './helpers/dom-probes.js';
import { openResearchDesk } from './helpers/reader.js';
import { TWO_ABSTRACT_SEEDS } from './helpers/research-fixtures.js';
import {
  fulfillNdjson,
  openWorkspaceView,
  routeRpc,
  seedAbstractPapers
} from './helpers/research-routes.js';

test.use({ dshHostOptions: { modelFixture: true } });

const LC_CITATION = {
  key: 'pagedattention:p6',
  docId: 'pagedattention',
  authorLabel: 'Kwon et al.',
  year: '2023',
  page: 6,
  quote: 'PagedAttention divides the KV cache of each sequence into blocks.',
  title: 'PagedAttention: Efficient Memory Management',
  kind: 'pdf' as const
};

async function verifyScopePanesAndStreamStop(page: Page, ws: Locator): Promise<void> {
  await ws.locator('.lc-scope-pane').waitFor({ state: 'visible' });
  await page.waitForFunction(() =>
    (document.querySelector('.lc-scope-pill')?.textContent ?? '').includes('3 / 3')
  );
  const panes = await ws.evaluate(() => ({
    rail: document.querySelector('.rw-rail')!.getBoundingClientRect(),
    chat: document.querySelector('.lc-chat-pane')!.getBoundingClientRect(),
    scope: document.querySelector('.lc-scope-pane')!.getBoundingClientRect()
  }));
  assert.ok(
    panes.rail.right <= panes.chat.left + 1 &&
      panes.chat.right <= panes.scope.left + 1 &&
      panes.scope.width >= 300 &&
      panes.scope.width <= 340,
    JSON.stringify(panes)
  );
  assert.match(await ws.locator('.lc-scope-pill').innerText(), /3 \/ 3 papers \(2 Abstract only\)/);

  const absGroup = ws.locator('input[data-group-id="kind:abstract"]');
  const untaggedGroup = ws.locator('input[data-group-id="tag:__untagged__"]');
  await absGroup.click();
  assert.equal(await absGroup.isChecked(), false);
  assert.equal(await untaggedGroup.evaluate(el => (el as HTMLInputElement).indeterminate), true);
  assert.equal((await ws.locator('.lc-scope-pill').innerText()).trim(), '1 / 3 papers');
  await absGroup.click();
  assert.equal(await absGroup.isChecked(), true);
  assert.equal(await untaggedGroup.evaluate(el => (el as HTMLInputElement).indeterminate), false);

  await ws.locator('.lc-input').fill('slow-stream-markdown stop check');
  await ws.locator('.lc-input').press('Enter');
  const stopBtn = ws.locator('.lc-composer .chat-stop');
  await stopBtn.waitFor({ state: 'visible' });
  await ws.locator('.lc-turn .chat-stream-body h3').waitFor({ state: 'visible' });
  await stopBtn.click();
  await ws.locator('.lc-stopped-bar').waitFor({ state: 'visible' });
  assert.match(await ws.locator('.lc-answer-body h3').first().innerText(), /Key Result/);

  await ws.locator('.lc-composer-bar .question-model-trigger').click();
  const qPop = page.locator('#questionModelPopover');
  await qPop.waitFor({ state: 'visible' });
  await qPop.getByRole('option', { name: 'Reasoning model', exact: true }).click();
  await qPop.getByRole('button', { name: 'High', exact: true }).click();
  await qPop.waitFor({ state: 'hidden' });
  assert.match(
    await ws.locator('.lc-composer-bar .question-model-trigger').innerText(),
    /Reasoning model · High/
  );
  await ws.locator('.lc-doc-open[data-doc-id="pagedattention"]').first().click();
  await page.locator('.topbar #returnWorkspace').waitFor({ state: 'visible' });
  assert.match(await page.locator('.return-workspace-go').innerText(), /Library Chat/);
  await page.locator('.return-workspace-go').click();
  await ws.locator('.lc-scope-pane').waitFor({ state: 'visible' });
}

async function verifyCitationsNotesAndResponsive(page: Page, ws: Locator): Promise<void> {
  let seenLcModel: unknown;
  await routeRpc(page, {
    'library.chat': async (payload, route) => {
      seenLcModel = payload.questionModel;
      const answer =
        'PagedAttention partitions KV cache into fixed blocks (Kwon et al., 2023, p. 6).';
      await fulfillNdjson(route, [
        { delta: answer },
        {
          answer,
          citations: [LC_CITATION],
          truncatedCount: 0,
          usedDocIds: ['pagedattention'],
          usedAbstractOnlyIds: []
        }
      ]);
    }
  });
  await ws.locator('.lc-clear-btn').click();
  await ws.locator('.lc-preset-chip[data-preset="compare_methods"]').click();
  const citeBtn = ws.locator('.lc-cite').first();
  await citeBtn.waitFor({ state: 'visible' });
  assert.deepEqual(seenLcModel, {
    provider: 'reader-test',
    model: 'reasoner',
    reasoningEffort: 'high'
  });
  await citeBtn.hover();
  await ws.locator('.lc-popover').waitFor({ state: 'visible' });
  assert.match(await ws.locator('.lc-pop-quote').innerText(), /divides the KV cache/);
  await citeBtn.click();
  await page.locator('#returnWorkspace').waitFor({ state: 'visible' });
  assert.equal((await page.locator('#pageCount').innerText()).trim(), '6 / 16');
  assert.match(await page.locator('.return-workspace-go').innerText(), /Library Chat/);
  await page.locator('.return-workspace-go').click();
  await ws.locator('.lc-cite').first().waitFor({ state: 'visible' });
  await ws.locator('.lc-save-note').first().click();
  await ws.locator('.lc-save-note[data-saved="true"]').waitFor({ state: 'visible' });
  await page.locator('#toast').getByRole('button', { name: 'Undo', exact: true }).click();
  await ws.locator('.lc-save-note:not([data-saved="true"])').waitFor({ state: 'visible' });
  await ws.locator('.lc-save-note').first().click();
  await ws.locator('.lc-save-note[data-saved="true"]').waitFor({ state: 'visible' });
  await page.locator('#toast').getByRole('button', { name: 'View', exact: true }).click();
  await page.locator('#notesTab[aria-selected="true"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() =>
    (document.getElementById('railBody')?.textContent ?? '').includes(
      'PagedAttention partitions KV cache'
    )
  );
  await page.locator('.return-workspace-go').click();
  await ws.locator('.lc-cite').first().waitFor({ state: 'visible' });

  await page.setViewportSize({ width: 1024, height: 768 });
  await ws.locator('.lc-scope-pane').waitFor({ state: 'hidden' });
  await ws.locator('.lc-scope-toggle').click();
  await ws.locator('.lc-scope-pane').waitFor({ state: 'visible' });
  const s1024 = await ws.locator('.lc-scope-pane').evaluate(el => {
    const r = el.getBoundingClientRect();
    return { w: r.width, l: r.left, r: r.right };
  });
  assert.ok(s1024.w >= 280 && s1024.l >= 52 && s1024.r <= 1024, JSON.stringify(s1024));
  await page.keyboard.press('Escape');
  await ws.locator('.lc-scope-pane').waitFor({ state: 'hidden' });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  const lcMob = await ws.evaluate(() => ({
    top: document.querySelector('.lc-log')!.getBoundingClientRect().top,
    ov: document.documentElement.scrollWidth - innerWidth
  }));
  assert.ok(lcMob.top <= 150 && lcMob.ov <= 1, JSON.stringify(lcMob));
  await ws.locator('.lc-scope-pill').click();
  await ws.locator('.lc-scope-pane').waitFor({ state: 'visible' });
  await assertMobilePanelTargets(page, '#researchWorkspace');
  await page.keyboard.press('Escape');
  await ws.locator('.lc-scope-pane').waitFor({ state: 'hidden' });
  await page.unroute('**/api/paper-reader/action');
}

test('library chat scope groups, live stop markdown, reasoning model, citations, and responsive panes', async ({
  browser,
  dshHost: host
}) => {
  const { ctx, page, assertClean } = await openResearchDesk(browser, host, 'rw-library-chat');
  try {
    await seedAbstractPapers(ctx.request, host.origin, TWO_ABSTRACT_SEEDS);
    await ctx.request.post(host.origin + '/api/paper-reader/action', {
      data: {
        op: 'ai.selectModel',
        payload: { questionModel: { provider: 'reader-test', model: 'plain' } }
      }
    });
    const ws = await openWorkspaceView(page, 'library-chat');
    await verifyScopePanesAndStreamStop(page, ws);
    await verifyCitationsNotesAndResponsive(page, ws);
    assertClean();
  } finally {
    await ctx.close();
  }
});
