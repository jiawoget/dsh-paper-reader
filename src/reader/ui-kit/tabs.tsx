import type { ComponentChildren, Ref } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

export interface TabItem<T extends string> {
  key: T;
  id?: string;
  label: string;
  controls?: string;
}

export function Tabs<T extends string>(p: {
  items: readonly TabItem<T>[];
  active: T;
  onChange: (key: T) => void;
  ariaLabel: string;
  listClass?: string;
  tabClass?: string;
  autoFocusActive?: boolean;
  tabRefs?: { current: Partial<Record<T, HTMLButtonElement | null>> };
}) {
  const local = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});
  const refs = p.tabRefs ?? local;
  const pending = useRef<T | null>(p.autoFocusActive ? p.active : null);

  useLayoutEffect(() => {
    const k = pending.current;
    if (k) {
      pending.current = null;
      refs.current[k]?.focus({ preventScroll: true });
    }
  }, [p.active, refs]);

  const onKey = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) {
      return;
    }
    const n = p.items.length;
    const i = p.items.findIndex(it => it.key === p.active);
    const next = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[
      e.key
    ];
    if (next !== undefined) {
      e.preventDefault();
      const target = p.items[next].key;
      if (target === p.active) {
        refs.current[target]?.focus({ preventScroll: true });
        return;
      }
      pending.current = target;
      p.onChange(target);
    }
  };

  return (
    <div class={p.listClass ?? 'tabs'} role="tablist" aria-label={p.ariaLabel} onKeyDown={onKey}>
      {p.items.map(it => {
        const on = it.key === p.active;
        const bind = (n: HTMLButtonElement | null) => void (refs.current[it.key] = n);
        return (
          <button
            key={it.key}
            ref={bind}
            id={it.id}
            type="button"
            role="tab"
            class={p.tabClass ?? 'btn'}
            aria-controls={it.controls}
            aria-selected={on ? 'true' : 'false'}
            tabIndex={on ? 0 : -1}
            onClick={() => {
              pending.current = null;
              p.onChange(it.key);
            }}
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

export const TabPanel = (p: {
  id: string;
  labelledBy: string;
  hidden?: boolean;
  panelRef?: Ref<HTMLDivElement>;
  children: ComponentChildren;
}) => (
  <div ref={p.panelRef} id={p.id} role="tabpanel" aria-labelledby={p.labelledBy} hidden={p.hidden}>
    {p.children}
  </div>
);
