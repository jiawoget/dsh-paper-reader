import { useEffect, useRef, useState } from 'preact/hooks';
import {
  sanitizeResourceUrl,
  type DocResource,
  type DocResourceBacklink,
  type DocResourceKind
} from '../shared/doc-resources.js';
import { getErrorCode } from '../shared/errors.js';
import type { DocumentInfo } from '../shared/types.js';
import { ResourceForm } from './doc-resources-form.js';
import { RESEARCH_ICON_PATHS } from './research/icons.js';
import { researchText as T } from './research/labels.js';
import { api, message, toast } from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';
import { mountIsland } from './ui-kit/mount.js';

type PanelOpts = {
  docId: string;
  docs?: readonly DocumentInfo[];
  onOpenDoc: (docId: string) => void;
};
const KIND_ALT = { project: 'research', other: 'link' } as const;
const kindPath = (k: DocResourceKind) =>
  RESEARCH_ICON_PATHS[k === 'project' || k === 'other' ? KIND_ALT[k] : k];
const EXT = { target: '_blank', rel: 'noopener noreferrer' } as const;
const MOB = 'mobile:min-h-11 mobile:min-w-11';
const SM = `min-h-7 px-2 py-1 text-xs rounded-sm ${MOB}`;
const C = {
  root: 'doc-res my-3 pt-3 border-t border-line grid gap-2 min-w-0 [.rt-insp-res_&]:m-0 [.rt-insp-res_&]:pt-0 [.rt-insp-res_&]:border-t-0',
  find: `btn doc-res-find ${SM}`,
  add: `btn doc-res-add-toggle ${SM}`,
  acc: `btn doc-res-accept text-purple border-purple hover:bg-lavender focus-visible:bg-lavender ${SM}`,
  dis: `btn doc-res-dismiss ${SM}`,
  dot: "doc-res-dot inline-flex items-center gap-1 px-2 py-1 rounded-pill bg-lavender text-purple text-xs font-[650] leading-[1.2] whitespace-nowrap before:content-[''] before:size-1.5 before:rounded-full before:bg-current before:shrink-0",
  chip: 'doc-res-chip group inline-flex items-center gap-1 max-w-full min-w-0 py-1 pe-1 ps-3 border border-line rounded-pill bg-surface-sunken text-desk-ink text-xs leading-[1.4] hover:border-purple hover:bg-lavender focus-within:border-purple focus-within:bg-lavender motion-safe:transition-colors motion-safe:duration-150',
  main: `doc-res-chip-main inline-flex items-center gap-2 min-w-0 max-w-full min-h-6 text-inherit no-underline pe-1 font-medium text-start hover:text-purple ${MOB}`,
  del: `doc-res-chip-del inline-flex items-center justify-center shrink-0 min-w-6 min-h-6 p-0 rounded-pill text-muted text-sm leading-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 mobile:opacity-100 hover:text-danger hover:bg-danger-bg focus-visible:text-danger focus-visible:bg-danger-bg ${MOB} motion-safe:transition-all motion-safe:duration-150`,
  back: `doc-res-backlink-chip inline-flex items-center gap-2 max-w-full min-w-0 min-h-7 px-3 py-1 border border-line rounded-pill bg-paper text-desk-ink text-xs font-medium hover:border-purple hover:bg-lavender hover:text-purple focus-visible:border-purple focus-visible:bg-lavender focus-visible:text-purple ${MOB} motion-safe:transition-colors motion-safe:duration-150`,
  sug: 'doc-res-sug-link block min-w-0 truncate text-desk-ink no-underline leading-6 mobile:leading-[44px]',
  sugA: `doc-res-sug-link block min-w-0 truncate text-desk-ink no-underline leading-6 hover:text-purple hover:underline ${MOB} mobile:leading-[44px]`,
  sub: 'doc-res-subhead text-xs font-semibold text-muted'
};

export function resourceErrorText(error: unknown): string {
  const code = getErrorCode(error);
  if (code === 'RESOURCE_INVALID_URL') {
    return T.resourceInvalidUrl();
  }
  return code === 'RESOURCE_TARGET_REQUIRED' ? T.resourceNeedTarget() : message(error);
}

function docTitle(docs: readonly DocumentInfo[], id: string, fallback: string, custom = false) {
  const m = docs.find(d => d.id === id);
  if (!m) {
    return fallback;
  }
  return custom && fallback && fallback !== m.title && fallback !== m.paperTitle
    ? fallback
    : m.paperTitle || m.title;
}

export function DocResourcesPanel(p: PanelOpts) {
  const [data, setData] = useState<{
    docs: readonly DocumentInfo[];
    resources: DocResource[];
    backlinks: DocResourceBacklink[];
  }>({ docs: p.docs ?? [], resources: [], backlinks: [] });
  const [formOpen, setFormOpen] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const addRef = useRef<HTMLButtonElement>(null);
  const gen = useRef(0);

  useEffect(() => {
    const id = ++gen.current;
    setFormOpen(false);
    setPending(new Set());
    const dReq = p.docs
      ? Promise.resolve(p.docs)
      : api('library.list', {})
          .then(r => r.docs)
          .catch(() => [] as DocumentInfo[]);
    void Promise.all([api('doc.resources.list', { docId: p.docId }), dReq])
      .then(([list, docs]) => {
        if (gen.current === id) {
          setData({ docs, resources: list.resources, backlinks: list.backlinks });
        }
      })
      .catch(() => undefined);
    return () => void (gen.current += 1);
  }, [p.docId, p.docs]);

  const closeForm = (focus = false) => {
    setFormOpen(false);
    if (focus) {
      addRef.current?.focus({ preventScroll: true });
    }
  };
  const setRes = (fn: (xs: DocResource[]) => DocResource[]) =>
    setData(d => ({ ...d, resources: fn(d.resources) }));
  const mark = (id: string, on: boolean) =>
    setPending(s => new Set(on ? [...s, id] : [...s].filter(x => x !== id)));
  const run = async <R,>(id: string, req: Promise<R>, ok: (r: R) => void) => {
    const g = gen.current;
    mark(id, true);
    try {
      const r = await req;
      if (gen.current === g) {
        ok(r);
      }
    } catch (e) {
      if (gen.current === g) {
        toast(message(e));
      }
    } finally {
      if (gen.current === g) {
        mark(id, false);
      }
    }
  };
  const onDiscover = () =>
    void run('__discover__', api('doc.resources.discover', { docId: p.docId }), r => {
      setData(d => ({ ...d, resources: r.resources, backlinks: r.backlinks }));
      toast(T.resourceFoundToast(r.discovered));
    });
  const rm = (id: string) =>
    void run(id, api('doc.resources.remove', { id }), () =>
      setRes(xs => xs.filter(r => r.id !== id))
    );
  const upd = (id: string, status: 'linked' | 'dismissed') =>
    void run(id, api('doc.resources.update', { id, status }), ({ resource }) =>
      setRes(xs =>
        status === 'dismissed'
          ? xs.filter(r => r.id !== id)
          : xs.map(r => (r.id === id ? resource : r))
      )
    );
  const onAdded = (r: DocResource) => {
    setRes(xs => [r, ...xs.filter(x => x.id !== r.id)]);
    closeForm(true);
  };

  const { docs, resources, backlinks } = data;
  const linked = resources.filter(r => r.status === 'linked');
  const suggested = resources.filter(r => r.status === 'suggested');
  const badge = suggested.length ? T.resourcePendingBadge(suggested.length) : '';
  const finding = pending.has('__discover__');
  const rmTip = T.resourceRemove();
  const togForm = () => (formOpen ? closeForm() : setFormOpen(true));
  const addExp = formOpen ? 'true' : 'false';

  const chip = (it: DocResource) => {
    const href = !it.targetDocId && it.url ? sanitizeResourceUrl(it.url) : null;
    if (!it.targetDocId && !href) {
      return null;
    }
    const lbl = it.targetDocId ? docTitle(docs, it.targetDocId, it.title, true) : it.title;
    const inner = (
      <>
        <SvgIcon d={kindPath(it.kind)} cls="text-purple" />
        <span class="doc-res-chip-title truncate min-w-0">{lbl}</span>
      </>
    );
    const open = () => p.onOpenDoc(it.targetDocId!);
    const del = () => rm(it.id);
    const busy = pending.has(it.id);
    return (
      <span
        key={it.id}
        class={C.chip}
        data-kind={it.kind}
        data-resource-id={it.id}
        data-target-doc-id={it.targetDocId}
      >
        {it.targetDocId ? (
          <button type="button" class={C.main} title={lbl} onClick={open}>
            {inner}
          </button>
        ) : (
          <a {...EXT} class={C.main} href={href!} title={lbl}>
            {inner}
          </a>
        )}
        <button
          type="button"
          class={C.del}
          disabled={busy}
          aria-label={rmTip}
          title={rmTip}
          onClick={del}
        >
          ×
        </button>
      </span>
    );
  };

  const back = (bl: DocResourceBacklink) => {
    const t = docTitle(docs, bl.sourceDocId, bl.title);
    const open = () => p.onOpenDoc(bl.sourceDocId);
    return (
      <button
        key={bl.id}
        type="button"
        class={C.back}
        data-source-doc-id={bl.sourceDocId}
        title={t}
        onClick={open}
      >
        <span class="truncate min-w-0">{`← ${t}`}</span>
      </button>
    );
  };

  const sug = (it: DocResource, idx: number) => {
    const href = it.url ? sanitizeResourceUrl(it.url) : null;
    const busy = pending.has(it.id);
    const rowC = `doc-res-sug-row flex items-center justify-between gap-2 min-w-0 mobile:flex-wrap ${idx ? 'py-2 border-t border-line' : 'pt-1 pb-2 border-t-0'}`;
    const acc = () => upd(it.id, 'linked');
    const dis = () => upd(it.id, 'dismissed');
    return (
      <div key={it.id} class={rowC} data-resource-id={it.id}>
        <div class="doc-res-sug-info flex items-center gap-2 min-w-0 flex-1 text-xs">
          <SvgIcon d={kindPath(it.kind)} cls="text-muted" />
          {href ? (
            <a {...EXT} class={C.sugA} href={href} title={href}>
              {it.title}
            </a>
          ) : (
            <span class={C.sug}>{it.title}</span>
          )}
        </div>
        <div class="doc-res-sug-actions inline-flex items-center gap-1 shrink-0">
          <button type="button" class={C.acc} disabled={busy} onClick={acc}>
            {T.resourceAccept()}
          </button>
          <button type="button" class={C.dis} disabled={busy} onClick={dis}>
            {T.resourceDismiss()}
          </button>
        </div>
      </div>
    );
  };

  return (
    <section class={C.root} aria-label={T.resourcesHeading()}>
      <div class="doc-res-head flex items-center justify-between flex-wrap gap-2 min-w-0">
        <div class="doc-res-title-group inline-flex items-center gap-2 min-w-0">
          <h3 class="text-xs font-semibold text-muted">{T.resourcesHeading()}</h3>
          {suggested.length > 0 && (
            <span class={C.dot} aria-label={badge} title={badge}>
              {suggested.length}
            </span>
          )}
        </div>
        <div class="doc-res-head-actions inline-flex items-center flex-wrap gap-1">
          <button type="button" class={C.find} disabled={finding} onClick={onDiscover}>
            {finding ? T.findingLinks() : T.findLinks()}
          </button>
          <button ref={addRef} type="button" class={C.add} aria-expanded={addExp} onClick={togForm}>
            {T.addLink()}
          </button>
        </div>
      </div>
      {linked.length > 0 && (
        <div class="doc-res-chips flex flex-wrap gap-2 min-w-0">{linked.map(chip)}</div>
      )}
      {backlinks.length > 0 && (
        <div class="doc-res-backlinks grid gap-2 min-w-0">
          <span class={C.sub}>{T.resourceLinkedFrom()}</span>
          <div class="doc-res-backlinks-list flex flex-wrap gap-2 min-w-0">
            {backlinks.map(back)}
          </div>
        </div>
      )}
      {suggested.length > 0 && (
        <div class="doc-res-suggestions grid gap-2 min-w-0">
          <span class={C.sub}>{T.resourceSuggested()}</span>
          {suggested.map(sug)}
        </div>
      )}
      {formOpen && (
        <ResourceForm
          docId={p.docId}
          docs={docs}
          errorText={resourceErrorText}
          onAdded={onAdded}
          onClose={closeForm}
        />
      )}
    </section>
  );
}

export function mountDocResourcesPanel(container: HTMLElement, opts: PanelOpts): () => void {
  return mountIsland(container, <DocResourcesPanel key={opts.docId} {...opts} />);
}
