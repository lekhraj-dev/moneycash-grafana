'use client';

import {
  DataTableColumnFilter,
  DataTablePagination,
  queueFilterChipLabel,
  type ColumnFilters,
  type DataTableColumn,
  type DataTableRowKey,
  type SortState,
} from '@/components/ui/data-table';
import { cx } from '@/lib/cx';
import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export type QueueDataTableProps<T, K extends string> = {
  items: T[];
  columns: ReadonlyArray<DataTableColumn<T, K>>;
  allColumns: ReadonlyArray<DataTableColumn<T, K>>;
  hiddenKeys: string[];
  onToggleColumn: (key: string) => void;
  getRowKey: (item: T, index: number) => string | number;
  entityLabel: string;
  loading: boolean;
  error: string | null;
  onRetry?: () => void;
  emptyMessage?: string;
  noResultsMessage?: string;
  toolbarActions?: ReactNode;
  showToolbar: boolean;
  minWidth?: string;
  tableClassName?: string;
  renderRowClassName?: (item: T, index: number) => string | undefined;
  getRowHref?: (item: T) => string;
  className?: string;
  bordered: boolean;
  activeFilters: ColumnFilters;
  activeSort: SortState<K>;
  hasFilters: boolean;
  setFilterValue: (key: K, value: string) => void;
  changeSort: (key: K) => void;
  clearFilters: () => void;
  selectable: boolean;
  isRowSelected: (key: DataTableRowKey) => boolean;
  selectedCount: number;
  allPageSelected: boolean;
  pageKeyCount: number;
  togglePageSelection: (checked: boolean) => void;
  toggleRowSelection: (key: DataTableRowKey, checked: boolean) => void;
  showPagination: boolean;
  pagination: {
    page: number;
    total: number;
    start: number;
    end: number;
    count: number;
    pageSize: number;
    pageSizeOptions?: number[];
    onPageSizeChange?: (size: number) => void;
    onPrev: () => void;
    onNext: () => void;
  };
};

const GHOST_BUTTON =
  'h-8 cursor-pointer whitespace-nowrap rounded-lg border border-[var(--los-input-border)] bg-transparent px-2.5 text-[0.78rem] font-semibold text-brand-text hover:bg-[rgba(20,150,243,0.06)]';

function SortMark({ active, dir }: { active: boolean; dir?: 'asc' | 'desc' }) {
  if (!active) return null;
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {dir === 'asc' ? <polyline points="6 14 12 8 18 14" /> : <polyline points="6 10 12 16 18 10" />}
    </svg>
  );
}

function TableSizeIcon({ maximized }: { maximized: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {maximized ? (
        <>
          <polyline points="4 14 10 14 10 20" />
          <polyline points="20 10 14 10 14 4" />
          <line x1="14" y1="10" x2="21" y2="3" />
          <line x1="3" y1="21" x2="10" y2="14" />
        </>
      ) : (
        <>
          <polyline points="15 3 21 3 21 9" />
          <polyline points="9 21 3 21 3 15" />
          <line x1="21" y1="3" x2="14" y2="10" />
          <line x1="3" y1="21" x2="10" y2="14" />
        </>
      )}
    </svg>
  );
}

export function QueueDataTable<T, K extends string>({
  items,
  columns,
  allColumns,
  hiddenKeys,
  onToggleColumn,
  getRowKey,
  entityLabel,
  loading,
  error,
  onRetry,
  emptyMessage,
  noResultsMessage,
  toolbarActions,
  showToolbar,
  minWidth,
  tableClassName,
  renderRowClassName,
  getRowHref,
  className,
  bordered,
  activeFilters,
  activeSort,
  hasFilters,
  setFilterValue,
  changeSort,
  clearFilters,
  selectable,
  isRowSelected,
  selectedCount,
  allPageSelected,
  pageKeyCount,
  togglePageSelection,
  toggleRowSelection,
  showPagination,
  pagination,
}: QueueDataTableProps<T, K>) {
  const router = useRouter();
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const columnsRef = useRef<HTMLDivElement>(null);
  const headRefs = useRef<Record<string, HTMLTableCellElement | null>>({});
  const [pinLeft, setPinLeft] = useState<Record<string, number>>({});
  const padY = 'py-2.5';

  const pinnedKeys = [
    ...(selectable ? ['_select'] : []),
    ...columns.filter((column) => column.pinned).map((column) => column.key),
  ];
  const lastPinned = pinnedKeys[pinnedKeys.length - 1];

  const pinKeySig = pinnedKeys.join('|');

  useLayoutEffect(() => {
    let left = 0;
    const next: Record<string, number> = {};
    for (const key of pinKeySig.split('|').filter(Boolean)) {
      next[key] = left;
      left += headRefs.current[key]?.offsetWidth ?? 0;
    }
    setPinLeft((prev) => {
      const keys = Object.keys(next);
      const same = keys.length === Object.keys(prev).length && keys.every((key) => prev[key] === next[key]);
      return same ? prev : next;
    });
  }, [pinKeySig, items.length, selectable, maximized]);

  useEffect(() => {
    if (!maximized) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !columnsOpen) setMaximized(false);
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [maximized, columnsOpen]);

  useEffect(() => {
    if (!columnsOpen) return;
    function onPointer(event: MouseEvent) {
      if (!columnsRef.current?.contains(event.target as Node)) setColumnsOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setColumnsOpen(false);
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [columnsOpen]);

  const activeChips = allColumns.filter((column) => activeFilters[column.key]?.trim());
  const filtersActive = hasFilters;
  const showSelection = selectedCount > 0;

  const pinStyle = (key: string) =>
    pinLeft[key] == null ? undefined : { position: 'sticky' as const, left: pinLeft[key], zIndex: 2 };

  const headerPinStyle = (key: string) =>
    pinLeft[key] == null
      ? { position: 'sticky' as const, top: 0, zIndex: 3 }
      : { position: 'sticky' as const, top: 0, left: pinLeft[key], zIndex: 4 };

  return (
    <div
      className={cx(
        'flex min-h-0 w-full max-w-full flex-1 flex-col',
        bordered && 'rounded-xl border border-[var(--los-panel-border)] bg-[var(--los-input-bg)]',
        maximized && 'fixed inset-0 z-[80] h-dvh max-h-dvh rounded-none',
        className,
      )}
    >
      {showToolbar ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[rgba(23,44,113,0.08)] px-3 py-2.5">
          {activeChips.map((column) => (
            <span
              key={column.key}
              className="inline-flex h-7 max-w-[240px] items-center gap-1.5 rounded-full border border-[rgba(20,150,243,0.28)] bg-[rgba(20,150,243,0.08)] px-2.5 text-[0.74rem] font-semibold text-brand-navy"
            >
              <span className="text-brand-muted">{column.label}</span>
              <span className="truncate">{queueFilterChipLabel(column, activeFilters[column.key] ?? '')}</span>
            </span>
          ))}
          <span className="min-w-[8px] flex-1" />
          <button
            type="button"
            onClick={clearFilters}
            disabled={!filtersActive}
            className={cx(GHOST_BUTTON, 'disabled:cursor-not-allowed disabled:opacity-40')}
          >
            Clear filters
          </button>
          <div className="relative" ref={columnsRef}>
            <button
              type="button"
              className={cx(GHOST_BUTTON, columnsOpen && 'border-[rgba(20,150,243,0.4)] text-brand-blue')}
              aria-expanded={columnsOpen}
              onClick={() => setColumnsOpen((open) => !open)}
            >
              Columns
            </button>
            {columnsOpen ? (
              <div className="absolute right-0 z-30 mt-1 max-h-72 w-52 overflow-auto rounded-lg border border-[var(--los-panel-border)] bg-[var(--los-input-bg)] p-1.5">
                {allColumns.map((column) => {
                  const checked = column.pinned || !hiddenKeys.includes(column.key);
                  return (
                    <label
                      key={column.key}
                      className={cx(
                        'flex items-center gap-2 rounded-md px-2 py-1.5 text-[0.78rem] text-brand-text',
                        column.pinned ? 'opacity-60' : 'cursor-pointer hover:bg-[rgba(20,150,243,0.06)]',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={column.pinned}
                        onChange={() => onToggleColumn(column.key)}
                        className="h-3.5 w-3.5 accent-[#1496f3]"
                      />
                      {column.label}
                    </label>
                  );
                })}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className={cx(GHOST_BUTTON, 'grid w-8 place-items-center px-0', maximized && 'border-[rgba(20,150,243,0.4)] text-brand-blue')}
            aria-pressed={maximized}
            aria-label={maximized ? 'Restore table' : 'Maximize table'}
            title={maximized ? 'Restore' : 'Maximize'}
            onClick={() => setMaximized((open) => !open)}
          >
            <TableSizeIcon maximized={maximized} />
          </button>
          {toolbarActions}
        </div>
      ) : null}

      {error && pagination.count === 0 && items.length === 0 ? (
        <QueueMessage
          message={error}
          action={onRetry ? { label: 'Retry', onClick: onRetry } : undefined}
          tone="danger"
        />
      ) : loading && items.length === 0 ? (
        <div className="grid gap-2 p-4">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-8 animate-pulse rounded-md bg-[rgba(23,44,113,0.06)]" />
          ))}
        </div>
      ) : (
        <>
          <div className="min-h-0 w-full min-w-0 max-w-full flex-1 overflow-auto">
            <table
              className={cx('border-separate border-spacing-0 text-left text-[0.84rem] tabular-nums', tableClassName)}
              style={{ width: minWidth, minWidth }}
            >
              <thead>
                <tr className="border-b border-[rgba(23,44,113,0.08)] bg-[var(--los-input-bg)] text-left">
                  {selectable ? (
                    <th
                      ref={(node) => {
                        headRefs.current._select = node;
                      }}
                      style={headerPinStyle('_select')}
                      className="sticky top-0 z-[4] w-9 bg-[var(--los-table-header)] px-3 py-1.5 align-middle shadow-[inset_0_-1px_0_rgba(23,44,113,0.1)]"
                    >
                      <SelectionBox
                        checked={allPageSelected}
                        indeterminate={!allPageSelected && items.some((item, index) => isRowSelected(getRowKey(item, index)))}
                        disabled={pageKeyCount === 0}
                        onChange={togglePageSelection}
                        label={`Select all ${entityLabel} on this page`}
                      />
                    </th>
                  ) : null}
                  {columns.map((column) => {
                    const filter = column.filter && typeof column.filter === 'object' ? column.filter : null;
                    const sortable = column.sortable !== false && (column.getSortValue != null || column.getFilterValue != null);
                    const sortActive = activeSort?.key === column.key;
                    return (
                      <th
                        key={column.key}
                        ref={(node) => {
                          headRefs.current[column.key] = node;
                        }}
                        style={column.pinned ? headerPinStyle(column.key) : { position: 'sticky', top: 0, zIndex: 3 }}
                        className={cx(
                          'sticky top-0 z-[3] whitespace-nowrap bg-[var(--los-table-header)] px-3 py-1.5 align-top',
                          column.pinned && 'z-[4]',
                          column.key === lastPinned
                            ? 'border-r border-[rgba(23,44,113,0.12)] shadow-[inset_0_-1px_0_rgba(23,44,113,0.1),4px_0_8px_-4px_rgba(18,36,79,0.28)]'
                            : 'shadow-[inset_0_-1px_0_rgba(23,44,113,0.1)]',
                          column.headerClassName,
                        )}
                      >
                        <div className="flex min-w-[88px] flex-col">
                          {sortable ? (
                            <button
                              type="button"
                              onClick={() => changeSort(column.key)}
                              className={cx(
                                'inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left text-[0.68rem] font-semibold uppercase tracking-[0.04em]',
                                sortActive ? 'text-brand-blue' : 'text-brand-muted hover:text-brand-text',
                              )}
                              title={`Sort by ${column.label}`}
                            >
                              {column.label}
                              <SortMark active={sortActive} dir={activeSort?.dir} />
                            </button>
                          ) : (
                            <span className="text-[0.68rem] font-semibold uppercase tracking-[0.05em] text-brand-muted">
                              {column.label}
                            </span>
                          )}
                          {filter ? (
                            <DataTableColumnFilter
                              type={filter.type}
                              value={activeFilters[column.key] ?? ''}
                              onChange={(value) => setFilterValue(column.key, value)}
                              placeholder={filter.placeholder}
                              options={filter.options}
                              min={filter.min}
                              max={filter.max}
                              maxDate={filter.maxDate}
                              step={filter.step}
                              presets={filter.presets}
                              title={column.label}
                              aria-label={`Filter ${column.label}`}
                            />
                          ) : null}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={columns.length + (selectable ? 1 : 0)} className="px-4 py-10 text-center text-[0.84rem] text-brand-muted">
                      <span className="inline-block animate-pulse">Loading {entityLabel}…</span>
                    </td>
                  </tr>
                ) : error ? (
                  <tr>
                    <td colSpan={columns.length + (selectable ? 1 : 0)} className="px-4 py-10 text-center">
                      <p className="m-0 text-[0.86rem] text-[#8d3434]">{error}</p>
                      {onRetry ? (
                        <button type="button" onClick={onRetry} className={cx(GHOST_BUTTON, 'mt-3')}>
                          Retry
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={columns.length + (selectable ? 1 : 0)} className="px-4 py-12 text-center text-[0.84rem] text-brand-muted">
                      {filtersActive
                        ? (noResultsMessage ?? `No ${entityLabel} match your filters.`)
                        : (emptyMessage ?? `No ${entityLabel} available right now.`)}
                    </td>
                  </tr>
                ) : (
                  items.map((item, index) => {
                    const rowKey = getRowKey(item, index);
                    const selected = isRowSelected(rowKey);
                    const customClass = renderRowClassName?.(item, index);
                    const striped = index % 2 === 1;
                    const rowBg = selected
                      ? 'bg-[rgba(20,150,243,0.12)]'
                      : striped
                        ? 'bg-[var(--los-row-stripe)] group-hover:bg-[var(--los-row-hover)]'
                        : 'bg-[var(--los-input-bg)] group-hover:bg-[var(--los-row-hover)]';
                    const pinCellClass = customClass ? 'bg-inherit' : rowBg;
                    const pinTint = selected
                      ? 'rgba(20,150,243,0.12)'
                      : striped
                        ? 'var(--los-row-stripe)'
                        : 'transparent';
                    const pinnedFill =
                      'bg-[var(--los-pin-bg)] group-hover:[background-image:linear-gradient(var(--los-row-hover),var(--los-row-hover))]';
                    const href = getRowHref?.(item);
                    return (
                      <tr
                        key={rowKey}
                        className={cx(
                          'group',
                          href && 'cursor-pointer',
                          customClass ??
                            cx(
                              'border-b border-[rgba(23,44,113,0.06)]',
                              selected ? 'bg-[rgba(20,150,243,0.12)]' : striped ? 'bg-[var(--los-row-stripe)]' : 'bg-[var(--los-input-bg)]',
                              'hover:bg-[var(--los-row-hover)]',
                            ),
                        )}
                        onClick={
                          href
                            ? (event) => {
                                const target = event.target;
                                if (target instanceof Element && target.closest('a, button, input, select, textarea, label')) return;
                                router.push(href);
                              }
                            : undefined
                        }
                      >
                        {selectable ? (
                          <td
                            className={cx(
                              'w-9 border-b border-[rgba(23,44,113,0.06)] px-3 align-middle',
                              pinLeft._select != null && 'sticky z-[2]',
                              pinnedFill,
                            )}
                            style={{
                              ...pinStyle('_select'),
                              backgroundImage: `linear-gradient(${pinTint}, ${pinTint})`,
                            }}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <span className={cx('inline-flex py-2.5', showSelection || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100')}>
                              <SelectionBox
                                checked={selected}
                                onChange={(checked) => toggleRowSelection(rowKey, checked)}
                                label="Select row"
                              />
                            </span>
                          </td>
                        ) : null}
                        {columns.map((column) => (
                          <td
                            key={column.key}
                            style={
                              column.pinned
                                ? { ...pinStyle(column.key), backgroundImage: `linear-gradient(${pinTint}, ${pinTint})` }
                                : undefined
                            }
                            className={cx(
                              'border-b border-[rgba(23,44,113,0.06)] px-3 align-middle',
                              column.pinned && pinLeft[column.key] != null && 'sticky z-[2]',
                              padY,
                              column.cellClassName,
                              column.key === lastPinned && 'border-r border-[rgba(23,44,113,0.12)] shadow-[4px_0_8px_-4px_rgba(18,36,79,0.28)]',
                              column.pinned ? pinnedFill : pinCellClass,
                            )}
                          >
                            {column.render(item, index)}
                          </td>
                        ))}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          {showPagination ? (
            <div className="shrink-0">
              <DataTablePagination
                page={pagination.page}
                total={pagination.total}
                start={pagination.start}
                end={pagination.end}
                count={pagination.count}
                entityLabel={entityLabel}
                onPrev={pagination.onPrev}
                onNext={pagination.onNext}
                pageSize={pagination.pageSize}
                pageSizeOptions={pagination.pageSizeOptions}
                onPageSizeChange={pagination.onPageSizeChange}
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

function QueueMessage({
  message,
  action,
  tone,
}: {
  message: string;
  action?: { label: string; onClick: () => void };
  tone: 'danger';
}) {
  return (
    <div className="grid gap-3 p-8 text-center">
      <p className={cx('m-0 text-[0.88rem]', tone === 'danger' && 'text-[#8d3434]')}>{message}</p>
      {action ? (
        <button type="button" onClick={action.onClick} className={cx(GHOST_BUTTON, 'mx-auto')}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

function SelectionBox({
  checked,
  indeterminate = false,
  disabled = false,
  onChange,
  label,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
      aria-label={label}
      className="h-4 w-4 cursor-pointer accent-[#1496f3] disabled:cursor-not-allowed disabled:opacity-40"
    />
  );
}
