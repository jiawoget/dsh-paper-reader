import { ReaderStore } from '../src/server/reader-store.js';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { AppError } from '../src/shared/errors.js';
import { parseGlossary } from '../src/shared/glossary.js';
import {
  hasDecoderRepetition,
  isUntranslatedEnglish,
  translationQualityError
} from '../src/shared/translation-quality.js';
import { Library } from '../src/server/library.js';
import {
  createLocalTranslationWorker,
  localTranslationAvailable,
  localTranslationCacheScope,
  localTranslationDiagnostic,
  resetLocalTranslationState,
  translateLocally
} from '../src/server/local-translation.js';
import { protectedTerms, resolveHeading } from '../src/server/local-translation-terms.js';
import { createServices } from '../src/server/services.js';
import {
  activeLocalDiagnostic,
  clearLocalTranslationFailure,
  recordLocalTranslationError,
  syncLocalTranslationSettings
} from '../src/reader/translation-recovery.js';
import { LOCAL_MODEL_INSTALL_COMMAND, type Settings } from '../src/shared/types.js';
import { createTempDir, miniPdf, openAiCompletionResponse, withEnv } from './helpers/test-env.js';

const sentence = 'The library has forty-seven books on the blue shelf.';
const blocks = [{ id: 'prose', text: sentence }];
const temporary = (t: TestContext): string => createTempDir(t, 'paper-reader-local-mt-');

async function seedPdfCache(
  t: TestContext,
  title: string,
  payload: string,
  entries: Record<string, string>
) {
  const root = temporary(t);
  const library = new Library(root);
  const doc = await library.importPdf(title, miniPdf(payload));
  const dir = path.join(root, 'translations', doc.id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, '1.json');
  const original = JSON.stringify(entries);
  await writeFile(file, original);
  return { root, library, doc, file, original };
}

test('English prose echoes are detected without rejecting names, references, symbols or identifiers', () => {
  assert.equal(isUntranslatedEnglish(sentence, sentence.toUpperCase()), true);
  assert.equal(
    isUntranslatedEnglish(
      'These experiments verify that the results are reproducible.',
      'These experiments verify that the results are reproducible'
    ),
    true
  );
  assert.equal(isUntranslatedEnglish('The sun shines.', 'The sun shines.'), true);
  assert.equal(isUntranslatedEnglish('I love reading.', 'I love reading.'), true);
  assert.equal(isUntranslatedEnglish(sentence, 'Original source in English: ' + sentence), true);
  for (const exempt of [
    'Kwon, Li and Zhuang',
    'Kwon et al.',
    'PagedAttention',
    '512 GB',
    'P(x) = f(x₁, …, xₙ)',
    'Massachusetts Institute of Technology',
    '[12] A. Smith. The Book of Examples. 2023.'
  ]) {
    assert.equal(isUntranslatedEnglish(exempt, exempt), false, exempt);
  }
});

test('decoder loops are distinguished from decimal precision, dot leaders, equations and names', () => {
  for (const text of [
    '::::::::::::',
    '该实验已经结束' + '.'.repeat(80),
    '结果表明。' + '重复词，'.repeat(12),
    '这组数据集集集集集集显示'
  ]) {
    assert.equal(hasDecoderRepetition(text), true, text);
  }
  for (const text of [
    '0.0000000000001',
    'P(A, A, A) = Σᵢ xᵢ',
    'Wang, Wang & Wang',
    '第一章' + '.'.repeat(60) + '12',
    '结果尚未确定……'
  ]) {
    assert.equal(hasDecoderRepetition(text), false, text);
  }
});

test('a rejected PDF echo cannot replace a cached paragraph, and a later successful translation repairs it', async t => {
  const { library, doc, file, original } = await seedPdfCache(t, 'Example', 'actual cache test', {
    prose: sentence,
    name: 'Kwon'
  });
  await assert.rejects(
    library.translate(doc.id, 1, blocks, async () => ({ prose: sentence })),
    { status: 502 }
  );
  assert.equal(await readFile(file, 'utf8'), original);
  const converted = '\u4e66\u67b6\u4e0a\u6709\u56db\u5341\u4e03\u672c\u4e66\u3002';
  const repaired = await library.translate(doc.id, 1, blocks, async pending => {
    assert.deepEqual(pending, blocks);
    return { prose: converted };
  });
  assert.deepEqual(repaired, { prose: converted, name: 'Kwon' });
});

test('old PDF clients only receive usable cache entries and can repair repeated decoder output', async t => {
  const good = {
    formula: 'P(x) = f(x₁, …, xₙ)；A₁, A₂, A₃',
    numbers: '0.0000000001',
    name: 'Wang, Wang, Wang & Liu',
    prose: '该研究采用残余网络。'
  };
  const broken = {
    first: '学习表征。' + '生命、'.repeat(55),
    second: '结果见图四。' + '、'.repeat(120),
    third: '得到更好的解。' + ' 土'.repeat(60)
  };
  const { library, doc, file, original } = await seedPdfCache(
    t,
    'Cache repair',
    'legacy page cache',
    { ...good, ...broken }
  );
  assert.deepEqual(await library.translations(doc.id, 1), good);
  const missing = Object.keys(broken).map(id => ({ id, text: sentence }));
  await assert.rejects(
    library.translate(doc.id, 1, missing, async () => broken),
    { status: 502, message: /retry/i }
  );
  assert.equal(await readFile(file, 'utf8'), original);
  const repaired = Object.fromEntries(missing.map(({ id }) => [id, '蓝色书架上有四十七本书。']));
  const page = await library.translate(
    doc.id,
    1,
    [...missing, { id: 'prose', text: 'We use residual networks.' }],
    async pending => {
      assert.deepEqual(pending, missing);
      return repaired;
    }
  );
  assert.deepEqual(page, { ...good, ...repaired });
  assert.deepEqual(await library.translations(doc.id, 1), page);
});

test('reopening a cached page repairs a doubled decoder stutter while preserving valid entries', async t => {
  const heading = 'Conclusions';
  const valid = {
    summary: '实验结果稳定。',
    laughter: '哈哈哈',
    validRedup: '研究研究'
  };
  const { root, library, doc } = await seedPdfCache(t, 'Research', 'legacy scientific title', {
    heading: '结论结论',
    ...valid
  });
  assert.deepEqual(await library.translations(doc.id, 1), valid);
  const corrected = '结论';
  const all = [
    { id: 'heading', text: heading },
    { id: 'summary', text: 'The experimental results are stable.' },
    { id: 'laughter', text: 'Ha ha ha' },
    { id: 'validRedup', text: 'Let us study this carefully.' }
  ];
  const recovered = await library.translate(doc.id, 1, all, async pending => {
    assert.deepEqual(pending, [all[0]]);
    return { heading: corrected };
  });
  assert.deepEqual(recovered, { ...valid, heading: corrected });
  assert.deepEqual(await new Library(root).translations(doc.id, 1), recovered);
});

test('an explicitly configured provider keeps its own errors and the reader rejects unchanged English paragraphs', async t => {
  let answer = sentence;
  const act = createServices({
    root: temporary(t),
    fetchImpl: async () =>
      openAiCompletionResponse(JSON.stringify({ translations: { prose: answer } }))
  });
  await act('settings.save', { baseUrl: 'http://127.0.0.1:8123/v1', model: 'fixture' });
  await assert.rejects(act('ai.blocks', { blocks }), { status: 502 });
  const reference = await act('ai.blocks', {
    blocks: [{ id: 'prose', text: 'Kwon' }],
    targetLanguage: 'English'
  });
  assert.equal(reference.translations.prose, sentence);
  answer = '该模型在 ImageNet 上使用残余网络。';
  const technical = [{ id: 'prose', text: 'The model uses residual networks on ImageNet.' }];
  assert.equal((await act('ai.blocks', { blocks: technical })).translations.prose, answer);
  answer += '环境署、'.repeat(15);
  await assert.rejects(act('ai.blocks', { blocks: technical }), { status: 502, message: /retry/i });
});

test('installed CPU model translates unseen prose without credentials or HTTP and keeps passage chat separate', async t => {
  if (!localTranslationAvailable()) {
    return t.skip('The optional verified local translation weights are not installed.');
  }
  let calls = 0;
  const act = createServices({
    root: await temporary(t),
    fetchImpl: async () => {
      calls++;
      throw new Error('Unexpected HTTP request');
    }
  });
  const state = await act('state');
  assert.equal(state.settings.localTranslationAvailable, true);
  assert.equal(state.settings.aiMode, 'unconfigured');
  const result = await act('ai.blocks', {
    blocks: [{ id: 'shelf', text: 'The library has 47 books on the blue shelf.' }]
  });
  assert.match(result.translations.shelf, /\p{Script=Han}/u);
  assert.match(result.translations.shelf, /47/);
  assert.notEqual(result.translations.shelf, 'The library has 47 books on the blue shelf.');
  await assert.rejects(act('ai', { mode: 'followup', text: 'Books', question: 'Where?' }), {
    status: 503
  });
  await assert.rejects(act('ai.blocks', { blocks, targetLanguage: 'German' }), { status: 503 });
  assert.equal(calls, 0);
});

test('offline scientific passages keep identifiers, decimal values, and user glossary terms across sentences', async t => {
  if (!localTranslationAvailable()) {
    return t.skip('The optional local translation weights are not installed.');
  }
  const input = [
    {
      id: 'paragraph',
      text: 'The depth of representations is of central importance for many visual recognition tasks. Solely due to our extremely deep representations, we obtain a 28% relative improvement on the COCO object detection dataset. Deep architectures are foundations of our submissions to ILSVRC & COCO 2015 competitions.'
    },
    {
      id: 'heldout',
      text: 'Our custom method reduces errors on ImageNet and CIFAR-10 by 3.57%.'
    },
    { id: 'email', text: '{janet, y-zheng}@example.edu' },
    { id: 'authors', text: 'Kaiming He Xiangyu Zhang Shaoqing Ren Jian Sun' },
    { id: 'heading', text: 'Methodology' },
    { id: 'glossaryLine', text: 'A fixed pseudorandom seed improves PagedAttention throughput.' }
  ];
  const userGlossary = parseGlossary('pseudorandom seed = 伪随机种子\nPagedAttention');
  const result = await translateLocally(input, undefined, userGlossary);
  assert.ok(
    result.paragraph.length < 200,
    'The short abstract excerpt must not expand into a page of repeated text.'
  );
  for (const term of ['28%', 'COCO', 'ILSVRC']) {
    assert.ok(result.paragraph.includes(term), term);
  }
  for (const term of ['ImageNet', 'CIFAR-10', '3.57%']) {
    assert.ok(result.heldout.includes(term), term);
  }
  assert.equal(result.email, input[2].text);
  assert.equal(result.authors, input[3].text);
  assert.equal(result.heading, '方法论');
  for (const term of ['伪随机种子', 'PagedAttention']) {
    assert.ok(result.glossaryLine.includes(term), term);
  }
});

test('offline local translation preserves citations, arXiv IDs, and user glossary terms', async t => {
  if (!localTranslationAvailable()) {
    return t.skip('The optional local translation weights are not installed.');
  }
  const passages = [
    {
      id: 'citations',
      text: 'Using vector quantization [17] with KV cache lowers memory pressure in arXiv:2309.06180.'
    },
    {
      id: 'benchmarks',
      text: 'Our models perform well on ImageNet and COCO benchmarks in ILSVRC 2015.'
    }
  ];
  const userGlossary = parseGlossary('vector quantization = 向量量化\nKV cache = 键值缓存');
  const result = await translateLocally(passages, undefined, userGlossary);
  for (const term of ['向量量化', '[17]', '键值缓存', 'arXiv:2309.06180']) {
    assert.ok(result.citations.includes(term), term);
  }
  for (const term of ['ImageNet', 'COCO', 'ILSVRC']) {
    assert.ok(result.benchmarks.includes(term), term);
  }
});

test('a missing model directory is reported without starting a download', async t => {
  const directory = path.join(await temporary(t), 'weights-not-installed');
  assert.equal(localTranslationAvailable(directory), false);
  await assert.rejects(translateLocally(blocks, directory), { status: 503 });
});

test('missing DSH authorization permits local Simplified Chinese translation for pdf, web, and abstract while invalid credentials stay visible', async t => {
  let reason = 'MISSING_CREDENTIAL';
  const ctx = {
    llm: {
      listProviders: () => [{ id: 'native' }],
      listModels: () => [{ id: 'chat' }],
      async *stream() {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: reason } } };
      }
    }
  };
  const act = createServices({ root: await temporary(t), ctx });
  const installed = localTranslationAvailable();
  for (const documentKind of ['pdf', 'web', 'abstract'] as const) {
    if (installed) {
      const result = await act('ai.blocks', {
        blocks: [{ id: 'f', text: 'The sky is blue today.' }],
        documentKind
      });
      assert.equal(result.provider, 'local');
      assert.match(result.translations.f, /\p{Script=Han}/u);
    } else {
      await assert.rejects(act('ai.blocks', { blocks, documentKind }), {
        status: 503,
        message: /local English-to-Chinese model/
      });
    }
  }
  await assert.rejects(
    act('ai.blocks', { blocks, documentKind: 'web', targetLanguage: 'Japanese' }),
    {
      status: 503,
      message: /authorization/
    }
  );
  reason = 'INVALID_CREDENTIAL';
  await assert.rejects(act('ai.blocks', { blocks, documentKind: 'web' }), {
    status: 503,
    message: /authorization/
  });
});

test('offline academic headings and protected terms cover universal headings, structural literals, and user glossary overrides', () => {
  for (const [heading, expected] of [
    ['Abstract', '摘要'],
    ['1. Introduction', '1. 引言'],
    ['Related Work', '相关工作'],
    ['4.1. Experiments', '4.1. 实验'],
    ['Evaluation', '评估'],
    ['Methodology', '方法论'],
    ['Background', '背景'],
    ['Preliminaries', '预备知识'],
    ['Results', '结果'],
    ['Discussion', '讨论'],
    ['Limitations', '局限性'],
    ['Future Work', '未来工作'],
    ['Conclusions', '结论'],
    ['Appendix', '附录'],
    ['Acknowledgments', '致谢'],
    ['Acknowledgements', '致谢'],
    ['References', '参考文献'],
    ['Replication', undefined],
    ['3.2 Reproducibility', undefined],
    ['Ablation Study', undefined]
  ] as const) {
    assert.equal(resolveHeading(heading), expected, heading);
  }
  assert.equal(resolveHeading('Replication', parseGlossary('Replication = 复现实验')), '复现实验');
  assert.equal(resolveHeading('3.2 Replication', parseGlossary('Replication')), '3.2 Replication');
  assert.equal(resolveHeading('Methods', parseGlossary('Methods = 实验方法')), '实验方法');

  const extract = (text: string, glossary = parseGlossary('')) =>
    protectedTerms(text, glossary).map(term => [text.slice(term.start, term.end), term.target]);
  const same = (values: readonly string[]) => values.map(v => [v, v]);
  const source = 'A fixed pseudorandom seed makes a simulation reproducible.';
  assert.deepEqual(protectedTerms(source), []);
  assert.deepEqual(
    extract('ImageNet detection and COCO segmentation in ILSVRC.'),
    same(['ImageNet', 'COCO', 'ILSVRC'])
  );
  const literals = [
    'https://example.com/a',
    '{a, b}@example.edu',
    'arXiv:2309.06180v2 [cs.CL]',
    'f(x) = g(x) + 1',
    '[1, 2–4]',
    '28%',
    '3.57',
    'CIFAR-10'
  ];
  assert.deepEqual(
    extract(`See ${literals.slice(0, -1).join(', ')}, and ${literals.at(-1)}.`),
    same(literals)
  );

  const user = parseGlossary(
    'simulation = 模拟\npseudorandom seed = 伪随机种子\npseudorandom = 伪随机值\nKV cache = 键值缓存\nPagedAttention'
  );
  assert.deepEqual(extract(source, user), [
    ['pseudorandom seed', '伪随机种子'],
    ['simulation', '模拟']
  ]);
  assert.deepEqual(
    extract('See https://example.com/simulation for KV cache and PagedAttention.', user),
    [
      ['https://example.com/simulation', 'https://example.com/simulation'],
      ['KV cache', '键值缓存'],
      ['PagedAttention', 'PagedAttention']
    ]
  );
});

test('hasDecoderRepetition catches short 2-repeat stutters without flagging legitimate Chinese reduplication', () => {
  for (const stutter of [
    ['复制复制', 'Replication'],
    ['复制复制', ''],
    ['3.2 复制复制', '3.2 Replication'],
    ['结论结论', 'Conclusions'],
    ['摘要摘要', 'Abstract']
  ] as const) {
    assert.equal(hasDecoderRepetition(stutter[0], stutter[1]), true, stutter[0]);
  }
  for (const valid of [
    '大大',
    '看看',
    '慢慢',
    '常常',
    '往往',
    '仅仅',
    '刚刚',
    '渐渐',
    '处处',
    '人人',
    '次次',
    '层层',
    '步步',
    '研究研究',
    '讨论讨论',
    '一步一步',
    '一点一点',
    '一个一个'
  ]) {
    assert.equal(hasDecoderRepetition(valid), false, valid);
  }
  assert.equal(hasDecoderRepetition('复制复制', '复制复制'), false);
  const sample = 'A fixed pseudorandom seed makes a simulation reproducible.';
  assert.ok(translationQualityError('Conclusions', '结论结论'));
  assert.ok(translationQualityError(sample, sample));
  assert.equal(translationQualityError(sample, '固定的伪随机种子使仿真可复现。'), undefined);
  assert.equal(translationQualityError(sample, '固定假冒种子可以模拟复制'), undefined);
});

test('offline cache versioning and user glossary scoping invalidate stale entries and stay consistent on reopen', async t => {
  const untranslated = 'A fixed pseudorandom seed makes a simulation reproducible.';
  const { root, library, doc } = await seedPdfCache(
    t,
    'Replication.pdf',
    'replication cache test',
    {
      h1: '复制复制',
      p1: untranslated,
      ok: '实验结果稳定。'
    }
  );
  assert.deepEqual(await library.translations(doc.id, 1), {
    p1: untranslated,
    ok: '实验结果稳定。'
  });
  const repaired = await library.translate(
    doc.id,
    1,
    [
      { id: 'h1', text: 'Replication' },
      { id: 'p1', text: untranslated },
      { id: 'ok', text: 'The results are stable.' }
    ],
    async pending => {
      assert.deepEqual(
        pending.map(item => item.id),
        ['h1', 'p1']
      );
      return { h1: '复现', p1: '固定的伪随机种子使仿真可复现。' };
    }
  );
  assert.deepEqual(repaired, {
    h1: '复现',
    p1: '固定的伪随机种子使仿真可复现。',
    ok: '实验结果稳定。'
  });

  const baseScope = localTranslationCacheScope('');
  const sameScope = localTranslationCacheScope('# comment\n\n');
  const g1 = localTranslationCacheScope('simulation = 模拟\nKV = 键值');
  const g1Reordered = localTranslationCacheScope('KV = 键值\n# note\nsimulation = 模拟');
  const g2 = localTranslationCacheScope('simulation = 仿真实验');
  assert.equal(baseScope, 'local-v3');
  assert.equal(sameScope, baseScope);
  assert.equal(g1, g1Reordered);
  assert.notEqual(g1, baseScope);
  assert.notEqual(g1, g2);

  await library.translate(
    doc.id,
    1,
    [{ id: 'h1', text: 'Replication' }],
    async () => ({ h1: '复现' }),
    'Simplified Chinese',
    false,
    undefined,
    baseScope
  );
  await library.translate(
    doc.id,
    1,
    [{ id: 'h1', text: 'Replication' }],
    async () => ({ h1: '复现实验' }),
    'Simplified Chinese',
    false,
    undefined,
    g1
  );
  assert.deepEqual(
    await new Library(root).translations(doc.id, 1, 'Simplified Chinese', baseScope),
    { h1: '复现' }
  );
  assert.deepEqual(await new Library(root).translations(doc.id, 1, 'Simplified Chinese', g1), {
    h1: '复现实验'
  });
  assert.deepEqual(await new Library(root).translations(doc.id, 1, 'Simplified Chinese', g2), {});

  const act = createServices({ root, library });
  assert.deepEqual((await act('translation.get', { docId: doc.id, page: 1 })).translations, {
    h1: '复现'
  });
  await act('settings.save', { glossary: 'simulation = 模拟\nKV = 键值' });
  assert.deepEqual((await act('translation.get', { docId: doc.id, page: 1 })).translations, {
    h1: '复现实验'
  });
  await act('settings.save', { glossary: 'simulation = 仿真实验' });
  assert.deepEqual((await act('translation.get', { docId: doc.id, page: 1 })).translations, {});
});

test('local translation diagnostics expose structured metadata and circuit-break repeated 503 storms until retry or online LLM switch', async t => {
  const missingDir = path.join(temporary(t), 'missing-weights');
  withEnv(t, 'PAPER_READER_MT_MODEL_DIR', missingDir);
  t.after(() => {
    resetLocalTranslationState();
    clearLocalTranslationFailure();
  });
  resetLocalTranslationState();
  const diag = localTranslationDiagnostic(missingDir);
  assert.deepEqual(
    [diag?.kind, diag?.modelDir, diag?.installCommand],
    ['missing_weights', missingDir, LOCAL_MODEL_INSTALL_COMMAND]
  );
  await assert.rejects(translateLocally(blocks, missingDir), (err: unknown) => {
    const e = err as { status?: number; diagnostic?: typeof diag };
    return (
      e.status === 503 &&
      e.diagnostic?.kind === 'missing_weights' &&
      e.diagnostic.modelDir === missingDir &&
      e.diagnostic.installCommand === LOCAL_MODEL_INSTALL_COMMAND
    );
  });
  const state = await createServices({ root: await temporary(t) })('state');
  assert.equal(state.settings.localTranslationAvailable, false);
  assert.deepEqual(state.settings.localTranslationDiagnostic, diag);
  const base: Settings = {
    ...state.settings,
    localTranslationAvailable: true,
    localTranslationDiagnostic: undefined
  };
  assert.equal(activeLocalDiagnostic(base, 'Simplified Chinese'), undefined);
  assert.equal(
    activeLocalDiagnostic(state.settings, 'Simplified Chinese')?.kind,
    'missing_weights'
  );
  assert.equal(
    activeLocalDiagnostic(state.settings, 'Simplified Chinese', true)?.kind,
    'missing_weights'
  );
  assert.equal(activeLocalDiagnostic(state.settings, 'Japanese'), undefined);
  const recorded = recordLocalTranslationError(
    new AppError(503, 'Local load failed.', { code: 'LOCAL_TRANSLATION_LOAD_FAILED' }),
    base,
    'Simplified Chinese'
  );
  assert.deepEqual(
    [recorded?.kind, recorded?.installCommand],
    ['load_failed', LOCAL_MODEL_INSTALL_COMMAND]
  );
  assert.equal(activeLocalDiagnostic(base, 'Simplified Chinese')?.kind, 'load_failed');
  assert.equal(activeLocalDiagnostic(base, 'Simplified Chinese', true), undefined);
  const online: Settings = {
    ...base,
    aiMode: 'api',
    baseUrl: 'http://127.0.0.1:8123/v1',
    model: 'online-llm'
  };
  syncLocalTranslationSettings(online);
  assert.equal(activeLocalDiagnostic(online, 'Simplified Chinese'), undefined);
});

const execFileAsync = promisify(execFile);

async function writeMockTranslationWorker(t: TestContext): Promise<string> {
  const dir = await temporary(t);
  const scriptPath = path.join(dir, 'mock-mt-worker.mjs');
  await writeFile(
    scriptPath,
    [
      "import { parentPort, threadId } from 'node:worker_threads';",
      'let count = 0;',
      'let busy = false;',
      "parentPort.on('message', async req => {",
      '  if (busy) {',
      "    parentPort.postMessage({ id: req.id, ok: false, code: 'translation_failed', error: 'overlap' });",
      '    return;',
      '  }',
      '  busy = true;',
      '  const first = req.paragraphs?.[0]?.text ?? "";',
      "  if (first === '__CRASH__') {",
      '    process.exit(1);',
      '  }',
      "  if (first === '__HANG__') {",
      '    return;',
      '  }',
      "  if (first === '__DELAY__') {",
      '    await new Promise(resolve => setTimeout(resolve, 80));',
      '  }',
      '  count += 1;',
      '  const translations = {};',
      '  for (const item of req.paragraphs) {',
      '    translations[item.id] = `${threadId}:${count}:${item.text}`;',
      '  }',
      '  busy = false;',
      '  parentPort.postMessage({ id: req.id, ok: true, translations });',
      '});'
    ].join('\n')
  );
  return scriptPath;
}

test('warm translation worker reuses a single thread across sequential and serialized concurrent batches', async t => {
  const workerPath = await writeMockTranslationWorker(t);
  const worker = createLocalTranslationWorker({ workerPath });
  t.after(() => worker.dispose());
  const first = await worker.translate([{ id: 'a', text: 'one' }], '/fake/model');
  const second = await worker.translate([{ id: 'b', text: 'two' }], '/fake/model');
  const [third, fourth] = await Promise.all([
    worker.translate([{ id: 'c', text: '__DELAY__' }], '/fake/model'),
    worker.translate([{ id: 'd', text: 'four' }], '/fake/model')
  ]);
  const [tid1, c1] = first.a.split(':');
  const [tid2, c2] = second.b.split(':');
  const [tid3, c3] = third.c.split(':');
  const [tid4, c4] = fourth.d.split(':');
  assert.equal(tid2, tid1);
  assert.equal(tid3, tid1);
  assert.equal(tid4, tid1);
  assert.deepEqual([c1, c2, c3, c4], ['1', '2', '3', '4']);
});

test('warm translation worker recovers from crashes and updates load_failed diagnostics cleanly', async t => {
  const workerPath = await writeMockTranslationWorker(t);
  const worker = createLocalTranslationWorker({ workerPath });
  t.after(() => worker.dispose());
  const initial = await worker.translate([{ id: 'a', text: 'ok' }], '/fake/model');
  const [tid1] = initial.a.split(':');
  await assert.rejects(
    worker.translate([{ id: 'b', text: '__CRASH__' }], '/fake/model'),
    (err: unknown) => {
      const e = err as { status?: number; diagnostic?: { kind?: string; modelDir?: string } };
      return (
        e.status === 503 &&
        e.diagnostic?.kind === 'load_failed' &&
        e.diagnostic.modelDir === '/fake/model'
      );
    }
  );
  assert.equal(worker.diagnostic('/fake/model')?.kind, 'load_failed');
  const recovered = await worker.translate([{ id: 'c', text: 'back' }], '/fake/model');
  const [tid2, count2] = recovered.c.split(':');
  assert.notEqual(tid2, tid1);
  assert.equal(count2, '1');
  assert.equal(worker.diagnostic('/fake/model'), undefined);

  const realWorker = createLocalTranslationWorker();
  t.after(() => realWorker.dispose());
  const missingDir = path.join(await temporary(t), 'no-weights');
  await assert.rejects(realWorker.translate([{ id: 'p', text: 'hello' }], missingDir), {
    status: 503,
    message: /model could not load/
  });
  assert.equal(realWorker.diagnostic(missingDir)?.kind, 'load_failed');
});

test('warm translation worker terminates wedged jobs on timeout or abort without killing active peers when queued jobs abort', async t => {
  const workerPath = await writeMockTranslationWorker(t);
  const worker = createLocalTranslationWorker({ workerPath, timeoutMs: 5_000 });
  t.after(() => worker.dispose());
  await assert.rejects(
    worker.translate([{ id: 'a', text: '__HANG__' }], '/fake/model', [], { timeoutMs: 120 }),
    {
      status: 503
    }
  );
  const afterTimeout = await worker.translate([{ id: 'b', text: 'alive' }], '/fake/model');
  assert.match(afterTimeout.b, /^\d+:1:alive$/);

  const activeAbort = new AbortController();
  setTimeout(() => activeAbort.abort(), 30);
  await assert.rejects(
    worker.translate([{ id: 'c', text: '__HANG__' }], '/fake/model', [], {
      signal: activeAbort.signal,
      timeoutMs: 5_000
    }),
    { status: 499 }
  );
  assert.equal(worker.diagnostic('/fake/model'), undefined);
  const afterAbort = await worker.translate([{ id: 'd', text: 'resumed' }], '/fake/model');
  const [tidBefore] = afterAbort.d.split(':');

  const queuedAbort = new AbortController();
  const activeJob = worker.translate([{ id: 'e', text: '__DELAY__' }], '/fake/model', [], {
    timeoutMs: 5_000
  });
  const queuedJob = worker.translate([{ id: 'f', text: 'queued' }], '/fake/model', [], {
    signal: queuedAbort.signal,
    timeoutMs: 5_000
  });
  queuedAbort.abort();
  await assert.rejects(queuedJob, { status: 499 });
  const activeResult = await activeJob;
  assert.equal(activeResult.e.split(':')[0], tidBefore);
});

test('warm translation worker reclaims idle threads after TTL and does not block Node exit', async t => {
  const workerPath = await writeMockTranslationWorker(t);
  const worker = createLocalTranslationWorker({ workerPath, idleTtlMs: 80 });
  t.after(() => worker.dispose());
  const first = await worker.translate([{ id: 'a', text: 'warm' }], '/fake/model');
  const [tid1] = first.a.split(':');
  await new Promise(resolve => setTimeout(resolve, 150));
  const second = await worker.translate([{ id: 'b', text: 'respawned' }], '/fake/model');
  const [tid2, count2] = second.b.split(':');
  assert.notEqual(tid2, tid1);
  assert.equal(count2, '1');

  const modUrl = pathToFileURL(path.resolve('src/server/local-translation.ts')).href;
  const probeScript = [
    `import { createLocalTranslationWorker } from ${JSON.stringify(modUrl)};`,
    `const worker = createLocalTranslationWorker({ workerPath: ${JSON.stringify(workerPath)} });`,
    `const res = await worker.translate([{ id: 'p', text: 'exit-check' }], '/fake/model');`,
    `process.stdout.write(res.p);`
  ].join('\n');
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', probeScript],
    { timeout: 5_000, encoding: 'utf8' }
  );
  assert.match(stdout, /^\d+:1:exit-check$/);
});

test('local translation preserves arrow expressions between single-letter variables', () => {
  const targets = (text: string) => protectedTerms(text).map(term => term.target);
  assert.deepEqual(targets('We write X → Y and measure rc(X → Y ).'), ['X → Y', 'X → Y']);
  assert.deepEqual(targets('The path a→b→c has two edges.'), ['a→b→c']);
  assert.deepEqual(targets('Choose source → destination or press A.'), []);
});

test('recorded translation producers survive reopening, legacy entries and partial replacement', async t => {
  const root = temporary(t);
  const store = new ReaderStore(root);
  try {
    const library = new Library(root, undefined, undefined, store);
    const doc = await library.importPdf('Models', miniPdf('provenance'));
    await library.translate(doc.id, 1, [{ id: 'legacy', text: 'Legacy text.' }], async () => ({
      legacy: '已有译文'
    }));
    const input = { docId: doc.id, page: 1 };
    const get = () =>
      createServices({ root, store, library: new Library(root, undefined, undefined, store) })(
        'translation.get',
        input
      );
    withEnv(t, 'PAPER_READER_MT_MODEL_DIR', path.join(root, 'no-model'));
    await createServices({ root, library, store })('settings.save', {
      baseUrl: 'http://localhost:11801/v1',
      model: 'configured-alias'
    });
    assert.equal((await get()).modelLabel, 'unknown');
    await library.translate(
      doc.id,
      1,
      [{ id: 'new', text: 'Some text.' }],
      async () => ({ new: '译文' }),
      'Simplified Chinese',
      true,
      undefined,
      '',
      {},
      () => 'local:fixture-local'
    );
    assert.equal((await get()).modelLabel, 'mixed');
    await library.translate(
      doc.id,
      1,
      [{ id: 'legacy', text: 'Test.' }],
      async () => ({ legacy: '测试' }),
      'Simplified Chinese',
      true,
      undefined,
      '',
      {},
      () => 'local:fixture-local'
    );
    assert.equal((await get()).modelLabel, 'local:fixture-local');
    const mock = createServices({
      root,
      library,
      store,
      fetchImpl: async () =>
        Response.json({
          model: 'actual-model',
          choices: [
            { message: { content: JSON.stringify({ new: '译文' }) }, finish_reason: 'stop' }
          ]
        })
    });
    const result = await mock('translation.page', {
      ...input,
      force: true,
      blocks: [{ id: 'new', text: 'Some text.' }]
    });
    assert.equal(result.modelLabel, 'mixed');
    const models: Record<string, string> = {};
    await library.translations(doc.id, 1, 'Simplified Chinese', '', models);
    assert.equal(models.new, 'online:actual-model');
    assert.equal(models.legacy, 'local:fixture-local');
  } finally {
    store.close();
  }
});
