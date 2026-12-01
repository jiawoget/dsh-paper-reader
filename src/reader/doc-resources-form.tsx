import { useEffect, useRef, useState } from 'preact/hooks';
import {
  classifyResourceKind,
  DOC_RESOURCE_KINDS,
  type DocResource,
  type DocResourceKind
} from '../shared/doc-resources.js';
import type { DocumentInfo } from '../shared/types.js';
import { researchText as T } from './research/labels.js';
import { api } from './ui.js';

const MOB = 'mobile:min-h-11 mobile:min-w-11';
const FLD = `w-full min-w-0 min-h-9 px-3 py-2 border border-border-strong rounded-sm bg-paper text-desk-ink text-[13px] ${MOB}`;
const MODE = `doc-res-mode-btn min-h-7 px-3 py-1 rounded-sm text-muted text-xs font-medium aria-pressed:bg-paper aria-pressed:text-desk-ink aria-pressed:font-semibold aria-pressed:shadow-subtle ${MOB} motion-safe:transition-colors motion-safe:duration-150`;
const MODES =
  'doc-res-modes inline-grid grid-cols-2 gap-1 p-1 justify-self-start rounded-md bg-surface-sunken';
const ROW =
  'doc-res-form-row grid grid-cols-[minmax(0,1fr)_minmax(96px,auto)] gap-2 min-w-0 mobile:grid-cols-[minmax(0,1fr)]';
const isSlide = (d: DocumentInfo) =>
  /\.pptx?$/i.test(d.title) || Boolean(d.book?.sections.some(s => s.chapterId === 'slides'));

export function ResourceForm(p: {
  docId: string;
  docs: readonly DocumentInfo[];
  errorText: (e: unknown) => string;
  onAdded: (r: DocResource) => void;
  onClose: (focus?: boolean) => void;
}) {
  const [mode, setMode] = useState<'url' | 'doc'>('url');
  const [kind, setKind] = useState<DocResourceKind>('code');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const touched = useRef(false);
  const alive = useRef(true);
  const others = p.docs
    .filter(d => d.id !== p.docId)
    .sort((a, b) => (a.paperTitle || a.title).localeCompare(b.paperTitle || b.title));

  useEffect(() => () => void (alive.current = false), []);
  useEffect(() => {
    formRef.current
      ?.querySelector<HTMLElement>('.doc-res-url,.doc-res-doc-sel')
      ?.focus({ preventScroll: true });
  }, [mode]);

  const onTarget = (e: Event) => {
    const raw = (e.currentTarget as HTMLInputElement | HTMLSelectElement).value;
    if (touched.current || !raw.trim()) {
      return;
    }
    if (mode === 'doc') {
      const c = others.find(d => d.id === raw);
      setKind(c && isSlide(c) ? 'slides' : 'other');
    } else {
      setKind(classifyResourceKind(raw.trim()));
    }
  };
  const sw = (next: 'url' | 'doc') => {
    touched.current = false;
    setError('');
    setMode(next);
    setKind(next === 'doc' ? 'other' : 'code');
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      p.onClose(true);
    }
  };
  const onSubmit = async (e: Event) => {
    e.preventDefault();
    if (busy || !formRef.current) {
      return;
    }
    const fd = new FormData(formRef.current);
    const val = String(fd.get(mode) ?? '').trim();
    if (!val) {
      setError(T.resourceNeedTarget());
      return;
    }
    const title = String(fd.get('title') ?? '').trim();
    const base = { docId: p.docId, kind, ...(title ? { title } : {}) };
    setError('');
    setBusy(true);
    try {
      const arg = mode === 'url' ? { ...base, url: val } : { ...base, targetDocId: val };
      const { resource } = await api('doc.resources.add', arg);
      if (alive.current) {
        p.onAdded(resource);
      }
    } catch (err) {
      if (alive.current) {
        setError(p.errorText(err));
      }
    } finally {
      if (alive.current) {
        setBusy(false);
      }
    }
  };
  const onKind = (e: Event) => {
    touched.current = true;
    setKind((e.currentTarget as HTMLSelectElement).value as DocResourceKind);
  };
  const tLbl = T.resourceTitleLabel();
  const dHint = others.length ? T.resourceDocPlaceholder() : T.resourceNoOtherDocs();
  return (
    <form
      ref={formRef}
      class="doc-res-form grid gap-2 pt-3 pb-1 border-t border-line min-w-0"
      onKeyDown={onKey}
      onSubmit={e => void onSubmit(e)}
    >
      <div class={MODES} role="group" aria-label={T.resourceModeGroup()}>
        {(['url', 'doc'] as const).map(m => (
          <button
            key={m}
            type="button"
            class={MODE}
            aria-pressed={mode === m ? 'true' : 'false'}
            onClick={() => sw(m)}
          >
            {m === 'url' ? T.resourceUrlMode() : T.resourceDocMode()}
          </button>
        ))}
      </div>
      {mode === 'url' ? (
        <input
          name="url"
          inputMode="url"
          autocomplete="off"
          placeholder="https://…"
          aria-label={T.resourceUrlLabel()}
          class={`doc-res-url ${FLD}`}
          onInput={onTarget}
        />
      ) : (
        <select
          name="doc"
          aria-label={T.resourceDocLabel()}
          class={`doc-res-doc-sel ${FLD}`}
          disabled={!others.length}
          onChange={onTarget}
        >
          <option value="">{dHint}</option>
          {others.map(d => (
            <option key={d.id} value={d.id}>
              {d.paperTitle || d.title}
            </option>
          ))}
        </select>
      )}
      <div class={ROW}>
        <input
          name="title"
          autocomplete="off"
          maxLength={200}
          placeholder={tLbl}
          aria-label={tLbl}
          class={`doc-res-title-in ${FLD}`}
        />
        <select
          aria-label={T.resourceKindLabel()}
          class={`doc-res-kind ${FLD}`}
          value={kind}
          onChange={onKind}
        >
          {DOC_RESOURCE_KINDS.map(k => (
            <option key={k} value={k}>
              {T.resourceKind(k)}
            </option>
          ))}
        </select>
      </div>
      {error && (
        <p class="doc-res-error text-xs text-danger leading-[1.45]" role="alert">
          {error}
        </p>
      )}
      <div class="doc-res-form-actions flex items-center flex-wrap gap-2">
        <button type="submit" class={`btn primary doc-res-submit ${MOB}`} disabled={busy}>
          {T.resourceAddSubmit()}
        </button>
        <button type="button" class={`btn doc-res-cancel ${MOB}`} onClick={() => p.onClose(true)}>
          {T.resourceCancel()}
        </button>
      </div>
    </form>
  );
}
