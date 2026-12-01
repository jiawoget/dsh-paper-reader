import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GlossaryEntry } from '../shared/glossary.js';
import { LOCAL_MODEL_INSTALL_COMMAND, type LocalTranslationDiagnostic } from '../shared/types.js';
import { isObject, ServiceError } from './service-types.js';
import { localModelDirectory, modelFiles } from './translation-files.js';
export { localTranslationCacheScope } from './local-translation-terms.js';

interface Block {
  id: string;
  text: string;
}
const MISSING_DETAIL =
  'The local English-to-Chinese model is unavailable. See the Paper Reader installation guide for the optional model download.';
const inSourceTree = import.meta.url.endsWith('.ts');
const worker = fileURLToPath(
  new URL(
    inSourceTree ? './local-translation-worker.ts' : './local-translation-worker.js',
    import.meta.url
  )
);
let lastJob: Promise<void> = Promise.resolve();
let cachedLoadFailure: LocalTranslationDiagnostic | undefined;
const buildDiagnostic = (
  kind: LocalTranslationDiagnostic['kind'],
  modelDir: string,
  detail: string
): LocalTranslationDiagnostic => ({
  kind,
  modelDir,
  installCommand: LOCAL_MODEL_INSTALL_COMMAND,
  detail
});

export function localTranslationDiagnostic(
  directory = localModelDirectory()
): LocalTranslationDiagnostic | undefined {
  if (!localTranslationAvailable(directory)) {
    if (cachedLoadFailure?.modelDir === directory) {
      cachedLoadFailure = undefined;
    }
    return buildDiagnostic('missing_weights', directory, MISSING_DETAIL);
  }
  return cachedLoadFailure?.modelDir === directory ? cachedLoadFailure : undefined;
}
export function resetLocalTranslationState(): void {
  cachedLoadFailure = undefined;
}

export function localTranslationAvailable(directory = localModelDirectory()): boolean {
  try {
    if (!existsSync(worker)) {
      return false;
    }
    if (process.platform === 'win32') {
      const env = workerEnvironment();
      const locations = [
        path.dirname(process.execPath),
        path.join(env.SystemRoot ?? '', 'System32'),
        ...(env.PATH ?? '').split(path.delimiter)
      ];
      if (
        !locations.some(dir => path.isAbsolute(dir) && existsSync(path.join(dir, 'msvcp140.dll')))
      ) {
        return false;
      }
    }
    return modelFiles.every(file => statSync(path.join(directory, file.name)).size === file.bytes);
  } catch {
    return false;
  }
}

function workerEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const key of [
    'SystemRoot',
    'windir',
    'SystemDrive',
    'PATH',
    'HOME',
    'USERPROFILE',
    'TEMP',
    'TMP',
    'LANG',
    'LD_LIBRARY_PATH',
    'DYLD_LIBRARY_PATH'
  ]) {
    if (process.env[key]) {
      environment[key] = process.env[key];
    }
  }
  if (process.platform === 'win32') {
    const runtimeDir = process.env.PAPER_READER_MT_RUNTIME_DIR;
    if (
      runtimeDir &&
      path.isAbsolute(runtimeDir) &&
      existsSync(path.join(runtimeDir, 'msvcp140.dll'))
    ) {
      environment.PATH = (environment.PATH ?? '') + path.delimiter + runtimeDir;
    }
  }
  return environment;
}

async function execute(
  blocks: readonly Block[],
  directory: string,
  glossary: readonly GlossaryEntry[]
): Promise<Record<string, string>> {
  const args = inSourceTree ? ['--import', import.meta.resolve('tsx'), worker] : [worker];
  return new Promise((resolve, reject) => {
    const failLoad = (detail: string) => {
      cachedLoadFailure = buildDiagnostic('load_failed', directory, detail);
      return reject(new ServiceError(503, detail, cachedLoadFailure));
    };
    const processResult = execFile(
      process.execPath,
      args,
      {
        env: workerEnvironment(),
        windowsHide: true,
        timeout: 300_000,
        maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8'
      },
      (error, stdout) => {
        if (error) {
          return failLoad(
            'The local translation worker stopped. Check the native CPU runtime or retry with a shorter page.'
          );
        }
        let result: unknown;
        try {
          result = JSON.parse(stdout);
        } catch {
          /* Report an invalid worker response below. */
        }
        if (isObject(result) && result.failure === 'load') {
          return failLoad(
            'The local translation model could not load. Verify the installed weights and CPU runtime.'
          );
        }
        if (!isObject(result) || !isObject(result.translations)) {
          return reject(
            new ServiceError(
              502,
              'The local model could not translate this page. Retry the translation.'
            )
          );
        }
        const translations: Record<string, string> = {};
        for (const { id } of blocks) {
          const text = result.translations[id];
          if (typeof text !== 'string' || !text.trim()) {
            return reject(new ServiceError(502, 'The local model did not return every passage.'));
          }
          translations[id] = text;
        }
        if (cachedLoadFailure?.modelDir === directory) {
          cachedLoadFailure = undefined;
        }
        resolve(translations);
      }
    );
    processResult.stdin?.on('error', () => {
      /* execFile handles early worker exit. */
    });
    processResult.stdin?.end(
      JSON.stringify({ directory, blocks, ...(glossary.length ? { glossary } : {}) })
    );
  });
}

export async function translateLocally(
  blocks: readonly Block[],
  directory = localModelDirectory(),
  glossary: readonly GlossaryEntry[] = []
): Promise<Record<string, string>> {
  if (!localTranslationAvailable(directory)) {
    if (cachedLoadFailure?.modelDir === directory) {
      cachedLoadFailure = undefined;
    }
    throw new ServiceError(
      503,
      MISSING_DETAIL,
      buildDiagnostic('missing_weights', directory, MISSING_DETAIL)
    );
  }
  const job = lastJob.then(() => execute(blocks, directory, glossary));
  lastJob = job.then(
    () => undefined,
    () => undefined
  );
  return job;
}
