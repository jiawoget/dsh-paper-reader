import { signal, type Signal } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { formatCompactAuthors, formatFullAuthors } from '../shared/citation-authors.js';
import type { DocumentInfo, ZoteroItem } from '../shared/types.js';
import { DocResourcesPanel } from './doc-resources-panel.js';
import { CitationExportBox, type MetaDraft, type ZoteroWait } from './reference-export.js';
import { ReferenceZotero } from './reference-zotero.js';
import { researchText, researchViewName } from './research/labels.js';
import { mountReferenceCitations } from './research/reference-citations.js';
import { TagPicker } from './tag-picker.js';
import * as ui from './ui.js';
import { TextField } from './ui-kit/fields.js';
import { SvgIcon } from './ui-kit/icon.js';
import { mountIsland } from './ui-kit/mount.js';

const L = ui.readerLabel;
const I = ui.GLYPH_PATHS;
const M = 'mobile:min-w-11 mobile:min-h-11';
const DIRS = ['earlier', 'later', 'similar'] as const;
const C = {
  trail: 'trail flex items-center gap-1 mt-1 mb-3 text-muted text-xs',
  head: 'ref-meta-head flex flex-wrap items-start justify-between gap-x-2 gap-y-1',
  edit: `text-btn flex-none mt-1 text-xs ${M} mobile:px-3 mobile:py-2 motion-safe:transition-colors motion-safe:duration-150`,
  by: 'ref-byline mt-1 mb-2 text-muted text-[13px] leading-[1.45] wrap-anywhere',
  form: 'ref-meta-form grid gap-2 mt-2 mb-3 p-3 border border-line rounded-sm bg-surface-sunken [&_.field]:m-0 [&_input]:min-h-8 [&_input]:px-2 [&_input]:py-1 [&_input]:text-[13px] [&_input]:box-border mobile:[&_input]:min-h-11',
  grid: 'ref-meta-grid grid grid-cols-[minmax(70px,1fr)_minmax(0,2fr)] gap-2',
  err: 'ref-meta-error m-0 px-2 py-2 border border-danger-border rounded-sm bg-danger-bg text-danger text-xs'
};

function syncHeaderMeta(app: ui.ReaderPort, doc: DocumentInfo): void {
  const el = !doc.book && app.doc.id === doc.id ? document.getElementById('docMeta') : null;
  if (!el) {
    return;
  }
  const compact = formatCompactAuthors(doc.authors, doc.authorList);
  const full = formatFullAuthors(doc.authors, doc.authorList);
  const host =
    doc.kind === 'web' && doc.url && URL.canParse(doc.url) ? new URL(doc.url).hostname : '';
  el.textContent = compact ? [compact, doc.venue].filter(Boolean).join(' · ') : host;
  el.title = [full, doc.venue].filter(Boolean).join(' · ');
}

function MetaEditorForm(p: {
  doc: DocumentInfo;
  draft: Signal<MetaDraft | null>;
  onDone: (saved: boolean) => void;
}) {
  const { doc, draft, onDone } = p;
  const initAuth = doc.authorList?.length ? doc.authorList.join('; ') : (doc.authors ?? '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const titleRef = useRef<HTMLInputElement | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    titleRef.current?.focus();
    return () => void (alive.current = false);
  }, []);

  const read = (e: Event, save: boolean): MetaDraft => {
    const fd = new FormData(e.currentTarget as HTMLFormElement);
    const g = (k: string) => String(fd.get(k) ?? '');
    const t = (k: string) => (save ? g(k) : g(k).trim() || undefined);
    const [paperTitle, venue, year, doi] = ['paperTitle', 'venue', 'year', 'doi'].map(t);
    const auth =
      g('authors') !== initAuth
        ? { authors: t('authors'), ...(save ? {} : { authorList: undefined }) }
        : {};
    return { paperTitle, ...auth, venue, year, doi };
  };
  const onSubmit = async (e: Event) => {
    e.preventDefault();
    setSaving(true);
    setErr('');
    try {
      const { doc: u } = await ui.api('library.updateMeta', { id: doc.id, ...read(e, true) });
      const { paperTitle, authors, authorList, venue, year, doi } = u;
      Object.assign(doc, { paperTitle, authors, authorList, venue, year, doi });
      if (alive.current) {
        onDone(true);
        ui.toast(L('Metadata updated.', '元数据已更新。'));
      }
    } catch (error) {
      setErr(ui.message(error));
    } finally {
      setSaving(false);
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onDone(false);
    }
  };
  const f = (n: string, l: string, v = '', ph?: string, ref?: typeof titleRef) => (
    <TextField name={n} label={l} defaultValue={v} placeholder={ph} inputRef={ref} />
  );
  const onIn = (e: Event) => void (draft.value = read(e, false));
  const onSub = (e: Event) => void onSubmit(e);

  return (
    <form class={C.form} onInput={onIn} onKeyDown={onKey} onSubmit={onSub}>
      {f('paperTitle', L('Paper title', '论文标题'), doc.paperTitle, undefined, titleRef)}
      {f('authors', L('Authors', '作者'), initAuth, L('Semicolon-separated', '多位作者用分号分隔'))}
      {f('venue', L('Venue / Journal', '期刊 / 会议'), doc.venue)}
      <div class={C.grid}>
        {f('year', L('Year', '年份'), doc.year, '2024')}
        {f('doi', 'DOI', doc.doi, '10.1145/…')}
      </div>
      {err && (
        <p class={C.err} role="alert">
          {err}
        </p>
      )}
      <div class="ref-meta-actions flex flex-wrap gap-2 mt-1">
        <button type="submit" class={`btn primary ${M}`} disabled={saving}>
          {L('Save metadata', '保存元数据')}
        </button>
        <button type="button" class={`btn ${M}`} onClick={() => onDone(false)}>
          {L('Cancel', '取消')}
        </button>
      </div>
    </form>
  );
}

function ReferencePanel({ app, doc }: { app: ui.ReaderPort; doc: DocumentInfo }) {
  const cfg =
    app.state.settings.zoteroMode === 'desktop' || Boolean(app.state.settings.zoteroLibraryId);
  const zotero = useMemo(() => signal<ZoteroItem | null>(null), []);
  const draft = useMemo(() => signal<MetaDraft | null>(null), []);
  const [editing, setEditing] = useState(false);
  const [rev, setRev] = useState(0);
  const editRef = useRef<HTMLButtonElement | null>(null);
  const citRef = useRef<HTMLDivElement | null>(null);
  const zotWait = useRef<ZoteroWait>({ settled: !cfg });

  useEffect(() => syncHeaderMeta(app, doc), [app, doc, rev]);
  useEffect(() => {
    const host = citRef.current;
    if (!host || !app.openResearchWorkspace) {
      return;
    }
    host.replaceChildren();
    mountReferenceCitations(app, doc, host);
    return () => host.replaceChildren();
  }, [app, doc]);

  const closeEdit = (saved: boolean) => {
    setEditing(false);
    draft.value = null;
    if (saved) {
      setRev(r => r + 1);
    } else {
      editRef.current?.focus({ preventScroll: true });
    }
  };
  const yr = doc.year && !doc.venue?.includes(doc.year) ? doc.year : undefined;
  const fullAuth = formatFullAuthors(doc.authors, doc.authorList);
  const byline = [fullAuth, doc.venue, yr].filter(Boolean).join(' · ');
  const web = ui.safeWeb(doc.url);
  const isPaper = Boolean(doc.doi || doc.kind === 'pdf');
  const mapTitle = researchViewName('citation-map');
  const openMap = (d: (typeof DIRS)[number]) => () =>
    app.openResearchWorkspace?.('citation-map', { seedDocId: doc.id, filter: d });
  const tog = () => (editing ? closeEdit(false) : setEditing(true));
  const exp = editing ? 'true' : 'false';
  const shared = { app, doc, zotero, zotWait };
  const onMeta = (meta: NonNullable<DocumentInfo['meta']>) => {
    doc.meta = meta;
    app.notifyDocumentMutated?.(doc.id);
  };
  const tagHead = researchText.tagsHeading();
  const aiOn = app.state.settings.aiMode !== 'unconfigured';

  return (
    <>
      <div class={C.trail}>
        <SvgIcon d={I.folder} size={13} />
        {L('Library / Reference', '资料库 / 文献')}
      </div>
      <div class={C.head}>
        <h1 class="m-0 min-w-0 flex-[1_1_180px]">{doc.paperTitle || doc.title}</h1>
        {!doc.isSample && (
          <button ref={editRef} type="button" class={C.edit} aria-expanded={exp} onClick={tog}>
            <SvgIcon d={I.edit} size={14} />
            {L('Edit metadata', '编辑元数据')}
          </button>
        )}
      </div>
      <p class={C.by} hidden={!byline}>
        {byline}
      </p>
      {editing && !doc.isSample && <MetaEditorForm doc={doc} draft={draft} onDone={closeEdit} />}
      {web && (
        <a class="external" href={web} target="_blank" rel="noopener">
          {isPaper ? L('Original paper ↗', '原始论文 ↗') : L('Original article ↗', '原始文章 ↗')}
        </a>
      )}
      <div class="ref-tags-host">
        <TagPicker doc={doc} heading={tagHead} aiConfigured={aiOn} onMetaUpdated={onMeta} />
      </div>
      <DocResourcesPanel docId={doc.id} onOpenDoc={id => void app.navigate(id)} />
      {app.openResearchWorkspace && (
        <>
          <section
            class="ref-graph-triggers my-3 pt-2.5 border-0 border-t border-line"
            aria-label={mapTitle}
          >
            <h3 class="text-xs font-[650] text-muted m-0 mb-2">{mapTitle}</h3>
            <div class="ref-graph-actions flex flex-wrap gap-1.5">
              {DIRS.map(d => (
                <button
                  key={d}
                  type="button"
                  class="btn mobile:min-h-11 mobile:min-w-11"
                  data-graph-dir={d}
                  onClick={openMap(d)}
                >
                  {d[0].toUpperCase() + d.slice(1)}
                </button>
              ))}
            </div>
          </section>
          <div class="contents" ref={citRef} />
        </>
      )}
      <CitationExportBox {...shared} draft={draft} />
      <ReferenceZotero {...shared} />
    </>
  );
}

export function referencePanel(app: ui.ReaderPort, parent: HTMLElement): () => void {
  return mountIsland(parent, <ReferencePanel key={app.doc.id} app={app} doc={app.doc} />);
}
