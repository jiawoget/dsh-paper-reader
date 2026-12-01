import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Collection, ZoteroItem } from '../shared/types.js';
import type { RefZotProps } from './reference-export.js';
import { settingsDialog } from './settings-dialog.js';
import * as ui from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';

type Icon = keyof typeof I;
type Fn = () => void;
type Btn = (k: string, t: string, fn: Fn, cls?: string, ic?: Icon, dis?: boolean) => JSX.Element;
type Ref = { alive: boolean; st: string; empty: boolean; seq: number; save?: Promise<void> };
type Conn = { ok: boolean | null; text: string; ro: boolean };
type Editor = {
  item?: ZoteroItem;
  cols: Collection[];
  init: ReadonlySet<string>;
  picked: ReadonlySet<string>;
  msg: string;
};

const L = ui.readerLabel;
const I = ui.GLYPH_PATHS;
const CARD = 'zotero-connection border border-line bg-surface-sunken rounded-sm p-3 mt-2 mb-3';
const BTN = 'btn px-2 py-1 text-xs mobile:min-w-11 mobile:min-h-11 mobile:h-11';

function ZoteroEditor(p: {
  ed: Editor;
  ro: boolean;
  b: Btn;
  link: (it: ZoteroItem) => void;
  toggle: (k: string, on: boolean) => void;
  save: Fn;
}) {
  const { ed, ro, b, link, toggle, save } = p;
  const { item, cols, init, picked, msg } = ed;
  const hd = item
    ? L(`Collections for ${item.title}`, `所属分类 · ${item.title}`)
    : L('Choose collections', '选择分类');
  const sv = item
    ? L('Update Zotero item', '更新 Zotero 条目')
    : L('Save to Zotero', '保存到 Zotero');
  const roMsg = L(
    'This connection can read and link items. Enable write access to change collections.',
    '当前连接仅支持读取与关联。如需修改分类，请开启写入权限。'
  );
  const noCol = L(
    'Saving without a collection adds the item to your library.',
    '不选择分类时，条目会直接保存到资料库根目录。'
  );
  return (
    <div>
      <div class="section-title">{hd}</div>
      {item && b('link', L('Link this item', '关联此条目'), () => link(item), 'btn', 'note')}
      {cols.map(c => (
        <label key={c.key} class="check-row">
          <input
            type="checkbox"
            checked={picked.has(c.key)}
            disabled={init.has(c.key) || ro}
            onChange={e => toggle(c.key, (e.currentTarget as HTMLInputElement).checked)}
          />
          {c.name}
        </label>
      ))}
      {ro && <p class="hint">{roMsg}</p>}
      {!ro && !cols.length && <p class="hint">{noCol}</p>}
      {!ro && b('save', sv, save, 'btn primary', 'check')}
      {!ro && (
        <p class="hint" role="status">
          {msg}
        </p>
      )}
    </div>
  );
}

export function ReferenceZotero({ app, doc, zotero, zotWait }: RefZotProps) {
  const { zoteroMode, zoteroLibraryType, zoteroLibraryId, hasZoteroKey } = app.state.settings;
  const desktop = zoteroMode === 'desktop';
  const cfg = desktop || Boolean(zoteroLibraryId);
  const legKey = `reader.zotero.${zoteroLibraryType}:${zoteroLibraryId}:${doc.id}`;
  const uncfg = L(
    'Connect a Zotero library to find references and manage their collections.',
    '连接 Zotero 资料库后，可查找文献条目并管理所属分类。'
  );

  const initConn: Conn = { ok: null, text: cfg ? '' : uncfg, ro: !desktop && !hasZoteroKey };
  const [conn, setConn] = useState(initConn);
  const [sum, setSum] = useState<ZoteroItem | string | null | undefined>(undefined);
  const [query, setQuery] = useState(() => doc.title.replace(/\.pdf$/i, ''));
  const [found, setFound] = useState<ZoteroItem[] | null>(null);
  const [ed, setEd] = useState<Editor | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const r = useRef<Ref>({ alive: true, st: conn.text, empty: true, seq: 0 });
  Object.assign(r.current, { st: conn.text, empty: sum === undefined });

  const onDoc = () => r.current.alive && app.doc.id === doc.id;
  const settle = (item: ZoteroItem | null) => {
    zotero.value = item;
    zotWait.current.settled = true;
  };
  const run = (key: string, fn: () => Promise<void>, onErr?: (e: unknown) => void) => {
    setBusy(key);
    return fn()
      .catch(e => (onErr ? onErr(e) : ui.toast(ui.message(e))))
      .finally(() => setBusy(c => (c === key ? null : c)));
  };
  const act = (key: string, fn: () => Promise<void>) => () => void run(key, fn);
  const showErr = (e: unknown) => {
    settle(null);
    const detail = ui.message(e);
    if (r.current.alive && detail !== r.current.st) {
      setSum(detail);
    }
  };
  const restore = async (clear = false) => {
    if (clear) {
      setFound(null);
      setEd(null);
    }
    const oldKey = desktop ? null : localStorage.getItem(legKey);
    const { item } = await ui.api('zotero.get', { docId: doc.id, key: oldKey || undefined });
    if (onDoc()) {
      settle(item);
      setSum(item);
      if (item && oldKey) {
        localStorage.removeItem(legKey);
      }
    }
  };
  const test = async (auto: boolean): Promise<boolean> => {
    setConn(c => ({ ...c, text: L('Checking library access…', '正在检查资料库连接…') }));
    try {
      const res = await ui.api('zotero.status', {});
      if (!r.current.alive) {
        return false;
      }
      setConn({ ok: res.connected, text: ui.zoteroStatusText(res), ro: res.access === 'read' });
      if (auto && res.connected && cfg && !zotero.peek() && r.current.empty) {
        zotWait.current = { settled: false, pending: restore().catch(showErr) };
      }
      return res.connected;
    } catch (e) {
      setConn(c => ({ ...c, ok: false, text: ui.message(e) }));
      return false;
    }
  };
  const choose = async (picked?: ZoteroItem) => {
    const mySeq = ++r.current.seq;
    // INVARIANT: Wait for any in-flight Zotero save so its editor cleanup cannot wipe a newly opened collection picker.
    if (r.current.save) {
      await r.current.save;
    }
    if (mySeq !== r.current.seq || !onDoc()) {
      return;
    }
    const lk = zotero.peek();
    const item = (!picked && lk) || (picked && lk?.key === picked.key) ? lk : picked;
    const { collections: cols } = await ui.api('zotero.collections', {});
    if (mySeq === r.current.seq && onDoc()) {
      const init = new Set(item?.collections || []);
      setEd({ item, cols, init, picked: new Set(init), msg: '' });
    }
  };
  const onLink = (item: ZoteroItem) =>
    void run('link', async () => {
      settle((await ui.api('zotero.link', { docId: doc.id, key: item.key })).item);
      await restore(true);
      ui.toast(L('Linked to this paper.', '已关联到本文档。'));
    });
  const onSave = () => {
    if (!ed || r.current.save) {
      return;
    }
    const edMsg = (msg: string) => setEd(c => (c ? { ...c, msg } : c));
    edMsg(
      desktop
        ? L('Saving… Check Zotero for an approval dialog.', '正在保存…请在 Zotero 中确认授权弹窗。')
        : L('Saving…', '正在保存…')
    );
    const saveItem = async () => {
      await ui.api('zotero.save', {
        docId: doc.id,
        key: ed.item?.key,
        title: doc.paperTitle || doc.title,
        url: doc.url,
        doi: doc.doi,
        collections: [...ed.picked]
      });
      await restore(true);
      await test(false);
      ui.toast(L('Saved to your Zotero library.', '已保存到 Zotero 资料库。'));
    };
    const task = run('save', saveItem, e => edMsg(ui.message(e)));
    r.current.save = task.finally(() => void (r.current.save = undefined));
  };
  const onToggle = (k: string, on: boolean) =>
    setEd(c =>
      c ? { ...c, picked: new Set(on ? [...c.picked, k] : [...c.picked].filter(x => x !== k)) } : c
    );

  useEffect(() => {
    r.current.alive = true;
    if (cfg) {
      const boot = async () => {
        if (await test(false)) {
          await restore().catch(showErr);
        } else if (r.current.alive) {
          settle(null);
          setSum(undefined);
        }
      };
      zotWait.current = { settled: false, pending: boot() };
    }
    return () => void (r.current.alive = false);
  }, [doc.id]);

  const b: Btn = (k, t, fn, cls = 'btn', ic, dis = false) => {
    const off = dis || (Boolean(k) && busy === k);
    return (
      <button key={k || t} type="button" class={cls} disabled={off} onClick={fn}>
        {ic && <SvgIcon d={I[ic]} size={14} />}
        {t}
      </button>
    );
  };
  const { ok, text, ro } = conn;
  const lk = sum && typeof sum === 'object' ? sum : null;
  const href = desktop
    ? lk && `zotero://select/library/items/${encodeURIComponent(lk.key)}`
    : lk?.webUrl;
  const onConnect = act('conn', async () => {
    await ui.api('settings.save', { zoteroMode: 'desktop' });
    await app.refresh();
    app.repaintNotes();
  });
  const onFind = act('find', () => ui.api('zotero.search', { query }).then(d => setFound(d.items)));
  const onTest = act('test', async () => void (await test(true)));
  const onPick = act('pick', () => choose());
  const pickIt = (it: ZoteroItem) => act(`p:${it.key}`, () => choose(it));
  const onCfg = () => settingsDialog(app, 'zotero');
  const onQ = (e: Event) => setQuery((e.currentTarget as HTMLInputElement).value);
  const addOff = ro || ok === false;
  const dataConn = ok === null ? undefined : String(ok);
  const cardLabel = L('Zotero connection', 'Zotero 连接');
  const qLabel = L('Search Zotero', '搜索 Zotero');
  const stCls = ok ? 'mt-0 mb-2 text-xs text-success' : 'mt-0 mb-2 text-xs';
  const unlinked = L(
    'Find an existing item or save this document to a collection.',
    '查找已有条目，或将当前文档保存到 Zotero 分类。'
  );

  return (
    <>
      <hr class="rule" />
      <h3>Zotero</h3>
      <section class={CARD} aria-label={cardLabel} data-connected={dataConn}>
        <p role="status" class={stCls}>
          {text}
        </p>
        <div class="row flex-wrap gap-1">
          {!cfg && b('conn', L('Connect desktop', '连接本机 Zotero'), onConnect, BTN)}
          {b('test', L('Test connection', '测试连接'), onTest, BTN)}
          {b('', L('Connection settings', '连接设置'), onCfg, BTN, 'settings')}
        </div>
      </section>
      {cfg && (
        <>
          <div class="list-row">
            {typeof sum === 'string' && <p class="hint">{sum}</p>}
            {sum === null && <p class="hint">{unlinked}</p>}
            {lk && (
              <>
                <div class="section-title">{L('Linked reference', '已关联文献')}</div>
                <p>
                  <strong>{lk.title}</strong>
                </p>
                <div class="row">
                  {b('pick', L('Manage collections', '管理分类'), onPick, 'text-btn', 'folder')}
                  {href && (
                    <a class="external" href={href} target="_blank" rel="noopener">
                      {L('Open in Zotero ↗', '在 Zotero 中打开 ↗')}
                    </a>
                  )}
                </div>
              </>
            )}
          </div>
          <input type="search" class="search" value={query} aria-label={qLabel} onInput={onQ} />
          {b('find', L('Find item', '查找条目'), onFind, 'btn', 'book')}
          {!lk && b('pick', L('Add to library', '添加到资料库'), onPick, 'btn', 'plus', addOff)}
          {found !== null && (
            <div>
              {!found.length && (
                <p class="hint">{L('No matching items.', '没有找到匹配的条目。')}</p>
              )}
              {found.map(it => b(`p:${it.key}`, it.title, pickIt(it), 'doc-row', 'note'))}
            </div>
          )}
          {ed && <ZoteroEditor {...{ ed, ro, b, link: onLink, toggle: onToggle, save: onSave }} />}
        </>
      )}
    </>
  );
}
