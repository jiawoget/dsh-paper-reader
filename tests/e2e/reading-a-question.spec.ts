import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { configureModelConnection } from './helpers/pdf-reader.js';
import {
  activateControl,
  askQuestion,
  createQuestionModel,
  cropFigure,
  drawFigure,
  EXCERPT,
  figureLocator,
  FIRST_ANSWER,
  FIRST_QUESTION,
  FOLLOWUP_ANSWER,
  FOLLOWUP_QUESTION,
  openZhDesk,
  OWN_NOTE,
  readBundledTranslation,
  readEarlierReply,
  resolveStandaloneReaderUrl,
  saveReaderNote,
  SEPARATE_ANSWER,
  SEPARATE_QUESTION,
  verifyAttachmentPixels,
  visibleDiscussion
} from './helpers/reading-question.js';
import type { HostFixture } from './host.js';

async function verifyReopenedSession(
  browser: Browser,
  host: HostFixture,
  url: string,
  mobile: boolean,
  modelCallCount: () => number,
  photo: (page: Page, name: string) => Promise<void>
): Promise<void> {
  const device = mobile ? 'phone' : 'desktop';
  const reopened = await openZhDesk(browser, host, url, mobile);
  try {
    const nextPage = reopened.page;
    await activateControl(nextPage.getByRole('button', { name: '打开笔记', exact: true }), mobile);
    const freshNotebook = nextPage.getByLabel('阅读笔记', { exact: true });
    const freshEditor = freshNotebook.getByRole('textbox', { name: '笔记 Markdown' });
    await expect(freshEditor.getByText(OWN_NOTE, { exact: true })).toBeVisible();
    const content = await freshEditor.innerText();
    expect(content.split(EXCERPT)).toHaveLength(2);
    expect(content).not.toContain('每个请求的块表独立记录映射。');
    await photo(nextPage, device + '-notebook');

    const source = freshNotebook.getByRole('link', { name: /图 7/ });
    await activateControl(source.last(), mobile);
    await nextPage.waitForURL(address => /region-/.test(address.searchParams.get('anchor') ?? ''));
    const marker = nextPage.locator('#original .pdf-region-marker');
    await expect(marker).toBeVisible();
    const markerBox = await marker.boundingBox();
    const figureBox = await figureLocator(nextPage, 7).boundingBox();
    expect(markerBox && figureBox).toBeTruthy();
    expect(
      Math.abs(markerBox!.x + markerBox!.width / 2 - (figureBox!.x + figureBox!.width / 2))
    ).toBeLessThan(10);
    expect(
      Math.abs(markerBox!.y + markerBox!.height / 2 - (figureBox!.y + figureBox!.height / 2))
    ).toBeLessThan(10);
    await photo(nextPage, device + '-reopened-source');

    await nextPage.waitForFunction(
      () => {
        const scroll = document.querySelector('#paperScroll');
        const mark = document.querySelector('#original .pdf-region-marker');
        if (!scroll || !mark) {
          return false;
        }
        const viewport = scroll.getBoundingClientRect();
        const region = mark.getBoundingClientRect();
        const center = document.elementFromPoint(
          region.x + region.width / 2,
          region.y + region.height / 2
        );
        return (
          region.top >= viewport.top - 1 &&
          region.bottom <= viewport.bottom + 1 &&
          Boolean(center?.closest('#original'))
        );
      },
      undefined,
      { timeout: 3500 }
    );

    await activateControl(
      nextPage.getByRole('button', { name: '继续问这张截图', exact: true }),
      mobile
    );
    const fromFigure = visibleDiscussion(nextPage);
    await expect(fromFigure.getByRole('textbox')).toBeVisible();
    for (const line of [FIRST_QUESTION, FIRST_ANSWER, FOLLOWUP_QUESTION, FOLLOWUP_ANSWER]) {
      await expect(fromFigure.getByText(line, { exact: true })).toBeVisible();
    }
    expect(modelCallCount()).toBe(3);
    await activateControl(
      fromFigure.getByRole('button', { name: '收起讨论', exact: true }),
      mobile
    );

    const close = freshNotebook.getByRole('button', { name: '关闭笔记' });
    if (!(await freshNotebook.isVisible())) {
      await activateControl(
        nextPage.getByRole('button', { name: '打开笔记', exact: true }),
        mobile
      );
    }
    await activateControl(
      freshNotebook.getByRole('link', { name: '查看讨论', exact: true }),
      mobile
    );
    const conversation = visibleDiscussion(nextPage);
    for (const line of [FIRST_QUESTION, FIRST_ANSWER, FOLLOWUP_QUESTION, FOLLOWUP_ANSWER]) {
      await expect(conversation.getByText(line, { exact: true })).toBeVisible();
    }
    await expect(
      conversation.getByRole('button', { name: '图 7', exact: true }).first()
    ).toBeVisible();
    expect(await conversation.getByText(SEPARATE_ANSWER, { exact: true }).count()).toBe(0);
    expect(modelCallCount()).toBe(3);
    if (await close.isVisible()) {
      await activateControl(close, mobile);
    }
    await photo(nextPage, device + '-reopened-discussion');
    await readEarlierReply(nextPage, conversation, mobile);
    if (mobile) {
      await photo(nextPage, device + '-earlier-reply');
    }
    await activateControl(
      conversation.getByRole('button', { name: '收起讨论', exact: true }),
      mobile
    );
    await activateControl(nextPage.getByRole('button', { name: '下一页' }), mobile);
    await nextPage.waitForURL(address => address.searchParams.get('page') === '7');
    await expect(nextPage.getByRole('button', { name: /跳转到页码/ })).toHaveText(/7 \/ 16/);
  } finally {
    await reopened.context.close();
  }
}

async function runReadingQuestionJourney(
  browser: Browser,
  host: HostFixture,
  mobile: boolean
): Promise<void> {
  const model = await createQuestionModel();
  const evidence =
    process.env.PAPER_READER_QUESTION_ARTIFACTS ??
    path.join(host.artifacts, 'reviews', 'reading-a-question');
  await mkdir(evidence, { recursive: true });
  const photo = async (page: Page, name: string) => {
    await page.screenshot({
      path: path.join(evidence, name + '.png'),
      animations: 'disabled',
      scale: 'css'
    });
  };
  try {
    const url = await resolveStandaloneReaderUrl(browser, host);
    const device = mobile ? 'phone' : 'desktop';
    const { context, page } = await openZhDesk(browser, host, url, mobile);
    try {
      await configureModelConnection(page, {
        baseUrl: model.url,
        model: model.name,
        apiKey: model.key,
        zh: true,
        mobile
      });
      await expect(page.getByText('连接设置已保存。', { exact: true })).toBeHidden({
        timeout: 10_000
      });

      const pageJump = page.getByRole('button', { name: /跳转到页码/ });
      if (!(await pageJump.innerText()).includes('6 /')) {
        await activateControl(pageJump, mobile);
        await page.getByRole('spinbutton', { name: '页码' }).fill('6');
        await activateControl(page.getByRole('button', { name: '跳转', exact: true }), mobile);
      }
      await expect(figureLocator(page, 6)).toBeVisible();
      await expect(page.getByText('正在打开文档…', { exact: true })).toBeHidden();

      const selection = await readBundledTranslation(page, mobile);
      await photo(page, device + '-translation');
      await activateControl(
        selection.getByRole('button', { name: /关闭选区|Close selection/ }),
        mobile
      );
      await expect(selection).toBeHidden();
      expect(model.calls).toHaveLength(0);

      const before = await cropFigure(page, 6, mobile);
      await activateControl(
        before.choices.getByRole('button', { name: '提问', exact: true }),
        mobile
      );
      await askQuestion(page, FIRST_QUESTION, mobile);
      expect(model.calls).toHaveLength(1);
      await verifyAttachmentPixels(model.calls[0]?.images[0], before.capture);

      const addScreenshot = visibleDiscussion(page).getByRole('button', {
        name: '再截一张',
        exact: true
      });
      const draft = visibleDiscussion(page).getByRole('textbox');
      await draft.fill('对照相邻的图之后再问。');
      await activateControl(addScreenshot, mobile);
      await expect(page.getByRole('button', { name: '取消截图', exact: true })).toBeVisible();
      if (mobile) {
        await page.getByRole('button', { name: '取消截图', exact: true }).tap();
      } else {
        await page.keyboard.press('Escape');
      }
      await expect(draft).toHaveValue('对照相邻的图之后再问。');
      expect(model.calls).toHaveLength(1);

      await draft.fill(FOLLOWUP_QUESTION);
      await activateControl(addScreenshot, mobile);
      const second = await drawFigure(page, 7, mobile);
      await expect(visibleDiscussion(page).getByText(FIRST_ANSWER, { exact: true })).toBeVisible();
      await expect(draft).toHaveValue(FOLLOWUP_QUESTION);
      await expect(
        visibleDiscussion(page).getByRole('button', { name: '图 6', exact: true }).first()
      ).toBeVisible();
      await expect(
        visibleDiscussion(page).getByRole('button', { name: '图 7', exact: true }).first()
      ).toBeVisible();
      if (mobile) {
        await photo(page, device + '-added-figure');
      }

      const reply = await askQuestion(page, FOLLOWUP_QUESTION, mobile);
      expect(model.calls).toHaveLength(2);
      const comparison = model.calls[1];
      const history = JSON.stringify(comparison.history ?? []);
      expect(comparison.images).toHaveLength(2);
      await verifyAttachmentPixels(comparison.images[0], before.capture);
      await verifyAttachmentPixels(comparison.images[1], second);
      expect(comparison.images[0]).not.toBe(comparison.images[1]);
      expect(history.indexOf(FIRST_QUESTION)).toBeGreaterThanOrEqual(0);
      expect(history.indexOf(FIRST_ANSWER)).toBeGreaterThan(history.indexOf(FIRST_QUESTION));
      await photo(page, device + '-two-replies');

      const notebook = await saveReaderNote(page, reply, mobile);
      await activateControl(notebook.getByRole('button', { name: '关闭笔记' }), mobile);

      const other = await cropFigure(page, 6, mobile);
      await expect(
        other.choices.getByRole('button', { name: '接着问', exact: true })
      ).toBeVisible();
      await expect(
        other.choices.getByRole('button', { name: '单独提问', exact: true })
      ).toBeVisible();
      await activateControl(
        other.choices.getByRole('button', { name: '接着问', exact: true }),
        mobile
      );
      await expect(page.locator('.pdf-capture-surface')).toBeHidden();
      await expect(visibleDiscussion(page).getByText(FIRST_ANSWER, { exact: true })).toBeVisible();
      await expect(
        visibleDiscussion(page).getByText(FOLLOWUP_ANSWER, { exact: true })
      ).toBeVisible();
      expect(model.calls).toHaveLength(2);

      if (await page.getByRole('region', { name: '本页正文' }).isHidden()) {
        if (mobile) {
          await activateControl(page.locator('#more'), mobile);
        }
        await activateControl(
          page
            .locator(mobile ? '#menu' : '#pageFormat')
            .getByRole('button', { name: '读正文', exact: true }),
          mobile
        );
      }
      const text = page
        .getByRole('region', { name: '本页正文' })
        .getByRole('button', { name: /选中此段 · 第 6 页 · 第 10 段$/ });
      await activateControl(text, mobile);
      const card = page.locator('#card');
      await expect(card.getByRole('button', { name: '接着问', exact: true })).toBeVisible();
      await activateControl(card.getByRole('button', { name: '单独提问', exact: true }), mobile);
      await askQuestion(page, SEPARATE_QUESTION, mobile);
      expect(model.calls).toHaveLength(3);
      expect(model.calls[2].history).toEqual([]);
      expect(model.calls[2].images).toEqual([]);
    } finally {
      await context.close();
    }

    await verifyReopenedSession(browser, host, url, mobile, () => model.calls.length, photo);
  } finally {
    await model.close();
  }
}

test('desktop reader asks multi-figure questions, saves excerpts, and reopens discussions', async ({
  browser,
  dshHost
}) => {
  test.setTimeout(120_000);
  await runReadingQuestionJourney(browser, dshHost, false);
});

test('mobile reader asks multi-figure questions, saves excerpts, and reopens discussions', async ({
  browser,
  dshHost
}) => {
  test.setTimeout(120_000);
  await runReadingQuestionJourney(browser, dshHost, true);
});
