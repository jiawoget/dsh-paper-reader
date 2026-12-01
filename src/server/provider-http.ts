import { ServiceError, isObject } from './service-types.js';

export type Fetcher = typeof globalThis.fetch;

export const canceledError = (): ServiceError =>
  new ServiceError(499, 'Request canceled.', 'REQUEST_ABORTED');
export const tooLongError = (): ServiceError =>
  new ServiceError(502, 'The model response is too long. Try a shorter question.');

export function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  // INVARIANT: Match user cancellation only — never TimeoutError (upstream timeouts degrade instead of aborting).
  return (
    Boolean(signal?.aborted) ||
    (err instanceof ServiceError && err.status === 499) ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(canceledError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(canceledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function withAbortTimeout<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal
): Promise<T> {
  const timeout = AbortSignal.timeout(ms);
  const signal = parent ? AbortSignal.any([timeout, parent]) : timeout;
  return run(signal);
}

export async function send(
  fetcher: Fetcher,
  url: string,
  init: RequestInit,
  name: string,
  timeout: number,
  signal?: AbortSignal
): Promise<Response> {
  try {
    return await withAbortTimeout(
      timeout,
      combined =>
        fetcher(url, {
          ...init,
          redirect: init.redirect === 'manual' ? 'manual' : 'error',
          signal: combined
        }),
      signal
    );
  } catch (error) {
    if (signal?.aborted) {
      throw canceledError();
    }
    if (isObject(error) && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new ServiceError(
        504,
        name + ' timed out. Try again shortly.',
        name === 'Model service' ? 'LLM_TIMEOUT' : 'PROVIDER_TIMEOUT'
      );
    }
    throw new ServiceError(
      502,
      'Could not connect to ' + name + '. Check your connection and service address.',
      'PROVIDER_UNREACHABLE'
    );
  }
}

export function providerFailure(name: string, status: number): ServiceError {
  const isModel = name === 'Model service';
  const isZotero = name.startsWith('Zotero');
  if (status === 401 || status === 403) {
    let authCode: 'LLM_AUTH_FAILED' | 'ZOTERO_AUTH_FAILED' | undefined;
    if (isModel) {
      authCode = 'LLM_AUTH_FAILED';
    } else if (isZotero) {
      authCode = 'ZOTERO_AUTH_FAILED';
    }
    return new ServiceError(
      403,
      name + ' denied access. Check the API key and its permissions.',
      authCode
    );
  }
  if (status === 429) {
    return new ServiceError(
      429,
      name + ' rate-limited the request. Try again shortly.',
      isModel ? 'LLM_RATE_LIMITED' : undefined
    );
  }
  if (status === 409 || status === 412) {
    return new ServiceError(
      409,
      name + ' changed while saving. Refresh and try again.',
      isZotero ? 'ZOTERO_CONFLICT' : undefined
    );
  }
  return new ServiceError(502, name + ' request failed (HTTP ' + status + ').');
}

interface BoundedBodySource {
  headers: { get(name: string): string | null };
  body: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<unknown>;
      releaseLock(): void;
    };
  } | null;
}

export async function readBoundedBytes(
  source: BoundedBodySource,
  limit: number,
  opts?: {
    emptyError?: () => Error;
    overflowError?: () => Error;
    checkContentLength?: boolean;
  }
): Promise<Buffer> {
  const onOverflow = opts?.overflowError ?? (() => Error('Response exceeds size limit.'));
  const onEmpty = opts?.emptyError ?? (() => Error('Empty response.'));
  if (opts?.checkContentLength && Number(source.headers.get('content-length')) > limit) {
    throw onOverflow();
  }
  const reader = source.body?.getReader();
  if (!reader) {
    throw onEmpty();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done || !part.value) {
        break;
      }
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw onOverflow();
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export async function readTruncatedText(response: Response, maxChars: number): Promise<string> {
  if (!response.body) {
    return (await response.text()).slice(0, maxChars);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  try {
    while (out.length < maxChars) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      out += decoder.decode(value, { stream: true });
    }
    return (out + decoder.decode()).slice(0, maxChars);
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

export async function boundedResponseText(response: Response, limit: number): Promise<string> {
  return (await readBoundedBytes(response, limit)).toString('utf8');
}

export async function readJson(
  response: Response,
  name: string,
  limit = 8 * 1024 * 1024
): Promise<unknown> {
  if (!response.ok) {
    throw providerFailure(name, response.status);
  }
  try {
    return JSON.parse(await boundedResponseText(response, limit));
  } catch {
    throw new ServiceError(502, name + ' returned unreadable or oversized data.');
  }
}
