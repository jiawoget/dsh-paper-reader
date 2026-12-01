import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { DocumentInfo, ReaderState } from '../../src/shared/types.js';
import { expect, test } from './fixtures.js';
import { startVersatileLlmFixture } from './helpers/fixtures.js';
import { openConnectionsDialog, sheet, type ReaderScope } from './helpers/pdf-reader.js';
import {
  attachErrorGuards,
  cardMoreAction,
  makePdf,
  rpc,
  saveTargetLanguage,
  selectFirstPdfRun
} from './helpers/reader.js';
import { openReader } from './host.js';

const selectedLang = (reader: ReaderScope) =>
  reader
    .locator('#targetLang')
    .evaluate(el => (el as HTMLSelectElement).selectedOptions[0]?.textContent ?? '');

async function expectTranslatedPdfSheet(
  page: Page,
  languageLabel: string,
  langAttr: string | null,
  expectedText?: string
): Promise<void> {
  await expect(sheet(page, languageLabel, 1)).toBeVisible();
  const selector = langAttr
    ? `#translated .pdf-translated-text[lang="${langAttr}"]:visible`
    : '#translated .pdf-translated-text:visible';
  await expect(page.locator(selector).first()).toBeVisible();
  if (expectedText) {
    const rendered = (await page.locator(selector).allInnerTexts()).join('\n');
    expect(rendered).toContain(expectedText);
  }
}

async function verifyValidationAndUnconfiguredGates(
  page: Page,
  origin: string,
  authenticatedUrl: string,
  fixtureCalls: () => number
): Promise<string> {
  const iframeReader = await openReader(page, authenticatedUrl);
  const initialState = await rpc<ReaderState>(page.context().request, origin, 'state');
  expect(initialState.status).toBe(200);
  expect(initialState.body.settings.targetLanguage).toBe('Simplified Chinese');

  await iframeReader.getByRole('button', { name: 'Bilingual', exact: true }).click();
  await expect(sheet(iframeReader, 'Simplified Chinese', 6)).toBeVisible();
  await expect(iframeReader.locator('#loading')).toBeHidden();
  if (!initialState.body.settings.localTranslationAvailable) {
    await expect(
      iframeReader.locator('.pdf-translation-state[data-state="unavailable"]')
    ).toBeVisible();
  }
  expect(await selectedLang(iframeReader)).toBe('Simplified Chinese');
  expect(fixtureCalls()).toBe(0);

  await saveTargetLanguage(iframeReader, 'Traditional Chinese');
  await expect(sheet(iframeReader, 'Traditional Chinese', 6)).toBeVisible();
  await expect(iframeReader.locator('#loading')).toBeHidden();
  const unavailable = iframeReader.locator('.pdf-translation-state[data-state="unavailable"]');
  await expect(unavailable).toBeVisible();
  expect((await unavailable.textContent()) ?? '').toMatch(
    /Connect a translation model|offline translator only supports Simplified Chinese/i
  );
  expect(await iframeReader.locator('#translated .pdf-translated-text:visible').count()).toBe(0);
  expect(await selectedLang(iframeReader)).toBe('Traditional Chinese');

  const unconfiguredKorean = await rpc(page.context().request, origin, 'translation.page', {
    docId: 'pagedattention',
    page: 6,
    targetLanguage: 'Korean',
    blocks: [{ id: 'p1', text: 'The memory allocator assigns blocks dynamically.' }]
  });
  expect(unconfiguredKorean.status).toBe(503);

  for (const bad of ['', '   ', '   \t ']) {
    const res = await rpc(page.context().request, origin, 'settings.save', { targetLanguage: bad });
    expect(res.status).toBe(400);
  }
  expect(
    (await rpc<ReaderState>(page.context().request, origin, 'state')).body.settings.targetLanguage
  ).toBe('Traditional Chinese');

  const maxLen = 'L'.repeat(64);
  expect(
    (await rpc(page.context().request, origin, 'settings.save', { targetLanguage: maxLen })).status
  ).toBe(200);
  expect(
    (await rpc<ReaderState>(page.context().request, origin, 'state')).body.settings.targetLanguage
  ).toBe(maxLen);
  for (const bad of ['L'.repeat(65), 'French\nJapanese', 'French\0', 'French\r']) {
    expect(
      (await rpc(page.context().request, origin, 'settings.save', { targetLanguage: bad })).status
    ).toBe(400);
  }
  expect(
    (await rpc<ReaderState>(page.context().request, origin, 'state')).body.settings.targetLanguage
  ).toBe(maxLen);

  return iframeReader.locator('body').evaluate(body => body.ownerDocument.location.href);
}

async function verifyCustomLanguagesAndWebArticle(
  page: Page,
  origin: string,
  fixture: Awaited<ReturnType<typeof startVersatileLlmFixture>>
): Promise<void> {
  const callsBeforePt = fixture.calls.length;
  await saveTargetLanguage(page, 'Portuguese', { custom: true });
  await expectTranslatedPdfSheet(page, 'Portuguese', null, 'Tradução em português:');
  expect(await selectedLang(page)).toBe('Portuguese');
  expect(
    fixture.calls.slice(callsBeforePt).some(c => c.mode === 'blocks' && c.target === 'Portuguese')
  ).toBe(true);

  const callsAfterPt = fixture.calls.length;
  await page.reload();
  await expectTranslatedPdfSheet(page, 'Portuguese', null);
  expect(fixture.calls.length).toBe(callsAfterPt);

  const ptDialog = await openConnectionsDialog(page);
  await expect(
    ptDialog.getByRole('combobox', { name: 'Translation language', exact: true })
  ).toHaveValue('__custom__');
  await expect(ptDialog.getByLabel('Custom target language', { exact: true })).toHaveValue(
    'Portuguese'
  );
  await ptDialog.getByLabel('Custom target language', { exact: true }).fill('Esperanto');
  await ptDialog.getByRole('button', { name: 'Save connections', exact: true }).click();
  await expect(ptDialog).toBeHidden();

  await expectTranslatedPdfSheet(page, 'Esperanto', null, 'Esperanta traduko:');
  const eoLang = await page
    .locator('#translated .pdf-translated-text:visible')
    .first()
    .getAttribute('lang');
  expect(eoLang === null || eoLang === 'und').toBe(true);

  await page.reload();
  await expect(page.locator('#loading')).toBeHidden();
  expect(
    (await rpc<ReaderState>(page.context().request, origin, 'state')).body.settings.targetLanguage
  ).toBe('Esperanto');
  const eoDialog = await openConnectionsDialog(page);
  await expect(
    eoDialog.getByRole('combobox', { name: 'Translation language', exact: true })
  ).toHaveValue('__custom__');
  await expect(eoDialog.getByLabel('Custom target language', { exact: true })).toHaveValue(
    'Esperanto'
  );
  await page.locator('#closeDialog').click();
  await expect(eoDialog).toBeHidden();

  await saveTargetLanguage(page, 'French');
  const importedWeb = await rpc<{ doc: DocumentInfo }>(
    page.context().request,
    origin,
    'web.import',
    {
      url: 'https://example.org/multilingual-article',
      title: 'Multilingual Article Fixture',
      paragraphs: [
        'Dynamic memory management improves throughput in serving systems.',
        'Shared prefix caching avoids redundant key-value computation.'
      ]
    }
  );
  expect(importedWeb.status).toBe(200);
  const callsBeforeWeb = fixture.calls.length;
  await page.goto(
    `${origin}/api/paper-reader/app/index.html?doc=${encodeURIComponent(importedWeb.body.doc.id)}&page=1`
  );
  await expect(page.locator('#loading')).toBeHidden();
  const webSheet = page.locator('.web-reading-sheet[data-side="translation"]');
  await expect(webSheet).toBeVisible();
  await expect(webSheet).toHaveAttribute('lang', 'fr');
  expect(await selectedLang(page)).toBe('French');
  await expect(webSheet.getByText('Traduction française :').first()).toBeVisible();
  expect(
    fixture.calls.slice(callsBeforeWeb).some(c => c.mode === 'blocks' && c.target === 'French')
  ).toBe(true);

  const callsAfterWeb = fixture.calls.length;
  await page.reload();
  await expect(webSheet.getByText('Traduction française :').first()).toBeVisible();
  await expect(webSheet).toHaveAttribute('lang', 'fr');
  expect(fixture.calls.length).toBe(callsAfterWeb);
}

async function verifyGlossaryRetranslationAndSelectionAi(
  page: Page,
  origin: string,
  pdfDocId: string,
  fixture: Awaited<ReturnType<typeof startVersatileLlmFixture>>
): Promise<void> {
  await saveTargetLanguage(page, 'German');
  await page.goto(
    `${origin}/api/paper-reader/app/index.html?doc=${encodeURIComponent(pdfDocId)}&page=1`
  );
  await expectTranslatedPdfSheet(page, 'German', 'de');

  const callsBeforeInline = fixture.calls.length;
  await page.locator('#targetLang').selectOption('Japanese');
  await expectTranslatedPdfSheet(page, 'Japanese', 'ja');
  expect(fixture.calls.length).toBe(callsBeforeInline);

  const glossaryDialog = await openConnectionsDialog(page);
  await expect(
    glossaryDialog.getByText('Applies to Online model & Local EN→ZH', { exact: false })
  ).toBeVisible();
  await glossaryDialog
    .locator('#settingsGlossary')
    .fill('memory allocator = メモリ割当器\nTarget Language = ターゲット言語');
  await glossaryDialog.getByRole('button', { name: 'Save connections', exact: true }).click();
  await expect(glossaryDialog).toBeHidden();

  const callsBeforeRetranslate = fixture.calls.length;
  await page.locator('#retranslatePage').click();
  await page.waitForFunction(
    () => !document.getElementById('retranslatePage')?.hasAttribute('disabled')
  );
  expect(
    fixture.calls
      .slice(callsBeforeRetranslate)
      .some(c => c.mode === 'blocks' && c.system.includes('memory allocator => メモリ割当器'))
  ).toBe(true);

  await selectFirstPdfRun(page);
  const card = page.locator('#card');
  await expect(card).toBeVisible();
  const callsBeforePassage = fixture.calls.length;
  await Promise.all([
    page.waitForResponse(
      r =>
        r.url().includes('/api/paper-reader/action') &&
        Boolean(r.request().postData()?.includes('"force":true'))
    ),
    cardMoreAction(card, 'Re-translate passage')
  ]);
  expect(
    fixture.calls
      .slice(callsBeforePassage)
      .some(
        c =>
          c.mode === 'blocks' &&
          c.system.includes('Target Language => ターゲット言語') &&
          !c.system.includes('memory allocator')
      )
  ).toBe(true);

  await card.getByRole('button', { name: 'Close selection' }).click();
  await page.locator('#targetLang').selectOption('German');
  await expectTranslatedPdfSheet(page, 'German', 'de');
  await selectFirstPdfRun(page);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const starter = page.getByRole('button', { name: 'Translate to German', exact: true });
  await expect(starter).toBeVisible();
  const callsBeforeSelection = fixture.calls.length;
  await starter.click();
  await expect(
    page.locator('.selection-chat-log').getByText('Deutsche Übersetzung: Der Speicherblock')
  ).toBeVisible();
  expect(
    fixture.calls
      .slice(callsBeforeSelection)
      .some(
        c =>
          c.mode === 'passage' &&
          c.target === 'German' &&
          c.system.includes('Translate into German.')
      )
  ).toBe(true);
}

test('supports multilingual presets, validation, cache isolation, custom languages, web articles, glossary, selection AI, and zh-CN UI', async ({
  browser,
  dshHost
}) => {
  test.setTimeout(150_000);
  const fixture = await startVersatileLlmFixture('multilingual-fixture-v1');
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const context = await browser.newContext({
    viewport: { width: 1600, height: 960 },
    locale: 'en-US'
  });
  try {
    const shellPage = await context.newPage();
    attachErrorGuards(shellPage, 'shell', {}, pageErrors, consoleErrors);
    const readerUrl = await verifyValidationAndUnconfiguredGates(
      shellPage,
      dshHost.origin,
      dshHost.authenticatedUrl,
      () => fixture.calls.length
    );

    const page = await context.newPage();
    attachErrorGuards(page, 'reader', {}, pageErrors, consoleErrors);
    await page.goto(readerUrl);
    await expect(page.locator('#loading')).toBeHidden();

    await saveTargetLanguage(page, 'Japanese', {
      baseUrl: fixture.baseUrl,
      model: fixture.model,
      apiKey: fixture.key
    });
    await page.reload();
    await expect(page.locator('#loading')).toBeHidden();
    expect(
      (await rpc<ReaderState>(context.request, dshHost.origin, 'state')).body.settings
        .targetLanguage
    ).toBe('Japanese');
    expect(await selectedLang(page)).toBe('Japanese');
    const reopenedDialog = await openConnectionsDialog(page);
    await expect(
      reopenedDialog.getByRole('combobox', { name: 'Translation language', exact: true })
    ).toHaveValue('Japanese');
    await expect(reopenedDialog.getByLabel('Custom target language', { exact: true })).toBeHidden();
    await page.locator('#closeDialog').click();
    await expect(reopenedDialog).toBeHidden();

    const pdfBytes = await makePdf(context, 'Target Language Test', [
      'The memory allocator assigns physical blocks dynamically as sequence length grows.',
      'Paged attention eliminates internal fragmentation across concurrent requests.'
    ]);
    const importResp = await context.request.post(
      dshHost.origin + '/api/paper-reader/import-pdf?title=TargetLangTest.pdf',
      { headers: { 'content-type': 'application/pdf' }, data: pdfBytes }
    );
    expect(importResp.status()).toBe(200);
    const { doc: pdfDoc } = (await importResp.json()) as { doc: DocumentInfo };

    const callsBeforeJa = fixture.calls.length;
    await page.goto(
      `${dshHost.origin}/api/paper-reader/app/index.html?doc=${encodeURIComponent(pdfDoc.id)}&page=1`
    );
    await expectTranslatedPdfSheet(page, 'Japanese', 'ja', '日本語訳:');
    expect(
      fixture.calls.slice(callsBeforeJa).some(c => c.mode === 'blocks' && c.target === 'Japanese')
    ).toBe(true);

    await saveTargetLanguage(page, 'Simplified Chinese');
    await expectTranslatedPdfSheet(page, 'Simplified Chinese', 'zh-CN', '简体中文译文');

    await saveTargetLanguage(page, 'French');
    await expectTranslatedPdfSheet(page, 'French', 'fr', 'Traduction française :');

    const cacheDir = path.join(dshHost.scratch, 'reader', 'translations', pdfDoc.id);
    expect(existsSync(path.join(cacheDir, '1.json'))).toBe(true);
    expect(existsSync(path.join(cacheDir, 'ja', '1.json'))).toBe(true);
    expect(existsSync(path.join(cacheDir, 'fr', '1.json'))).toBe(true);

    const callsBeforeSwitchBack = fixture.calls.length;
    await saveTargetLanguage(page, 'Simplified Chinese');
    await expectTranslatedPdfSheet(page, 'Simplified Chinese', 'zh-CN');
    expect(fixture.calls.length).toBe(callsBeforeSwitchBack);

    await saveTargetLanguage(page, 'Japanese');
    await expectTranslatedPdfSheet(page, 'Japanese', 'ja');
    expect(fixture.calls.length).toBe(callsBeforeSwitchBack);

    await saveTargetLanguage(page, 'English');
    await expectTranslatedPdfSheet(page, 'English', 'en', 'memory allocator');

    await verifyCustomLanguagesAndWebArticle(page, dshHost.origin, fixture);
    await verifyGlossaryRetranslationAndSelectionAi(page, dshHost.origin, pdfDoc.id, fixture);

    expect(
      (await rpc(context.request, dshHost.origin, 'settings.save', { targetLanguage: 'Japanese' }))
        .status
    ).toBe(200);
    const zhContext = await browser.newContext({
      viewport: { width: 1600, height: 960 },
      locale: 'zh-CN'
    });
    try {
      const zhPage = await zhContext.newPage();
      attachErrorGuards(zhPage, 'zh', {}, pageErrors, consoleErrors);
      await zhPage.goto(dshHost.authenticatedUrl, { waitUntil: 'domcontentloaded' });
      await zhPage.goto(
        dshHost.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6'
      );
      await expect(zhPage.locator('#loading')).toBeHidden();
      expect(await selectedLang(zhPage)).toBe('日语');
      const zhDialog = await openConnectionsDialog(zhPage, true);
      const zhSelect = zhDialog.getByRole('combobox', { name: '翻译目标语言', exact: true });
      await expect(zhSelect).toHaveValue('Japanese');
      const zhOptions = await zhSelect.locator('option').allTextContents();
      expect(zhOptions).toContain('日语');
      expect(zhOptions).toContain('自定义…');
    } finally {
      await zhContext.close();
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await context.close();
    await fixture.close();
  }
});
