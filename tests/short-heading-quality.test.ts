import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasInflatedWordTranslation,
  translationQualityError
} from '../src/shared/translation-quality.js';

test('rejects the inflated decoder loop observed for a short heading', () => {
  const observed =
    '注注注注音音音注注 注注音小小小注注小小牙小小的小小小大小小注释小小通小小备小小 注小小的小小脚注小小]注注注释注注的小小注小注的小注注大小注注释小注大注小的小的小小的小注小注释注小大注注牙小注牙牙小的小大小的小牙小大大小大的小小大牙小牙牙牙注注]注小牙注小]小小书小小说小小 小小小中小小号注注通注注的注注中小注通小注]小注 注小注中注注脚注注注中的注注内注注书注注备注注。注注说注注 ∮注注∮注注便注注ary注注上注注页注注其中注注附件注注号注注释注释注注释的小注注释牙注注释]注注释通注注释中注注释内注注释中的注注释大注注释的注注释 注注注释脚注注注释音注注释书注注释 ∮注注释备注注释。注注释便注注释之中';
  assert.match(translationQualityError('Notes', observed) ?? '', /repeated/);
});

test('preserves punctuation, URLs, code, formulas, ordinary headings and longer sources', () => {
  for (const [source, result] of [
    ['Notes', '注释'],
    ['Again', '研究研究'],
    ['Repeat', '!'.repeat(200)],
    ['https://example.org/' + 'a'.repeat(150), 'a'.repeat(150)],
    ['x = a + a', 'a'.repeat(150)],
    ['<code>', 'a'.repeat(150)],
    ['Notes', 'a'.repeat(30)],
    ['Notes', 'different'.repeat(20)],
    ['An ordinary full length sentence.', 'a'.repeat(180)]
  ]) {
    assert.equal(hasInflatedWordTranslation(source, result), false);
  }
  assert.equal(hasInflatedWordTranslation('Heading', 'xyx'.repeat(70)), true);
});
