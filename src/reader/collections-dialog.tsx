import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { readSelectionRange, readTranslatedLocator } from '../shared/source-link.js';
import type { WordRecord } from '../shared/types.js';
import * as ui from './ui.js';
import { closeDialog, openDialog } from './ui-kit/dialog.js';
import { SvgIcon } from './ui-kit/icon.js';
import { TabPanel, Tabs, type TabItem } from './ui-kit/tabs.js';

type ColTab = 'vocabulary' | 'history';
const ARROW = 'M6 18 18 6M7 6h11v11';
const L = ui.readerLabel;

function emptyHint(hasQuery: boolean, tab: ColTab): string {
  if (hasQuery) {
    return L('No matching entries.', '没有找到符合条件的记录。');
  }
  return tab === 'history'
    ? L('Your lookups appear here.', '你的查词和提问记录会显示在这里。')
    : L('Save words from a selection card.', '在选区卡片中收藏词语后，会显示在这里。');
}

async function openSource(app: ui.ReaderPort, w: WordRecord): Promise<void> {
  if (w.docId) {
    const u = URL.canParse(w.sourceUrl) ? new URL(w.sourceUrl) : undefined;
    const [loc, rng] = [u && readTranslatedLocator(u), u && readSelectionRange(u)];
    await app.navigate(w.docId, w.page, w.anchor, u?.searchParams.get('quote') || w.text, loc, rng);
    closeDialog();
    return;
  }
  const link = ui.safeWeb(w.sourceUrl);
  if (link) {
    window.open(link, '_blank', 'noopener');
  }
}

function CollectionsView({ app, initialTab }: { app: ui.ReaderPort; initialTab: ColTab }) {
  const [tab, setTab] = useState<ColTab>(initialTab);
  const [query, setQuery] = useState('');
  const [rev, setRev] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const tabRefs = useRef<Partial<Record<ColTab, HTMLButtonElement | null>>>({});
  const panelRef = useRef<HTMLDivElement | null>(null);
  const focusRow = useRef<number | null>(null);

  useLayoutEffect(() => {
    const idx = focusRow.current;
    if (idx === null) {
      return;
    }
    focusRow.current = null;
    const rows = panelRef.current?.querySelectorAll<HTMLElement>('.list-row');
    const next = rows?.length ? rows[Math.min(idx, rows.length - 1)] : undefined;
    (next?.querySelector<HTMLElement>('button:last-of-type') ?? tabRefs.current[tab])?.focus({
      preventScroll: true
    });
  }, [rev, tab]);

  const mkTab = (key: ColTab, label: string): TabItem<ColTab> => ({
    key,
    id: `collections-tab-${key}`,
    label,
    controls: 'collections-panel'
  });
  const items = [
    mkTab('vocabulary', L('Vocabulary', '生词')),
    mkTab('history', L('History', '历史'))
  ];
  const q = query.toLowerCase();
  const list = app.state[tab].filter(w =>
    `${w.text} ${w.meaning} ${w.title}`.toLowerCase().includes(q)
  );
  const ph = L('Find a word or passage', '搜索词语或段落');
  const lbl = L('Collection view', '收藏视图');
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      ui.toast(ui.message(e));
    } finally {
      setBusy(null);
    }
  };
  const del = (id: string, idx: number) => () =>
    void run(`d:${id}`, async () => {
      await ui.api('vocab.delete', { id });
      await app.refresh();
      focusRow.current = idx;
      setRev(r => r + 1);
    });
  const onQ = (e: Event) => setQuery((e.currentTarget as HTMLInputElement).value);

  return (
    <>
      <Tabs
        items={items}
        active={tab}
        onChange={setTab}
        ariaLabel={lbl}
        autoFocusActive
        tabRefs={tabRefs}
      />
      <input
        type="search"
        class="search"
        value={query}
        placeholder={ph}
        aria-label={ph}
        onInput={onQ}
      />
      <TabPanel id="collections-panel" labelledBy={`collections-tab-${tab}`} panelRef={panelRef}>
        {!list.length && <p class="hint">{emptyHint(Boolean(query), tab)}</p>}
        {list.map((w, idx) => {
          const go = () => void run(`o:${w.id}`, () => openSource(app, w));
          const offO = busy === `o:${w.id}`;
          const offD = busy === `d:${w.id}`;
          return (
            <div key={w.id} class="list-row">
              <strong>{w.text}</strong>
              {w.meaning && <p>{w.meaning}</p>}
              {!w.meaning && w.context && (
                <details class="selection-counterpart">
                  <summary>{L('Passage context', '上下文')}</summary>
                  <p>{w.context}</p>
                </details>
              )}
              <div class="row">
                <button type="button" class="text-btn" disabled={offO} onClick={go}>
                  <SvgIcon d={ARROW} size={14} />
                  {w.title || L('Open source', '打开出处')}
                </button>
                {tab === 'vocabulary' && (
                  <button type="button" class="subtle" disabled={offD} onClick={del(w.id, idx)}>
                    {ui.removeLabel()}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </TabPanel>
    </>
  );
}

export function collectionsDialog(app: ui.ReaderPort, tab: ColTab = 'vocabulary'): void {
  const title = L('Vocabulary and history', '生词与历史');
  openDialog(title, () => <CollectionsView app={app} initialTab={tab} />);
}
