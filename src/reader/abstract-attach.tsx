import { useEffect, useRef, useState } from 'preact/hooks';
import type { DocumentInfo } from '../shared/types.js';
import { mountIsland } from './ui-kit/mount.js';
import { message, readerLabel as label, responseJson, safeWeb } from './ui.js';

const PDF_LIMIT = 80 * 1024 * 1024;
const hasFiles = (e: DragEvent): boolean =>
  Boolean(e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files'));

export const abstractOnlyLabel = () => label('Abstract only', '仅摘要');

export async function attachPdfToAbstract(
  docId: string,
  file: File
): Promise<{ doc: DocumentInfo; pages: number }> {
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    throw new Error(label('Choose a PDF file.', '请选择 PDF 文件。'));
  }
  if (!file.size || file.size > PDF_LIMIT) {
    throw new Error(label('Choose a PDF of up to 80 MB.', '请选择不超过 80 MB 的 PDF 文件。'));
  }
  return responseJson(
    await fetch('../attach-pdf?id=' + encodeURIComponent(docId), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/pdf' },
      body: file
    })
  );
}

const ImportGlyph = ({ size, cls }: { size: number; cls?: string }) => (
  <svg
    class={cls}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" />
  </svg>
);

function AbstractAttachZone({ onAttach }: { onAttach: (file: File) => Promise<void> }) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const clear = () => setDragging(false);
    window.addEventListener('dragend', clear);
    return () => window.removeEventListener('dragend', clear);
  }, []);
  async function submitFile(file: File): Promise<void> {
    if (busy) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onAttach(file);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
      if (inputRef.current) {
        inputRef.current.value = '';
      }
    }
  }
  function handleDrop(e: DragEvent): void {
    if (!hasFiles(e)) {
      return;
    }
    e.preventDefault();
    setDragging(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 1) {
      setError(label('Drop a single PDF file to attach.', '请拖入单个 PDF 文件。'));
    } else if (files?.[0]) {
      void submitFile(files[0]);
    }
  }
  const dropCls = dragging
    ? 'border-purple bg-surface-tint'
    : 'border-border-strong bg-surface-sunken';
  return (
    <section
      class={`abstract-attach-zone mt-6 px-[18px] py-5 border-2 border-dashed rounded-md flex flex-col items-center text-center gap-2 text-desk-ink motion-safe:transition-colors motion-safe:duration-150 ${dropCls}`}
      aria-label={label('Attach PDF', '附加 PDF')}
      data-drop={dragging ? 'active' : undefined}
      onDragOver={e => {
        if (hasFiles(e)) {
          e.preventDefault();
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'copy';
          }
          setDragging(true);
        }
      }}
      onDragLeave={e => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={handleDrop}
    >
      <ImportGlyph size={22} cls="text-purple" />
      <strong class="abstract-attach-title text-sm font-[650]">
        {label('Attach PDF for full-text reading', '附加 PDF 以阅读与检索全文')}
      </strong>
      <p class="abstract-attach-hint max-w-[440px] text-muted text-[13px] leading-[1.5] text-balance">
        {label(
          'Drop a PDF here (up to 80 MB) or choose a file. Tags, notes, and metadata are preserved.',
          '拖入 PDF（最大 80 MB）或点击选择文件。标签、笔记与元数据将完整保留。'
        )}
      </p>
      <button
        type="button"
        class="btn primary mobile:min-h-11 mobile:min-w-11"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        <ImportGlyph size={14} />
        {label('Attach PDF', '附加 PDF')}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={e => {
          const picked = e.currentTarget.files?.[0];
          if (picked) {
            void submitFile(picked);
          }
        }}
      />
      <p
        class="abstract-attach-error mt-1 px-3 py-2 rounded-sm border border-danger-border bg-danger-bg text-danger text-[13px] leading-[1.45]"
        role="alert"
        hidden={!error}
      >
        {error}
      </p>
    </section>
  );
}

function AbstractSheet({
  doc,
  title,
  paras,
  onAttach
}: {
  doc: DocumentInfo;
  title: string;
  paras: string[];
  onAttach?: (file: File) => Promise<void>;
}) {
  const meta = [
    doc.authors,
    doc.venue,
    doc.year && !doc.venue?.includes(doc.year) ? doc.year : ''
  ].filter(Boolean);
  const doi = doc.doi?.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '').trim();
  const web = safeWeb(doc.url);
  const showWeb = Boolean(web) && (!doi || !web!.toLowerCase().includes(doi.toLowerCase()));
  const ext = {
    class: 'external inline-flex items-center min-h-6 min-w-6 mobile:min-h-11 mobile:min-w-11',
    target: '_blank',
    rel: 'noopener noreferrer'
  } as const;
  return (
    <>
      <header class="abstract-header">
        <div class="abstract-badge-row flex items-center gap-2 flex-wrap">
          <span class="abstract-badge">{abstractOnlyLabel()}</span>
        </div>
        <h1 class="abstract-title abstract-block" data-anchor="abs-title">
          {title}
        </h1>
        {meta.length > 0 && <p class="abstract-byline">{meta.join(' · ')}</p>}
        {(doi || showWeb) && (
          <div class="abstract-links flex flex-wrap gap-3">
            {doi && (
              <a {...ext} href={'https://doi.org/' + encodeURIComponent(doi).replace(/%2F/gi, '/')}>
                {`DOI: ${doi} ↗`}
              </a>
            )}
            {showWeb && (
              <a {...ext} href={web}>
                {label('Publisher page ↗', '出版商页面 ↗')}
              </a>
            )}
          </div>
        )}
      </header>
      <section class="abstract-body">
        <h2 class="abstract-section-title">{label('Abstract', '摘要')}</h2>
        {paras.length > 0 ? (
          paras.map((text, i) => (
            <p key={i} class="abstract-paragraph abstract-block" data-anchor={`abs-p-${i + 1}`}>
              {text}
            </p>
          ))
        ) : (
          <p class="abstract-empty text-muted text-sm italic">
            {label('No abstract text was imported for this record.', '此文献条目暂无摘要文本。')}
          </p>
        )}
      </section>
      {onAttach && <AbstractAttachZone onAttach={onAttach} />}
    </>
  );
}

export function mountAbstractSource(
  doc: DocumentInfo,
  host: HTMLElement,
  onAttach?: (file: File) => Promise<void>
): { title: string; paras: string[]; dispose: () => void } {
  const title = doc.paperTitle || doc.title;
  const paras = (doc.abstract ?? '')
    .split(/\n\s*\n+/)
    .map(p => p.trim())
    .filter(Boolean);
  const dispose = mountIsland(
    host,
    <AbstractSheet doc={doc} title={title} paras={paras} onAttach={onAttach} />
  );
  return { title, paras, dispose };
}
