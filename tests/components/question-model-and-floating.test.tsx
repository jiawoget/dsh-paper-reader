import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuestionModelPicker } from '../../src/reader/question-model.js';
import { InfoTip } from '../../src/reader/ui-kit/Popover.js';
import { COMPONENT_BROWSER, openComponentPage } from './browser-harness.js';

const HARNESS = `
import { render } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { InfoTip, Popover } from './src/reader/ui-kit/Popover.tsx';
import { QuestionModelPicker, questionModelButton } from './src/reader/question-model.tsx';
const mkApp = () => ({ state: { settings: { aiMode: 'dsh', hostProvider: 'prov', hostModel: 'fast', model: '', questionModel: undefined } }, refresh: async () => {} });
function Demo() {
  const [open, setOpen] = useState(false);
  const [esc, setEsc] = useState(0);
  const anchor = useRef(null);
  const app = useRef(mkApp());
  return (
    <div onKeyDown={e => { if (e.key === 'Escape') setEsc(c => c + 1); }} style="padding:16px">
      <span id="escCount">{esc}</span>
      <button id="popAnchor" ref={anchor} type="button" onClick={() => setOpen(o => !o)}>Open</button>
      <Popover id="demoPopover" open={open} anchor={anchor.current} onClose={r => { setOpen(false); if (r) anchor.current?.focus(); }} className="p-2"><button id="popInner" type="button">Inside</button></Popover>
      <div id="tipWrap" style="margin-top:24px"><InfoTip text="Offline model details" label="Model details" /></div>
      <div id="pickerRow" style="margin-top:40px;display:flex;gap:12px"><QuestionModelPicker app={app.current} /><div id="impHost"></div></div>
    </div>
  );
}
render(<Demo />, document.getElementById('root'));
document.getElementById('impHost').append(questionModelButton(mkApp()).button);
`;

const CATALOG = {
  groups: [
    {
      id: 'prov',
      name: 'Provider A',
      models: [
        { id: 'fast', name: 'Fast Model' },
        {
          id: 'thinker',
          name: 'Thinker Model',
          reasoning: {
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High' }
            ],
            defaultEffort: 'high'
          }
        }
      ]
    }
  ],
  failures: []
};

test(
  'Popover, InfoTip, and QuestionModelPicker/questionModelButton across desktop, mobile, and skins',
  { skip: COMPONENT_BROWSER ? false : 'browser unavailable' },
  async t => {
    assert.equal(typeof InfoTip, 'function');
    assert.equal(typeof QuestionModelPicker, 'function');
    const page = await openComponentPage(t, {
      origin: 'http://ui-kit.test',
      scriptPath: '/harness.js',
      stdinContents: HARNESS,
      bodyHtml: '<div id="root"></div><script type="module" src="/harness.js"></script>',
      setupRoutes: async p => {
        await p.route('**/action', async route => {
          const { op, payload } = route.request().postDataJSON() as {
            op: string;
            payload?: { questionModel?: unknown };
          };
          if (op === 'ai.models') {
            await route.fulfill({ json: CATALOG });
          } else if (op === 'ai.selectModel') {
            await route.fulfill({ json: { questionModel: payload?.questionModel ?? undefined } });
          } else {
            await route.fulfill({ status: 404, json: { error: 'unknown' } });
          }
        });
      }
    });

    const focused = () =>
      page.evaluate(() => ({
        id: document.activeElement?.id,
        text: document.activeElement?.textContent,
        pressed: document.activeElement?.getAttribute('aria-pressed'),
        trigger: document.activeElement?.classList.contains('question-model-trigger')
      }));

    const pop = page.locator('#demoPopover');
    await page.locator('#popAnchor').click();
    await pop.waitFor({ state: 'visible' });
    const popCheck = await page.evaluate(() => {
      const p = document.getElementById('demoPopover')!;
      const s = getComputedStyle(p);
      return [
        p.getBoundingClientRect().top >=
          document.getElementById('popAnchor')!.getBoundingClientRect().bottom,
        s.borderTopWidth,
        s.backgroundColor !== 'rgba(0, 0, 0, 0)'
      ];
    });
    assert.deepEqual(popCheck, [true, '0px', true]);
    await page.locator('#popInner').focus();
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'hidden' });
    assert.equal((await focused()).id, 'popAnchor');

    const infoBtn = page.locator('#tipWrap .ui-info-btn');
    const tip = page.locator('#tipWrap [role="tooltip"]');
    assert.deepEqual(
      await infoBtn
        .locator('svg')
        .evaluate(s => [s.getAttribute('viewBox'), s.getAttribute('stroke-width')]),
      ['0 0 24 24', '1.5']
    );
    await infoBtn.click();
    await tip.waitFor({ state: 'visible' });
    assert.equal(await tip.evaluate(e => getComputedStyle(e).fontStyle), 'italic');
    const escBefore = await page.locator('#escCount').innerText();
    await page.keyboard.press('Escape');
    await tip.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#escCount').innerText(), escBefore);

    await page.evaluate(() => {
      document.documentElement.dataset.skin = 'classic';
    });
    await infoBtn.click();
    await tip.waitFor({ state: 'visible' });
    assert.deepEqual(
      await tip.evaluate(e => [getComputedStyle(e).fontStyle, getComputedStyle(e).borderTopWidth]),
      ['normal', '1px']
    );
    await page.locator('body').click({ position: { x: 2, y: 2 } });
    await tip.waitFor({ state: 'hidden' });

    const declBtn = page.locator('#pickerRow > .question-model-trigger');
    const qPop = page.locator('#questionModelPopover');
    await declBtn.click();
    await qPop.getByRole('option', { name: 'Thinker Model' }).waitFor({ state: 'visible' });
    assert.equal(await declBtn.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.equal((await focused()).text, 'Thinker Model');

    await qPop.getByRole('option', { name: 'Thinker Model' }).click();
    await qPop.locator('.question-model-effort-row button').first().waitFor({ state: 'visible' });
    assert.equal(await qPop.isVisible(), true);
    assert.equal((await focused()).pressed, 'true');

    await qPop.getByRole('button', { name: 'High', exact: true }).click();
    await qPop.waitFor({ state: 'hidden' });
    assert.equal(await declBtn.getAttribute('aria-expanded'), 'false');
    assert.match(await declBtn.innerText(), /Thinker Model · High/);
    assert.equal((await focused()).trigger, true);

    const impBtn = page.locator('#impHost .question-model-trigger');
    await impBtn.click();
    await qPop.waitFor({ state: 'visible' });
    await impBtn.click();
    await qPop.waitFor({ state: 'hidden' });

    await page.setViewportSize({ width: 390, height: 844 });
    await declBtn.click();
    await qPop.waitFor({ state: 'visible' });
    const sizes = await page.evaluate(() =>
      [
        '#pickerRow > .question-model-trigger',
        '#questionModelPopover [role="option"]',
        '#questionModelPopover .question-model-effort'
      ].map(s => document.querySelector(s)!.getBoundingClientRect())
    );
    assert.ok(
      sizes.every((r, i) => r.height >= 44 && (i === 1 || r.width >= 44)),
      JSON.stringify(sizes)
    );
  }
);
