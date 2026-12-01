import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_TARGET_LANGUAGE } from '../shared/languages.js';
import { sample, translationCacheSlug } from './library.js';

export async function cachedTranslationPages(
  root: string,
  docId: unknown,
  targetLanguage: unknown = DEFAULT_TARGET_LANGUAGE,
  cacheScope = ''
): Promise<number> {
  if (
    typeof docId !== 'string' ||
    (docId !== sample.id && !/^(pdf|web|book|abs)-[a-f0-9]{64}$/.test(docId))
  ) {
    return 0;
  }
  if (cacheScope && !/^[a-z0-9_-]{1,48}$/.test(cacheScope)) {
    return 0;
  }
  const slug = [translationCacheSlug(targetLanguage), cacheScope].filter(Boolean).join('-');
  const dir = slug
    ? path.join(root, 'translations', docId, slug)
    : path.join(root, 'translations', docId);
  try {
    return (await readdir(dir)).filter(name => /^\d+\.json$/.test(name)).length;
  } catch {
    return 0;
  }
}
