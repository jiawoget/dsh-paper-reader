const englishWords = /[A-Za-z]+(?:['’][A-Za-z]+)?/g;
const sentenceWords =
  /\b(?:a|an|the|is|are|was|were|will|can|must|has|have|had|we|this|these|that|they|from|with|without|into|on|in|of|at|than|which|when|each|every|across|between)\b/i;
const VALID_ABAB_UNITS = new Set([
  '研究',
  '讨论',
  '考虑',
  '分析',
  '比较',
  '检查',
  '观察',
  '学习',
  '了解',
  '介绍',
  '说明',
  '解释',
  '计算',
  '验证',
  '测试',
  '评估',
  '整理',
  '总结',
  '交流',
  '商量',
  '休息',
  '活动',
  '打扫',
  '收拾',
  '彼此'
]);

export function isUntranslatedEnglish(source: string, result: string): boolean {
  const content = result.replace(/^\s*\p{Script=Han}{1,4}\s*[:：]\s*/u, '');
  if (
    /\p{Script=Han}/u.test(content) ||
    /^\s*\[\d+(?:[,\s–-]+\d+)*\]/.test(source) ||
    /\bet al\.\s*(?:\(?\d{4}\)?)?[.,]?\s*$/i.test(source) ||
    (/\b(?:19|20)\d{2}\b/.test(source) &&
      /\b(?:doi|isbn|arxiv|journal|proceedings|vol\.|pp\.)\b/i.test(source))
  ) {
    return false;
  }
  const original = source.normalize('NFKC').match(englishWords) ?? [];
  const lowercase = original.filter(word => /^[a-z]{2}/.test(word)).length;
  const sentence = original.length >= 3 && lowercase >= 2 && /[.!?]["'’”)]*\s*$/.test(source);
  const passage = original.length >= 5 && lowercase >= 3 && sentenceWords.test(source);
  if (!sentence && !passage) {
    return false;
  }
  const translated = content.normalize('NFKC').match(englishWords) ?? [];
  const phrase = (words: string[]) => ' ' + words.join(' ').toLowerCase() + ' ';
  return phrase(translated).includes(phrase(original));
}

// A short word can send a decoder into a long loop with small variations between repeats.
export function hasInflatedWordTranslation(source: string, result: string): boolean {
  const word = source.trim();
  if (result.length < 128 || !/^\p{L}{1,24}$/u.test(word)) {
    return false;
  }
  const chars = Array.from(result);
  if (chars.length < Math.max(128, Array.from(word).length * 12)) {
    return false;
  }
  const counts = new Map<string, number>();
  for (const char of chars) {
    if (/\p{L}/u.test(char)) {
      const count = (counts.get(char) ?? 0) + 1;
      if (count >= chars.length / 3) {
        return true;
      }
      counts.set(char, count);
    }
  }
  return false;
}

export function hasDecoderRepetition(result: string, source = ''): boolean {
  const compact = result.replace(/\s+/gu, '');
  const original = source.replace(/\s+/gu, '');
  const doubled = /^(?:\d+(?:\.\d+)*\.?)?([\p{Script=Han}]{2,6})\1[.:;!?，。；：、！？]*$/u.exec(
    compact
  );
  if (
    doubled &&
    !/^一[\p{Script=Han}]$/u.test(doubled[1]) &&
    !VALID_ABAB_UNITS.has(doubled[1]) &&
    !original.includes(doubled[1] + doubled[1])
  ) {
    return true;
  }
  // WHY: Catch generic decoder repetition loops while exempting dot leaders and ordinary ellipses.
  for (const match of compact.matchAll(
    /[.,:;!?，。；：、！？]{7,}|([\p{Script=Han}][\p{Script=Han},.:;!?，。；：、！？]{0,39}?)\1{3,}/gu
  )) {
    const run = match[0];
    const unit = match[1];
    if (
      /^\.+$/.test(run) &&
      (run.length < 32 || /\d/.test(compact[match.index + run.length] ?? ''))
    ) {
      continue;
    }
    if ((!unit || run.length >= (unit.length === 1 ? 6 : 10)) && !original.includes(run)) {
      return true;
    }
  }
  return false;
}

export function translationQualityError(source: string, result: string): string | undefined {
  if (hasInflatedWordTranslation(source, result) || hasDecoderRepetition(result, source)) {
    return 'The model returned repeated text. Retry the page translation.';
  }
  if (isUntranslatedEnglish(source, result)) {
    return 'The model returned the original English passage. Retry the page translation.';
  }
  return undefined;
}

export { targetsSimplifiedChinese } from './languages.js';
