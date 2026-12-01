import { channel } from 'node:diagnostics_channel';
import { appendFileSync } from 'node:fs';
import { Agent, EnvHttpProxyAgent, type Dispatcher } from 'undici';

const output = process.env.PAPER_READER_E2E_PUBLISHER_LOG;
if (!output) {
  throw new Error('The end-to-end publisher log path is missing.');
}
const logFile: string = output;

const tracedHosts = new Set([
  'openstax.org',
  'research.google',
  'storage.googleapis.com',
  'arxiv.org',
  'export.arxiv.org',
  'doi.org',
  'dx.doi.org',
  'api.crossref.org'
]);

function log(raw: string, method: string, accept: string) {
  const url = URL.parse(raw);
  if (!url || !tracedHosts.has(url.hostname)) {
    return;
  }
  appendFileSync(logFile, JSON.stringify({ url: url.href, method, accept }) + '\n');
}

function headerValue(headers: string[] | string, name: string): string {
  const lower = name.toLowerCase();
  if (Array.isArray(headers)) {
    for (let i = 0; i + 1 < headers.length; i += 2) {
      if (String(headers[i]).toLowerCase() === lower) {
        return String(headers[i + 1]);
      }
    }
    return '';
  }
  for (const line of headers.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === lower) {
      return line.slice(colon + 1).trim();
    }
  }
  return '';
}

function withOriginalUrl(
  headers: Dispatcher.DispatchOptions['headers'],
  href: string
): Dispatcher.DispatchOptions['headers'] {
  if (Array.isArray(headers)) {
    return [...headers, 'x-reader-e2e-original-url', href];
  }
  if (headers && Symbol.iterator in headers) {
    const entries: [string, string | string[] | undefined][] = [
      ...headers,
      ['x-reader-e2e-original-url', href]
    ];
    return {
      *[Symbol.iterator]() {
        yield* entries;
      }
    };
  }
  return { ...headers, 'x-reader-e2e-original-url': href };
}

// WHY: Live runs observe requests via diagnostics_channel without replacing transport.
channel('undici:request:create').subscribe(event => {
  const { request } = event as {
    request: { origin: string; path: string; method: string; headers: string[] | string };
  };
  const original = headerValue(request.headers, 'x-reader-e2e-original-url');
  log(
    original || request.origin + request.path,
    request.method,
    headerValue(request.headers, 'accept')
  );
});

const fixtureOrigin = process.env.PAPER_READER_E2E_PUBLISHER_FIXTURE;
if (fixtureOrigin) {
  const fixture = new URL(fixtureOrigin);
  if (fixture.protocol !== 'http:' || fixture.hostname !== '127.0.0.1') {
    throw new Error('The publisher fixture must stay on loopback.');
  }
  const bypass = [process.env.NO_PROXY || process.env.no_proxy, ...tracedHosts]
    .filter(Boolean)
    .join(',');
  process.env.NO_PROXY = process.env.no_proxy = bypass;
  const fixtureAgent = new Agent();
  const baseDispatch = Agent.prototype.dispatch;
  const patchDispatcher = (proto: Pick<Dispatcher, 'dispatch'>) => {
    const original = proto.dispatch;
    proto.dispatch = function (options, handler) {
      if (this !== fixtureAgent && options.origin) {
        const target = URL.parse(options.path, String(options.origin));
        if (
          target &&
          (target.protocol === 'http:' || target.protocol === 'https:') &&
          tracedHosts.has(target.hostname)
        ) {
          // WHY: public-resource still sees the publisher URL and follows its redirects;
          // only the disposable fixture socket bypasses production public-address DNS lookup.
          return baseDispatch.call(
            fixtureAgent,
            {
              ...options,
              origin: fixture.origin,
              headers: withOriginalUrl(options.headers, target.href)
            },
            handler
          );
        }
      }
      return original.call(this, options, handler);
    };
  };
  patchDispatcher(Agent.prototype);
  patchDispatcher(EnvHttpProxyAgent.prototype);
}
