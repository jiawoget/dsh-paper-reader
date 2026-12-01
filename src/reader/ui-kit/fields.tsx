import type { ComponentChildren, ComponentProps, HTMLAttributes, Ref } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

// COMPAT: Preact 11 models <input> as a discriminated union on `type`, rejecting a union prop directly.
const KIND = {
  text: { type: 'text' as const },
  url: { type: 'url' as const },
  email: { type: 'email' as const },
  password: { type: 'password' as const }
};

const Wrap = (p: { label: string; hidden?: boolean; children: ComponentChildren }) => (
  <label class="field" hidden={p.hidden}>
    <span>{p.label}</span>
    {p.children}
  </label>
);

export function TextField(p: {
  label: string;
  name?: string;
  id?: string;
  type?: keyof typeof KIND;
  defaultValue?: string;
  placeholder?: string;
  maxLength?: number;
  inputMode?: HTMLAttributes<HTMLInputElement>['inputMode'];
  pattern?: string;
  required?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const { label, hidden, inputRef, type = 'text', ...rest } = p;
  return (
    <Wrap label={label} hidden={hidden}>
      <input {...rest} {...KIND[type]} ref={inputRef} autoComplete="off" />
    </Wrap>
  );
}

export function SelectField(p: {
  label: string;
  name?: string;
  id?: string;
  ariaLabel?: string;
  value?: string;
  defaultValue?: string;
  options: readonly (readonly [string, string])[];
  onChange?: (value: string) => void;
  selectRef?: Ref<HTMLSelectElement>;
}) {
  const { label, ariaLabel, defaultValue, options, onChange, selectRef, ...rest } = p;
  const elRef = useRef<HTMLSelectElement | null>(null);
  const initial = useRef(rest.value === undefined ? defaultValue : undefined);
  // COMPAT: Preact 11 core does not map `defaultValue` on <select>; apply once on mount so user picks survive re-renders.
  useLayoutEffect(() => {
    const el = elRef.current;
    const def = initial.current;
    if (el && def !== undefined) {
      for (const opt of el.options) {
        opt.defaultSelected = opt.value === def;
      }
      el.value = def;
    }
  }, []);
  const bindRef = (el: HTMLSelectElement | null) => {
    elRef.current = el;
    if (typeof selectRef === 'function') {
      selectRef(el);
    } else if (selectRef) {
      selectRef.current = el;
    }
  };
  const chg = onChange
    ? (e: Event) => onChange((e.currentTarget as HTMLSelectElement).value)
    : undefined;
  return (
    <Wrap label={label}>
      <select aria-label={ariaLabel ?? label} {...rest} ref={bindRef} onChange={chg}>
        {options.map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
    </Wrap>
  );
}

export function SecretField(p: {
  label: string;
  name: string;
  clearName: string;
  saved: boolean;
  savedPlaceholder: string;
  placeholder: string;
  clearLabel: string;
}) {
  const ph = p.saved ? p.savedPlaceholder : p.placeholder;
  return (
    <>
      <TextField label={p.label} name={p.name} type="password" placeholder={ph} />
      <label class="check-row" hidden={!p.saved}>
        <input type="checkbox" name={p.clearName} />
        {p.clearLabel}
      </label>
    </>
  );
}

export function TextAreaField(p: ComponentProps<'textarea'> & { label: string }) {
  const { label, ...rest } = p;
  return (
    <Wrap label={label}>
      <textarea maxLength={8000} {...rest} />
    </Wrap>
  );
}
