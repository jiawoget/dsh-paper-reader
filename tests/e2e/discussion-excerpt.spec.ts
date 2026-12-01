import type { Browser, Locator, Page } from '@playwright/test';
import type { NotebookSnapshot } from '../../src/shared/types.js';
import { expect, test } from './fixtures.js';
import type { HostFixture } from './host.js';
import { modelFixture } from './integration-fixtures.js';

const SENTENCE = '块表把每个逻辑块映射到一个物理块。';
const REST = '图 6 中，逻辑块 0 对应物理块 7，逻辑块 1 对应物理块 1。';
const ANSWER = SENTENCE + REST;
const DRAFT = '两个请求能引用同一个物理块吗？';

interface NotebookClient {
  endpoint: string;
  entry: string;
  book: () => Promise<NotebookSnapshot>;
  write: (markdown: string) => Promise<void>;
  configureModel: (origin: string, key: string, model: string) => Promise<void>;
}

async function selectText(locator: Locator, text?: string): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate((element, value) => {
    const node = element.firstChild;
    if (!(node instanceof Text)) {
      throw new Error('Text is missing.');
    }
    const at = value ? node.data.indexOf(value) : 0;
    if (at < 0) {
      throw new Error('The excerpt is missing.');
    }
    document.getSelection()!.setBaseAndExtent(node, at, node, at + (value?.length ?? node.length));
    element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  }, text);
}

function createNotebookClient(page: Page, host: HostFixture): NotebookClient {
  const entry = host.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6';
  const endpoint = host.origin + '/api/paper-reader/action';
  const book = async (): Promise<NotebookSnapshot> => {
    const reply = await page.request.post(endpoint, {
      data: {
        op: 'notebook.get',
        payload: { docId: 'pagedattention', title: 'PagedAttention.pdf', sourceUrl: entry }
      }
    });
    expect(reply.ok()).toBe(true);
    return reply.json();
  };
  const write = async (markdown: string): Promise<void> => {
    const reply = await page.request.post(endpoint, {
      data: {
        op: 'notebook.write',
        payload: {
          docId: 'pagedattention',
          title: 'PagedAttention.pdf',
          sourceUrl: entry,
          expectedRevision: (await book()).revision,
          markdown
        }
      }
    });
    expect(reply.ok()).toBe(true);
  };
  const configureModel = async (origin: string, key: string, model: string): Promise<void> => {
    const configured = await page.request.post(endpoint, {
      data: {
        op: 'settings.save',
        payload: { baseUrl: origin + '/v1', apiKey: key, model }
      }
    });
    expect(configured.ok()).toBe(true);
  };
  return { endpoint, entry, book, write, configureModel };
}

async function positionDesktopCursor(page: Page): Promise<void> {
  await page.getByRole('button', { name: '打开笔记' }).click();
  await page.getByRole('textbox', { name: '笔记 Markdown' }).click();
  await page.keyboard.press('Home');
  for (const _ of '先读图。') {
    await page.keyboard.press('ArrowRight');
  }
  await page.locator('#closeRail').click();
}

async function verifyDesktopRetryAndMultiTurn(
  page: Page,
  chat: Locator,
  client: NotebookClient,
  original: string
): Promise<void> {
  let failOnce = true;
  await page.route('**/api/paper-reader/action', route => {
    if (failOnce && route.request().postDataJSON()?.op === 'notebook.write') {
      failOnce = false;
      return route.fulfill({
        status: 503,
        json: { error: 'Notebook temporarily unavailable.' }
      });
    }
    return route.continue();
  });
  await chat.getByRole('button', { name: '记入笔记', exact: true }).last().click();
  await expect(chat.getByText('Notebook temporarily unavailable.', { exact: true })).toBeVisible();
  expect((await client.book()).markdown).not.toContain(SENTENCE);
  await chat.getByRole('button', { name: '重试', exact: true }).click();
  await expect(chat.getByText('已记入', { exact: true })).toBeVisible();
  expect((await client.book()).markdown.split(ANSWER)).toHaveLength(2);

  const turns = chat.locator('.chat-turn.assistant');
  await selectText(turns.first().locator('.selection-answer p'), SENTENCE);
  await turns.first().getByRole('button', { name: '记下选句' }).click();
  await expect(turns.first().getByText('已记入')).toBeVisible();
  const external = '\n\n另一个窗口的补记。';
  await client.write((await client.book()).markdown + external);
  const refreshed = page.waitForResponse(
    response =>
      response.url() === client.endpoint && response.request().postDataJSON()?.op === 'notebook.get'
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refreshed;
  await turns.last().getByRole('button', { name: '撤销' }).click();
  await expect(turns.last().getByText('已记入')).toBeHidden();
  const remaining = (await client.book()).markdown;
  expect(remaining).toContain('\n\n> ' + SENTENCE);
  expect(remaining).not.toContain(REST);
  await turns.first().getByRole('button', { name: '撤销' }).click();
  await expect(turns.first().getByText('已记入')).toBeHidden();
  expect((await client.book()).markdown).toBe('补记。' + original + external);
  await turns.last().getByRole('button', { name: '记入笔记' }).click();
  await expect(turns.last().getByText('已记入')).toBeVisible();
}

async function verifyReturnToDiscussion(
  page: Page,
  chat: Locator,
  client: NotebookClient,
  mobile: boolean
): Promise<void> {
  await chat.getByRole('button', { name: '查看', exact: true }).click();
  const source = page.locator('#rail .notebook-passage-link').last();
  const href = new URL((await source.getAttribute('href'))!);
  expect(href.searchParams.get('anchor')).toBe('figure-6');
  await source.click();
  await page.waitForURL(url => url.searchParams.get('anchor') === 'figure-6');
  await expect(page.locator('#original .pdf-quote-mark').first()).toBeVisible();
  await page.reload();
  await expect(page.locator('#loading')).toBeHidden();
  const persisted = (await client.book()).markdown;
  expect(persisted).toContain(ANSWER);

  const showNotes = page.getByRole('button', { name: '打开笔记' });
  if (await showNotes.isVisible()) {
    await showNotes.click();
  }
  const discussion = source.locator('..').getByRole('link', { name: '查看讨论', exact: true });
  const address = new URL((await discussion.getAttribute('href'))!);
  const replyId = href.searchParams.get('reply');
  expect(replyId).toBeTruthy();
  expect([...address.searchParams]).toEqual([
    ['doc', 'pagedattention'],
    ['discussion', replyId]
  ]);
  if (mobile) {
    await discussion.tap();
  } else {
    await source.press('Tab');
    expect(await discussion.evaluate(link => link === document.activeElement)).toBe(true);
    await discussion.press('Enter');
  }
  const focused = chat.locator('.selection-answer:focus');
  await expect(focused).toBeVisible();
  await expect(focused).toHaveAttribute('data-reply-id', replyId!);
  await expect(chat.getByText(DRAFT, { exact: true })).toBeVisible();
  expect((await client.book()).markdown).toBe(persisted);
}

async function runDiscussionExcerptScenario(
  browser: Browser,
  host: HostFixture,
  mobile: boolean
): Promise<void> {
  const model = await modelFixture(ANSWER, 'Block table');
  const context = await browser.newContext({
    locale: 'zh-CN',
    hasTouch: mobile,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    const errors: Error[] = [];
    page.on('pageerror', error => errors.push(error));

    await page.goto(host.authenticatedUrl);
    const client = createNotebookClient(page, host);
    await client.configureModel(model.origin, model.key, model.model);
    const oldLink = '[p6-1234abcd]: <' + client.entry + '&anchor=block-tables>\n\n';
    const original = (mobile ? oldLink : '') + '先读图。再核对图注。';
    await client.write(original);
    await page.goto(client.entry);

    const run = page
      .locator('#original .pdf-native-text [data-block-id="figure-6"]')
      .filter({ hasText: 'Block table' })
      .first();
    await expect(run).toBeVisible();
    if (!mobile) {
      await positionDesktopCursor(page);
    }

    await selectText(run, mobile ? 'Block table translation' : undefined);
    const before = model.completed();
    await page.locator('#card').getByRole('button', { name: '提问', exact: true }).click();
    await page
      .locator('#card .selection-chat')
      .getByRole('button', { name: '解释', exact: true })
      .click();
    const chat = page.locator('.selection-chat:visible');
    const reply = chat.locator('.selection-answer').last();
    await expect(reply.getByText(ANSWER, { exact: true })).toBeVisible();
    expect(model.completed()).toBe(before + 1);

    const input = chat.getByRole('textbox');
    await input.fill(DRAFT);
    await selectText(reply.locator('p'), SENTENCE);
    await chat.getByRole('button', { name: '记下选句', exact: true }).click();
    await expect(chat.getByText('已记入', { exact: true })).toBeVisible();

    const clipped = (await client.book()).markdown;
    expect(clipped).toContain(SENTENCE);
    expect(clipped).not.toContain(REST);
    expect(clipped.indexOf(SENTENCE)).toBeGreaterThan(
      clipped.indexOf(mobile ? original : '先读图。')
    );
    if (!mobile) {
      expect(clipped.indexOf(SENTENCE)).toBeLessThan(clipped.indexOf('再核对图注。'));
    }
    await expect(input).toHaveValue(DRAFT);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
    const dock = (await page.locator('#selectionDock').boundingBox())!;
    const send = (await chat.getByRole('button', { name: '发送' }).boundingBox())!;
    expect(send.y + send.height).toBeLessThanOrEqual(dock.y + dock.height + 1);

    await chat.getByRole('button', { name: '查看', exact: true }).click();
    if (!mobile) {
      const line = page.locator('#rail .cm-line').getByText('先读图。', { exact: true });
      await line.first().click();
      await page.keyboard.press('Home');
      await page.keyboard.insertText('补记。');
    }
    await page.locator('#rail .notebook-passage-link').last().click();
    await page.getByRole('button', { name: '返回讨论' }).click();
    await expect(input).toHaveValue(DRAFT);

    await chat.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(chat.getByText('已记入', { exact: true })).toBeHidden();
    expect((await client.book()).markdown).toBe((mobile ? '' : '补记。') + original);

    await input.press('Enter');
    await expect(chat.locator('.selection-answer').nth(1)).toBeVisible();
    if (mobile) {
      await chat.getByRole('button', { name: '记入笔记', exact: true }).last().click();
      await expect(chat.getByText('已记入', { exact: true })).toBeVisible();
      expect((await client.book()).markdown.split(ANSWER)).toHaveLength(2);
    } else {
      await verifyDesktopRetryAndMultiTurn(page, chat, client, original);
    }
    await verifyReturnToDiscussion(page, chat, client, mobile);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    await model.close();
  }
}

test('desktop reader clips, undoes, retries, and restores discussion excerpts', async ({
  browser,
  dshHost
}) => {
  await runDiscussionExcerptScenario(browser, dshHost, false);
});

test('mobile reader clips, undoes, and restores discussion excerpts', async ({
  browser,
  dshHost
}) => {
  await runDiscussionExcerptScenario(browser, dshHost, true);
});
