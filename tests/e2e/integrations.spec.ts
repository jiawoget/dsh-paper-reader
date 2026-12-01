import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from './fixtures.js';
import { withHost } from './host.js';
import {
  buildMinimalPptx,
  openConnectionsModal,
  reloadReaderFrame,
  saveConnectionsModal,
  verifyObsidianIntegration,
  withDshReaderSession
} from './helpers/integrations.js';
import { modelFixture, zoteroFixture } from './integration-fixtures.js';
import { markdownLinks, vaultSource, visibleMarkdown } from './vault-links.js';

test('06 obsidian: edits linked notes in CodeMirror, exports Reading Pack, resolves vault conflicts, and follows source links', async ({
  browser,
  dshHost
}) => {
  await withDshReaderSession(browser, dshHost, verifyObsidianIntegration);
});

test('07 zotero: searches Zotero Web API, files collections additively, exports vault citations, and creates a companion item', async ({
  browser
}) => {
  const fixture = await zoteroFixture();
  try {
    const preload = new URL('./integration-zotero-preload.ts', import.meta.url).href;
    await withHost(
      host =>
        withDshReaderSession(browser, host, async session => {
          const { page, pane } = session;
          const vault = path.join(host.scratch, 'Zotero-linked reading');
          await mkdir(vault);
          await pane.getByRole('tab', { name: 'Reference' }).click();
          await expect(
            pane.locator('.zotero-connection[data-connected="false"] [role="status"]')
          ).toBeVisible();
          expect((await pane.locator('#railBody .list-row').innerText()).trim()).toBe('');
          await pane.getByRole('button', { name: 'Connection settings' }).click();
          const settings = pane.getByRole('dialog');
          await settings.getByRole('tab', { name: 'Obsidian', exact: true }).click();
          await settings.getByLabel('Obsidian vault folder').fill(vault);
          await settings.getByRole('tab', { name: 'Zotero', exact: true }).click();
          await settings.getByRole('combobox', { name: /Zotero connection/ }).selectOption('web');
          await settings.getByLabel('Library type').selectOption('group');
          await settings.getByLabel('Zotero library ID').fill(fixture.libraryId);
          await settings.getByLabel('Zotero API key').fill(fixture.credential);
          await saveConnectionsModal(pane);

          await pane.getByRole('searchbox', { name: 'Search Zotero' }).fill('PagedAttention');
          await pane.getByRole('button', { name: 'Find item' }).click();
          await pane.getByRole('button', { name: fixture.title }).click();
          expect(fixture.counts().searches).toBeGreaterThan(0);
          await expect(pane.getByLabel('Systems papers')).toBeChecked();
          await expect(pane.getByLabel('Systems papers')).toBeDisabled();
          await pane.getByLabel('Attention mechanisms').check();
          await pane.getByRole('button', { name: 'Update Zotero item' }).click();
          await expect(pane.getByRole('button', { name: 'Manage collections' })).toBeVisible();
          expect(fixture.collections()).toEqual(['SYSTEMS2', 'ATTENTN2']);

          await reloadReaderFrame(session);
          await pane.getByRole('tab', { name: 'Reference' }).click();
          const reopen = pane.getByRole('button', { name: 'Manage collections' });
          await reopen.click();
          await expect(pane.getByLabel('Attention mechanisms')).toBeChecked();
          await expect(pane.getByLabel('Systems papers')).toBeChecked();
          await expect(pane.getByRole('link', { name: 'Open in Zotero' })).toHaveAttribute(
            'href',
            fixture.alternate
          );
          await pane.getByRole('button', { name: 'Update Zotero item' }).click();
          await reopen.click();
          await expect(pane.getByLabel('Distributed inference')).toBeVisible();
          await expect(pane.getByLabel('Systems papers')).toBeChecked();
          await expect(pane.getByLabel('Attention mechanisms')).toBeChecked();
          expect(fixture.counts().updates).toBe(1);
          expect(fixture.counts().creates).toBe(0);

          const notebook = {
            docId: 'pagedattention',
            title: 'PagedAttention.pdf',
            page: 6,
            sourceUrl: host.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6'
          };
          const endpoint = host.origin + '/api/paper-reader/action';
          const note = await session.context.request.post(endpoint, {
            data: {
              op: 'note.save',
              payload: {
                ...notebook,
                anchor: 'p6-b2',
                label: 'Block tables',
                quote: 'block tables',
                text: 'Compare the allocation scheme.',
                insert: true
              }
            }
          });
          expect(note.ok()).toBe(true);
          const exported = await session.context.request.post(endpoint, {
            data: { op: 'obsidian.export', payload: notebook }
          });
          expect(exported.ok()).toBe(true);
          const file = ((await exported.json()) as { path: string }).path;
          expect(path.dirname(file)).toBe(path.join(vault, 'Paper Reader'));
          const markdown = visibleMarkdown(await readFile(file, 'utf8'));
          const links = markdownLinks(markdown);
          const citation = links.findIndex(link => link.label === 'Page 6 · Block tables');
          expect(citation).toBeGreaterThanOrEqual(0);
          expect(markdown).toContain('Compare the allocation scheme.');
          expect(links[citation].target).toBe('https://arxiv.org/abs/2309.06180');
          const copy = vaultSource(vault, file, links[citation + 1].target);
          expect(copy.fragment).toBe('page=6');
          expect((await readFile(copy.file)).subarray(0, 5).equals(Buffer.from('%PDF-'))).toBe(
            true
          );
          expect(links[citation + 2]).toEqual({ label: 'Zotero', target: fixture.alternate });
          await page.mouse.move(4, 4);
          await page.screenshot({ path: path.join(host.artifacts, '07-zotero.png') });

          const seed = await session.context.request.post(endpoint, {
            data: {
              op: 'web.import',
              payload: {
                title: 'Allocator companion (fixture)',
                url: 'https://example.com/allocator-test',
                paragraphs: ['Allocation proceeds in blocks.']
              }
            }
          });
          expect(seed.ok()).toBe(true);
          await pane.getByRole('button', { name: 'Open library' }).click();
          await pane.getByRole('tab', { name: 'On this device' }).click();
          await pane
            .getByRole('dialog')
            .getByRole('link', { name: /Allocator companion/ })
            .click();
          await pane.getByRole('tab', { name: 'Reference' }).click();
          await pane.getByRole('button', { name: 'Add to library' }).click();
          await pane.getByLabel('Attention mechanisms').check();
          await pane.getByRole('button', { name: 'Save to Zotero' }).click();
          await pane.getByRole('button', { name: 'Manage collections' }).click();
          await expect(pane.getByLabel('Attention mechanisms')).toBeChecked();
          expect(fixture.counts().creates).toBe(1);
        }),
      {
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + preload].filter(Boolean).join(' '),
        READER_TEST_ZOTERO_ORIGIN: fixture.origin
      }
    );
  } finally {
    await fixture.close();
  }
});

test('09 connections: persists model settings across reload, authenticates loopback chat, and removes saved key', async ({
  browser,
  dshHost
}) => {
  const fixture = await modelFixture();
  try {
    await withDshReaderSession(browser, dshHost, async session => {
      const { host, page, pane } = session;
      await openConnectionsModal(pane);
      await pane.getByLabel('API base URL').fill(fixture.origin + '/v1');
      await pane.getByLabel('Model', { exact: true }).fill(fixture.model);
      await pane.getByLabel('API key', { exact: true }).fill(fixture.key);
      await saveConnectionsModal(pane);
      await reloadReaderFrame(session);

      await pane.locator('#translated .pdf-translated-text[data-block-id="p6-b8"]').click();
      const card = pane.locator('#card');
      await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
      const question = card.getByRole('textbox', { name: 'Message about this selection' });
      await question.fill('How does the request grow its KV cache?');
      await question.press('Enter');
      await expect(card.getByRole('log').getByText(fixture.answer, { exact: true })).toBeVisible();
      expect(fixture.completed()).toBe(1);

      await openConnectionsModal(pane);
      await expect(pane.getByLabel('API base URL')).toHaveValue(fixture.origin + '/v1');
      await expect(pane.getByLabel('Model', { exact: true })).toHaveValue(fixture.model);
      const savedKey = pane.getByLabel('API key', { exact: true });
      await expect(savedKey).toHaveValue('');
      await expect(savedKey).toHaveAttribute('placeholder', 'Key saved');
      expect(await pane.getByRole('dialog').innerText()).not.toContain(fixture.key);
      await pane.getByRole('heading', { name: 'Language model' }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(host.artifacts, '09-connections.png') });
      await pane.getByLabel('Remove saved model key').check();
      await saveConnectionsModal(pane);
      await openConnectionsModal(pane);
      await expect(pane.getByLabel('Remove saved model key')).toBeHidden();
    });
  } finally {
    await fixture.close();
  }
});

test('10 linked resources: discovers links, binds companions and backlinks, and scales library triage and chat scope', async ({
  browser,
  dshHost
}) => {
  await withDshReaderSession(browser, dshHost, async ({ context, host, pane }) => {
    const endpoint = host.origin + '/api/paper-reader/action';
    const post = async (op: string, payload: Record<string, unknown>) => {
      const res = await context.request.post(endpoint, { data: { op, payload } });
      expect(res.ok(), `RPC ${op} failed: ${res.status()}`).toBe(true);
      return (await res.json()) as Record<string, unknown>;
    };
    const paper = (
      await post('web.import', {
        title: 'KV Study',
        url: 'https://example.com/kv-study',
        paragraphs: [
          'Dataset at https://huggingface.co/datasets/demo/kv-bench and talk https://youtu.be/demoTalk123 in this study.'
        ]
      })
    ).doc as { id: string; title: string };
    const pptxRes = await context.request.post(
      host.origin + '/api/paper-reader/import-file?filename=deck.pptx',
      { data: buildMinimalPptx('Deck Slides') }
    );
    expect(pptxRes.ok()).toBe(true);
    const companion = ((await pptxRes.json()) as { doc: { id: string; title: string } }).doc;
    expect(companion.title).toBe('Deck Slides');
    await post('doc.resources.discover', { docId: paper.id });

    await pane.getByRole('button', { name: 'Open library' }).click();
    await pane.getByRole('tab', { name: 'On this device' }).click();
    const paperRow = pane
      .getByRole('dialog')
      .locator('.library-device-item', { hasText: paper.title });
    await expect(paperRow.locator('.library-res-dot')).toBeVisible();
    await paperRow.getByRole('link', { name: /KV Study/ }).click();
    await pane.getByRole('tab', { name: 'Reference' }).click();

    const panel = pane.locator('.doc-res');
    await expect(panel.locator('.doc-res-dot')).toBeVisible();
    await expect(panel.locator('.doc-res-sug-row')).toHaveCount(2);
    expect(
      await panel
        .locator('.doc-res-sug-link')
        .first()
        .evaluate(node => getComputedStyle(node).display)
    ).toBe('block');

    await panel.getByRole('button', { name: '+ Add link' }).click();
    await panel.locator('.doc-res-url').fill('javascript:alert(1)');
    await panel.getByRole('button', { name: 'Link', exact: true }).click();
    await expect(panel.locator('.doc-res-error')).toBeVisible();

    await panel.locator('.doc-res-url').fill('https://github.com/vllm-project/vllm');
    await expect(panel.locator('.doc-res-kind')).toHaveValue('code');
    await panel.getByRole('button', { name: 'Link', exact: true }).click();
    const ghLink = panel.locator('.doc-res-chip[data-kind="code"] a.doc-res-chip-main');
    await expect(ghLink).toBeVisible();
    await expect(ghLink).toHaveAttribute('href', 'https://github.com/vllm-project/vllm');
    await expect(ghLink).toHaveAttribute('rel', 'noopener noreferrer');

    await panel.getByRole('button', { name: '+ Add link' }).click();
    await panel.getByRole('button', { name: 'Library doc', exact: true }).click();
    await panel.locator('.doc-res-doc-sel').selectOption(companion.id);
    await expect(panel.locator('.doc-res-kind')).toHaveValue('slides');
    await panel.getByRole('button', { name: 'Link', exact: true }).click();
    const localChip = panel.locator(
      `.doc-res-chip[data-target-doc-id="${companion.id}"] button.doc-res-chip-main`
    );
    await expect(localChip).toBeVisible();

    await panel
      .locator('.doc-res-sug-row')
      .first()
      .getByRole('button', { name: 'Accept', exact: true })
      .click();
    await panel
      .locator('.doc-res-sug-row')
      .first()
      .getByRole('button', { name: 'Dismiss', exact: true })
      .click();
    await expect(panel.locator('.doc-res-dot')).toBeHidden();
    await expect(panel.locator('.doc-res-sug-row')).toHaveCount(0);
    await expect(panel.locator('.doc-res-chip')).toHaveCount(3);

    await localChip.click();
    await expect(
      pane.locator('#docTitle').getByText(companion.title, { exact: true })
    ).toBeVisible();
    await pane.getByRole('tab', { name: 'Reference' }).click();
    const backlink = panel.locator(`.doc-res-backlink-chip[data-source-doc-id="${paper.id}"]`);
    await expect(backlink).toBeVisible();
    await backlink.click();
    await expect(pane.locator('#docTitle').getByText(paper.title, { exact: true })).toBeVisible();

    await pane.getByRole('button', { name: 'Research', exact: true }).click();
    await pane.locator('.rw-nav-btn[data-view="review-table"]').click();
    await pane.locator('.rt-step-btn[data-step="extraction"]').click();
    await pane.locator('.rt-seg-btn[data-extract-scope="all"]').click();
    await pane.locator(`.rt-paper-cell .rt-paper-btn[data-doc-id="${paper.id}"]`).click();
    const rtCodeChip = pane.locator('.rt-inspector .doc-res-chip[data-kind="code"]');
    await expect(rtCodeChip).toBeVisible();
    await rtCodeChip.hover();
    await rtCodeChip.locator('.doc-res-chip-del').click();
    await expect(rtCodeChip).toHaveCount(0);

    const scaleIds = await Promise.all(
      Array.from({ length: 54 }, (_, i) =>
        post('library.createAbstract', {
          title: `Scale Synthetic Paper ${String(i + 1).padStart(2, '0')}`,
          abstract: i < 6 ? 'Scale topic sparse attention benchmark.' : 'General systems paper.'
        }).then(r => (r.doc as { id: string }).id)
      )
    );
    await Promise.all([
      post('topics.save', { name: 'Scale Topic', tag: 'scale-topic' }),
      post('library.bulkTriage', { docIds: scaleIds.slice(0, 6), addTags: ['scale-topic'] }),
      post('library.bulkTriage', { docIds: scaleIds.slice(10, 13), starred: true }),
      ...scaleIds
        .slice(20, 22)
        .map(docId => post('library.triage', { docId, tags: ['screen:yes'] }))
    ]);
    await pane.locator('.rw-collapse-btn').click();
    await pane.locator('#library').click();
    const dlg = pane.getByRole('dialog');
    const libChecks = dlg.locator('.library-device-item .library-check');
    await dlg.getByRole('tab', { name: 'On this device', exact: true }).click();
    await expect(dlg.locator('.library-show-more')).toBeVisible();
    await expect(dlg.locator('.library-device-item')).toHaveCount(50);
    await expect(dlg.locator('.library-sel-count')).toContainText(/1–50/);
    await dlg.locator('.library-show-more').click();
    expect(await dlg.locator('.library-device-item').count()).toBeGreaterThan(50);
    await dlg.locator('.library-tag-filter').selectOption('scale-topic');
    await expect(dlg.locator('.library-device-item')).toHaveCount(6);
    await libChecks.nth(0).click();
    await libChecks.nth(2).click({ modifiers: ['Shift'] });
    await expect(dlg.locator('.library-bulk-actions')).toBeVisible();
    await expect(dlg.locator('.library-bulk-count')).toHaveText('3 selected');
    await expect(dlg.locator('.pf-bar')).toBeHidden();
    await dlg.locator('.library-bulk-tag-btn').click();
    await dlg.locator('.library-bulk-tag-in').fill('batch-ok');
    await dlg.locator('.library-bulk-tag-apply').click();
    await expect(dlg.locator('.library-tag', { hasText: 'batch-ok' }).first()).toBeVisible();
    await dlg.locator('.library-bulk-review-btn').click();
    await pane.locator('.rt-step-btn[data-step="extraction"]').click();
    await pane.locator('.rt-seg-btn[data-extract-scope="all"]').click();
    await expect(pane.locator('.rt-grid')).toBeVisible();
    await pane.locator('.rw-collapse-btn').click();
    await pane.locator('#library').click();
    await dlg.getByRole('tab', { name: 'On this device', exact: true }).click();
    await dlg.locator('.library-tag-filter').selectOption('scale-topic');
    await libChecks.nth(0).click();
    await libChecks.nth(1).click();
    await dlg.locator('.library-bulk-del-btn').click();
    await dlg.locator('.library-bulk-del-confirm').click();
    await expect(dlg.locator('.library-device-item')).toHaveCount(4);
    await pane.locator('#closeDialog').click();

    await pane.getByRole('button', { name: 'Research', exact: true }).click();
    await pane.locator('.rw-nav-btn[data-view="library-chat"]').click();
    await expect(pane.locator('.lc-cat-toggle[data-section-id="topics"]')).toBeVisible();
    await expect(pane.locator('.lc-cat-toggle').first()).toHaveAttribute(
      'data-section-id',
      'topics'
    );
    for (const sec of ['tags', 'completeness', 'status']) {
      await expect(pane.locator(`.lc-cat-toggle[data-section-id="${sec}"]`)).toHaveAttribute(
        'aria-expanded',
        'false'
      );
    }
    await pane.locator('.lc-cat-toggle[data-section-id="tags"]').click();
    await pane
      .locator('.lc-group:has(input[data-group-id="tag:__untagged__"]) .lc-group-fold')
      .click();
    await expect(pane.locator('.lc-group-more[data-group-id="tag:__untagged__"]')).toBeVisible();
    await expect(
      pane.locator('.lc-group:has(input[data-group-id="tag:__untagged__"]) .lc-doc-row')
    ).toHaveCount(30);
    await pane.locator('.lc-scope-search').fill('scale systems paper');
    expect(await pane.locator('.lc-doc-row').count()).toBeGreaterThan(0);
    await pane.locator('.lc-smart-btn[data-smart="top-matching"]').click();
    await expect(pane.locator('.lc-scope-pill')).toContainText(/^30 \/ /);
    await pane.locator('.lc-smart-btn[data-smart="starred"]').click();
    await expect(pane.locator('.lc-scope-pill')).toContainText(/^3 \/ /);
    await pane.locator('.lc-smart-btn[data-smart="included"]').click();
    await expect(pane.locator('.lc-scope-pill')).toContainText(/^2 \/ /);
  });
});
