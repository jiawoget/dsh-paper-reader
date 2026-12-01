import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Collection, DocumentInfo, ZoteroItem } from '../../shared/types.js';
import { zoteroBrowseProblem } from '../error-messages.js';
import { api, GLYPH_PATHS, readerLabel as t, safeWeb } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { Btn } from './DocumentRow.js';
import { DOC_BTN, docIconPath, LIB_STATUS, MOB_BTN as M, useBusyAction } from './library-format.js';
import * as Z from './zotero-controller.js';

const C = {
  res: 'library-results flex-1 min-h-0 mt-2 overflow-y-auto overscroll-contain [scrollbar-width:thin] empty:hidden',
  iss: 'library-item-status col-span-full mt-0 me-1.5 mb-2.5 ms-9 text-[13px] leading-[1.55] text-muted break-words empty:hidden',
  ft: 'library-footer flex items-center justify-end gap-3.5 max-[520px]:gap-2 pt-2.5 border-0 border-t border-line',
  fb: 'text-btn shrink-0 min-h-8 mobile:min-h-11 text-[13px]',
  oTi: 'zotero-offline-title m-0 text-base font-semibold leading-[1.4] text-desk-ink',
  oBt: `btn min-h-9 gap-2 px-3 py-2 rounded-sm ${M}`,
  cIt: 'zotero-cached-item grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2 px-1 [&+&]:border-0 [&+&]:border-t [&+&]:border-line',
  cIn: 'zotero-cached-info flex items-center gap-3 min-w-0 cursor-pointer rounded-sm p-1 hover:bg-lavender motion-safe:transition-colors motion-safe:duration-150'
};

const zUrl = (m: Z.Mode | undefined, kind: 'items' | 'collections', key: string, web?: string) =>
  m === 'desktop' ? `zotero://select/library/${kind}/${encodeURIComponent(key)}` : safeWeb(web);

function extAttrs(href: string, onNav: () => void) {
  const web = safeWeb(href);
  const zot =
    href.startsWith('zotero:') || Boolean(web && new URL(web).hostname === 'www.zotero.org');
  const base = web ? { target: '_blank', rel: 'noopener noreferrer' } : {};
  return { href, ...base, onClick: zot ? onNav : undefined };
}

function ZoteroOffline({ ctrl, off }: { ctrl: Z.ZoteroController; off: Z.OfflineState }) {
  const { query, busy, focusSeq } = ctrl.st.value;
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [docs, setDocs] = useState<DocumentInfo[]>([]);
  const { busyKey, run } = useBusyAction();
  useEffect(() => {
    const ac = new AbortController();
    void api('library.list', {}, false, ac.signal)
      .then(r => !ac.signal.aborted && setDocs(r.docs))
      .catch(() => undefined);
    return () => ac.abort();
  }, [off]);
  useEffect(() => {
    if (focusSeq > 0) {
      btnRef.current?.focus({ preventScroll: true });
    }
  }, [focusSeq]);

  const linked = new Set(off.linkedIds);
  const matches = Z.pickLocalCopies(docs, off.linkedIds, query);
  const head =
    off.mode === 'web'
      ? t('Zotero web library is not connected.', 'Zotero 网页资料库未连接。')
      : t('Zotero desktop is not connected.', 'Zotero 桌面端未连接。');
  const secHd = matches.some(d => linked.has(d.id))
    ? t('Cached local copies', '本机已存副本')
    : t('Local library', '本机资料库');
  const noMatch = t('No cached local copies match this search.', '没有与当前搜索匹配的本机副本。');
  const open = (doc: DocumentInfo) => () =>
    busyKey !== doc.id && run(doc.id, () => ctrl.host.onRead({ doc }));
  return (
    <section class="zotero-offline flex flex-col gap-3 pt-3 pb-1">
      <p class={C.oTi} role="status">
        {head}
      </p>
      <p class="zotero-offline-detail -mt-1 mb-0 text-[13px] leading-normal text-muted">
        {zoteroBrowseProblem(off)}
      </p>
      <div class="zotero-offline-actions flex flex-wrap items-center gap-2">
        <Btn
          elRef={btnRef}
          cls={`${C.oBt} primary zotero-reconnect-btn`}
          off={busy}
          busy={busy}
          icon={GLYPH_PATHS.refresh}
          on={() => void ctrl.start(true, true)}
        >
          {busy ? t('Reconnecting…', '正在重连…') : t('Reconnect', '重新连接')}
        </Btn>
        <Btn cls={C.oBt} icon={GLYPH_PATHS.library} on={ctrl.host.onOpenLocal}>
          {t('Open local library', '查看本机已存副本')}
        </Btn>
        <Btn cls={C.oBt} icon={GLYPH_PATHS.settings} on={ctrl.host.onSettings}>
          {t('Zotero settings', 'Zotero 设置')}
        </Btn>
      </div>
      {docs.length > 0 && (
        <div class="zotero-cached flex flex-col gap-2 mt-2 pt-4 border-0 border-t border-line">
          <h3 class="zotero-cached-heading m-0 text-xs font-semibold text-muted">{secHd}</h3>
          {matches.length > 0 && (
            <div class="zotero-cached-list flex flex-col">
              {matches.map((doc, i) => {
                const name = doc.paperTitle || doc.title;
                const tid = `zotero-cached-title-${i}`;
                const onO = open(doc);
                return (
                  <div key={doc.id} class={C.cIt}>
                    <div class={C.cIn} onClick={onO}>
                      <SvgIcon d={docIconPath(doc)} size={18} cls="text-muted" />
                      <span class="library-row-text">
                        <strong id={tid}>{name}</strong>
                        <small>{Z.cachedMeta(doc, linked.has(doc.id))}</small>
                      </span>
                    </div>
                    <button
                      type="button"
                      class={`btn zotero-cached-open min-h-9 px-3 py-1.5 rounded-sm flex-none ${M}`}
                      aria-describedby={tid}
                      title={name}
                      disabled={busyKey === doc.id}
                      onClick={onO}
                    >
                      {t('Open', '继续阅读')}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {!matches.length && query.trim() && (
            <div class="zotero-cached-empty flex flex-wrap items-center gap-2 text-[13px] text-muted">
              <span>{noMatch}</span>
              <Btn cls={`text-btn ${M}`} on={() => ctrl.filter('query', '')}>
                {t('Show all local copies', '显示全部本机副本')}
              </Btn>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function renderRow(ctrl: Z.ZoteroController, item: ZoteroItem, s: Z.ZoteroState) {
  const title = item.title || item.doi || item.url || t('Untitled item', '无标题条目');
  const year = item.date?.match(/(?:^|\D)([12]\d{3})(?:\D|$)/)?.[1];
  const webUrl = safeWeb(item.url);
  const domain = webUrl ? new URL(webUrl).hostname : '';
  const meta = [item.creator, year || item.date, domain].filter(Boolean).join(' · ');
  const href = zUrl(s.mode, 'items', item.key, item.webUrl);
  const tip = t('Open in Zotero', '在 Zotero 中打开');
  const issue = s.rowIssue?.key === item.key ? s.rowIssue : undefined;
  const ico = item.type === 'webpage' ? GLYPH_PATHS.globe : GLYPH_PATHS.note;
  return (
    <div key={item.key} class="zotero-item grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
      <button
        type="button"
        class={DOC_BTN}
        aria-label={title}
        disabled={Boolean(issue?.busy)}
        onClick={() => void ctrl.openRow(item)}
      >
        <SvgIcon d={ico} size={18} />
        <span class="library-row-text">
          <strong>{title}</strong>
          {meta && <small>{meta}</small>}
        </span>
      </button>
      {href && (
        <a
          {...extAttrs(href, ctrl.watchReturn)}
          class={`library-zotero-link grid place-items-center w-[38px] max-[520px]:w-11 min-h-[38px] ${M} rounded-sm text-muted hover:text-purple hover:bg-lavender motion-safe:transition-colors motion-safe:duration-150`}
          title={tip}
          aria-label={`${tip} · ${title}`}
        >
          <SvgIcon d={GLYPH_PATHS.popout} size={16} />
        </a>
      )}
      <div class={C.iss} role="status">
        {issue?.text}
        {issue?.url && issue.label && (
          <a {...extAttrs(issue.url, ctrl.watchReturn)} class="external">
            {issue.label}
          </a>
        )}
      </div>
    </div>
  );
}

function connDetail(s: Z.ZoteroState, sel: Collection | undefined, onNav: () => void) {
  const m = s.offline?.mode ?? s.mode;
  if (!m) {
    return null;
  }
  const base =
    m === 'desktop'
      ? t('Zotero Desktop', '本机 Zotero')
      : t('Zotero Web Library', 'Zotero 网页资料库');
  if (s.offline || s.scopeError) {
    return s.offline ? base + t(' · Disconnected', ' · 未连接') : s.scopeError;
  }
  const url = sel && zUrl(m, 'collections', sel.key, sel.webUrl);
  return url ? (
    <a {...extAttrs(url, onNav)} class="external inline-flex items-center min-h-8 mobile:min-h-11">
      {t('Open collection in Zotero', '在 Zotero 中打开分类')}
    </a>
  ) : (
    base
  );
}

export function ZoteroBrowser(p: Z.ZoteroHost) {
  const selRef = useRef<HTMLSelectElement | null>(null);
  const ctrl = (useRef<Z.ZoteroController | null>(null).current ??= new Z.ZoteroController(p));
  ctrl.host = p;
  const s = ctrl.st.value;
  useEffect(() => {
    void ctrl.start(false);
    return () => ctrl.dispose();
  }, [ctrl]);
  useLayoutEffect(() => {
    if (selRef.current && selRef.current.value !== s.collection) {
      selRef.current.value = s.collection;
    }
  }, [s.collection, s.collections]);

  const sel = s.collections.find(g => g.key === s.collection);
  const off = Boolean(s.offline);
  return (
    <>
      <div class="library-filters grid grid-cols-[minmax(0,3fr)_minmax(9em,2fr)] max-[520px]:grid-cols-[minmax(0,1fr)] gap-2">
        <input
          type="search"
          class="search"
          aria-label={t('Search Zotero', '搜索 Zotero')}
          placeholder={t('Search title, author or year', '搜索标题、作者或年份')}
          value={s.query}
          onInput={e => ctrl.filter('query', (e.currentTarget as HTMLInputElement).value, 180)}
        />
        <select
          ref={selRef}
          aria-label={t('Collection', '分类')}
          value={s.collection}
          disabled={off}
          onChange={e => ctrl.filter('collection', (e.currentTarget as HTMLSelectElement).value)}
        >
          <option value="">{t('All items', '全部条目')}</option>
          {Z.collectionOpts(s.collections).map(o => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <p class={LIB_STATUS} role="status">
        {s.status}
      </p>
      <div class={C.res} aria-busy={!off && s.busy ? 'true' : 'false'}>
        {s.offline ? (
          <ZoteroOffline ctrl={ctrl} off={s.offline} />
        ) : (
          s.items.map(it => renderRow(ctrl, it, s))
        )}
      </div>
      {s.nextStart !== null && !off && (
        <Btn cls="btn library-more mt-2" off={s.busy} on={() => void ctrl.loadItems(s.nextStart)}>
          {t('More items', '加载更多')}
        </Btn>
      )}
      <div class={`${C.ft} ${!off && !s.items.length ? 'mt-auto' : 'mt-2.5'}`}>
        <span class="library-connection me-auto text-xs leading-[1.45] text-muted break-words">
          {connDetail(s, sel, ctrl.watchReturn)}
        </span>
        <Btn cls={C.fb} off={s.busy} on={() => void ctrl.start(true)}>
          {t('Refresh', '刷新')}
        </Btn>
        <Btn cls={C.fb} on={p.onSettings}>
          {t('Connection settings', '连接设置')}
        </Btn>
      </div>
    </>
  );
}
