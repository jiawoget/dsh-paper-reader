import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { expect, type Browser } from '@playwright/test';
import { withHost } from '../host.js';

const LOCAL_API = 'http://127.0.0.1:23119/api';
const CONNECTOR_API = 'http://127.0.0.1:23119/connector/';
const INSTALLED_ZOTERO = path.join(
  process.env.ProgramFiles || 'C:/Program Files',
  'Zotero',
  'zotero.exe'
);
const run = promisify(execFile);

function port23119InUse(): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(23119, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function disposableOwner(profile: string): Promise<number> {
  // INVARIANT: Zotero's launcher may hand off to a second process; verify the actual listener owns our test profile.
  const check = [
    '$owner = (Get-NetTCPConnection -State Listen -LocalPort 23119 -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess',
    'if ($owner) { $target = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $owner)',
    'if ($target.Name -eq "zotero.exe" -and $target.CommandLine -and $target.CommandLine.IndexOf($env:READER_TEST_DISPOSABLE_PROFILE,[StringComparison]::OrdinalIgnoreCase) -ge 0) { Write-Output $owner } }'
  ].join('\n');
  const { stdout } = await run(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', check],
    {
      windowsHide: true,
      env: { ...process.env, READER_TEST_DISPOSABLE_PROFILE: profile }
    }
  );
  const processId = Number(stdout.trim());
  if (!Number.isSafeInteger(processId) || processId <= 1) {
    throw new Error('Zotero is not running from the disposable test profile.');
  }
  return processId;
}

async function seedDisposableZoteroLibrary(headers: Record<string, string>) {
  const empty = await (await fetch(LOCAL_API + '/users/0/items/top', { headers })).json();
  expect(empty, 'The test needs a new empty disposable library.').toEqual([]);
  const rdf =
    '<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" ' +
    'xmlns:bib="http://purl.org/net/biblio#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:z="http://www.zotero.org/namespaces/export#"><bib:Book rdf:about="#fixture"><z:itemType>book</z:itemType>' +
    '<dc:title>Reading desk methods</dc:title></bib:Book><z:Collection rdf:about="#collection"><dc:title>Reading desk tests</dc:title>' +
    '<dcterms:hasPart rdf:resource="#fixture"/></z:Collection></rdf:RDF>';
  const seed = await fetch(CONNECTOR_API + 'import?session=' + randomUUID(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/rdf+xml' },
    body: rdf
  });
  expect(seed.status, 'The disposable library must import its RDF fixture.').toBe(201);
  const collections: { key: string; data: { name: string } }[] = await (
    await fetch(LOCAL_API + '/users/0/collections', { headers })
  ).json();
  const collection = collections.find(c => c.data.name === 'Reading desk tests');
  expect(collection, 'Zotero must import the fixture collection.').toBeTruthy();

  const paperTitle = 'Memory allocation while reading';
  const sessionID = randomUUID();
  const source = 'https://example.org/reading-fixture';
  const citation = await fetch(CONNECTOR_API + 'saveItems', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionID,
      uri: source,
      items: [
        {
          id: 'reader-fixture',
          itemType: 'journalArticle',
          title: paperTitle,
          date: '2023',
          creators: [{ firstName: 'Alex', lastName: 'Reader', creatorType: 'author' }],
          attachments: [],
          url: source
        }
      ]
    })
  });
  expect(citation.status, 'The temporary Zotero library must contain the parent paper.').toBe(201);
  const bytes = Buffer.concat([
    await readFile(new URL('../../../public/assets/pagedattention.pdf', import.meta.url)),
    Buffer.from('\n% native Zotero attachment\n')
  ]);
  const pdf = await fetch(CONNECTOR_API + 'saveAttachment', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/pdf',
      'X-Metadata': JSON.stringify({
        sessionID,
        parentItemID: 'reader-fixture',
        title: 'Full text PDF',
        url: source + '.pdf'
      })
    },
    body: bytes
  });
  expect(pdf.status, 'The PDF must be stored by Zotero itself.').toBe(201);
  const targets: { targets: { id: string; name: string }[] } = await (
    await fetch(CONNECTOR_API + 'getSelectedCollection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    })
  ).json();
  const target = targets.targets.find(option => option.name === 'Reading desk tests');
  expect(target).toBeTruthy();
  const filed = await fetch(CONNECTOR_API + 'updateSession', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionID, target: target!.id })
  });
  expect(filed.status, 'Zotero Connector must file the sample in the temporary collection.').toBe(
    200
  );
  const contents: { data: { title: string } }[] = await (
    await fetch(LOCAL_API + '/users/0/collections/' + collection!.key + '/items/top', { headers })
  ).json();
  expect(
    contents.some(item => item.data.title === paperTitle),
    'Native collection contains the seeded paper.'
  ).toBe(true);
  return {
    collection: collection!,
    paperTitle,
    bytes,
    expectedDocId: 'pdf-' + createHash('sha256').update(bytes).digest('hex')
  };
}

async function verifyNativeZoteroInReader(
  browser: Browser,
  headers: Record<string, string>,
  seeded: Awaited<ReturnType<typeof seedDisposableZoteroLibrary>>,
  write: boolean,
  zoteroVersion: string | null
): Promise<void> {
  await withHost(async host => {
    const context = await browser.newContext({
      locale: 'en-US',
      viewport: { width: 1480, height: 940 }
    });
    try {
      const page = await context.newPage();
      await page.goto(host.authenticatedUrl);
      await page.goto(host.origin + '/api/paper-reader/app/index.html?doc=pagedattention');
      await expect(page.locator('[data-pdf-side="source"] canvas').first()).toBeVisible();
      await expect(page.locator('#loading')).toBeHidden();
      await page.getByRole('button', { name: 'Open library' }).click();
      const libraryDialog = page.getByRole('dialog');
      await libraryDialog.getByRole('tab', { name: 'Zotero', exact: true }).click();
      const row = libraryDialog.getByRole('button', { name: seeded.paperTitle, exact: true });
      await expect(row).toBeVisible();
      await expect(libraryDialog.getByRole('tab', { name: 'Zotero', exact: true })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      const collectionFilter = libraryDialog.getByRole('combobox', { name: 'Collection' });
      await collectionFilter.selectOption(seeded.collection.key);
      await expect(row).toBeVisible();
      const evidence = path.join(host.artifacts, 'reviews', 'web-zotero');
      await mkdir(evidence, { recursive: true });
      await page.screenshot({
        path: path.join(evidence, 'zotero-desktop-library.png'),
        animations: 'disabled'
      });
      await row.click();
      await page.waitForURL(url => url.searchParams.get('doc') === seeded.expectedDocId);
      await expect(page.locator('[data-pdf-side="source"] canvas').first()).toBeVisible();
      const readerPdf = await context.request.get(
        host.origin + '/api/paper-reader/pdf?id=' + seeded.expectedDocId
      );
      expect(
        await readerPdf.body(),
        'The reader must render the exact attachment returned by desktop Zotero.'
      ).toEqual(seeded.bytes);
      await page.screenshot({
        path: path.join(evidence, 'zotero-desktop-pdf.png'),
        animations: 'disabled'
      });

      let doc = 'pagedattention';
      if (!write) {
        const imported = await context.request.post(host.origin + '/api/paper-reader/action', {
          data: {
            op: 'web.import',
            payload: {
              title: 'Reading desk methods',
              url: 'https://example.org/reading-desk-test',
              paragraphs: ['Reader connection test.']
            }
          }
        });
        doc = ((await imported.json()) as { doc: { id: string } }).doc.id;
      }
      await page.goto(host.origin + '/api/paper-reader/app/index.html?doc=' + doc);
      await page.getByRole('button', { name: 'Show notes' }).click();
      const ref = page.getByRole('tab', { name: 'Reference' });
      await ref.click();
      await page.getByRole('button', { name: 'Connection settings' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Zotero connection').selectOption('desktop');
      await dialog.getByRole('button', { name: 'Test Zotero connection' }).click();
      await expect(
        dialog.getByText('Desktop library connected · confirm changes in Zotero')
      ).toBeVisible();
      await dialog.getByRole('button', { name: 'Save connections' }).click();
      await expect(dialog).toBeHidden();
      if (write) {
        await page.getByRole('button', { name: 'Add to library' }).click();
        await page.getByLabel('Reading desk tests').check();
        await page.getByRole('button', { name: 'Save to Zotero' }).click();
        await expect(page.getByRole('button', { name: 'Manage collections' })).toBeVisible({
          timeout: 125_000
        });
      }
      const query = write ? 'PagedAttention' : 'Reading desk methods';
      const endpoint = LOCAL_API + '/users/0/items/top?q=' + encodeURIComponent(query);
      const direct = (await (await fetch(endpoint, { headers })).json()) as {
        key: string;
        data: { title: string; collections: string[]; DOI?: string };
      }[];
      expect(direct).toHaveLength(1);
      if (write) {
        expect(direct[0].data.collections).toEqual([seeded.collection.key]);
        expect(direct[0].data.DOI).toBe('10.1145/3600006.3613165');
      }
      await page.getByRole('searchbox', { name: 'Search Zotero' }).fill(query);
      await page.getByRole('button', { name: 'Find item' }).click();
      await page.getByRole('button', { name: direct[0].data.title, exact: true }).click();
      await page.getByRole('button', { name: 'Link this item' }).click();
      await page.reload();
      await ref.click();
      await page.getByRole('button', { name: 'Test connection', exact: true }).click();
      await page.getByRole('button', { name: 'Manage collections' }).click();
      expect(await page.getByLabel('Reading desk tests').isChecked()).toBe(
        direct[0].data.collections.includes(seeded.collection.key)
      );
      await expect(page.getByRole('link', { name: 'Open in Zotero' })).toHaveAttribute(
        'href',
        'zotero://select/library/items/' + direct[0].key
      );
      if (write) {
        await page.getByRole('button', { name: 'Update Zotero item' }).click();
        await page.getByRole('button', { name: 'Manage collections' }).click();
      }
      expect(await (await fetch(endpoint, { headers })).json()).toHaveLength(1);
      const closeCard = page.getByRole('button', { name: 'Close selection' });
      if (await closeCard.isVisible()) {
        await closeCard.click();
      }
      if (write) {
        const destination = path.join(host.artifacts, 'reviews', 'reading-desk');
        await mkdir(destination, { recursive: true });
        await page.screenshot({
          path: path.join(destination, 'zotero-desktop.png'),
          animations: 'disabled'
        });
      }
      console.log('Verified native Zotero ' + zoteroVersion + ' using an isolated library.');
    } finally {
      await context.close();
    }
  });
}

export async function runNativeDesktopZoteroAcceptance(browser: Browser): Promise<void> {
  const write = process.env.PAPER_READER_LIVE_ZOTERO_DESKTOP === '1';
  if (process.platform !== 'win32' || !existsSync(INSTALLED_ZOTERO) || (await port23119InUse())) {
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), 'reader-zotero-e2e-'));
  const profile = path.join(root, 'profile');
  const library = path.join(root, 'library');
  await Promise.all([mkdir(profile), mkdir(library)]);
  await writeFile(
    path.join(profile, 'user.js'),
    [
      'user_pref("extensions.zotero.dataDir", ' + JSON.stringify(library) + ');',
      'user_pref("extensions.zotero.useDataDir", true);',
      'user_pref("extensions.zotero.httpServer.localAPI.enabled", true);',
      'user_pref("extensions.zotero.sync.autoSync", false);',
      'user_pref("extensions.zotero.firstRun", false);',
      'user_pref("extensions.zotero.firstRun2", false);',
      'user_pref("intl.locale.requested", "en-US");'
    ].join('\n')
  );
  const child = spawn(INSTALLED_ZOTERO, ['-no-remote', '-profile', profile], {
    windowsHide: true,
    stdio: 'ignore'
  });
  let owner: number | undefined;
  try {
    let response: Response | undefined;
    for (let n = 0; n < 150 && !response?.ok; n++) {
      await delay(350);
      response = await fetch(LOCAL_API + '/').catch(() => undefined);
    }
    if (!response?.ok) {
      throw new Error('The disposable Zotero profile did not open.');
    }
    owner = await disposableOwner(profile);
    expect(existsSync(path.join(library, 'zotero.sqlite'))).toBe(true);
    const instance = response.headers.get('Zotero-Server-ID');
    if (!instance) {
      return;
    }
    const headers = {
      'Content-Type': 'application/json',
      'Zotero-Server-ID': instance,
      'Zotero-API-Version': '3'
    };
    const seeded = await seedDisposableZoteroLibrary(headers);
    await verifyNativeZoteroInReader(
      browser,
      headers,
      seeded,
      write,
      response.headers.get('X-Zotero-Version')
    );
  } finally {
    if (owner && (await disposableOwner(profile)) === owner) {
      process.kill(owner);
    } else if (child.exitCode === null) {
      child.kill();
    }
    if (
      path.dirname(root) === os.tmpdir() &&
      path.basename(root).startsWith('reader-zotero-e2e-')
    ) {
      await rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    }
  }
}
