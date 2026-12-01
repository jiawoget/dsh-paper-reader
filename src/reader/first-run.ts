import type {
  IntakeCarrier,
  IntakeFallbackReason,
  IntakeInputKind,
  IntakeMetadata
} from '../shared/academic-intake.js';
import type { DocumentInfo } from '../shared/types.js';
import { IMPORT_FILE_ACCEPT } from './pdf-import.js';
import { byId, el, icon, isZhLocale, message, readerLabel as t, toast } from './ui.js';

const SAMPLE_DOC_ID = 'pagedattention';
export const isSampleDocument = (doc: Pick<DocumentInfo, 'id'> | null | undefined): boolean =>
  doc?.id === SAMPLE_DOC_ID;

const KIND_LABELS: Record<IntakeInputKind, readonly [string, string]> = {
  'arxiv-id': ['arXiv ID', 'arXiv 编号'],
  'arxiv-abs': ['arXiv abstract', 'arXiv 摘要页'],
  'arxiv-html': ['arXiv HTML', 'arXiv HTML'],
  'arxiv-pdf': ['Direct PDF', '直链 PDF'],
  doi: ['DOI', 'DOI'],
  'pdf-url': ['Direct PDF', '直链 PDF'],
  'web-url': ['Web article', '网页文章']
};
const FALLBACK_LABELS: Record<IntakeFallbackReason, readonly [string, string]> = {
  'arxiv-html-unavailable': ['HTML unavailable → PDF', 'HTML 不可用 → 已回退 PDF'],
  'arxiv-pdf-unavailable': ['PDF unavailable → abstract HTML', 'PDF 不可用 → 已回退摘要 HTML'],
  'arxiv-abs-fallback': [
    'HTML/PDF unavailable → abstract HTML',
    'HTML/PDF 不可用 → 已回退摘要 HTML'
  ],
  'doi-pdf-unavailable': ['PDF unavailable → HTML', 'PDF 不可用 → 已回退 HTML']
};

export const intakeKindLabel = (kind: IntakeInputKind, zh = isZhLocale()): string =>
  KIND_LABELS[kind][zh ? 1 : 0];

export function intakePreviewText(
  kind: IntakeInputKind,
  preferred?: IntakeCarrier,
  zh = isZhLocale()
): string {
  if (kind === 'doi') {
    return zh ? '优先 PDF · 不可用时回退 HTML' : 'PDF · HTML fallback';
  }
  if (kind === 'pdf-url') {
    return 'PDF';
  }
  if (kind === 'web-url') {
    return '';
  }
  return preferred === 'pdf' ? 'PDF' : zh ? '偏好 HTML · 不可用时回退 PDF' : 'HTML · PDF fallback';
}

export function formatIntakeToast(intake: IntakeMetadata | undefined, zh = isZhLocale()): string {
  if (
    !intake ||
    (intake.inputKind === 'web-url' && intake.acquired === 'html' && !intake.fallback)
  ) {
    return '';
  }
  const kind = intakeKindLabel(intake.inputKind, zh);
  if (intake.fallback) {
    return `${kind} · ${FALLBACK_LABELS[intake.fallback][zh ? 1 : 0]}`;
  }
  const carrier = intake.acquired.toUpperCase();
  return zh ? `${kind} · 已导入 ${carrier}` : `${kind} · Imported ${carrier}`;
}

export function mountFirstRunBanner(onImportFiles: (files: readonly File[]) => Promise<void>): {
  sync: (doc: DocumentInfo) => void;
} {
  const banner = el('div', 'sample-banner');
  banner.id = 'sampleBanner';
  banner.hidden = true;
  banner.setAttribute('role', 'region');
  banner.ariaLabel = t('Sample document', '示例文档');
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = IMPORT_FILE_ACCEPT;
  fileInput.multiple = true;
  fileInput.hidden = true;
  const cta = el('button', 'btn primary sample-cta');
  cta.id = 'openMyPdf';
  cta.type = 'button';
  cta.append(icon('import', 16), el('span', '', t('Open my PDF', '打开我的 PDF')));
  cta.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files ?? []);
    if (!files.length) {
      return;
    }
    cta.disabled = true;
    void onImportFiles(files)
      .catch(error => toast(message(error)))
      .finally(() => {
        cta.disabled = false;
        fileInput.value = '';
      });
  });
  banner.append(el('span', 'sample-badge', t('Sample', '示例')), cta, fileInput);
  byId('paperScroll').prepend(banner);
  return {
    sync: doc => {
      banner.hidden = !isSampleDocument(doc);
    }
  };
}
