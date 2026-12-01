import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { classifyAcademicInput, parseAcademicInput } from '../../shared/academic-intake.js';
import { openStaxLocation } from '../../shared/openstax.js';
import type { ArxivFormat, OpenDocument } from '../../shared/types.js';
import { formatIntakeToast, intakeKindLabel, intakePreviewText } from '../first-run.js';
import { researchText } from '../research/labels.js';
import { api, message, readerLabel as t, safeWeb } from '../ui.js';
import { Btn } from './DocumentRow.js';
import { LIB_STATUS } from './library-format.js';

const C = {
  form: 'library-url mt-3 p-3 rounded-sm bg-surface-sunken',
  row: 'library-url-row flex items-center gap-2',
  inp: 'search flex-1 aria-[invalid=true]:border-danger',
  pre: 'library-intake-preview flex items-center gap-2 flex-wrap mt-2',
  fmt: 'library-arxiv-fmt flex items-center justify-between gap-2 flex-wrap mt-2'
};

function intakeCopy(
  raw: string,
  parsed: ReturnType<typeof parseAcademicInput>,
  kind: ReturnType<typeof classifyAcademicInput>,
  pref?: ArxivFormat
) {
  if (openStaxLocation(raw)) {
    return { btn: t('Open book', '打开书籍'), busy: t('Opening book…', '正在打开书籍…') };
  }
  const btn =
    parsed && parsed.kind !== 'url' ? t('Import paper', '导入论文') : t('Read article', '阅读文章');
  if (kind && kind !== 'web-url') {
    const k = intakeKindLabel(kind);
    const pr = intakePreviewText(kind, pref);
    return { btn, busy: t(`Importing ${k} (${pr})…`, `正在导入 ${k}（${pr}）…`) };
  }
  return { btn, busy: t('Opening web page…', '正在打开网页…') };
}

export function UrlIntakeForm(p: {
  open: boolean;
  defaultArxivFormat: ArxivFormat;
  isActive: () => boolean;
  onOpenDoc: (opened: OpenDocument) => Promise<void>;
}) {
  const inRef = useRef<HTMLInputElement | null>(null);
  const req = useRef(0);
  const openRef = useRef(p.open);
  openRef.current = p.open;
  const [rawUrl, setRawUrl] = useState('');
  const [manualFmt, setManualFmt] = useState<ArxivFormat | null>(null);
  const [busy, setBusy] = useState(false);
  const [st, setSt] = useState<{ text: string; url?: string; err?: boolean } | null>(null);

  useLayoutEffect(() => {
    ++req.current;
    setBusy(false);
    setSt(null);
    setManualFmt(null);
    if (p.open) {
      inRef.current?.focus();
    }
  }, [p.open]);

  const raw = rawUrl.trim();
  const parsed = parseAcademicInput(raw);
  const kind = openStaxLocation(raw) ? null : classifyAcademicInput(raw);
  const isArxiv = parsed?.kind === 'arxiv';
  const arxivFmt: ArxivFormat =
    manualFmt ?? (isArxiv ? parsed.explicitFormat : undefined) ?? p.defaultArxivFormat;
  const copy = intakeCopy(raw, parsed, kind, isArxiv ? arxivFmt : undefined);
  const showIntake = Boolean(kind && kind !== 'web-url');

  const onInput = (e: Event) => {
    const val = (e.currentTarget as HTMLInputElement).value;
    ++req.current;
    setRawUrl(val);
    setBusy(false);
    setSt(null);
    if (parseAcademicInput(val.trim())?.kind !== 'arxiv') {
      setManualFmt(null);
    }
  };

  const onSubmit = async (e: Event) => {
    e.preventDefault();
    if (!parsed) {
      const badScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
      const text = badScheme
        ? t('Enter an http or https web address.', '请输入以 http 或 https 开头的网页地址。')
        : t(
            'Enter an http/https URL, arXiv ID, or DOI.',
            '请输入 http/https 网址、arXiv 编号或 DOI。'
          );
      setSt({ text, err: true });
      inRef.current?.focus();
      return;
    }
    const ver = ++req.current;
    setBusy(true);
    setSt({ text: copy.busy });
    try {
      const opened = await api('web.open', {
        url: raw,
        ...(isArxiv ? { arxivFormat: arxivFmt } : {})
      });
      if (ver === req.current && openRef.current && p.isActive()) {
        const notice = formatIntakeToast(opened.intake);
        if (notice) {
          setSt({ text: notice });
        }
        await p.onOpenDoc(opened);
      }
    } catch (error) {
      if (ver !== req.current || !p.isActive()) {
        return;
      }
      const url = safeWeb(parsed.kind === 'arxiv' ? parsed.absUrl : parsed.url) ?? undefined;
      setBusy(false);
      setSt({ text: message(error), url, err: true });
      inRef.current?.focus();
    } finally {
      if (ver === req.current && p.isActive()) {
        setBusy(false);
      }
    }
  };

  const fmtLbl = researchText.arxivFormat();
  const ph = t(
    'https://…, 2309.06180, or 10.1145/…',
    'https://…、arXiv 编号（2309.06180）或 DOI（10.1145/…）'
  );
  return (
    <form
      id="library-url-form"
      class={C.form}
      hidden={!p.open}
      noValidate
      onSubmit={e => void onSubmit(e)}
    >
      <label htmlFor="library-url" class="block mb-1.5 text-[13px] font-semibold">
        {t('Web address', '网页地址')}
      </label>
      <div class={C.row}>
        <input
          ref={inRef}
          id="library-url"
          type="text"
          inputMode="url"
          spellcheck={false}
          autoComplete="off"
          required
          class={C.inp}
          placeholder={ph}
          value={rawUrl}
          aria-invalid={st?.err ? 'true' : undefined}
          aria-describedby={st?.err ? 'library-url-status' : undefined}
          onInput={onInput}
        />
        <Btn type="submit" cls="btn primary" off={busy}>
          {copy.btn}
        </Btn>
      </div>
      <div
        class={C.pre}
        hidden={!showIntake}
        data-intake-kind={showIntake && kind ? kind : undefined}
      >
        <span class="intake-kind-chip">{kind ? intakeKindLabel(kind) : ''}</span>
        <span class="intake-carrier-hint text-xs text-muted">
          {kind ? intakePreviewText(kind, isArxiv ? arxivFmt : undefined) : ''}
        </span>
      </div>
      <div class={C.fmt} hidden={!isArxiv}>
        <span class="text-xs font-medium text-muted">{fmtLbl}</span>
        <div class="arxiv-fmt-seg" role="group" aria-label={fmtLbl}>
          {(['html', 'pdf'] as const).map(f => (
            <button
              key={f}
              type="button"
              class="arxiv-fmt-btn"
              data-format={f}
              aria-pressed={arxivFmt === f ? 'true' : 'false'}
              onClick={() => setManualFmt(f)}
            >
              {f.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <div id="library-url-status" class={`${LIB_STATUS} mb-0`} role="status" aria-live="polite">
        {st?.text}
        {st?.url && (
          <>
            {' '}
            <a class="external" href={st.url} target="_blank" rel="noopener noreferrer">
              {t('Open original page', '打开原网页')}
            </a>
          </>
        )}
      </div>
    </form>
  );
}
