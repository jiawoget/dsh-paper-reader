import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createHttpServer, type RequestOptions } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect as netConnect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { publicResource } from '../src/server/public-resource.js';

const PROXY_KEYS = [
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'NO_PROXY',
  'no_proxy'
] as const;

async function withProxyEnv(
  overrides: Partial<Record<(typeof PROXY_KEYS)[number], string>>,
  fn: () => Promise<void>
): Promise<void> {
  const saved = new Map<string, string | undefined>(PROXY_KEYS.map(k => [k, process.env[k]]));
  for (const k of PROXY_KEYS) {
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined) {
      process.env[k] = v;
    }
  }
  try {
    await fn();
  } finally {
    for (const k of PROXY_KEYS) {
      const prev = saved.get(k);
      if (prev === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = prev;
      }
    }
  }
}

async function createSelfSignedCert(): Promise<{ key: Buffer; cert: Buffer }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-proxy-cert-'));
  try {
    const keyPath = path.join(dir, 'key.pem');
    const certPath = path.join(dir, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=article.example',
        '-addext',
        'subjectAltName=DNS:article.example,DNS:redirect.example,DNS:sub.article.example'
      ],
      { stdio: 'ignore' }
    );
    return { key: await readFile(keyPath), cert: await readFile(certPath) };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

const localLookup: RequestOptions['lookup'] = (_host, options, cb) => {
  if (options.all) {
    cb(null, [{ address: '127.0.0.1', family: 4 }]);
  } else {
    cb(null, '127.0.0.1', 4);
  }
};

async function startProxyFixture(t: test.TestContext) {
  const tlsCreds = await createSelfSignedCert();
  const directServer = createHttpServer((req, res) => {
    if (req.url === '/gzip') {
      res
        .writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-encoding': 'gzip'
        })
        .end(gzipSync('<article>direct-gzip</article>'));
      return;
    }
    if (req.url === '/gzip-bomb') {
      const bomb = gzipSync('[' + '1,'.repeat(600_000) + '1]');
      res
        .writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'content-length': String(bomb.byteLength)
        })
        .end(bomb);
      return;
    }
    if (req.url === '/oversize') {
      res
        .writeHead(200, {
          'content-type': 'application/json',
          'content-length': String(2 * 1024 * 1024)
        })
        .end();
      return;
    }
    res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(`<article>direct:${req.url}</article>`);
  });
  const httpsServer = createHttpsServer(tlsCreds, (req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'https://redirect.example/landed' }).end();
      return;
    }
    if (req.url === '/slow') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('<p>partial');
      return;
    }
    res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(`<article>tls:${req.headers.host}${req.url}</article>`);
  });
  const httpReqs: { url?: string; auth?: string }[] = [];
  const connectReqs: { target?: string; auth?: string }[] = [];
  let openTunnels = 0;
  let directPort = 0;
  let httpsPort = 0;
  const proxyServer = createHttpServer((req, res) => {
    httpReqs.push({ url: req.url, auth: req.headers['proxy-authorization'] });
    if (req.url === 'http://article.example/start') {
      res.writeHead(302, { location: '/final' }).end();
      return;
    }
    if (req.url === 'http://article.example/evil-redirect') {
      res.writeHead(302, { location: `http://127.0.0.1:${directPort}/secret` }).end();
      return;
    }
    if (req.url === 'http://article.example/to-direct') {
      res.writeHead(302, { location: `http://direct.example:${directPort}/pinned` }).end();
      return;
    }
    if (req.url === 'http://article.example/to-https') {
      res.writeHead(302, { location: `https://redirect.example:${httpsPort}/landed` }).end();
      return;
    }
    res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(`<article>proxied:${req.url}</article>`);
  });
  proxyServer.on('connect', (req, clientSocket, head) => {
    connectReqs.push({ target: req.url, auth: req.headers['proxy-authorization'] });
    if (req.url === 'deny.example:443') {
      clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      clientSocket.end();
      return;
    }
    openTunnels++;
    const upstream = netConnect(httpsPort, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) {
        upstream.write(head);
      }
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    const closeBoth = () => {
      upstream.destroy();
      clientSocket.destroy();
    };
    upstream.once('close', () => clientSocket.resume());
    clientSocket.once('close', () => {
      openTunnels--;
      upstream.destroy();
    });
    upstream.once('error', closeBoth);
    clientSocket.once('error', closeBoth);
  });
  await Promise.all(
    [directServer, httpsServer, proxyServer].map(
      s => new Promise<void>(r => s.listen(0, '127.0.0.1', r))
    )
  );
  directPort = (directServer.address() as AddressInfo).port;
  httpsPort = (httpsServer.address() as AddressInfo).port;
  const proxyPort = (proxyServer.address() as AddressInfo).port;
  t.after(() => {
    for (const s of [directServer, httpsServer, proxyServer]) {
      s.close();
      s.closeAllConnections();
    }
  });
  return {
    tlsCreds,
    directPort,
    httpsPort,
    proxyPort,
    httpReqs,
    connectReqs,
    getOpenTunnels: () => openTunnels
  };
}

test('publicResource honors NO_PROXY rules, scheme-less proxies, and ignored non-HTTP schemes', async t => {
  const fx = await startProxyFixture(t);
  const proxyUrl = `http://127.0.0.1:${fx.proxyPort}`;

  for (const [target, noProxy] of [
    [`http://article.example:${fx.directPort}/bypass`, '*'],
    [`http://article.example:${fx.directPort}/bypass`, 'ARTICLE.EXAMPLE'],
    [`http://article.example:${fx.directPort}/bypass`, 'article.example'],
    [`http://article.example:${fx.directPort}/bypass`, '.article.example'],
    [`http://sub.article.example:${fx.directPort}/bypass`, 'article.example'],
    [`http://sub.article.example:${fx.directPort}/bypass`, '.article.example'],
    [`http://article.example:${fx.directPort}/bypass`, `article.example:${fx.directPort}`]
  ]) {
    fx.httpReqs.length = 0;
    await withProxyEnv({ HTTP_PROXY: proxyUrl, NO_PROXY: noProxy }, async () => {
      const res = await publicResource(target, 'document', { lookup: localLookup });
      assert.equal(res.bytes.toString('utf8'), '<article>direct:/bypass</article>');
      assert.equal(fx.httpReqs.length, 0, `${target} / ${noProxy}`);
    });
  }

  for (const [target, noProxy] of [
    [`http://evil-article.example:${fx.directPort}/must-proxy`, '.article.example'],
    [`http://article.example:${fx.directPort}/must-proxy`, 'article.example:443']
  ]) {
    fx.httpReqs.length = 0;
    await withProxyEnv({ HTTP_PROXY: proxyUrl, NO_PROXY: noProxy }, async () => {
      const res = await publicResource(target, 'document', { lookup: localLookup });
      assert.equal(res.bytes.toString('utf8'), `<article>proxied:${target}</article>`);
      assert.equal(fx.httpReqs.length, 1, `${target} / ${noProxy}`);
    });
  }

  fx.httpReqs.length = 0;
  fx.connectReqs.length = 0;
  await withProxyEnv({ HTTPS_PROXY: proxyUrl }, async () => {
    const res = await publicResource(
      `http://article.example:${fx.directPort}/http-only`,
      'document',
      {
        lookup: localLookup
      }
    );
    assert.equal(res.bytes.toString('utf8'), '<article>direct:/http-only</article>');
    assert.equal(fx.httpReqs.length, 0);
    assert.equal(fx.connectReqs.length, 0);
  });

  fx.connectReqs.length = 0;
  await withProxyEnv({ https_proxy: `127.0.0.1:${fx.proxyPort}` }, async () => {
    const res = await publicResource('https://article.example/schemeless', 'document', {
      ca: fx.tlsCreds.cert
    });
    assert.equal(res.bytes.toString('utf8'), '<article>tls:article.example/schemeless</article>');
    assert.deepEqual(
      fx.connectReqs.map(r => r.target),
      ['article.example:443']
    );
  });

  fx.httpReqs.length = 0;
  fx.connectReqs.length = 0;
  await withProxyEnv(
    {
      HTTP_PROXY: `socks5://127.0.0.1:${fx.proxyPort}`,
      HTTPS_PROXY: `socks5://127.0.0.1:${fx.proxyPort}`
    },
    async () => {
      const httpRes = await publicResource(
        `http://article.example:${fx.directPort}/ignore-socks`,
        'document',
        { lookup: localLookup }
      );
      assert.equal(httpRes.bytes.toString('utf8'), '<article>direct:/ignore-socks</article>');
      const httpsRes = await publicResource(
        `https://article.example:${fx.httpsPort}/ignore-socks`,
        'document',
        { lookup: localLookup, ca: fx.tlsCreds.cert }
      );
      assert.equal(
        httpsRes.bytes.toString('utf8'),
        `<article>tls:article.example:${fx.httpsPort}/ignore-socks</article>`
      );
      assert.equal(fx.httpReqs.length, 0);
      assert.equal(fx.connectReqs.length, 0);
    }
  );
});

test('publicResource supports direct fetch, HTTP_PROXY auth, HTTPS_PROXY CONNECT tunnel, redirects, abort cleanup, and SSRF protection', async t => {
  const fx = await startProxyFixture(t);

  await withProxyEnv({}, async () => {
    const plain = await publicResource(
      `http://article.example:${fx.directPort}/plain`,
      'document',
      {
        lookup: localLookup
      }
    );
    assert.equal(plain.bytes.toString('utf8'), '<article>direct:/plain</article>');
    const gzipped = await publicResource(
      `http://article.example:${fx.directPort}/gzip`,
      'document',
      {
        lookup: localLookup
      }
    );
    assert.equal(gzipped.bytes.toString('utf8'), '<article>direct-gzip</article>');
    await assert.rejects(
      publicResource(`http://article.example:${fx.directPort}/oversize`, 'json', {
        lookup: localLookup
      }),
      err => err instanceof Error && 'status' in err && err.status === 413
    );
  });

  fx.httpReqs.length = 0;
  await withProxyEnv(
    { HTTP_PROXY: `http://alice%40lab:s%3Aecret@127.0.0.1:${fx.proxyPort}` },
    async () => {
      const res = await publicResource('http://article.example/start', 'document');
      assert.equal(res.url.href, 'http://article.example/final');
      assert.equal(
        res.bytes.toString('utf8'),
        '<article>proxied:http://article.example/final</article>'
      );
      assert.deepEqual(
        fx.httpReqs.map(r => r.url),
        ['http://article.example/start', 'http://article.example/final']
      );
      assert.equal(
        fx.httpReqs[0].auth,
        'Basic ' + Buffer.from('alice@lab:s:ecret').toString('base64')
      );
    }
  );

  fx.connectReqs.length = 0;
  await withProxyEnv({ HTTPS_PROXY: `http://bob:pw@127.0.0.1:${fx.proxyPort}` }, async () => {
    const res = await publicResource('https://article.example/redirect', 'document', {
      ca: fx.tlsCreds.cert
    });
    assert.equal(res.url.href, 'https://redirect.example/landed');
    assert.equal(res.bytes.toString('utf8'), '<article>tls:redirect.example/landed</article>');
    assert.deepEqual(
      fx.connectReqs.map(r => r.target),
      ['article.example:443', 'redirect.example:443']
    );
    assert.equal(fx.connectReqs[0].auth, 'Basic ' + Buffer.from('bob:pw').toString('base64'));
    await assert.rejects(
      publicResource('https://deny.example/doc', 'document', { ca: fx.tlsCreds.cert }),
      /could not be reached/
    );
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 60);
    await assert.rejects(
      publicResource('https://article.example/slow', 'document', {
        ca: fx.tlsCreds.cert,
        signal: controller.signal
      })
    );
    for (let i = 0; i < 25 && fx.getOpenTunnels() > 0; i++) {
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(fx.getOpenTunnels(), 0);
  });

  fx.httpReqs.length = 0;
  fx.connectReqs.length = 0;
  await withProxyEnv(
    {
      HTTP_PROXY: `http://127.0.0.1:${fx.proxyPort}`,
      HTTPS_PROXY: `http://127.0.0.1:${fx.proxyPort}`
    },
    async () => {
      for (const blocked of [
        `http://127.0.0.1:${fx.directPort}/`,
        'https://localhost/secret',
        'http://10.0.0.1/meta',
        'http://foo.local/admin',
        'http://[::1]/'
      ]) {
        await assert.rejects(publicResource(blocked, 'document'), /public/);
      }
      assert.equal(fx.httpReqs.length, 0);
      assert.equal(fx.connectReqs.length, 0);
      await assert.rejects(
        publicResource('http://article.example/evil-redirect', 'document'),
        /public/
      );
      assert.equal(fx.httpReqs.length, 1);
    }
  );
});

test('publicResource guards malformed proxy credentials, isolates HTTP_PROXY from HTTPS, blocks gzip bombs, and pins DNS on proxy-to-direct redirects', async t => {
  const fx = await startProxyFixture(t);
  const proxyUrl = `http://127.0.0.1:${fx.proxyPort}`;

  for (const [proxy, expectedCreds] of [
    [`http://alice:100%@127.0.0.1:${fx.proxyPort}`, 'alice:100%'],
    [`http://alice%ZZ:p%FFss@127.0.0.1:${fx.proxyPort}`, 'alice%ZZ:p%FFss']
  ]) {
    fx.httpReqs.length = 0;
    await withProxyEnv({ HTTP_PROXY: proxy }, async () => {
      const res = await publicResource('http://article.example/raw-percent', 'document');
      assert.equal(
        res.bytes.toString('utf8'),
        '<article>proxied:http://article.example/raw-percent</article>'
      );
      assert.equal(fx.httpReqs[0].auth, 'Basic ' + Buffer.from(expectedCreds).toString('base64'));
    });
  }

  for (const env of [
    { HTTP_PROXY: proxyUrl },
    { HTTP_PROXY: proxyUrl, HTTPS_PROXY: `socks5://127.0.0.1:${fx.proxyPort}` }
  ]) {
    fx.httpReqs.length = 0;
    fx.connectReqs.length = 0;
    await withProxyEnv(env, async () => {
      const direct = await publicResource(
        `https://article.example:${fx.httpsPort}/https-direct`,
        'document',
        { lookup: localLookup, ca: fx.tlsCreds.cert }
      );
      assert.equal(
        direct.bytes.toString('utf8'),
        `<article>tls:article.example:${fx.httpsPort}/https-direct</article>`
      );
      assert.equal(fx.httpReqs.length, 0);
      assert.equal(fx.connectReqs.length, 0);
      const hop = await publicResource('http://article.example/to-https', 'document', {
        lookup: localLookup,
        ca: fx.tlsCreds.cert
      });
      assert.equal(
        hop.bytes.toString('utf8'),
        `<article>tls:redirect.example:${fx.httpsPort}/landed</article>`
      );
      assert.equal(fx.httpReqs.length, 1);
      assert.equal(fx.connectReqs.length, 0);
    });
  }

  await withProxyEnv({}, async () => {
    await assert.rejects(
      publicResource(`http://article.example:${fx.directPort}/gzip-bomb`, 'json', {
        lookup: localLookup
      }),
      err => err instanceof Error && 'status' in err && err.status === 413
    );
  });

  const lookedUp: string[] = [];
  const trackingLookup: RequestOptions['lookup'] = (host, options, cb) => {
    lookedUp.push(host);
    localLookup(host, options, cb);
  };
  fx.httpReqs.length = 0;
  await withProxyEnv({ HTTP_PROXY: proxyUrl, NO_PROXY: 'direct.example' }, async () => {
    const res = await publicResource('http://article.example/to-direct', 'document', {
      lookup: trackingLookup
    });
    assert.equal(res.bytes.toString('utf8'), '<article>direct:/pinned</article>');
    assert.deepEqual(
      fx.httpReqs.map(r => r.url),
      ['http://article.example/to-direct']
    );
    assert.deepEqual(lookedUp, ['direct.example']);
  });
});
