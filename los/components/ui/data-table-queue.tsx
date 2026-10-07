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
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

type Density = 'comfortable' | 'compact';

export type QueueDataTableProps<T, K extends string> = {
  items: T[];
  columns: ReadonlyArray<DataTableColumn<T, K>>;
  allColumns: ReadonlyArray<DataTableColumn<T, K>>;
  hiddenKeys: string[];
  onToggleColumn: (key: string) => void;
  density: Density;
  onDensityChange: (density: Density) => void;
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

export function QueueDataTable<T, K extends string>({
  items,
  columns,
  allColumns,
  hiddenKeys,
  onToggleColumn,
  density,
  onDensityChange,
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
  const [columnsOpen, setColumnsOpen] = useState(false);
  const columnsRef = useRef<HTMLDivElement>(null);
  const headRefs = useRef<Record<string, HTMLTableCellElement | null>>({});
  const [pinLeft, setPinLeft] = useState<Record<string, number>>({});
  const compact = density === 'compact';
  const padY = compact ? 'py-1.5' : 'py-2.5';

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
  }, [pinKeySig, compact, items.length, selectable]);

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

  return (
    <div
      className={cx(
        bordered && 'rounded-xl border border-[var(--los-panel-border)] bg-[var(--los-input-bg)]',
        className,
      )}
    >
      {showToolbar ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-[rgba(23,44,113,0.08)] px-3 py-2.5">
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
          <div className="flex items-center rounded-lg border border-[var(--los-input-border)] p-0.5">
            <button
              type="button"
              onClick={() => onDensityChange('comfortable')}
              className={cx(
                'h-7 cursor-pointer rounded-md px-2 text-[0.74rem] font-semibold',
                density === 'comfortable' ? 'bg-[rgba(20,150,243,0.12)] text-brand-blue' : 'bg-transparent text-brand-muted',
              )}
            >
              Comfortable
            </button>
            <button
              type="button"
              onClick={() => onDensityChange('compact')}
              className={cx(
                'h-7 cursor-pointer rounded-md px-2 text-[0.74rem] font-semibold',
                density === 'compact' ? 'bg-[rgba(20,150,243,0.12)] text-brand-blue' : 'bg-transparent text-brand-muted',
              )}
            >
              Compact
            </button>
          </div>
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
          <div className="overflow-x-auto">
            <table className={cx('w-full border-collapse text-left text-[0.84rem]', tableClassName)} style={{ minWidth }}>
              <thead>
                <tr className="border-b border-[rgba(23,44,113,0.08)] bg-[var(--los-input-bg)] text-left">
                  {selectable ? (
                    <th
                      ref={(node) => {
                        headRefs.current._select = node;
                      }}
                      style={pinStyle('_select')}
                      className={cx(
                        'w-9 bg-[var(--los-input-bg)] px-3 py-2 align-middle',
                        pinLeft._select != null && 'sticky z-[2]',
                      )}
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
                        style={column.pinned ? pinStyle(column.key) : undefined}
                        className={cx(
                          'whitespace-nowrap bg-[var(--los-input-bg)] px-3 py-2 align-top',
                          column.pinned && pinLeft[column.key] != null && 'sticky z-[2]',
                          column.headerClassName,
                          column.key === lastPinned && 'border-r border-[rgba(23,44,113,0.08)]',
                        )}
                      >
                        <div className="flex min-w-[88px] flex-col">
                          {sortable ? (
                            <button
                              type="button"
                              onClick={() => changeSort(column.key)}
                              className={cx(
                                'cursor-pointer border-0 bg-transparent p-0 text-left text-[0.68rem] font-semibold uppercase tracking-[0.05em]',
                                sortActive ? 'text-brand-blue' : 'text-brand-muted hover:text-brand-text',
                              )}
                              title={`Sort by ${column.label}`}
                            >
                              {column.label}
                              {sortActive ? (activeSort?.dir === 'asc' ? ' ↑' : ' ↓') : ''}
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
                    const pinCellClass = customClass
                      ? 'bg-inherit'
                      : selected
                        ? 'bg-[rgba(20,150,243,0.1)]'
                        : 'bg-[var(--los-input-bg)] group-hover:bg-[rgba(20,150,243,0.05)]';
                    return (
                      <tr
                        key={rowKey}
                        className={cx(
                          'group',
                          customClass ??
                            (selected
                              ? 'border-b border-[rgba(23,44,113,0.06)] bg-[rgba(20,150,243,0.1)]'
                              : 'border-b border-[rgba(23,44,113,0.06)] bg-[var(--los-input-bg)] hover:bg-[rgba(20,150,243,0.05)]'),
                        )}
                      >
                        {selectable ? (
                          <td
                            style={pinStyle('_select')}
                            className={cx(
                              'w-9 px-3 align-middle',
                              pinLeft._select != null && 'sticky z-[2]',
                              pinCellClass,
                            )}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <span className={cx(padY === 'py-1.5' ? 'inline-flex py-1.5' : 'inline-flex py-2.5', showSelection || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100')}>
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
                            style={column.pinned ? pinStyle(column.key) : undefined}
                            className={cx(
                              'px-3 align-middle',
                              column.pinned && pinLeft[column.key] != null && 'sticky z-[2]',
                              padY,
                              column.cellClassName,
                              column.key === lastPinned && 'border-r border-[rgba(23,44,113,0.08)]',
                              pinCellClass,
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
            <div>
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
