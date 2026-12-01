import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  expect,
  type Browser,
  type BrowserContext,
  type FrameLocator,
  type Locator,
  type Page,
  type Route
} from '@playwright/test';
import type { NotebookSnapshot } from '../../../src/shared/types.js';
import { openReader, type HostFixture } from '../host.js';
import { withNativeNotebook } from '../native-notebook.js';
import { markdownLinks, vaultSource, visibleMarkdown } from '../vault-links.js';

export interface ReaderSession {
  host: HostFixture;
  context: BrowserContext;
  page: Page;
  pane: FrameLocator;
}

export async function withDshReaderSession(
  browser: Browser,
  host: HostFixture,
  run: (session: ReaderSession) => Promise<void>
): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 1620, height: 1060 },
    locale: 'en-US',
    deviceScaleFactor: 1
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const pane = await openReader(page, host.authenticatedUrl).catch(async error => {
      const reports = await Promise.all(
        page.frames().map(async frame => ({
          route: frame.url().startsWith('http') ? new URL(frame.url()).pathname : 'frame',
          text: (
            await frame
              .locator('body')
              .innerText({ timeout: 1800 })
              .catch(() => '')
          )
            .slice(0, 420)
            .replace(/https?:\/\/\S+/g, '[URL]')
        }))
      );
      throw new Error('The DSH reader did not mount. ' + JSON.stringify(reports), { cause: error });
    });
    await pane.getByRole('button', { name: 'Bilingual', exact: true }).click();
    await pane.getByRole('button', { name: 'Show notes' }).click();
    await run({ host, context, page, pane });
  } finally {
    await context.close();
  }
}

export async function reloadReaderFrame({ page, pane }: ReaderSession): Promise<void> {
  const frame = page
    .frames()
    .find(value => value.url().includes('/api/paper-reader/app/index.html'));
  expect(frame).toBeTruthy();
  await frame!.goto(frame!.url(), { waitUntil: 'domcontentloaded' });
  await expect(pane.locator('#original [data-pdf-side="source"]').first()).toBeVisible();
}

export async function openConnectionsModal(pane: FrameLocator): Promise<void> {
  await pane.getByRole('button', { name: 'More actions' }).click();
  await pane.getByRole('button', { name: 'Connections', exact: true }).click();
  await expect(
    pane.getByRole('dialog').getByRole('heading', { name: 'Connections' })
  ).toBeVisible();
}

export async function saveConnectionsModal(pane: FrameLocator): Promise<void> {
  await pane.getByRole('button', { name: 'Save connections' }).click();
  await expect(pane.getByRole('dialog')).toBeHidden();
}

async function waitForTextOnDisk(file: string, text: string): Promise<string> {
  const deadline = Date.now() + 10_000;
  let value = '';
  while (Date.now() < deadline) {
    value = await readFile(file, 'utf8');
    if (value.includes(text)) {
      return value;
    }
    await delay(120);
  }
  throw new Error('The notebook editor did not write the expected text to disk: ' + text);
}

export function buildMinimalPptx(slideTitle: string): Buffer {
  const slideXml = Buffer.from(
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      `<p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${slideTitle}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
  );
  const entryName = Buffer.from('ppt/slides/slide1.xml');
  const lfh = Buffer.alloc(30);
  const cd = Buffer.alloc(46);
  const eocd = Buffer.alloc(22);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt32LE(slideXml.length, 18);
  lfh.writeUInt32LE(slideXml.length, 22);
  lfh.writeUInt16LE(entryName.length, 26);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt32LE(slideXml.length, 20);
  cd.writeUInt32LE(slideXml.length, 24);
  cd.writeUInt16LE(entryName.length, 28);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + entryName.length, 12);
  eocd.writeUInt32LE(lfh.length + entryName.length + slideXml.length, 16);
  return Buffer.concat([lfh, entryName, slideXml, cd, entryName, eocd]);
}

async function verifyReadingPackExport(
  { page, pane, context }: ReaderSession,
  endpoint: string,
  docId: string,
  source: Record<string, unknown>
): Promise<void> {
  const liveMark = await context.request.post(endpoint, {
    data: {
      op: 'annotation.save',
      payload: {
        ...source,
        id: randomUUID(),
        kind: 'highlight',
        color: 'green',
        text: 'Keep in Reading Pack'
      }
    }
  });
  expect(liveMark.ok()).toBe(true);
  const deadMarkRes = await context.request.post(endpoint, {
    data: {
      op: 'annotation.save',
      payload: {
        ...source,
        id: randomUUID(),
        kind: 'highlight',
        color: 'purple',
        quote: 'Removed mark quote',
        text: 'Should not export'
      }
    }
  });
  expect(deadMarkRes.ok()).toBe(true);
  const deadMark = ((await deadMarkRes.json()) as { annotation: { id: string; updatedAt: string } })
    .annotation;
  const deleted = await context.request.post(endpoint, {
    data: {
      op: 'annotation.delete',
      payload: { docId, id: deadMark.id, expectedUpdatedAt: deadMark.updatedAt }
    }
  });
  expect(deleted.ok()).toBe(true);

  const exportResPromise = page.waitForResponse(
    res =>
      res.url().endsWith('/api/paper-reader/action') &&
      res.request().postDataJSON()?.op === 'obsidian.export'
  );
  await pane.getByRole('button', { name: 'Export to Obsidian', exact: true }).click();
  const exportJson = (await (await exportResPromise).json()) as {
    path: string;
    annotations: number;
  };
  await expect(
    pane.locator('#toast').getByText('Exported to Obsidian.', { exact: true })
  ).toBeVisible();
  expect(exportJson.annotations).toBe(1);
  const packDisk = await readFile(exportJson.path, 'utf8');
  expect(packDisk.startsWith('---\n')).toBe(true);
  expect(packDisk).toContain('## Highlights & Page Notes');
  expect(packDisk).toContain('Keep in Reading Pack');
  expect(packDisk).not.toMatch(
    /Removed mark quote|Should not export|localhost|127\.0\.0\.1|\/api\/paper-reader\/app\//
  );
  await appendFile(exportJson.path, '\n## Manual vault note\nPreserved across export.\n');
  await pane.getByRole('button', { name: 'Export to Obsidian', exact: true }).click();
  await expect(
    pane.locator('#toast').getByText('Exported to Obsidian.', { exact: true })
  ).toBeVisible();
  expect(await readFile(exportJson.path, 'utf8')).toContain('Preserved across export.');
}

async function verifyVaultConflictRoundtrip(
  { host, page, pane }: ReaderSession,
  opts: {
    vault: string;
    file: string;
    reviews: string;
    endpoint: string;
    editor: Locator;
    append: (text: string) => Promise<void>;
    notebook: () => Promise<NotebookSnapshot>;
    annotation: string;
    ids: string[];
    citations: ReturnType<typeof markdownLinks>;
    browserText: string;
  }
): Promise<void> {
  const nativeText = 'Record throughput alongside memory use.';
  await withNativeNotebook(host.scratch, opts.vault, opts.file, async native => {
    const nativeEditor = native?.locator(
      '.workspace-leaf.mod-active .markdown-source-view .cm-content'
    );
    if (nativeEditor) {
      await expect(
        nativeEditor.getByText('Compare paging with contiguous allocation.', { exact: true })
      ).toBeVisible();
    }
    const release = Promise.withResolvers<void>();
    const intercepted = Promise.withResolvers<void>();
    const passed = Promise.withResolvers<void>();
    const hold = async (route: Route) => {
      if (route.request().postDataJSON()?.op === 'notebook.write') {
        intercepted.resolve();
        await release.promise;
        try {
          await route.continue();
        } finally {
          passed.resolve();
        }
        return;
      }
      await route.continue();
    };
    await page.route(opts.endpoint, hold);
    try {
      await opts.append('\n- ' + opts.browserText);
      await opts.editor.press('Control+s');
      await intercepted.promise;
      if (nativeEditor && native) {
        await nativeEditor.focus();
        await native.keyboard.press('Control+End');
        await native.keyboard.press('Enter');
        await native.keyboard.press('Enter');
        await native.keyboard.insertText(nativeText);
        await nativeEditor.press('Control+s');
      } else {
        await appendFile(opts.file, '\n\n' + nativeText + '\n');
      }
      await waitForTextOnDisk(opts.file, nativeText);
    } finally {
      release.resolve();
      await passed.promise;
      await page.unroute(opts.endpoint, hold);
    }
    await pane.getByRole('button', { name: 'Compare latest' }).click();
    await expect(
      pane
        .locator('.notebook-latest')
        .getByText(nativeText, { exact: false })
        .or(pane.locator('.notebook-latest').filter({ hasText: nativeText }))
        .first()
    ).toBeVisible();
    expect(await opts.editor.innerText()).toContain(opts.browserText);
    expect(await readFile(opts.file, 'utf8')).not.toContain(opts.browserText);

    await opts.append('\n\n' + nativeText);
    await pane.getByRole('button', { name: 'Save merged draft' }).click();
    await expect(pane.getByText('Saved to vault', { exact: true })).toBeVisible();
    let disk = await waitForTextOnDisk(opts.file, opts.browserText);
    expect(disk).toContain(nativeText);
    expect(disk).toContain(opts.annotation);
    if (nativeEditor && native) {
      await expect(
        nativeEditor.getByText(opts.browserText, { exact: false }).first()
      ).toBeVisible();
      await nativeEditor.getByText(nativeText, { exact: false }).last().scrollIntoViewIfNeeded();
      await native
        .locator('.notice-container .notice')
        .first()
        .waitFor({ state: 'hidden', timeout: 5000 })
        .catch(() => undefined);
      await native.screenshot({ path: path.join(opts.reviews, 'obsidian-vault-roundtrip.png') });
    }
    await opts.append('\n\n');
    await opts.editor.press('Control+b');
    await page.keyboard.insertText('Retained evidence');
    await opts.editor.press('Control+s');
    await expect(pane.getByText('Saved to vault', { exact: true })).toBeVisible();
    disk = await waitForTextOnDisk(opts.file, '**Retained evidence**');
    expect(disk).toContain('<!-- paper-reader:source ' + opts.ids[1] + ' -->');
    expect(markdownLinks(visibleMarkdown(disk))).toEqual(opts.citations);
    expect((await opts.notebook()).notes.map(note => note.id)).toEqual(opts.ids.slice(0, 2));
    await writeFile(path.join(opts.reviews, 'vault-roundtrip.md'), disk);
  });
}

export async function verifyObsidianIntegration(session: ReaderSession): Promise<void> {
  const { host, page, pane, context } = session;
  const vault = path.join(host.scratch, 'Research Notebook');
  await mkdir(vault);
  const reviews = path.join(host.artifacts, 'reviews', 'floating-workspace');
  await mkdir(reviews, { recursive: true });
  const endpoint = host.origin + '/api/paper-reader/action';
  const docId = 'pagedattention';
  const args = {
    docId,
    title: 'PagedAttention.pdf',
    sourceUrl: host.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6'
  };
  const source = {
    ...args,
    page: 6,
    label: 'Left column',
    anchor: 'p6-b2',
    quote: 'block tables'
  };
  const notebook = async () => {
    const res = await context.request.post(endpoint, {
      data: { op: 'notebook.get', payload: args }
    });
    expect(res.ok()).toBe(true);
    return (await res.json()) as NotebookSnapshot;
  };
  const ids: string[] = [];
  for (const text of ['First reading', 'A second observation', 'Temporary note']) {
    const res = await context.request.post(endpoint, {
      data: { op: 'note.save', payload: { ...source, text, insert: true } }
    });
    expect(res.ok()).toBe(true);
    ids.push(((await res.json()) as { note: { id: string } }).note.id);
  }
  const close = pane.getByRole('button', { name: 'Close selection', exact: true });
  if (await close.isVisible()) {
    await close.click();
  }
  await pane.getByRole('button', { name: 'Refresh notes' }).click();
  const editor = pane.getByRole('textbox', { name: 'Notes Markdown', exact: true });
  const lines = editor.locator('.cm-line');
  const first = editor.locator('[data-note-id="' + ids[0] + '"].cm-line');
  const sibling = editor.locator('[data-note-id="' + ids[1] + '"].cm-line');
  await expect(
    first
      .getByText('First reading', { exact: true })
      .or(first.filter({ hasText: 'First reading' }))
      .first()
  ).toBeVisible();
  expect(await editor.innerText()).not.toContain('paper-reader:');

  const replaceLine = async (line: Locator, text: string) => {
    await line.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.insertText(text);
  };
  const annotation = 'Map each logical block to its physical cache location.';
  await replaceLine(first, annotation);
  await replaceLine(sibling, 'Compare paging with contiguous allocation.');
  const temp = editor.locator('.notebook-source[data-note-id="' + ids[2] + '"]');
  await temp.getByRole('button', { name: 'Delete linked note' }).click();
  await editor.press('Control+z');
  await expect(temp).toBeVisible();
  await editor.press('Control+y');
  await expect(temp).toHaveCount(0);
  const gap = sibling.locator('xpath=preceding-sibling::*[1]');
  await gap.click({ position: { x: 4, y: 5 } });
  await page.keyboard.insertText('Track block reuse between requests.');
  const append = async (text: string) => {
    await editor.focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText(text);
  };
  await append('\n## Reading journal\n\n- Check memory use as the batch grows.');
  await editor.press('Control+s');
  await expect(pane.getByText('Saved locally', { exact: true })).toBeVisible();
  const local = await notebook();
  expect(local.notes.map(note => [note.id, note.text])).toEqual([
    [ids[0], annotation],
    [ids[1], 'Compare paging with contiguous allocation.']
  ]);
  expect(local.markdown).toContain('## Reading journal');
  expect(local.markdown.indexOf('Track block reuse')).toBeGreaterThan(
    local.markdown.indexOf('paper-reader:end ' + ids[0])
  );
  expect(local.markdown.indexOf('Track block reuse')).toBeLessThan(
    local.markdown.indexOf('paper-reader:note ' + ids[1])
  );
  await expect(pane.getByRole('button', { name: 'Export to Obsidian', exact: true })).toBeHidden();
  await pane.getByRole('button', { name: 'Connect Obsidian' }).click();
  await pane.getByLabel('Obsidian vault folder').fill(vault);
  await saveConnectionsModal(pane);
  await expect(pane.getByText('Saved to vault', { exact: true })).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Export to Obsidian', exact: true })).toBeVisible();

  await verifyReadingPackExport(session, endpoint, docId, source);
  const connected = await notebook();
  const file = connected.path!;
  expect(path.dirname(file)).toBe(path.join(vault, 'Paper Reader'));
  const initialDisk = await readFile(file, 'utf8');
  expect(connected.markdown).toBe(local.markdown);
  const rendered = visibleMarkdown(initialDisk);
  for (const line of [
    annotation,
    'Compare paging with contiguous allocation.',
    'Track block reuse between requests.',
    '## Reading journal'
  ]) {
    expect(rendered).toContain(line);
  }
  const citations = markdownLinks(rendered);
  const cited = citations.findIndex(link => link.label === 'Page 6 · Left column');
  expect(cited).toBeGreaterThanOrEqual(0);
  expect(citations[cited].target).toBe('https://arxiv.org/abs/2309.06180');
  expect(citations[cited + 1].label).toBe('Library copy');
  const copy = vaultSource(vault, file, citations[cited + 1].target);
  expect(copy.fragment).toBe('page=6');
  expect(await readFile(copy.file)).toEqual(
    await readFile(new URL('../../../public/assets/pagedattention.pdf', import.meta.url))
  );
  const link = markdownLinks(connected.markdown)
    .map(cite => new URL(cite.target))
    .find(url => url.searchParams.get('anchor') === 'p6-b2');
  expect(link).toBeTruthy();
  expect(link!.searchParams.get('page')).toBe('6');
  expect(link!.searchParams.get('quote')).toBe('block tables');
  await pane.getByRole('button', { name: 'Markdown', exact: true }).click();
  await expect(lines.filter({ hasText: '<!-- paper-reader:note ' + ids[1] })).toBeVisible();
  await pane.getByRole('button', { name: 'Markdown', exact: true }).click();
  await expect(sibling).toBeVisible();

  const browserText = 'Compare peak allocation.';
  await verifyVaultConflictRoundtrip(session, {
    vault,
    file,
    reviews,
    endpoint,
    editor,
    append,
    notebook,
    annotation,
    ids,
    citations,
    browserText
  });

  const reopened = await context.newPage();
  try {
    await reopened.goto(link!.href);
    await expect(reopened.locator('#original .pdf-quote-mark').first()).toBeVisible();
    await expect(
      reopened
        .locator('.cm-line')
        .getByText(annotation, { exact: true })
        .or(reopened.locator('.cm-line').filter({ hasText: annotation }))
        .first()
    ).toBeVisible();
    await reopened.reload();
    await expect(reopened.locator('#original .pdf-quote-mark').first()).toBeVisible();
    await expect(
      reopened
        .getByRole('textbox', { name: 'Notes Markdown' })
        .getByText('Retained evidence', { exact: false })
        .first()
    ).toBeVisible();
  } finally {
    await reopened.close();
  }
  await pane.getByRole('button', { name: 'Next page' }).click();
  await expect(pane.locator('[aria-label="Original, page 7"]')).toBeVisible();
  await editor.locator('.source-chip[data-note-id="' + ids[0] + '"]').click();
  await expect(pane.locator('#original .pdf-quote-mark').first()).toBeVisible();
  const target = new URL(await pane.locator('body').evaluate(() => location.href));
  expect(target.searchParams.get('anchor')).toBe('p6-b2');
  expect(target.searchParams.get('page')).toBe('6');
  expect(target.searchParams.get('quote')).toBe('block tables');
  await expect(pane.locator('#toast')).toBeHidden();
  await lines.filter({ hasText: browserText }).last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Control+Shift+ArrowLeft');
  await page.keyboard.press('Control+Shift+ArrowLeft');
  await expect(
    editor
      .locator("xpath=ancestor::div[contains(@class, 'cm-editor')]")
      .locator('.cm-selectionBackground')
      .first()
  ).toBeVisible();
  await page.screenshot({ path: path.join(reviews, 'chrome-markdown-editor.png') });
}
