import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { DocumentInfo } from '../../shared/types.js';
import { readerLabel as t, sourceUrl } from '../ui.js';

export function CompareDocuments({
  docs,
  close
}: {
  docs: [DocumentInfo, DocumentInfo];
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [first, setFirst] = useState(0);
  const [active, setActive] = useState(0);
  // Keep each frame and its URL stable when the order or visible paper changes.
  const [addresses] = useState(() =>
    docs.map(doc =>
      sourceUrl(
        doc.id,
        Number(localStorage.getItem('reader.page.' + doc.id)) || doc.meta?.lastPage || 1
      )
    )
  );
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      class="library-compare"
      aria-label={t('Compare papers', '对照阅读')}
      onCancel={close}
    >
      <header>
        <button type="button" class="btn" onClick={() => setFirst(1 - first)}>
          {t('Swap sides', '交换位置')}
        </button>
        <button type="button" class="btn" onClick={close}>
          {t('Exit comparison', '退出对照')}
        </button>
      </header>
      <nav aria-label={t('Visible paper', '当前文章')}>
        {docs.map((doc, i) => (
          <button
            key={doc.id}
            type="button"
            aria-pressed={active === i}
            onClick={() => setActive(i)}
          >
            {doc.title}
          </button>
        ))}
      </nav>
      <div class="comparison-panes">
        {docs.map((doc, i) => (
          <section key={doc.id} style={{ order: first === i ? 0 : 1 }} data-active={active === i}>
            <h3>{doc.title}</h3>
            <iframe title={doc.title} src={addresses[i]} />
          </section>
        ))}
      </div>
    </dialog>
  );
}
