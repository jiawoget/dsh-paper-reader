import {
  expect,
  type FileChooser,
  type FrameLocator,
  type Locator,
  type Page
} from '@playwright/test';

export type ReaderScope = Page | FrameLocator;

export function sheet(reader: ReaderScope, label: string, pageNumber: number): Locator {
  return reader.getByRole('group', { name: `${label}, page ${pageNumber}`, exact: true });
}

export async function waitReaderReady(reader: ReaderScope, pageNumber: number): Promise<void> {
  await expect(sheet(reader, 'Original', pageNumber)).toBeVisible();
  await expect(reader.locator('#loading')).toBeHidden();
}

export async function turnToPage(
  reader: ReaderScope,
  current: number,
  wanted: number
): Promise<void> {
  const direction = Math.sign(wanted - current);
  for (let number = current; number !== wanted; number += direction) {
    await reader
      .getByRole('button', { name: direction < 0 ? 'Previous page' : 'Next page' })
      .click();
    await waitReaderReady(reader, number + direction);
  }
}

export async function openConnectionsDialog(reader: ReaderScope, zh = false): Promise<Locator> {
  await reader.getByRole('button', { name: zh ? '更多操作' : 'More actions' }).click();
  await reader
    .locator('#menu')
    .getByRole('button', { name: zh ? '连接设置' : 'Connections', exact: true })
    .click();
  const dialog = reader.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function configureModelConnection(
  reader: ReaderScope,
  opts: { baseUrl: string; model: string; apiKey?: string; zh?: boolean; mobile?: boolean }
): Promise<void> {
  const activate = async (control: Locator) => {
    if (opts.mobile) {
      await control.tap();
    } else {
      await control.click();
    }
  };
  await activate(reader.getByRole('button', { name: opts.zh ? '更多操作' : 'More actions' }));
  await activate(
    reader.getByRole('button', { name: opts.zh ? '连接设置' : 'Connections', exact: true })
  );
  const dialog = reader.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(opts.zh ? 'API 接口地址' : 'API base URL').fill(opts.baseUrl);
  await dialog.getByLabel(opts.zh ? '模型' : 'Model', { exact: true }).fill(opts.model);
  if (opts.apiKey !== undefined) {
    await dialog.getByLabel(opts.zh ? 'API 密钥' : 'API key', { exact: true }).fill(opts.apiKey);
  }
  await activate(
    dialog.getByRole('button', { name: opts.zh ? '保存连接设置' : 'Save connections' })
  );
  await expect(dialog).toBeHidden();
}

export async function importPdfViaLibrary(
  page: Page,
  reader: ReaderScope,
  files: Parameters<FileChooser['setFiles']>[0],
  zh = false
): Promise<void> {
  await reader.getByRole('button', { name: zh ? '打开资料库' : 'Open library' }).click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    reader.getByRole('button', { name: zh ? '打开文件' : 'Open file', exact: true }).click()
  ]);
  await chooser.setFiles(files);
  await expect(reader.getByRole('dialog')).toBeHidden();
}

export async function afterFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

export async function selectRunText(run: Locator, maxLength?: number): Promise<void> {
  await run.scrollIntoViewIfNeeded();
  await run.evaluate((element, limit) => {
    const node = element.firstChild;
    if (!(node instanceof Text)) {
      throw new Error('Cannot select an empty PDF text run.');
    }
    const end = limit === undefined ? node.length : Math.min(limit, node.length);
    document.getSelection()!.setBaseAndExtent(node, 0, node, end);
    element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  }, maxLength);
}

export async function selectRunPhrase(run: Locator, text: string): Promise<void> {
  await run.scrollIntoViewIfNeeded();
  await run.evaluate((element, value) => {
    const node = element.firstChild as Text;
    const from = node.data.indexOf(value);
    if (from < 0) {
      throw new Error('The selected passage was missing from its PDF text run.');
    }
    document.getSelection()!.setBaseAndExtent(node, from, node, from + value.length);
    element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  }, text);
}

export async function glyphCenter(run: Locator, value: string): Promise<{ x: number; y: number }> {
  await run.scrollIntoViewIfNeeded();
  return run.evaluate((element, text) => {
    const node = element.firstChild as Text;
    const start = node.data.indexOf(text);
    if (start < 0) {
      throw new Error('The printed citation could not be found.');
    }
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + text.length);
    const r = range.getClientRects()[0];
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, value);
}

export async function requireBox(locator: Locator) {
  const rect = await locator.boundingBox();
  expect(rect).not.toBeNull();
  return rect!;
}

export function trackTranslationPageRequests(page: Page): number[] {
  const pages: number[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/paper-reader/action')) {
      const body = req.postDataJSON();
      if (body?.op === 'translation.page') {
        pages.push(Number(body.payload?.page ?? 0));
      }
    }
  });
  return pages;
}
