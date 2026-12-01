import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_TARGET_LANGUAGE } from '../shared/languages.js';
import { translationCacheSlug } from './library.js';
import { zDocId } from './rpc-schema.js';

export async function cachedTranslationPages(
  root: string,
  docId: unknown,
  targetLanguage: unknown = DEFAULT_TARGET_LANGUAGE,
  cacheScope = ''
): Promise<number> {
  const parsedDocId = zDocId.safeParse(docId);
  if (!parsedDocId.success) {
    return 0;
  }
  if (cacheScope && !/^[a-z0-9_-]{1,48}$/.test(cacheScope)) {
    return 0;
  }
  const slug = [translationCacheSlug(targetLanguage), cacheScope].filter(Boolean).join('-');
  const dir = slug
    ? path.join(root, 'translations', parsedDocId.data, slug)
    : path.join(root, 'translations', parsedDocId.data);
  try {
    return (await readdir(dir)).filter(name => /^\d+\.json$/.test(name)).length;
  } catch {
    return 0;
  }
}
