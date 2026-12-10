import { defaultTranslationConnection } from '../shared/translation-connection.js';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { DEFAULT_TARGET_LANGUAGE } from '../shared/languages.js';
import type {
  ArxivFormat,
  Collection,
  DocMeta,
  JournalNote,
  Operations,
  QuestionModel,
  Settings,
  ZoteroItem as ReaderZoteroItem
} from '../shared/types.js';
import {
  isObject,
  onLoopback,
  parseRpcInput,
  ServiceError,
  zArxivFormat,
  zHttpUrl,
  zModelBaseUrl,
  zMultilineText,
  zPageNumber,
  zQuestionModel,
  zSecretKey,
  zSingleLine,
  zTargetLanguage,
  type Input
} from './rpc-schema.js';

export { isObject, onLoopback, ServiceError, type Input };

export function inputObject(value: unknown): Input {
  if (!isObject(value)) {
    throw new ServiceError(400, 'Request parameters must be an object.', 'INVALID_INPUT');
  }
  return value;
}

export function stringValue(
  value: unknown,
  name: string,
  limit: number,
  required = false,
  preserveWhitespace = false
): string {
  if ((value === undefined || value === null) && !required) {
    return '';
  }
  if (
    typeof value !== 'string' ||
    value.includes('\0') ||
    value.length > limit ||
    (required && !value.trim())
  ) {
    throw new ServiceError(400, 'Check the ' + name + ' length and format.', 'INVALID_INPUT');
  }
  return preserveWhitespace ? value : value.trim();
}

export function single(value: unknown, name: string, limit: number, required = false): string {
  if ((value === undefined || value === null) && !required) {
    return '';
  }
  return parseRpcInput(zSingleLine(name, limit, required), value);
}

export function address(value: unknown, required = false): string {
  const raw = single(value, 'URL', 8192, required);
  return raw ? parseRpcInput(zHttpUrl, raw) : '';
}

export const pageNumber = (value: unknown): number => parseRpcInput(zPageNumber, value);
export const readArxivFormat = (value: unknown): ArxivFormat => parseRpcInput(zArxivFormat, value);
export const readTargetLanguage = (value: unknown): string => parseRpcInput(zTargetLanguage, value);

export function readQuestionModel(value: unknown): QuestionModel | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return parseRpcInput(zQuestionModel, value);
}

export interface PrivateSettings {
  questionModel?: QuestionModel;
  model: string;
  baseUrl: string;
  apiKey: string;
  targetLanguage: string;
  glossary: string;
  customPrompts: string;
  vaultPath: string;
  zoteroLibraryId: string;
  zoteroLibraryType: 'user' | 'group';
  zoteroApiKey: string;
  zoteroMode?: 'web' | 'desktop';
  openAlexEmail?: string;
  openAlexApiKey?: string;
  semanticScholarApiKey?: string;
  ncbiApiKey?: string;
  arxivFormat?: ArxivFormat;
}
export const initialSettings: Readonly<PrivateSettings> = {
  ...defaultTranslationConnection,
  apiKey: '',
  targetLanguage: DEFAULT_TARGET_LANGUAGE,
  glossary: '',
  customPrompts: '',
  vaultPath: '',
  zoteroLibraryId: '',
  zoteroLibraryType: 'user',
  zoteroApiKey: '',
  openAlexEmail: '',
  openAlexApiKey: '',
  semanticScholarApiKey: '',
  ncbiApiKey: '',
  arxivFormat: 'html'
};
export function zoteroModeFor(settings: PrivateSettings): 'desktop' | 'web' {
  return !settings.zoteroLibraryId || settings.zoteroMode === 'desktop' ? 'desktop' : 'web';
}
export interface PublicSettings extends Settings {
  hostProvider: string;
  hostModel: string;
}

const zVaultPath = zSingleLine('Obsidian vault directory', 4096, false)
  .refine(
    v => !v || (path.isAbsolute(v) && path.resolve(v) !== path.parse(path.resolve(v)).root),
    'Enter the absolute directory of your Obsidian vault.'
  )
  .transform(v => (v ? path.resolve(v) : ''));

const zZoteroLibraryId = zSingleLine('Zotero library ID', 24, false).refine(
  v => !v || /^[1-9]\d*$/.test(v),
  'The Zotero library ID must be a positive integer.'
);

const zOpenAlexEmail = zSingleLine('OpenAlex email', 254, false).refine(
  v => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
  'Enter a valid email address for OpenAlex polite pool.'
);

const zMultilineSetting = (name: string, controlError: string) =>
  zMultilineText(name, 8_000, { controlError })
    .nullish()
    .transform(v => (v === null ? '' : v));

const settingsPatchSchema = z.object({
  baseUrl: z.preprocess(v => (v === '' ? initialSettings.baseUrl : v), zModelBaseUrl).optional(),
  model: zSingleLine('model name', 250).nullish(),
  vaultPath: zVaultPath.nullish(),
  zoteroLibraryType: z
    .enum(['user', 'group'], { error: 'Choose a user or group Zotero library.' })
    .nullish(),
  zoteroLibraryId: zZoteroLibraryId.nullish(),
  zoteroMode: z.enum(['web', 'desktop'], { error: 'Choose a Zotero connection.' }).nullish(),
  targetLanguage: zTargetLanguage.optional(),
  glossary: zMultilineSetting('glossary', 'Glossary contains invalid control characters.'),
  customPrompts: zMultilineSetting(
    'custom prompts',
    'Custom prompts contain invalid control characters.'
  ),
  openAlexEmail: zOpenAlexEmail.nullish(),
  arxivFormat: zArxivFormat.optional(),
  questionModel: zQuestionModel.nullable().optional(),
  apiKey: z.unknown().optional(),
  clearApiKey: z.unknown().optional(),
  zoteroApiKey: z.unknown().optional(),
  zoteroKey: z.unknown().optional(),
  clearZoteroKey: z.unknown().optional(),
  openAlexApiKey: z.unknown().optional(),
  clearOpenAlexApiKey: z.unknown().optional(),
  semanticScholarApiKey: z.unknown().optional(),
  clearSemanticScholarApiKey: z.unknown().optional(),
  ncbiApiKey: z.unknown().optional(),
  clearNcbiApiKey: z.unknown().optional()
});

function updatedSecret(current: string, submitted: unknown, clear: unknown): string {
  if (clear === true) {
    return '';
  }
  if (submitted === undefined || submitted === '') {
    return current;
  }
  return parseRpcInput(zSecretKey, submitted);
}

export function mergeSettings(current: PrivateSettings, input: Input): PrivateSettings {
  const patch = parseRpcInput(settingsPatchSchema, input);
  const baseUrl = patch.baseUrl ?? current.baseUrl;
  const sameOrigin = new URL(current.baseUrl).origin === new URL(baseUrl).origin;
  return {
    questionModel:
      patch.questionModel === undefined
        ? current.questionModel
        : (patch.questionModel ?? undefined),
    model: patch.model ?? current.model,
    baseUrl,
    apiKey: updatedSecret(sameOrigin ? current.apiKey : '', patch.apiKey, patch.clearApiKey),
    targetLanguage: patch.targetLanguage ?? current.targetLanguage,
    glossary: patch.glossary ?? current.glossary,
    customPrompts: patch.customPrompts ?? current.customPrompts,
    vaultPath: patch.vaultPath ?? current.vaultPath,
    zoteroLibraryType: patch.zoteroLibraryType ?? current.zoteroLibraryType,
    zoteroLibraryId: patch.zoteroLibraryId ?? current.zoteroLibraryId,
    zoteroMode: patch.zoteroMode ?? current.zoteroMode ?? 'web',
    zoteroApiKey: updatedSecret(
      current.zoteroApiKey,
      patch.zoteroApiKey ?? patch.zoteroKey,
      patch.clearZoteroKey
    ),
    openAlexEmail: patch.openAlexEmail ?? current.openAlexEmail ?? '',
    openAlexApiKey: updatedSecret(
      current.openAlexApiKey ?? '',
      patch.openAlexApiKey,
      patch.clearOpenAlexApiKey
    ),
    semanticScholarApiKey: updatedSecret(
      current.semanticScholarApiKey ?? '',
      patch.semanticScholarApiKey,
      patch.clearSemanticScholarApiKey
    ),
    ncbiApiKey: updatedSecret(current.ncbiApiKey ?? '', patch.ncbiApiKey, patch.clearNcbiApiKey),
    arxivFormat: patch.arxivFormat ?? current.arxivFormat ?? 'html'
  };
}

export type EntryKind = 'note' | 'word' | 'history';
export interface Entry extends JournalNote {
  meaning: string;
  context: string;
}
export interface Entries {
  notes: Entry[];
  vocabulary: Entry[];
  history: Entry[];
}
export interface ZoteroCollection extends Collection {
  parentCollection: string | null;
}
export interface ZoteroItem extends ReaderZoteroItem {
  doi: string;
  url: string;
  type: string;
  creator: string;
  date: string;
}
interface ServerResultOverrides {
  state: Entries & { settings: PublicSettings };
  'settings.save': { settings: PublicSettings };
  'note.save': { note: Entry };
  'vocab.save': { word: Entry };
  'vocab.delete': { id: string; deleted: boolean };
  'history.add': { entry: Entry };
  'ai.blocks': { translations: Record<string, string>; provider?: 'local'; actualModel?: string };
  'obsidian.export': { path: string; notes: number; words: number; annotations: number };
  'zotero.link': { item: ZoteroItem };
  'zotero.get': { item: ZoteroItem | null };
  'zotero.search': { items: ZoteroItem[]; total: number; hasMore: boolean };
  'zotero.save': { key: string; collections: string[]; created: boolean };
}
export type ServiceResults = Omit<
  { [K in keyof Operations]: Operations[K][1] },
  keyof ServerResultOverrides
> &
  ServerResultOverrides;

export interface DbStorePort {
  withDb<T>(writer: boolean, run: (db: DatabaseSync) => T): T;
  settings(): PrivateSettings;
  listDocMeta(docId?: string): Map<string, DocMeta>;
}
