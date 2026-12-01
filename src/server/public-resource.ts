import { lookup } from 'node:dns/promises';
import type { RequestOptions } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { EnvHttpProxyAgent, fetch as undiciFetch, type Response as UndiciResponse } from 'undici';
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
    fail('Enter a public HTTP or HTTPS webpage address.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    (!host.includes('.') && !isIP(host)) ||
    /(?:^|\.)(localhost|local|internal|home\.arpa)$/.test(host) ||
    (isIP(host) && !publicAddress(host))
  ) {
    fail(
      'Use a public webpage address. For a private page, open it in your browser and use the reader extension.'
    );
  }
  url.hash = '';
  return url;
}

const publicLookup: RequestOptions['lookup'] = (hostname, options, callback) => {
  void lookup(hostname, { all: true, verbatim: true })
    .then(addresses => {
      if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) {
        throw new Error('This address does not resolve to a public website.');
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

// COMPAT: EnvHttpProxyAgent rejects scheme-less proxies (e.g. proxy.corp:911) and enables SOCKS5;
// normalize scheme-less values to http:// and ignore non-HTTP(S) schemes before constructing the agent.
function normalizeProxyUrl(raw: string): string {
  if (!raw) {
    return '';
  }
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  const parsed = URL.parse(candidate);
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    return '';
  }
  return parsed.href;
}

function createDispatcher(options?: PublicResourceOptions): EnvHttpProxyAgent {
  const ca = options?.ca;
  const tls = ca ? { ca } : undefined;
  return new EnvHttpProxyAgent({
    httpProxy: normalizeProxyUrl(pickEnv('HTTP_PROXY', 'http_proxy')),
    httpsProxy: normalizeProxyUrl(pickEnv('HTTPS_PROXY', 'https_proxy')),
    noProxy: pickEnv('NO_PROXY', 'no_proxy'),
    ...(tls ? { requestTls: tls, proxyTls: tls } : {}),
    connect: { lookup: options?.lookup ?? publicLookup, ...(ca ? { ca } : {}) }
  });
}

function validateTypeAndLimit(kind: ResourceKind, type: string): number {
  if (kind === 'json') {
    if (type !== 'application/json') {
      fail('OpenStax did not return book metadata.', 415);
    }
    return 1024 * 1024;
  }
  if (kind === 'image') {
    if (!IMAGE_TYPE.test(type)) {
      fail('The website did not return an illustration.', 415);
    }
    return 12 * 1024 * 1024;
  }
  if (!DOCUMENT_TYPES.has(type)) {
    fail('This link does not return an HTML article or PDF.', 415);
  }
  return type === 'text/html' || type === 'application/xhtml+xml' ? HTML_LIMIT : PDF_LIMIT;
}

async function fetchHop(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  dispatcher: EnvHttpProxyAgent
): Promise<UndiciResponse> {
  try {
    return await undiciFetch(url, { headers, redirect: 'manual', signal, dispatcher });
  } catch {
    throw new Error(REACH_ERROR);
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
  const dispatcher = createDispatcher(options);
  let completed = false;
  try {
    for (let hops = 0; hops < 6; hops++) {
      const response = await fetchHop(url, headers, signal, dispatcher);
      const location = response.headers.get('location');
      if (REDIRECT_STATUSES.has(response.status) && location) {
        await response.body?.cancel();
        url = checkedUrl(articleUrl(location, url.href)?.href);
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        fail(
          `The website returned HTTP ${response.status}. Open the original webpage to sign in or use the reader extension.`,
          502
        );
      }
      const mime = response.headers.get('content-type') || '';
      const type = mime.split(';')[0].trim().toLowerCase();
      const limit = validateTypeAndLimit(kind, type);
      const bytes = response.body
        ? await readBoundedBytes(response, limit, {
            checkContentLength: true,
            overflowError: () => new ServiceError(413, 'This resource is too large to open.')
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
    return fail('This website redirects too many times.', 502);
  } finally {
    const teardown = completed && !signal.aborted ? dispatcher.close() : dispatcher.destroy();
    await teardown.catch(() => undefined);
  }
}
