import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TagPicker } from '../../src/reader/tag-picker.js';
import { openDialog } from '../../src/reader/ui-kit/dialog.js';
import { Tabs } from '../../src/reader/ui-kit/tabs.js';
import { COMPONENT_BROWSER, openComponentPage } from './browser-harness.js';

const HARNESS = `
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { broadcastDocTags, TagPicker } from './src/reader/tag-picker.tsx';
import { modal } from './src/reader/ui.ts';
import { DialogFooter, openDialog } from './src/reader/ui-kit/dialog.tsx';
import { SecretField, SelectField, TextField } from './src/reader/ui-kit/fields.tsx';
import { TabPanel, Tabs } from './src/reader/ui-kit/tabs.tsx';
let unmounts = 0;
const doc = { id: 'd1', title: 'Attention Is All You Need', kind: 'pdf', pages: 1, meta: { tags: ['nlp'], status: 'inbox', starred: false } };
const tax = () => [{ tag: 'nlp', count: 2 }, { tag: 'vision', count: 1 }];
function DialogDemo() {
  const [tab, setTab] = useState('a');
  useEffect(() => () => { unmounts++; document.getElementById('unmountCount').textContent = String(unmounts); }, []);
  const items = [
    { key: 'a', id: 'demo-tab-a', label: 'Tab A', controls: 'demo-panel-a' },
    { key: 'b', id: 'demo-tab-b', label: 'Tab B', controls: 'demo-panel-b' }
  ];
  return (
    <div>
      <Tabs items={items} active={tab} onChange={setTab} ariaLabel="Demo tabs" autoFocusActive />
      <TabPanel id="demo-panel-a" labelledBy="demo-tab-a" hidden={tab !== 'a'}>
        <TextField name="demoText" label="Label" defaultValue="hello" />
        <SelectField id="demoFmt" name="arxivFormat" label="Format" defaultValue="pdf" options={[['html', 'HTML'], ['pdf', 'PDF']]} />
        <SecretField name="sec" clearName="clr" label="Key" saved savedPlaceholder="Saved" placeholder="Opt" clearLabel="Clear" />
        <TagPicker doc={doc} getTaxonomy={tax} />
      </TabPanel>
      <TabPanel id="demo-panel-b" labelledBy="demo-tab-b" hidden={tab !== 'b'}>Panel B</TabPanel>
      <DialogFooter>
        <button type="button" class="btn primary">Save</button>
        <button id="backLegacy" type="button" class="btn" onClick={() => { modal('Legacy').textContent = 'Legacy body'; }}>Back</button>
      </DialogFooter>
    </div>
  );
}
document.getElementById('openDlg').addEventListener('click', () => openDialog('Demo Dialog', () => <DialogDemo />));
document.getElementById('broadcastBtn').addEventListener('click', () => broadcastDocTags('d1', { tags: ['nlp', 'synced'], status: 'inbox', starred: false }));
render(<div style="padding:16px"><TagPicker doc={doc} getTaxonomy={tax} heading="Tags" /></div>, document.getElementById('root'));
`;

test(
  'Wave 3C UI-Kit (Dialog/Tabs/Fields) and TagPicker across dialog portal, Escape, skins, and mobile',
  { skip: COMPONENT_BROWSER ? false : 'browser unavailable' },
  async t => {
    assert.equal(typeof TagPicker, 'function');
    assert.equal(typeof openDialog, 'function');
    assert.equal(typeof Tabs, 'function');
    const page = await openComponentPage(t, {
      origin: 'http://wave3c.test',
      scriptPath: '/harness.js',
      stdinContents: HARNESS,
      bodyHtml:
        '<button id="openDlg" type="button">Open</button><button id="broadcastBtn" type="button">Sync</button><span id="unmountCount">0</span><div id="root"></div><dialog id="dialog"><header><h2 id="dialogTitle"></h2><button id="closeDialog" type="button">×</button></header><div id="dialogBody"></div></dialog><script type="module" src="/harness.js"></script>',
      setupRoutes: async p => {
        await p.route('**/action', async route => {
          const { op, payload } = route.request().postDataJSON() as {
            op: string;
            payload?: { addTags?: string[]; removeTags?: string[] };
          };
          if (op === 'library.triage') {
            const tags = new Set(['nlp']);
            for (const x of payload?.addTags ?? []) {
              tags.add(x);
            }
            for (const x of payload?.removeTags ?? []) {
              tags.delete(x);
            }
            await route.fulfill({
              json: { meta: { tags: [...tags], status: 'inbox', starred: false } }
            });
          } else {
            await route.fulfill({ json: { docs: [], topics: [] } });
          }
        });
      }
    });

    const dlg = page.locator('#dialog');
    await page.locator('#openDlg').click();
    await dlg.waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'demo-tab-a');
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'demo-tab-a');
    const fmt = dlg.locator('#demoFmt');
    assert.equal(await fmt.inputValue(), 'pdf', 'SelectField initializes to defaultValue');
    assert.equal(await fmt.getAttribute('defaultvalue'), null, 'no bogus defaultvalue attr');
    await fmt.selectOption('html');
    await dlg.locator('#demo-tab-b').click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'demo-tab-b');
    await dlg.locator('#demo-tab-a').click();
    assert.equal(await fmt.inputValue(), 'html', 'SelectField retains user pick across re-renders');
    await dlg.locator('#demo-tab-a').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'demo-tab-b');
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'demo-tab-a');

    await dlg.locator('.tp-trigger').click();
    const pop = dlg.locator('.tp-popover');
    await pop.waitFor({ state: 'visible' });
    assert.equal(
      await pop.evaluate(el => getComputedStyle(el).borderTopWidth),
      '0px',
      'ink skin removes popover border via --popover-border'
    );
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
    assert.equal(await dlg.evaluate(el => (el as HTMLDialogElement).open), true);

    await page.evaluate(() =>
      (document.getElementById('broadcastBtn') as HTMLButtonElement).click()
    );
    assert.equal(await page.locator('#root .tp-chip[data-tag="synced"]').count(), 1);
    assert.equal(await dlg.locator('.tp-chip[data-tag="synced"]').count(), 1);

    await page.evaluate(() => {
      document.documentElement.dataset.skin = 'classic';
    });
    await dlg.locator('.tp-trigger').click();
    await pop.waitFor({ state: 'visible' });
    assert.equal(
      await pop.evaluate(el => getComputedStyle(el).borderTopWidth),
      '1px',
      'classic skin shows 1px popover border'
    );
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });

    await page.setViewportSize({ width: 390, height: 844 });
    const trigBox = await dlg.locator('.tp-trigger').boundingBox();
    assert.ok(trigBox && trigBox.height >= 44 && trigBox.width >= 44, 'mobile tag trigger >= 44px');
    const delBox = await dlg.locator('.tp-chip-del').first().boundingBox();
    assert.ok(
      delBox && delBox.height >= 44 && delBox.width >= 44,
      `mobile tag delete >= 44px, got ${JSON.stringify(delBox)}`
    );

    await dlg.locator('#backLegacy').click();
    assert.equal(await page.locator('#dialogTitle').textContent(), 'Legacy');
    await page.waitForFunction(
      () => document.getElementById('unmountCount')?.textContent === '1',
      undefined,
      { timeout: 3000 }
    );
    assert.equal(await page.locator('#unmountCount').textContent(), '1');
  }
);
