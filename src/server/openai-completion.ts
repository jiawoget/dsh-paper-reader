import OpenAI from 'openai';
import * as http from './provider-http.js';
import { rejectsImageInput, UnsupportedImageInput, type RegionImage } from './region-image.js';
import { isObject, ServiceError, type PrivateSettings } from './service-types.js';

interface OpenAiOptions {
  onModel?: (value: unknown) => void;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  images?: readonly RegionImage[];
  maxAnswerLength: number;
  maxJsonBytes?: number;
}

const isSse = (res: Response) => /text\/event-stream/i.test(res.headers.get('content-type') ?? '');

function boundSseBody(res: Response, maxBytes: number): Response {
  if (!res.ok || !res.body || !isSse(res)) {
    return res;
  }
  let seen = 0;
  const transform = (chunk: Uint8Array, ctrl: TransformStreamDefaultController<Uint8Array>) => {
    if ((seen += chunk.byteLength) > maxBytes) {
      ctrl.error(http.tooLongError());
      return;
    }
    ctrl.enqueue(chunk);
  };
  return new Response(res.body.pipeThrough(new TransformStream({ transform })), res);
}

function mapError(err: unknown, hasImg: boolean, signal?: AbortSignal, timeout?: AbortSignal) {
  if (signal?.aborted || (!timeout?.aborted && err instanceof OpenAI.APIUserAbortError)) {
    return http.canceledError();
  }
  if (timeout?.aborted || err instanceof OpenAI.APIConnectionTimeoutError) {
    return new ServiceError(504, 'Model service timed out. Try again shortly.', 'LLM_TIMEOUT');
  }
  if (err instanceof ServiceError || err instanceof UnsupportedImageInput) {
    return err;
  }
  if (err instanceof OpenAI.APIConnectionError) {
    return new ServiceError(
      502,
      'Could not connect to Model service. Check your connection and service address.',
      'PROVIDER_UNREACHABLE'
    );
  }
  if (err instanceof OpenAI.APIError) {
    const detail =
      isObject(err.error) && 'detail' in err.error ? err.error.detail : (err.error ?? err.message);
    if (rejectsImageInput(hasImg, err.status, detail)) {
      return new UnsupportedImageInput();
    }
    if (typeof err.status === 'number') {
      return http.providerFailure('Model service', err.status);
    }
  }
  return new ServiceError(
    502,
    'The model returned an incomplete answer. Check its settings or select a shorter passage.'
  );
}

async function readStream(stream: AsyncIterable<OpenAI.ChatCompletionChunk>, opts: OpenAiOptions) {
  let text = '';
  let finish: string | null | undefined;
  for await (const chunk of stream) {
    if (opts.signal?.aborted) {
      throw http.canceledError();
    }
    if (chunk.model) {
      opts.onModel?.(chunk.model);
    }
    const first = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
    const delta = first?.delta?.content;
    if (delta) {
      text += delta;
      if (text.length > opts.maxAnswerLength) {
        throw http.tooLongError();
      }
      opts.onDelta?.(delta);
    }
    finish = first?.finish_reason ?? finish;
  }
  return { text, finish };
}

function readJsonChoice(body: unknown, opts: OpenAiOptions) {
  if (isObject(body)) {
    opts.onModel?.(body.model);
  }
  const first = isObject(body) && Array.isArray(body.choices) ? body.choices[0] : undefined;
  const msg = isObject(first) && isObject(first.message) ? first.message.content : '';
  return {
    text: typeof msg === 'string' ? msg : '',
    finish: isObject(first) ? first.finish_reason : null
  };
}

export async function completeOpenAi(
  settings: PrivateSettings,
  fetcher: http.Fetcher,
  system: string,
  serialized: string,
  opts: OpenAiOptions
): Promise<string> {
  const timeout = AbortSignal.timeout(90_000);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  const parts = opts.images?.map(i => ({ type: 'image_url' as const, image_url: { url: i.url } }));
  const user: OpenAI.ChatCompletionMessageParam = {
    role: 'user',
    content: parts?.length ? [{ type: 'text', text: serialized }, ...parts] : serialized
  };
  const maxBytes = opts.maxJsonBytes ?? 8 * 1024 * 1024;
  // INVARIANT: Omit Authorization when no API key is configured (e.g. loopback Ollama/vLLM).
  const client = new OpenAI({
    apiKey: settings.apiKey || 'unused',
    baseURL: settings.baseUrl,
    organization: null,
    project: null,
    defaultHeaders: settings.apiKey ? undefined : { Authorization: null },
    maxRetries: 0,
    timeout: 90_000,
    fetch: async (url, init) => boundSseBody(await fetcher(url, init), maxBytes),
    fetchOptions: { redirect: 'error' }
  });
  try {
    const messages: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'system', content: system },
      user
    ];
    const req = { model: settings.model, stream: true as const, messages };
    const { data, response } = await client.chat.completions.create(req, { signal }).withResponse();
    const { text, finish } = isSse(response)
      ? await readStream(data, opts)
      : readJsonChoice(await http.readJson(response, 'Model service', opts.maxJsonBytes), opts);
    if (text.length > opts.maxAnswerLength) {
      throw http.tooLongError();
    }
    const trimmed = text.trim();
    const ok = !opts.signal?.aborted && !timeout.aborted && (finish == null || finish === 'stop');
    if (!ok || !trimmed) {
      throw new Error();
    }
    return trimmed;
  } catch (error) {
    throw mapError(error, Boolean(opts.images?.length), opts.signal, timeout);
  }
}
