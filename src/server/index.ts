import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { AppError, getErrorCode } from '../shared/errors.js';
import { registerPaperReaderTools, type HostToolsRegistry } from './host-tools.js';
import { recordDiagnostic } from './diagnostics.js';
import { scheduleResourceDiscovery } from './doc-resources-discover.js';
import { fileImportLimit, importLocalFile, resolveImportFilename } from './file-import.js';
import { Library, PDF_LIMIT, fail, isRecord } from './library.js';
import { extractPdfPages } from './pdf-text.js';
import { readBoundedBytes } from './provider-http.js';
import { publicResource } from './public-resource.js';
import { replaceDocPages } from './research-store.js';
import { createServices } from './services.js';
import { ReaderStore } from './reader-store.js';
import { onLoopback, ServiceError } from './service-types.js';
import { createStaticAssetHandler, pdfBytesResponse } from './static-cache.js';

type Method = 'GET' | 'HEAD' | 'POST';
interface HostRoute {
  path: string;
  methods: Method[];
  requestBody: 'buffered' | 'streaming';
  fetch(request: Request): Promise<Response>;
}
interface WebListener {
  getOrigin(): string;
}
interface ReaderHost {
  connection: { fetch: { register(route: HostRoute): unknown } };
  inject(services: ['llm'], setup: (child: { llm: unknown }) => () => void): unknown;
  inject(
    services: ['sessionController'],
    setup: (child: { sessionController: unknown }) => () => void
  ): unknown;
  inject(
    services: ['agentDefaultModel'],
    setup: (child: { agentDefaultModel: unknown }) => () => void
  ): unknown;
  inject(
    services: ['attachments'],
    setup: (child: { attachments: unknown }) => () => void
  ): unknown;
  inject(services: ['tools'], setup: (child: { tools?: HostToolsRegistry }) => () => void): unknown;
  inject(
    services: ['webServer'],
    setup: (child: { webServer: WebListener }) => () => void
  ): unknown;
}
export const name = 'paper-reader';
export const inject = ['connection'];
const builtWeb = fileURLToPath(new URL('../web/', import.meta.url));
const publicDir = existsSync(builtWeb)
  ? builtWeb
  : fileURLToPath(new URL('../../public/', import.meta.url));
const pdfDir = path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.pfb': 'application/octet-stream',
  '.icc': 'application/vnd.iccprofile'
};
const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  });
const metaFromParams = (params: URLSearchParams) => ({
  paperTitle: params.get('paperTitle') ?? undefined,
  authors: params.get('authors') ?? undefined,
  venue: params.get('venue') ?? undefined,
  year: params.get('year') ?? undefined,
  doi: params.get('doi') ?? undefined
});
function localDesktopRequest(req: Request, listener: WebListener | undefined): boolean {
  // DSH's HTTP bridge uses dsh.internal for Request.url. Its authenticated
  // browser carrier forwards Host and Origin and exposes the real bound listener.
  if (!listener) {
    return false;
  }
  const browser = URL.parse(req.headers.get('origin') || '');
  const host = req.headers.get('host');
  if (
    !browser ||
    !host ||
    !['http:', 'https:'].includes(browser.protocol) ||
    !onLoopback(browser)
  ) {
    return false;
  }
  const authority = URL.parse(browser.protocol + '//' + host);
  try {
    const bound = new URL(listener.getOrigin());
    return (
      onLoopback(bound) &&
      browser.protocol === bound.protocol &&
      browser.port === bound.port &&
      browser.host === authority?.host
    );
  } catch {
    return false;
  }
}
const boundedBody = (request: Request, limit: number): Promise<Buffer> =>
  readBoundedBytes(request, limit, {
    checkContentLength: true,
    emptyError: () => new ServiceError(400, 'The request body is empty.', 'INVALID_INPUT'),
    overflowError: () =>
      new ServiceError(413, 'The file exceeds the size limit.', 'RESOURCE_TOO_LARGE')
  });

function errorEnvelope(error: unknown, includeStatus = false): Record<string, unknown> {
  let message = 'The request failed.';
  if (error instanceof SyntaxError) {
    message = 'Invalid request format.';
  } else if (error instanceof Error) {
    message = error.message;
  }
  const code = error instanceof SyntaxError ? 'INVALID_INPUT' : getErrorCode(error);
  const diagnostic = error instanceof AppError ? error.diagnostic : undefined;
  const data = error instanceof AppError ? error.data : undefined;
  const status = includeStatus && error instanceof AppError ? error.status : undefined;
  return {
    error: message,
    ...(status !== undefined ? { status } : {}),
    ...(code ? { code } : {}),
    ...(diagnostic !== undefined ? { diagnostic } : {}),
    ...(data !== undefined ? { data } : {})
  };
}

export function apply(ctx: ReaderHost): void {
  const root =
    process.env.PAPER_READER_HOME ||
    path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'paper-reader');
  const store = new ReaderStore(root);
  const library = new Library(root, publicResource, undefined, store);
  const models: {
    llm?: unknown;
    attachments?: unknown;
    sessionController?: unknown;
    agentDefaultModel?: unknown;
  } = {};
  let listener: WebListener | undefined;
  ctx.inject(['webServer'], child => {
    const current = child.webServer;
    listener = current;
    return () => {
      if (listener === current) {
        listener = undefined;
      }
    };
  });
  ctx.inject(['llm'], child => {
    const provider = child.llm;
    models.llm = provider;
    return () => {
      if (models.llm === provider) {
        delete models.llm;
      }
    };
  });
  ctx.inject(['sessionController'], child => {
    const controller = (models.sessionController = child.sessionController);
    return () => {
      if (models.sessionController === controller) {
        delete models.sessionController;
      }
    };
  });
  ctx.inject(['agentDefaultModel'], child => {
    const defaults = (models.agentDefaultModel = child.agentDefaultModel);
    return () => {
      if (models.agentDefaultModel === defaults) {
        delete models.agentDefaultModel;
      }
    };
  });
  ctx.inject(['attachments'], child => {
    const store = child.attachments;
    models.attachments = store;
    return () => {
      if (models.attachments === store) {
        delete models.attachments;
      }
    };
  });
  const resourceDeps = { root, library, store, readResource: publicResource };
  const service = createServices({
    root,
    ctx: models,
    library,
    store,
    readResource: publicResource,
    autoDiscover: true
  });
  registerPaperReaderTools(ctx, { root, library });
  const route = (
    suffix: string,
    methods: Method[],
    fetch: HostRoute['fetch'],
    requestBody: HostRoute['requestBody'] = 'buffered'
  ) =>
    ctx.connection.fetch.register({
      path: '/api/paper-reader/' + suffix,
      methods,
      requestBody,
      async fetch(request) {
        try {
          return await fetch(request);
        } catch (error: unknown) {
          const explicitStatus =
            isRecord(error) &&
            typeof error.status === 'number' &&
            error.status >= 400 &&
            error.status <= 599
              ? error.status
              : undefined;
          const status = explicitStatus ?? 400;
          if (status >= 500 || (explicitStatus === undefined && !(error instanceof SyntaxError))) {
            recordDiagnostic('http', error, suffix);
          }
          return json(errorEnvelope(error), status);
        }
      }
    });
  const asset = (url: string, file: string) =>
    route(
      url,
      ['GET', 'HEAD'],
      createStaticAssetHandler(
        url,
        file,
        mimeTypes[path.extname(file)] ?? 'application/octet-stream'
      )
    );
  function assets(url: string, dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        assets(url + entry.name + '/', file);
      } else if (entry.isFile() && Object.hasOwn(mimeTypes, path.extname(entry.name))) {
        asset(url + entry.name, file);
      }
    }
  }
  assets('app/', publicDir);
  for (const file of ['pdf.mjs', 'pdf.worker.mjs', 'pdf.renderer.mjs']) {
    asset('vendor/' + file, path.join(pdfDir, 'build', file));
  }
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    assets('vendor/' + dir + '/', path.join(pdfDir, dir));
  }
  route('pdf', ['GET', 'HEAD'], async req =>
    pdfBytesResponse(req, await library.bytes(new URL(req.url).searchParams.get('id')))
  );
  route('article-image', ['GET'], async req => {
    const params = new URL(req.url).searchParams;
    const page = params.get('page');
    const resource = await library.articleImage(
      params.get('doc'),
      params.get('anchor'),
      url => publicResource(url, 'image'),
      page === null ? undefined : Number(page)
    );
    return new Response(new Uint8Array(resource.bytes), {
      headers: {
        'content-type': resource.type,
        'cache-control': 'private, max-age=86400',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'"
      }
    });
  });
  route(
    'import-pdf',
    ['POST'],
    async req => {
      if (req.headers.get('content-type')?.split(';')[0] !== 'application/pdf') {
        fail('Choose a PDF file.', 415, 'PDF_INVALID');
      }
      const params = new URL(req.url).searchParams;
      const bytes = await boundedBody(req, PDF_LIMIT);
      const doc = await library.importPdf(
        params.get('title') || 'Document.pdf',
        bytes,
        params.get('url') ?? undefined,
        metaFromParams(params)
      );
      try {
        const pages = await extractPdfPages(bytes);
        if (pages.length && library.hasSync(doc.id)) {
          store.withDb(true, db => replaceDocPages(db, doc.id, pages));
        }
      } catch (error) {
        recordDiagnostic('pdf-index', error, 'import-pdf');
      }
      scheduleResourceDiscovery(resourceDeps, doc, true);
      return json({ doc });
    },
    'streaming'
  );
  route(
    'import-file',
    ['POST'],
    async req => {
      const params = new URL(req.url).searchParams;
      const filename = resolveImportFilename(req.headers, params);
      const contentType = req.headers.get('content-type') ?? undefined;
      const limit = fileImportLimit(filename, contentType);
      const bytes = await boundedBody(req, limit);
      const opened = await importLocalFile(
        { library, store },
        {
          filename,
          bytes,
          contentType,
          url: params.get('url') ?? undefined,
          refreshedCopy: params.get('copy') === 'refreshed',
          meta: metaFromParams(params)
        }
      );
      scheduleResourceDiscovery(resourceDeps, opened.doc, true);
      return json(opened);
    },
    'streaming'
  );
  route(
    'attach-pdf',
    ['POST'],
    async req => {
      if (req.headers.get('content-type')?.split(';')[0] !== 'application/pdf') {
        fail('Choose a PDF file.', 415, 'PDF_INVALID');
      }
      const id = new URL(req.url).searchParams.get('id');
      const { doc, pages } = await library.attachPdf(id, await boundedBody(req, PDF_LIMIT));
      if (pages.length && library.hasSync(doc.id)) {
        store.withDb(true, db => replaceDocPages(db, doc.id, pages));
      }
      return json({ doc, pages: pages.length });
    },
    'streaming'
  );
  route(
    'action',
    ['POST'],
    async req => {
      if (req.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        fail('A JSON request is required.', 415, 'INVALID_INPUT');
      }
      const body: unknown = JSON.parse((await boundedBody(req, 5 * 1024 * 1024)).toString('utf8'));
      if (!isRecord(body) || typeof body.op !== 'string') {
        fail('The operation name is missing.', 400, 'INVALID_INPUT');
      }
      const input = body.payload ?? {};
      if (!isRecord(input)) {
        fail('Invalid operation parameters.', 400, 'INVALID_INPUT');
      }
      switch (body.op) {
        case 'notebook.get':
        case 'notebook.write': {
          const book = await service(body.op, input);
          return json({
            ...book,
            desktopOpenAvailable: book.desktopOpenAvailable && localDesktopRequest(req, listener)
          });
        }
        case 'notebook.open': {
          if (!localDesktopRequest(req, listener)) {
            fail('Use the notebook link to open Obsidian on this device.', 403);
          }
          return json(await service(body.op, input));
        }
        case 'ai':
        case 'chat.ask':
        case 'library.chat':
        case 'review.screen':
        case 'review.extract':
        case 'deepSearch.run': {
          const op = body.op;
          const structured = op === 'deepSearch.run';
          if (req.headers.get('accept')?.includes('application/x-ndjson')) {
            const encoder = new TextEncoder();
            const controller = new AbortController();
            const abort = () => controller.abort();
            let closed = false;
            req.signal.addEventListener('abort', abort, { once: true });
            if (req.signal.aborted) {
              abort();
            }
            const stream = new ReadableStream<Uint8Array>({
              start(sink) {
                const closeSink = () => {
                  if (!closed) {
                    closed = true;
                    try {
                      sink.close();
                    } catch {}
                  }
                };
                const sendLine = (value: unknown) => {
                  if (!closed && !controller.signal.aborted) {
                    try {
                      sink.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
                    } catch {
                      closed = true;
                      abort();
                    }
                  }
                };
                void service(op, input, {
                  signal: controller.signal,
                  onDelta: delta => {
                    if (structured) {
                      try {
                        sendLine(JSON.parse(delta));
                      } catch {}
                    } else {
                      sendLine({ delta });
                    }
                  }
                })
                  .then(
                    result => {
                      sendLine(structured ? { type: 'result', result } : result);
                      closeSink();
                    },
                    error => {
                      if (!closed && !controller.signal.aborted) {
                        sendLine(errorEnvelope(error, true));
                      }
                      closeSink();
                    }
                  )
                  .finally(() => req.signal.removeEventListener('abort', abort));
              },
              cancel() {
                closed = true;
                abort();
              }
            });
            return new Response(stream, {
              headers: {
                'content-type': 'application/x-ndjson; charset=utf-8',
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff'
              }
            });
          }
          return json(await service(op, input, { signal: req.signal }));
        }
        default:
          return json(await service(body.op, input, { signal: req.signal }));
      }
    },
    'streaming'
  );
}
