import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { ModelDescriptor, ModelMode } from '../types';

export interface MenuOption<T extends string> {
  value: T;
  label: string;
  sub?: string;
  help?: string;
}

interface SelectMenuProps<T extends string> {
  options: MenuOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  /** 'field': full-width with a second line; 'compact': fits its content, for filter rows */
  variant?: 'field' | 'compact';
  /** Shown on the button instead of the selected label (e.g. "Tier" when the filter is off) */
  buttonText?: string;
}

/** "BTC-B OSCD (10m Sentinel-2 Swin-Base + UperNet)" -> ["BTC-B OSCD", "10m Sentinel-2 Swin-Base + UperNet"] */
function splitName(name: string): [string, string] {
  const i = name.indexOf(' (');
  if (i < 0 || !name.endsWith(')')) return [name, ''];
  return [name.slice(0, i), name.slice(i + 2, -1)];
}

/**
 * Listbox that replaces the native <select>: an animated popover with the two-circle selection mark,
 * arrow keys / Home / End / Enter / Escape, closes on outside click.
 */
export function SelectMenu<T extends string>({ options, value, onChange, label, variant = 'field', buttonText }: SelectMenuProps<T>) {
  const models = options;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(() => Math.max(0, models.findIndex((m) => m.value === value)));
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const listId = useId();

  const current = models.find((m) => m.value === value) ?? models[0];
  const compact = variant === 'compact';
  const [up, setUp] = useState(false);

  const toggle = (next: boolean) => {
    if (next) {
      // Open upward when the list would run past the bottom of the window
      const r = buttonRef.current?.getBoundingClientRect();
      const need = models.length * (compact ? 44 : 52) + 16;
      setUp(!!r && window.innerHeight - r.bottom < need && r.top > window.innerHeight - r.bottom);
    }
    setOpen(next);
  };

  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, models.findIndex((m) => m.value === value)));
    listRef.current?.focus({ preventScroll: true });
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open, models, value]);

  const choose = (idx: number) => {
    const m = models[idx];
    if (m) onChange(m.value);
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  };

  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') setActive((i) => Math.min(models.length - 1, i + 1));
    else if (e.key === 'ArrowUp') setActive((i) => Math.max(0, i - 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(models.length - 1);
    else if (e.key === 'Enter' || e.key === ' ') choose(active);
    else if (e.key === 'Escape' || e.key === 'Tab') {
      setOpen(false);
      if (e.key === 'Escape') buttonRef.current?.focus({ preventScroll: true });
      return;
    } else return;
    e.preventDefault();
  };

  return (
    <div ref={rootRef} className={compact ? 'relative' : 'relative w-full'}>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`${label}: ${current?.label ?? ''}`}
        onClick={() => toggle(!open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            toggle(true);
          }
        }}
        className={`flex items-center gap-2 rounded-lg border bg-raised text-left hover:border-line-strong ${
          compact ? 'py-1.5 pr-1.5 pl-2.5' : 'w-full px-2.5 py-1.5'
        } ${open ? 'border-line-strong' : 'border-line'}`}
      >
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-[14px] ${compact ? 'font-medium text-ink-2' : 'font-semibold text-ink'}`}>
            {buttonText ?? current?.label}
          </span>
          {!compact && current?.sub && <span className="block truncate text-[12px] text-ink-3">{current.sub}</span>}
        </span>
        <ChevronDown
          className="h-4 w-4 shrink-0 text-ink-3"
          style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 300ms var(--ease)' }}
          aria-hidden="true"
        />
      </button>

      <ul
        ref={listRef}
        id={listId}
        role="listbox"
        tabIndex={-1}
        aria-label={label}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onKeyDown={onListKey}
        className={`absolute z-[60] ${up ? 'bottom-[calc(100%+6px)] origin-bottom' : 'top-[calc(100%+6px)] origin-top'} ${compact ? 'right-0 min-w-[150px]' : 'right-0 left-0'} rounded-xl border border-line-strong bg-raised p-1 shadow-[0_18px_40px_rgba(0,0,0,0.6)] outline-none ${
          open ? 'visible' : 'invisible'
        }`}
        style={{
          opacity: open ? 1 : 0,
          transform: open ? 'translateY(0) scale(1)' : `translateY(${up ? 4 : -4}px) scale(0.98)`,
          transition: open
            ? 'opacity 260ms var(--ease), transform 260ms var(--ease), visibility 0s'
            : 'opacity 200ms var(--ease), transform 200ms var(--ease), visibility 0s 200ms',
        }}
      >
        {models.map((m, idx) => {
          const name = m.label;
          const spec = m.sub;
          const selected = m.value === value;
          return (
            <li
              key={m.value}
              id={`${listId}-${idx}`}
              role="option"
              aria-selected={selected}
              title={m.help}
              onPointerEnter={() => setActive(idx)}
              onClick={() => choose(idx)}
              className={`flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 ${compact ? "whitespace-nowrap " : ""}${
                idx === active ? 'bg-raised-2' : ''
              }`}
            >
              {/* Same two-circle mark as the checkboxes */}
              <span
                aria-hidden="true"
                className={`mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                  selected ? 'border-ink-2' : 'border-line-strong'
                }`}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full bg-ink"
                  style={{ transform: selected ? 'scale(1)' : 'scale(0)', transition: 'transform 240ms var(--ease)' }}
                />
              </span>
              <span className="min-w-0">
                <span className={`block text-[14px] ${selected ? 'font-semibold text-ink' : 'font-medium text-ink-2'}`}>
                  {name}
                </span>
                {spec && <span className="block text-[12px] leading-snug text-ink-3">{spec}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Model choice in Detection settings: short name, with the model's inputs on the second line. */
export const ModelPicker: React.FC<{ models: ModelDescriptor[]; value: ModelMode; onChange: (id: ModelMode) => void }> = ({
  models,
  value,
  onChange,
}) => (
  <SelectMenu<ModelMode>
    label="Model"
    value={value}
    onChange={onChange}
    options={models.map((m) => {
      const [name, spec] = splitName(m.name);
      return { value: m.id, label: name, sub: spec, help: m.description };
    })}
  />
);
