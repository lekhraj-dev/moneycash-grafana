'use client';

import { cx } from '@/lib/cx';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const FIELD_CLASS =
  'mt-1.5 w-full min-w-[88px] h-[28px] rounded-[6px] border border-[rgba(23,44,113,0.12)] bg-white px-1.5 text-[0.72rem] font-medium text-brand-text placeholder:text-brand-muted/70';

const MAX_SUGGESTIONS = 12;

export function SuggestFilter({
  value,
  onChange,
  options,
  placeholder = 'Search…',
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options?: Array<{ value: string; label: string }>;
  placeholder?: string;
  'aria-label'?: string;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 160 });
  const listId = useId();
  const query = value.trim().toLowerCase();

  const matches = useMemo(() => {
    if (!query) return [];
    return (options ?? [])
      .filter(
        (option) =>
          option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query),
      )
      .sort((a, b) => {
        const rank = (label: string) => (label.toLowerCase().startsWith(query) ? 0 : 1);
        const byPrefix = rank(a.label) - rank(b.label);
        if (byPrefix !== 0) return byPrefix;
        return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
      })
      .slice(0, MAX_SUGGESTIONS);
  }, [options, query]);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setHighlight(0);
  }, [query]);

  const updatePosition = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const rect = input.getBoundingClientRect();
    const margin = 8;
    const width = Math.max(180, rect.width);
    const height = panelRef.current?.offsetHeight ?? 240;
    const maxLeft = window.innerWidth - width - margin;
    const left = Math.max(margin, Math.min(rect.left, maxLeft));
    const below = rect.bottom + 4;
    const top =
      below + height > window.innerHeight - margin
        ? Math.max(margin, rect.top - height - 4)
        : below;
    setPos({ top, left, width });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const frame = window.requestAnimationFrame(updatePosition);
    return () => window.cancelAnimationFrame(frame);
  }, [open, matches.length, updatePosition]);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (inputRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    }
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('mousedown', onPointer);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', onPointer);
    };
  }, [open, updatePosition]);

  function choose(next: string) {
    onChange(next);
    setOpen(false);
  }

  const showList = open && query.length > 0 && matches.length > 0;

  const panel = showList && mounted ? (
    <div
      ref={panelRef}
      id={listId}
      role="listbox"
      data-los-filter-layer=""
      className="fixed z-[90] overflow-hidden rounded-[10px] border border-[rgba(23,44,113,0.14)] bg-white py-1 shadow-[0_18px_50px_rgba(23,44,113,0.22)]"
      style={{ top: pos.top, left: pos.left, width: pos.width }}
    >
      <ul className="m-0 max-h-[220px] list-none overflow-y-auto p-0">
        {matches.map((option, index) => (
          <li key={option.value}>
            <button
              type="button"
              role="option"
              aria-selected={index === highlight}
              className={cx(
                'flex w-full cursor-pointer items-center px-2.5 py-1.5 text-left text-[0.75rem] font-semibold text-brand-navy',
                index === highlight ? 'bg-[rgba(20,150,243,0.1)]' : 'bg-transparent hover:bg-[rgba(20,150,243,0.07)]',
              )}
              onMouseEnter={() => setHighlight(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(option.value)}
            >
              {option.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  ) : null;

  return (
    <>
      <input
        ref={inputRef}
        type="search"
        value={value}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={showList ? listId : undefined}
        aria-label={ariaLabel ?? placeholder}
        placeholder={placeholder}
        className={cx(FIELD_CLASS, value.trim() && 'border-[rgba(20,150,243,0.28)]')}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setOpen(false);
            return;
          }
          if (!showList) return;
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setHighlight((current) => Math.min(current + 1, matches.length - 1));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setHighlight((current) => Math.max(current - 1, 0));
          } else if (event.key === 'Enter') {
            const picked = matches[highlight];
            if (!picked) return;
            event.preventDefault();
            choose(picked.value);
          }
        }}
      />
      {panel ? createPortal(panel, document.body) : null}
    </>
  );
}
