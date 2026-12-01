import { lookup } from 'node:dns/promises';
import type { RequestOptions } from 'node:http';
import { BlockList, isIP } from 'node:net';
import {
  Agent,
  EnvHttpProxyAgent,
  fetch as undiciFetch,
  type Dispatcher,
  type Response as UndiciResponse
} from 'undici';
import { AppError, getErrorCode } from '../shared/errors.js';
import { articleUrl } from '../shared/web-article.js';
import { fail, PDF_LIMIT } from './library-base.js';
import { readBoundedBytes } from './provider-http.js';
import { ServiceError } from './service-types.js';

const special = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  special.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20]
] as const) {
  special.addSubnet(address, prefix, 'ipv6');
}

export function publicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return !special.check(address, 'ipv4');
  }
  return family === 6 && /^[23]/i.test(address) && !special.check(address, 'ipv6');
}

function checkedUrl(raw: unknown): URL {
  const url = typeof raw === 'string' ? articleUrl(raw) : undefined;
  if (!url) {
    fail('Enter a public HTTP or HTTPS webpage address.', 400, 'RESOURCE_INVALID_URL');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    (!host.includes('.') && !isIP(host)) ||
    /(?:^|\.)(localhost|local|internal|home\.arpa)$/.test(host) ||
    (isIP(host) && !publicAddress(host))
  ) {
    fail(
      'Use a public webpage address. For a private page, open it in your browser and use the reader extension.',
      400,
      'RESOURCE_FORBIDDEN_ORIGIN'
    );
  }
  url.hash = '';
  return url;
}

const publicLookup: RequestOptions['lookup'] = (hostname, options, callback) => {
  void lookup(hostname, { all: true, verbatim: true })
    .then(addresses => {
      if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
        throw new AppError(400, 'This address does not resolve to a public website.', {
          code: 'RESOURCE_FORBIDDEN_ORIGIN'
        });
      }
      // SECURITY: Pin the socket to this exact validated DNS answer to prevent DNS rebinding.
      const preferred =
        addresses.find(item => item.family === (options.family || 4)) || addresses[0];
      if (options.all) {
        callback(null, [preferred, ...addresses.filter(item => item !== preferred)]);
      } else {
        callback(null, preferred.address, preferred.family);
      }
    })
    .catch((error: Error) => callback(error, '', 0));
};

type ResourceKind = 'document' | 'image' | 'json';
type PublicResourceOptions = {
  lookup?: RequestOptions['lookup'];
  ca?: string | Buffer;
  signal?: AbortSignal;
};

const REACH_ERROR =
  'The website could not be reached. Open the original webpage and try the browser extension.';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ACCEPT_BY_KIND: Record<ResourceKind, string> = {
  document: 'text/html,application/xhtml+xml,application/pdf',
  image: 'image/*',
  json: 'application/json'
};
const IMAGE_TYPE = /^image\/(png|jpeg|gif|webp|avif|svg\+xml|bmp|x-icon)$/;
const DOCUMENT_TYPES = new Set([
  'application/pdf',
  'application/octet-stream',
  'text/html',
  'application/xhtml+xml',
  ''
]);

const pickEnv = (upper: string, lower: string): string =>
  process.env[upper]?.trim() || process.env[lower]?.trim() || '';

function sanitizeCredential(value: string): string {
  try {
    decodeURIComponent(value);
    return value;
  } catch {
    return encodeURIComponent(value);
  }
}

// COMPAT: EnvHttpProxyAgent rejects scheme-less proxies (e.g. proxy.corp:911), enables SOCKS5,
// and decodes userinfo via unguarded decodeURIComponent; normalize before constructing the agent.
function normalizeProxyUrl(raw: string): string {
  if (!raw) {
    return '';
  }
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  const parsed = URL.parse(candidate);
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return '';
  }
  if (parsed.username) {
    parsed.username = sanitizeCredential(parsed.username);
  }
  if (parsed.password) {
    parsed.password = sanitizeCredential(parsed.password);
  }
  return parsed.href;
}

interface DispatcherPool {
  forUrl(url: URL): Dispatcher;
  close(aborted: boolean): Promise<void>;
}

function createDispatcherPool(options?: PublicResourceOptions): DispatcherPool {
  const httpProxy = normalizeProxyUrl(pickEnv('HTTP_PROXY', 'http_proxy'));
  const httpsProxy = normalizeProxyUrl(pickEnv('HTTPS_PROXY', 'https_proxy'));
  const noProxy = pickEnv('NO_PROXY', 'no_proxy');
  const ca = options?.ca;
  const tls = ca ? { ca } : undefined;
  const connect = { lookup: options?.lookup ?? publicLookup, ...(ca ? { ca } : {}) };
  const proxyAgent = new EnvHttpProxyAgent({
    httpProxy,
    httpsProxy,
    noProxy,
    ...(tls ? { requestTls: tls, proxyTls: tls } : {}),
    connect
  });
  // COMPAT: EnvHttpProxyAgent falls back HTTPS traffic to HTTP_PROXY when HTTPS_PROXY is unset;
  // route https:// hops through a dedicated direct Agent so HTTP_PROXY never intercepts HTTPS.
  const directHttpsAgent = httpProxy && !httpsProxy ? new Agent({ connect }) : undefined;
  const agents: Dispatcher[] = directHttpsAgent ? [proxyAgent, directHttpsAgent] : [proxyAgent];
  return {
    forUrl: url => (directHttpsAgent && url.protocol === 'https:' ? directHttpsAgent : proxyAgent),
    close: async aborted => {
      await Promise.all(
        agents.map(agent => (aborted ? agent.destroy() : agent.close()).catch(() => undefined))
      );
    }
  };
}

function validateTypeAndLimit(kind: ResourceKind, type: string): number {
  if (kind === 'json') {
    if (type !== 'application/json') {
      fail('OpenStax did not return book metadata.', 415, 'RESOURCE_UNREADABLE');
    }
    return 1024 * 1024;
  }
  if (kind === 'image') {
    if (!IMAGE_TYPE.test(type)) {
      fail('The website did not return an illustration.', 415, 'RESOURCE_UNREADABLE');
    }
    return 12 * 1024 * 1024;
  }
  if (!DOCUMENT_TYPES.has(type)) {
    fail('This link does not return an HTML article or PDF.', 415, 'RESOURCE_UNREADABLE');
  }
  return type === 'text/html' || type === 'application/xhtml+xml' ? HTML_LIMIT : PDF_LIMIT;
}

async function fetchHop(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  dispatcher: Dispatcher
): Promise<UndiciResponse> {
  try {
    return await undiciFetch(url, { headers, redirect: 'manual', signal, dispatcher });
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    if (cause instanceof AppError && getErrorCode(cause) === 'RESOURCE_FORBIDDEN_ORIGIN') {
      throw cause;
    }
    fail(REACH_ERROR, 502, 'RESOURCE_UNREACHABLE');
  }
}

export const HTML_LIMIT = 32 * 1024 * 1024;
export interface PublicResource {
  url: URL;
  bytes: Buffer;
  type: string;
  charset?: string;
}

export async function publicResource(
  raw: unknown,
  kind: ResourceKind,
  options?: PublicResourceOptions
): Promise<PublicResource> {
  let url = checkedUrl(raw);
  const signal = options?.signal ?? AbortSignal.timeout(35_000);
  const headers = {
    Accept: ACCEPT_BY_KIND[kind],
    'Accept-Encoding': 'identity',
    'User-Agent': 'DSH-Paper-Reader/0.1 (article reader)'
  };
  const dispatchers = createDispatcherPool(options);
  let completed = false;
  try {
    for (let hops = 0; hops < 6; hops++) {
      const response = await fetchHop(url, headers, signal, dispatchers.forUrl(url));
      const location = response.headers.get('location');
      if (REDIRECT_STATUSES.has(response.status) && location) {
        await response.body?.cancel();
        url = checkedUrl(articleUrl(location, url.href)?.href);
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        fail(
          `The website returned HTTP ${response.status}. Open the original webpage to sign in or use the reader extension.`,
          502,
          'RESOURCE_HTTP_ERROR',
          { httpStatus: response.status }
        );
      }
      const mime = response.headers.get('content-type') || '';
      const type = mime.split(';')[0].trim().toLowerCase();
      const limit = validateTypeAndLimit(kind, type);
      const bytes = response.body
        ? await readBoundedBytes(response, limit, {
            checkContentLength: true,
            overflowError: () =>
              new ServiceError(413, 'This resource is too large to open.', 'RESOURCE_TOO_LARGE')
          })
        : Buffer.alloc(0);
      completed = true;
      return {
        url,
        type,
        charset: /charset\s*=\s*["']?([\w-]+)/i.exec(mime)?.[1],
        bytes
      };
    }
    return fail('This website redirects too many times.', 502, 'RESOURCE_UNREACHABLE');
  } finally {
    await dispatchers.close(!completed || signal.aborted);
  }
}
