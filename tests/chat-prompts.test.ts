import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { answerMarkdown } from '../src/reader/answer-markdown.js';
import {
  parseCustomPrompts,
  promptsForScope,
  type CustomPromptScope,
  type CustomPromptTemplate,
  type PromptScope,
  type ResearchPrompt
} from '../src/reader/chat-prompts.js';
import { markdownPassageLabel } from '../src/reader/passage-links.js';
import {
  createPageScorer,
  formatInspectedPages,
  groundingPrompt,
  noteSourceAnchor,
  paperEvidenceMeta,
  paperEvidenceNotice,
  passageEvidenceMeta,
  selectionEvidenceNotice,
  type ClaimEvidenceMeta
} from '../src/shared/chat-grounding.js';
import { createServices } from '../src/server/services.js';

test('built-in research prompts cover paper and selection scopes in EN and ZH with clickable (p. N) brief', () => {
  const scopes: readonly PromptScope[] = ['paper', 'selection'];
  for (const scope of scopes) {
    const en: ResearchPrompt[] = promptsForScope(scope, '', false);
    const zh: ResearchPrompt[] = promptsForScope(scope, '', true);
    assert.equal(en.length, 4);
    assert.equal(zh.length, 4);
    assert.deepEqual(
      en.map(p => p.id),
      zh.map(p => p.id)
    );
    assert.ok(en.every((p, i) => p.label !== zh[i].label && p.prompt !== zh[i].prompt));
  }
  assert.match(
    promptsForScope('paper', '', false).find(p => p.id === 'brief')!.prompt,
    /\(p\. N\)/
  );
  assert.match(
    answerMarkdown('PagedAttention cuts waste (p. 6).', 16),
    /class="page-cite-chip" data-page="6"/
  );
});

test('parseCustomPrompts handles scopes, full-width delimiters, comments, malformed lines, dedup, and 20-item cap', () => {
  const raw = [
    '',
    '# ignore',
    'missing',
    '| no label',
    'no prompt | ',
    'Summary | 3 bullets',
    'paper: Ablations | Missing ablations',
    'selection: Proof | Check step 2',
    'region：图表读数｜列出坐标轴数值',
    'summary | Updated bullets'
  ].join('\r\n');
  const parsed: CustomPromptTemplate[] = parseCustomPrompts(raw);
  const scopes: CustomPromptScope[] = parsed.map(p => p.scope);
  assert.deepEqual(scopes, ['paper', 'selection', 'selection', 'all']);
  assert.equal(parsed[2].label, '图表读数');
  assert.equal(parsed[3].prompt, 'Updated bullets');
  assert.deepEqual(
    promptsForScope('paper', raw, false)
      .filter(p => p.custom)
      .map(p => p.label),
    ['Ablations', 'summary']
  );
  assert.deepEqual(
    promptsForScope('selection', raw, false)
      .filter(p => p.custom)
      .map(p => p.label),
    ['Proof', '图表读数', 'summary']
  );
  assert.equal(
    parseCustomPrompts(Array.from({ length: 25 }, (_, i) => `P${i} | Prompt ${i}`).join('\n'))
      .length,
    20
  );
  assert.deepEqual(
    parseCustomPrompts(
      'paper: | foo\nselection: | foo\nregion: | foo\npaper：| foo\nregion：  ｜ foo'
    ),
    []
  );
});

test('settings.save persists customPrompts in prefs, preserves on partial save, and validates length and control chars', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'paper-reader-prompts-'));
  try {
    const act = createServices({ root });
    assert.equal(
      (await act('settings.save', { customPrompts: 'paper: Brief | Check\r\nShared | Go' }))
        .settings.customPrompts,
      'paper: Brief | Check\nShared | Go'
    );
    await act('settings.save', { model: 'deepseek-chat' });
    assert.equal(
      (await createServices({ root })('state')).settings.customPrompts,
      'paper: Brief | Check\nShared | Go'
    );
    await assert.rejects(() => act('settings.save', { customPrompts: 'bad\u0007prompt' }), {
      status: 400
    });
    await assert.rejects(() => act('settings.save', { customPrompts: 'x'.repeat(8001) }), {
      status: 400
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('groundingPrompt prohibits unsupported whole-paper negatives and provenance matches saved note anchors', () => {
  const cropMeta: ClaimEvidenceMeta = passageEvidenceMeta({
    scope: 'crop_only',
    page: 10,
    label: 'Page 10 · Fig. 13(a)',
    hasImage: true,
    priorPages: [1, 6]
  });
  assert.deepEqual(cropMeta, {
    scope: 'crop_only',
    inspectedPages: [10],
    figureLabel: 'Fig. 13(a)',
    uninspectedPages: true
  });
  const cropPrompt = groundingPrompt(cropMeta);
  assert.match(
    cropPrompt,
    /current crop only \(Fig\. 13\(a\), p\. 10\); prior conversation history and other pages were excluded/
  );
  assert.match(
    cropPrompt,
    /Never make a whole-paper negative claim.*Not shown in the inspected pages\/crop \(p\. 10\); other pages were not checked\./
  );
  const partialPaper = paperEvidenceMeta({
    title: 'PagedAttention',
    pageCount: 16,
    partial: true,
    excerpts: [
      { page: 1, text: 'Fig 1' },
      { page: 10, text: 'Fig 13(a)' }
    ]
  });
  assert.equal(formatInspectedPages(partialPaper.inspectedPages, false), 'p. 1, p. 10');
  assert.equal(formatInspectedPages(partialPaper.inspectedPages, true), '第 1、10 页');
  assert.match(
    groundingPrompt(partialPaper),
    /partial page excerpts \(p\. 1, p\. 10; 2 of 16 pages\); uninspected pages exist.*Not shown in the inspected pages\/crop \(p\. 1, p\. 10\); other pages were not checked\./
  );
  assert.equal(
    paperEvidenceNotice(
      { pageCount: 16, pagesUsed: 2, partial: true, inspectedPages: [1, 10] },
      false,
      false
    ),
    'Inspected: p. 1, p. 10 (2 of 16 pages)'
  );
  assert.equal(
    paperEvidenceNotice(
      { pageCount: 16, pagesUsed: 2, partial: true, inspectedPages: [1, 10] },
      false,
      true
    ),
    '已检阅：第 1、10 页（全篇 16 页中的 2 页）'
  );
  const source = {
    docId: 'pa',
    title: 'PagedAttention',
    page: 10,
    anchor: 'region-10-10-50-50',
    label: 'Page 10 · Fig. 13(a)',
    sourceUrl: 'http://localhost/app?doc=pa&page=10&anchor=region-10-10-50-50',
    selected: 'Fig. 13(a)',
    original: '',
    context: '',
    side: 'source' as const
  };
  assert.equal(
    selectionEvidenceNotice({ scope: 'crop_only', source, isCrop: true, zh: false }),
    'Source: This crop only (p. 10 · Fig. 13(a), no history)'
  );
  assert.equal(
    selectionEvidenceNotice({ scope: 'crop_only', source, isCrop: true, zh: true }),
    '依据：仅此截图（第 10 页 · Fig. 13(a)，未带历史）'
  );
  const anchor = noteSourceAnchor(source, { isScreenshot: true, zh: false });
  assert.equal(markdownPassageLabel(anchor.place, anchor.caption), 'p. 10 · Fig. 13(a)');
});

test('createPageScorer scores figures, tables, and metrics uniformly without page-1 or domain bias', () => {
  const genericChartScorer = createPageScorer('Compare the benchmark chart metrics across methods');
  assert.equal(
    genericChartScorer(1, 'Figure 1: Benchmark results across datasets.'),
    genericChartScorer(5, 'Figure 5: Benchmark results across datasets.')
  );
  assert.ok(genericChartScorer(5, 'Figure 5: Benchmark results across datasets.') > 0);

  const explicitFigScorer = createPageScorer('Explain Figure 4 accuracy metrics');
  assert.ok(
    explicitFigScorer(4, 'Figure 4: Accuracy comparison across baselines.') >
      explicitFigScorer(1, 'Figure 1: Overview of throughput speedup in tokens/s.')
  );

  const servingOnlyScorer = createPageScorer('throughput speedup tokens/s');
  assert.equal(servingOnlyScorer(1, 'Figure 1: System architecture overview.'), 0);

  const zhMetricScorer = createPageScorer('图表指标对比');
  assert.equal(zhMetricScorer(1, '图 1：实验结果'), zhMetricScorer(7, '图 7：实验结果'));
  assert.ok(zhMetricScorer(7, '图 7：实验结果') > 0);
});
