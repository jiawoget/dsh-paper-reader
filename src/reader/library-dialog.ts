import { h } from 'preact';
import { LibraryDialogShell, type LibrarySource } from './library/LibraryDialogShell.js';
import { readerLabel as t, type ReaderPort } from './ui.js';
import { openDialog } from './ui-kit/dialog.js';
import type { ZoteroBrowsePosition } from './library/zotero-controller.js';

let lastSource: LibrarySource | undefined;
let connection = '';
let position: ZoteroBrowsePosition = { query: '', collection: '' };

export async function libraryDialog(app: ReaderPort, initialSource?: LibrarySource): Promise<void> {
  const settings = app.state.settings;
  const current = [settings.zoteroMode, settings.zoteroLibraryType, settings.zoteroLibraryId].join(
    '/'
  );
  if (current !== connection) {
    position = { query: '', collection: '' };
    lastSource = undefined;
    connection = current;
  }
  const zoteroReady =
    Boolean(settings.zoteroLibraryId) || localStorage.getItem('reader.zotero-connected') === '1';
  const startSource: LibrarySource =
    initialSource ?? lastSource ?? (zoteroReady ? 'zotero' : 'device');
  lastSource = startSource;
  openDialog(t('Library', '资料库'), () =>
    h(LibraryDialogShell, {
      app,
      initialSource: startSource,
      position,
      onSourceChange: source => {
        lastSource = source;
      },
      onReopenZotero: () => {
        void libraryDialog(app, 'zotero');
      }
    })
  );
}
