import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { GlossaryEntry } from '../shared/glossary.js';
import { LOCAL_MODEL_INSTALL_COMMAND, type LocalTranslationDiagnostic } from '../shared/types.js';
import type { TranslationBlock, WorkerRequest } from './local-translation-worker.js';
import { isObject, ServiceError } from './service-types.js';
import { localModelDirectory, modelFiles } from './translation-files.js';
export { localTranslationCacheScope } from './local-translation-terms.js';

export interface LocalTranslateOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface LocalTranslationWorkerOptions {
  workerPath?: string;
  idleTtlMs?: number;
  timeoutMs?: number;
}

export interface LocalTranslationWorker {
  translate(
    blocks: readonly TranslationBlock[],
    directory: string,
    glossary?: readonly GlossaryEntry[],
    options?: LocalTranslateOptions
  ): Promise<Record<string, string>>;
  diagnostic(directory: string): LocalTranslationDiagnostic | undefined;
  dispose(): Promise<void>;
}

const IDLE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 300_000;
const CANCELED_DETAIL = 'Request canceled.';
const MISSING_DETAIL =
  'The local English-to-Chinese model is unavailable. See the Paper Reader installation guide for the optional model download.';
const WORKER_STOPPED_DETAIL =
  'The local translation worker stopped. Check the native CPU runtime or retry with a shorter page.';
const LOAD_FAILED_DETAIL =
  'The local translation model could not load. Verify the installed weights and CPU runtime.';
const TRANSLATION_FAILED_DETAIL =
  'The local model could not translate this page. Retry the translation.';
const MISSING_PASSAGE_DETAIL = 'The local model did not return every passage.';

const inSourceTree = import.meta.url.endsWith('.ts');
const defaultWorkerPath = fileURLToPath(
  new URL(
    inSourceTree ? './local-translation-worker.ts' : './local-translation-worker.js',
    import.meta.url
  )
);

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
    'TMPDIR',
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

interface QueuedJob {
  blocks: readonly TranslationBlock[];
  directory: string;
  glossary: readonly GlossaryEntry[];
  signal?: AbortSignal;
  timeoutMs: number;
  resolve: (value: Record<string, string>) => void;
  reject: (reason: unknown) => void;
  detachQueueAbort?: () => void;
}

class WarmTranslationWorker implements LocalTranslationWorker {
  readonly #workerPath: string;
  readonly #idleTtlMs: number;
  readonly #defaultTimeoutMs: number;
  #worker: Worker | undefined;
  #idleTimer: NodeJS.Timeout | undefined;
  #nextId = 1;
  #active: { id: number; job: QueuedJob; cleanup: () => void } | undefined;
  readonly #queue: QueuedJob[] = [];
  readonly #terminating = new Set<Promise<unknown>>();
  #loadFailure: LocalTranslationDiagnostic | undefined;

  constructor(options: LocalTranslationWorkerOptions = {}) {
    this.#workerPath = options.workerPath ?? defaultWorkerPath;
    this.#idleTtlMs = options.idleTtlMs ?? IDLE_TTL_MS;
    this.#defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  diagnostic(directory: string): LocalTranslationDiagnostic | undefined {
    return this.#loadFailure?.modelDir === directory ? this.#loadFailure : undefined;
  }

  clearFailure(directory: string): void {
    if (this.#loadFailure?.modelDir === directory) {
      this.#loadFailure = undefined;
    }
  }

  reset(): void {
    this.#loadFailure = undefined;
    void this.dispose();
  }

  translate(
    blocks: readonly TranslationBlock[],
    directory: string,
    glossary: readonly GlossaryEntry[] = [],
    options: LocalTranslateOptions = {}
  ): Promise<Record<string, string>> {
    if (options.signal?.aborted) {
      return Promise.reject(new ServiceError(499, CANCELED_DETAIL, 'REQUEST_ABORTED'));
    }
    return new Promise((resolve, reject) => {
      const queued: QueuedJob = {
        blocks,
        directory,
        glossary,
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? this.#defaultTimeoutMs,
        resolve,
        reject
      };
      if (options.signal) {
        const onAbort = () => {
          const index = this.#queue.indexOf(queued);
          if (index >= 0) {
            this.#queue.splice(index, 1);
            queued.detachQueueAbort = undefined;
            reject(new ServiceError(499, CANCELED_DETAIL, 'REQUEST_ABORTED'));
          }
        };
        options.signal.addEventListener('abort', onAbort, { once: true });
        queued.detachQueueAbort = () => options.signal?.removeEventListener('abort', onAbort);
      }
      this.#queue.push(queued);
      this.#drain();
    });
  }

  async dispose(): Promise<void> {
    for (const job of this.#queue.splice(0)) {
      job.detachQueueAbort?.();
      job.reject(new ServiceError(499, CANCELED_DETAIL, 'REQUEST_ABORTED'));
    }
    const active = this.#finishActive();
    if (active) {
      active.job.reject(new ServiceError(499, CANCELED_DETAIL, 'REQUEST_ABORTED'));
    }
    this.#terminateWorker();
    if (this.#terminating.size) {
      await Promise.all(this.#terminating);
    }
  }

  #drain(): void {
    while (!this.#active && this.#queue.length) {
      const job = this.#queue.shift();
      if (!job) {
        break;
      }
      job.detachQueueAbort?.();
      if (job.signal?.aborted) {
        job.reject(new ServiceError(499, CANCELED_DETAIL, 'REQUEST_ABORTED'));
        continue;
      }
      this.#runJob(job);
    }
    if (!this.#active && !this.#queue.length && this.#worker) {
      this.#enterIdle();
    }
  }

  #ensureWorker(): Worker {
    this.#clearIdleTimer();
    if (this.#worker) {
      this.#worker.ref();
      return this.#worker;
    }
    // WHY: tsx rewrites .js specifiers in .ts sources during dev/tests; compiled .js runs cleanly without tsx.
    const execArgv = this.#workerPath.endsWith('.ts')
      ? ['--import', import.meta.resolve('tsx')]
      : [];
    const worker = new Worker(this.#workerPath, { execArgv, env: workerEnvironment() });
    this.#worker = worker;
    const onCrash = () => this.#onWorkerCrash(worker);
    worker.on('message', (msg: unknown) => {
      if (this.#worker === worker) {
        this.#onMessage(msg);
      }
    });
    worker.on('error', onCrash);
    worker.on('exit', onCrash);
    return worker;
  }

  #runJob(job: QueuedJob): void {
    let worker: Worker;
    try {
      worker = this.#ensureWorker();
    } catch {
      this.#rejectLoadFailure(job, WORKER_STOPPED_DETAIL);
      return;
    }
    const id = this.#nextId++;
    let settled = false;
    const interrupt = (fail: () => void) => {
      if (settled) {
        return;
      }
      this.#finishActive();
      this.#terminateWorker();
      fail();
      this.#drain();
    };
    const onAbort = () =>
      interrupt(() => job.reject(new ServiceError(499, CANCELED_DETAIL, 'REQUEST_ABORTED')));
    const timer = setTimeout(
      () => interrupt(() => this.#rejectLoadFailure(job, WORKER_STOPPED_DETAIL)),
      job.timeoutMs
    );
    timer.unref();
    job.signal?.addEventListener('abort', onAbort, { once: true });
    this.#active = {
      id,
      job,
      cleanup: () => {
        settled = true;
        clearTimeout(timer);
        job.signal?.removeEventListener('abort', onAbort);
      }
    };
    const request: WorkerRequest = {
      id,
      modelDir: job.directory,
      paragraphs: job.blocks,
      ...(job.glossary.length ? { glossary: job.glossary } : {})
    };
    try {
      worker.postMessage(request);
    } catch {
      this.#onWorkerCrash(worker);
    }
  }

  #onMessage(raw: unknown): void {
    const active = this.#active;
    if (!active || !isObject(raw) || raw.id !== active.id) {
      return;
    }
    this.#finishActive();
    this.#settleResponse(active.job, raw);
    this.#drain();
  }

  #settleResponse(job: QueuedJob, raw: Record<string, unknown>): void {
    if (raw.ok === false && raw.code === 'load_failed') {
      this.#rejectLoadFailure(job, LOAD_FAILED_DETAIL);
      return;
    }
    if (raw.ok !== true || !isObject(raw.translations)) {
      const code =
        raw.code === 'translation_failed' && raw.error === 'Unusable model output.'
          ? 'TRANSLATION_QUALITY_FAILED'
          : undefined;
      job.reject(new ServiceError(502, TRANSLATION_FAILED_DETAIL, code));
      return;
    }
    const translations: Record<string, string> = {};
    for (const { id } of job.blocks) {
      const text = Object.hasOwn(raw.translations, id) ? raw.translations[id] : undefined;
      if (typeof text !== 'string' || !text.trim()) {
        job.reject(new ServiceError(502, MISSING_PASSAGE_DETAIL, 'TRANSLATION_INCOMPLETE'));
        return;
      }
      translations[id] = text;
    }
    this.clearFailure(job.directory);
    job.resolve(translations);
  }

  #onWorkerCrash(worker: Worker): void {
    if (this.#worker !== worker) {
      return;
    }
    this.#terminateWorker();
    const active = this.#finishActive();
    if (!active) {
      return;
    }
    this.#rejectLoadFailure(active.job, WORKER_STOPPED_DETAIL);
    this.#drain();
  }

  #finishActive(): { id: number; job: QueuedJob; cleanup: () => void } | undefined {
    const active = this.#active;
    if (active) {
      this.#active = undefined;
      active.cleanup();
    }
    return active;
  }

  #rejectLoadFailure(job: QueuedJob, detail: string): void {
    this.#loadFailure = buildDiagnostic('load_failed', job.directory, detail);
    job.reject(new ServiceError(503, detail, 'LOCAL_TRANSLATION_LOAD_FAILED', this.#loadFailure));
  }

  #enterIdle(): void {
    const worker = this.#worker;
    if (!worker) {
      return;
    }
    // WHY: Unref both the idle worker and TTL timer so an idle model never blocks Node/CLI/test exit.
    worker.unref();
    this.#clearIdleTimer();
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = undefined;
      if (!this.#active && !this.#queue.length) {
        this.#terminateWorker();
      }
    }, this.#idleTtlMs);
    this.#idleTimer.unref();
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = undefined;
    }
  }

  #terminateWorker(): void {
    this.#clearIdleTimer();
    const worker = this.#worker;
    if (!worker) {
      return;
    }
    this.#worker = undefined;
    const pending = worker
      .terminate()
      .catch(() => undefined)
      .finally(() => this.#terminating.delete(pending));
    this.#terminating.add(pending);
  }
}

const defaultRunner = new WarmTranslationWorker();

export function createLocalTranslationWorker(
  options?: LocalTranslationWorkerOptions
): LocalTranslationWorker {
  return new WarmTranslationWorker(options);
}

export function localTranslationDiagnostic(
  directory = localModelDirectory()
): LocalTranslationDiagnostic | undefined {
  if (!localTranslationAvailable(directory)) {
    defaultRunner.clearFailure(directory);
    return buildDiagnostic('missing_weights', directory, MISSING_DETAIL);
  }
  return defaultRunner.diagnostic(directory);
}

export function resetLocalTranslationState(): void {
  defaultRunner.reset();
}

export function localTranslationAvailable(directory = localModelDirectory()): boolean {
  try {
    if (!existsSync(defaultWorkerPath)) {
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

export async function translateLocally(
  blocks: readonly TranslationBlock[],
  directory = localModelDirectory(),
  glossary: readonly GlossaryEntry[] = [],
  options?: LocalTranslateOptions
): Promise<Record<string, string>> {
  if (!localTranslationAvailable(directory)) {
    defaultRunner.clearFailure(directory);
    throw new ServiceError(
      503,
      MISSING_DETAIL,
      'LOCAL_TRANSLATION_MISSING_WEIGHTS',
      buildDiagnostic('missing_weights', directory, MISSING_DETAIL)
    );
  }
  return defaultRunner.translate(blocks, directory, glossary, options);
}
