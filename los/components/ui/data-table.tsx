'use client';

import { QueueDataTable } from '@/components/ui/data-table-queue';
import { DatetimeRangeFilter } from '@/components/ui/datetime-range-filter';
import { MultiSelectFilter } from '@/components/ui/multi-select-filter';
import { NumberRangeFilter } from '@/components/ui/number-range-filter';
import { SuggestFilter } from '@/components/ui/suggest-filter';
import { formatDatetimeRangeLabel, getIstParts, istYmd, matchesDateRange, matchesDatetimeRange, parseDatetimeRange } from '@/lib/datetime-range';
import { formatMultiSelectLabel, matchesMultiSelect, parseMultiSelect } from '@/lib/multi-select';
import { formatNumberRangeLabel, matchesNumberRange, parseNumberRange, type NumberRangePreset } from '@/lib/number-range';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export const LOS_TABLE_PAGE_SIZE = 20;
export const LOS_LISTING_PAGE_SIZE = 100;
export const LOS_LISTING_PAGE_SIZE_OPTIONS = [50, 100, 150, 200, 250, 500];

export type SortDirection = 'asc' | 'desc';
export type SortState<T extends string = string> = { key: T; dir: SortDirection } | null;
export type ColumnFilters = Partial<Record<string, string>>;

export type DataTableFilterType =
  | 'text'
  | 'select'
  | 'multi-select'
  | 'date'
  | 'date-range'
  | 'datetime-range'
  | 'number'
  | 'number-range'
  | 'suggest';

export type DataTableColumnFilterConfig<T> = {
  type: DataTableFilterType;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  /** Inclusive bounds for `number-range` inputs. */
  min?: number;
  max?: number;
  /** Latest `YYYY-MM-DD` a date-range filter may select, inclusive. */
  maxDate?: string;
  step?: number;
  presets?: NumberRangePreset[];
  /** Custom match. When omitted, uses `getFilterValue` / `getSortValue` with type defaults. */
  matches?: (item: T, filterValue: string) => boolean;
};

export type DataTableColumn<T, K extends string = string> = {
  key: K;
  label: string;
  render: (item: T, index: number) => ReactNode;
  /** Value used for default text/number filtering and as fallback for sorting. */
  getFilterValue?: (item: T) => string | number | null | undefined;
  /** Explicit sort accessor. Falls back to `getFilterValue`. */
  getSortValue?: (item: T) => string | number | null;
  sortable?: boolean;
  filter?: DataTableColumnFilterConfig<T> | false;
  headerClassName?: string;
  cellClassName?: string;
  /** Stays visible and pinned to the left in the queue table. */
  pinned?: boolean;
};

export type DataTableProps<T, K extends string = string> = {
  items: T[];
  columns: ReadonlyArray<DataTableColumn<T, K>>;
  getRowKey: (item: T, index: number) => string | number;
  entityLabel: string;
  pageSize?: number;
  /** When provided, enables a page-size selector (e.g. Source UTM). */
  pageSizeOptions?: number[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  emptyMessage?: string;
  noResultsMessage?: string;
  /** Extra controls rendered next to "Clear filters" (e.g. Refresh). */
  toolbarActions?: ReactNode;
  hint?: string;
  minWidth?: string;
  stickyHeader?: boolean;
  className?: string;
  tableClassName?: string;
  renderRowClassName?: (item: T, index: number) => string | undefined;
  /** Optional card shell; set false when embedding inside an existing card. */
  bordered?: boolean;
  showToolbar?: boolean;
  showPagination?: boolean;
  initialSort?: SortState<K>;
  /** Fires whenever the filtered (pre-pagination) rows change — e.g. to gate a "download dump" button and forward the active column filter values to a server-side export. */
  onFilteredItemsChange?: (items: T[], filtersActive: boolean, columnFilters: ColumnFilters) => void;
  /**
   * When set, `items` is already one server page. Filters, sort, and paging are not applied
   * again in the browser; changes are reported so the parent can refetch.
   */
  remote?: {
    page: number;
    pageSize: number;
    total: number;
    sort: SortState<K> | null;
    filters: ColumnFilters;
    onPageChange: (page: number) => void;
    onPageSizeChange: (size: number) => void;
    onSortChange: (sort: SortState<K> | null) => void;
    onFiltersChange: (filters: ColumnFilters) => void;
    /** Sort applied when the table first loads. Clear returns to this instead of treating it as a filter. */
    defaultSort?: { key: K; dir: 'asc' | 'desc' } | null;
  };
  /** Enables a leading checkbox column; keys come from `getRowKey`. The header checkbox toggles the current page. */
  selectedKeys?: ReadonlySet<DataTableRowKey>;
  onSelectedKeysChange?: (keys: Set<DataTableRowKey>) => void;
  /**
   * `queue` is the listing layout: labels in the header, filters in a toolbar, and column show/hide.
   * Masters stay on the default layout.
   */
  variant?: 'default' | 'queue';
  /** Persists column visibility for a queue table. Required when `variant` is `queue`. */
  tableId?: string;
  /**
   * Columns hidden until the user turns them on. Applied when this table has no saved
   * layout yet. A later Columns change is what gets remembered.
   */
  defaultHiddenKeys?: readonly string[];
  /** Makes the row open this path. Clicks on links, buttons, and inputs stay on those controls. */
  getRowHref?: (item: T) => string;
  /** When true, Clear filters stays enabled even if no column filter is set. */
  extraFiltersActive?: boolean;
  /** Runs with Clear filters, after column filters are cleared. */
  onClearFilters?: () => void;
};

export type DataTableRowKey = string | number;

function SelectionCheckbox({
  checked,
  indeterminate = false,
  disabled = false,
  onChange,
  'aria-label': ariaLabel,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  'aria-label': string;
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
      onChange={(e) => onChange(e.target.checked)}
      aria-label={ariaLabel}
      className="h-4 w-4 cursor-pointer accent-[#1496f3] disabled:cursor-not-allowed disabled:opacity-40"
    />
  );
}

export const FILTER_CONTROL_CLASS =
  'mt-1.5 w-full min-w-[72px] h-[28px] rounded-[6px] border border-[rgba(23,44,113,0.12)] bg-white px-1.5 text-[0.72rem] font-medium text-brand-text';

export const ACTIVE_INACTIVE_FILTER_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
] as const;

export function compareSortValues(a: string | number | null, b: string | number | null): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

export function hasActiveColumnFilters(filters: ColumnFilters): boolean {
  return Object.values(filters).some((value) => value?.trim());
}

export function paginateItems<T>(items: T[], page: number, pageSize = LOS_TABLE_PAGE_SIZE) {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * pageSize;
  const paginated = items.slice(pageStart, pageStart + pageSize);
  const rangeStart = items.length === 0 ? 0 : pageStart + 1;
  const rangeEnd = Math.min(pageStart + pageSize, items.length);

  return {
    paginated,
    safePage,
    totalPages,
    rangeStart,
    rangeEnd,
    count: items.length,
  };
}

export function useColumnTableState(resetDeps: unknown[] = []) {
  const [columnFilters, setColumnFilters] = useState<ColumnFilters>({});
  const [sort, setSort] = useState<SortState>(null);
  const [currentPage, setCurrentPage] = useState(1);

  const setColumnFilter = useCallback((key: string, value: string) => {
    setColumnFilters((prev) => {
      if (!value.trim()) {
        const { [key]: _removed, ...rest } = prev;
        return rest;
      }
      return { ...prev, [key]: value };
    });
  }, []);

  const clearColumnFilters = useCallback(() => {
    setColumnFilters({});
    setSort(null);
  }, []);

  const clearFiltersOnly = useCallback(() => {
    setColumnFilters({});
  }, []);

  const toggleSort = useCallback((key: string) => {
    setSort((prev) => {
      if (prev?.key !== key) return { key, dir: 'asc' };
      if (prev.dir === 'asc') return { key, dir: 'desc' };
      return null;
    });
  }, []);

  useEffect(() => {
    setCurrentPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...resetDeps, columnFilters, sort]);

  return {
    columnFilters,
    sort,
    currentPage,
    setCurrentPage,
    setColumnFilter,
    clearColumnFilters,
    clearFiltersOnly,
    toggleSort,
    setSort,
  };
}

/**
 * State + `onFilteredItemsChange` handler for gating a "Download dump" button (`DownloadDumpButton`)
 * on the table's own filters: `filtersActive`/`filteredCount` feed its disabled/tooltip rule, and
 * `activeColumnFilters` is forwarded as-is to the export URL/request (same keys as the table's
 * column `key`s). Every LOS list/report page wires `<DataTable onFilteredItemsChange={onFilteredItemsChange} />`
 * this way — use this instead of re-declaring the three `useState`s per page.
 */
export function useDataTableFilterState() {
  const [filteredCount, setFilteredCount] = useState(0);
  const [filtersActive, setFiltersActive] = useState(false);
  const [activeColumnFilters, setActiveColumnFilters] = useState<ColumnFilters>({});

  const onFilteredItemsChange = useCallback(
    (items: unknown[], active: boolean, filters: ColumnFilters) => {
      setFilteredCount(items.length);
      setFiltersActive(active);
      setActiveColumnFilters(filters);
    },
    [],
  );

  return { filteredCount, filtersActive, activeColumnFilters, onFilteredItemsChange };
}

export function DataTableColumnFilter({
  value,
  onChange,
  placeholder,
  type = 'text',
  options,
  min,
  max,
  maxDate,
  step,
  presets,
  title,
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: DataTableFilterType;
  options?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
  /** Latest `YYYY-MM-DD` a date-range filter may select, inclusive. */
  maxDate?: string;
  step?: number;
  presets?: NumberRangePreset[];
  title?: string;
  'aria-label'?: string;
}) {
  if (type === 'suggest') {
    return (
      <SuggestFilter
        value={value}
        onChange={onChange}
        options={options}
        placeholder={placeholder ?? 'Search…'}
        aria-label={ariaLabel ?? placeholder ?? 'Search with suggestions'}
      />
    );
  }

  if (type === 'select') {
    return (
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={FILTER_CONTROL_CLASS}
        aria-label={ariaLabel ?? placeholder}
      >
        <option value="">All</option>
        {options?.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }

  if (type === 'multi-select') {
    return (
      <MultiSelectFilter
        value={value}
        onChange={onChange}
        options={options}
        placeholder={placeholder ?? 'All'}
        aria-label={ariaLabel ?? placeholder ?? 'Filter by values'}
      />
    );
  }

  if (type === 'date') {
    return (
      <input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={FILTER_CONTROL_CLASS}
        aria-label={ariaLabel ?? placeholder ?? 'Filter by date'}
      />
    );
  }

  if (type === 'datetime-range' || type === 'date-range') {
    return (
      <DatetimeRangeFilter
        dateOnly={type === 'date-range'}
        maxYmd={maxDate}
        value={value}
        onChange={onChange}
        placeholder={placeholder ?? 'Date & time'}
        title={title}
        aria-label={ariaLabel ?? placeholder ?? 'Filter by date and time range'}
      />
    );
  }

  if (type === 'number-range') {
    return (
      <NumberRangeFilter
        value={value}
        onChange={onChange}
        placeholder={placeholder ?? 'Range'}
        min={min}
        max={max}
        step={step}
        presets={presets}
        aria-label={ariaLabel ?? placeholder ?? 'Filter by numeric range'}
      />
    );
  }

  if (type === 'number') {
    return (
      <input
        type="number"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? 'Value…'}
        className={`${FILTER_CONTROL_CLASS} placeholder:text-brand-muted/70`}
        aria-label={ariaLabel ?? placeholder}
      />
    );
  }

  return (
    <input
      type="search"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder ?? 'Search…'}
      className={`${FILTER_CONTROL_CLASS} placeholder:text-brand-muted/70`}
      aria-label={ariaLabel ?? placeholder}
    />
  );
}

export function DataTableColumnHeader<T extends string>({
  label,
  sortKey,
  sort,
  onSort,
  sortable = true,
  children,
}: {
  label: string;
  sortKey: T;
  sort: SortState<T>;
  onSort: (key: T) => void;
  sortable?: boolean;
  children?: ReactNode;
}) {
  const active = sort?.key === sortKey;
  const icon = !active ? '↕' : sort.dir === 'asc' ? '↑' : '↓';

  return (
    <>
      {sortable ? (
        <button
          type="button"
          onClick={() => onSort(sortKey)}
          className={`flex w-full items-center gap-1 border-0 bg-transparent p-0 text-left text-[0.68rem] font-extrabold tracking-[0.08em] uppercase cursor-pointer ${
            active ? 'text-brand-blue' : 'text-brand-muted hover:text-brand-text'
          }`}
          title={`Sort by ${label}`}
        >
          <span className="min-w-0 flex-1">{label}</span>
          <span className="shrink-0 text-[0.62rem] leading-none opacity-80">{icon}</span>
        </button>
      ) : (
        <span className="block text-[0.68rem] font-extrabold tracking-[0.08em] uppercase text-brand-muted">
          {label}
        </span>
      )}
      {children}
    </>
  );
}

export function DataTablePagination({
  page,
  total,
  start,
  end,
  count,
  entityLabel,
  onPrev,
  onNext,
  pageSize,
  pageSizeOptions,
  onPageSizeChange,
}: {
  page: number;
  total: number;
  start: number;
  end: number;
  count: number;
  entityLabel: string;
  onPrev: () => void;
  onNext: () => void;
  pageSize?: number;
  pageSizeOptions?: number[];
  onPageSizeChange?: (size: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[rgba(23,44,113,0.07)] bg-[rgba(248,250,255,0.6)] px-4 py-3">
      <span className="text-[0.78rem] text-brand-muted">
        {count === 0 ? `No ${entityLabel} found` : `${start}–${end} of ${count} ${entityLabel}`}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {pageSizeOptions && pageSize != null && onPageSizeChange ? (
          <label className="flex items-center gap-1.5 text-[0.78rem] text-brand-muted">
            <span>Rows</span>
            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="h-[32px] rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-2 text-[0.8rem] font-bold text-brand-text"
            >
              {pageSizeOptions.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button
          type="button"
          onClick={onPrev}
          disabled={page <= 1}
          className="min-h-[32px] cursor-pointer rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-3 text-[0.8rem] font-bold text-brand-text transition-colors hover:bg-[rgba(20,150,243,0.05)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          ← Prev
        </button>
        <span className="text-[0.78rem] font-bold text-brand-muted">
          {page} / {total}
        </span>
        <button
          type="button"
          onClick={onNext}
          disabled={page >= total}
          className="min-h-[32px] cursor-pointer rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-3 text-[0.8rem] font-bold text-brand-text transition-colors hover:bg-[rgba(20,150,243,0.05)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Next →
        </button>
      </div>
    </div>
  );
}

export function sortItems<T, K extends string>(
  items: T[],
  sort: SortState<K>,
  getValue: (item: T, key: K) => string | number | null,
): T[] {
  if (!sort) return items;
  const dir = sort.dir === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => compareSortValues(getValue(a, sort.key), getValue(b, sort.key)) * dir);
}

export function isoDateKey(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso.includes('T') ? iso : `${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isoDateTimestamp(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const d = new Date(iso.includes('T') ? iso : `${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

function getColumnFilterConfig<T, K extends string>(
  column: DataTableColumn<T, K>,
): DataTableColumnFilterConfig<T> | null {
  return column.filter && typeof column.filter === 'object' ? column.filter : null;
}

function defaultColumnMatches<T, K extends string>(
  item: T,
  column: DataTableColumn<T, K>,
  filterValue: string,
): boolean {
  const filter = getColumnFilterConfig(column);
  if (!filter) return true;

  if (filter.matches) return filter.matches(item, filterValue);

  const raw = column.getFilterValue?.(item);
  if (filter.type === 'date') {
    return isoDateKey(raw == null ? null : String(raw)) === filterValue;
  }
  if (filter.type === 'datetime-range') {
    return matchesDatetimeRange(raw, filterValue);
  }
  if (filter.type === 'date-range') {
    return matchesDateRange(raw == null ? null : String(raw), filterValue);
  }
  if (filter.type === 'number-range') {
    return matchesNumberRange(raw, filterValue);
  }
  if (filter.type === 'multi-select') {
    return matchesMultiSelect(raw, filterValue);
  }
  if (filter.type === 'number') {
    const target = Number(filterValue);
    if (!Number.isFinite(target)) return true;
    const actual = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(actual) && actual === target;
  }
  if (filter.type === 'select') {
    return String(raw ?? '').toLowerCase() === filterValue.toLowerCase();
  }
  return String(raw ?? '')
    .toLowerCase()
    .includes(filterValue.toLowerCase());
}

function getColumnSortValue<T, K extends string>(item: T, column: DataTableColumn<T, K> | undefined): string | number | null {
  if (!column) return null;
  if (column.getSortValue) return column.getSortValue(item);
  const value = column.getFilterValue?.(item);
  if (value == null) return null;
  return typeof value === 'number' ? value : String(value);
}

export function queueFilterChipLabel<T, K extends string>(column: DataTableColumn<T, K>, value: string): string {
  const filter = getColumnFilterConfig(column);
  if (!filter) return value;
  if (filter.type === 'select' || filter.type === 'suggest') {
    return filter.options?.find((option) => option.value === value)?.label ?? value;
  }
  if (filter.type === 'multi-select') return formatMultiSelectLabel(parseMultiSelect(value), filter.options, value);
  if (filter.type === 'datetime-range' || filter.type === 'date-range') {
    const parsed = parseDatetimeRange(value);
    const maxYmd = filter.type === 'datetime-range' ? istYmd(getIstParts()) : undefined;
    return parsed ? formatDatetimeRangeLabel(parsed, new Date(), maxYmd) : value;
  }
  if (filter.type === 'number-range') {
    const parsed = parseNumberRange(value);
    return parsed ? formatNumberRangeLabel(parsed, filter.presets) || value : value;
  }
  return value;
}

const QUEUE_PREFS_VERSION = 2;

function useQueuePrefs(tableId: string | undefined, defaultHiddenKeys: readonly string[]) {
  const [hiddenKeys, setHiddenKeys] = useState<string[]>(() => [...defaultHiddenKeys]);
  const skipSave = useRef(true);
  const defaultsKey = defaultHiddenKeys.join('\n');

  useEffect(() => {
    if (!tableId) return;
    skipSave.current = true;
    const defaults = defaultsKey ? defaultsKey.split('\n') : [];
    try {
      const raw = localStorage.getItem(`los.queueTable.${tableId}`);
      if (!raw) {
        setHiddenKeys(defaults);
        return;
      }
      const parsed = JSON.parse(raw) as { hidden?: unknown; v?: unknown };
      const storedHidden = Array.isArray(parsed.hidden)
        ? parsed.hidden.filter((key): key is string => typeof key === 'string')
        : [];
      if (defaults.length > 0 && parsed.v !== QUEUE_PREFS_VERSION) {
        setHiddenKeys(defaults);
        return;
      }
      setHiddenKeys(storedHidden);
    } catch {
      setHiddenKeys(defaults);
    }
  }, [tableId, defaultsKey]);

  useEffect(() => {
    if (!tableId) return;
    if (skipSave.current) {
      skipSave.current = false;
      return;
    }
    localStorage.setItem(
      `los.queueTable.${tableId}`,
      JSON.stringify({ hidden: hiddenKeys, v: QUEUE_PREFS_VERSION }),
    );
  }, [tableId, hiddenKeys]);

  return { hiddenKeys, setHiddenKeys };
}

export function filterAndSortItems<T, K extends string>(
  items: T[],
  columns: ReadonlyArray<DataTableColumn<T, K>>,
  filters: ColumnFilters,
  sort: SortState<K>,
): T[] {
  const columnMap = new Map(columns.map((column) => [column.key, column]));

  const filtered = items.filter((item) => {
    for (const [key, rawValue] of Object.entries(filters)) {
      const filterValue = rawValue?.trim() ?? '';
      if (!filterValue) continue;
      const column = columnMap.get(key as K);
      if (!column || !getColumnFilterConfig(column)) continue;
      if (!defaultColumnMatches(item, column, filterValue)) return false;
    }
    return true;
  });

  return sortItems(filtered, sort, (item, key) => getColumnSortValue(item, columnMap.get(key)));
}

export function DataTable<T, K extends string = string>({
  items,
  columns,
  getRowKey,
  entityLabel,
  pageSize: pageSizeProp,
  pageSizeOptions,
  loading = false,
  error = null,
  onRetry,
  emptyMessage,
  noResultsMessage,
  toolbarActions,
  hint = '',
  minWidth = '720px',
  stickyHeader = false,
  className,
  tableClassName,
  renderRowClassName,
  bordered = true,
  showToolbar = true,
  showPagination = true,
  initialSort = null,
  onFilteredItemsChange,
  remote,
  selectedKeys,
  onSelectedKeysChange,
  variant = 'default',
  tableId,
  defaultHiddenKeys = [],
  getRowHref,
  extraFiltersActive = false,
  onClearFilters,
}: DataTableProps<T, K>) {
  const isQueue = variant === 'queue';
  const defaultPageSize = pageSizeProp ?? pageSizeOptions?.[0] ?? LOS_TABLE_PAGE_SIZE;
  const [pageSize, setPageSize] = useState(defaultPageSize);
  const { hiddenKeys, setHiddenKeys } = useQueuePrefs(
    isQueue ? tableId : undefined,
    defaultHiddenKeys,
  );
  const {
    columnFilters,
    sort,
    currentPage,
    setCurrentPage,
    setColumnFilter,
    clearColumnFilters,
    clearFiltersOnly,
    toggleSort,
    setSort,
  } = useColumnTableState([items.length, pageSize]);

  useEffect(() => {
    if (initialSort) setSort(initialSort);
    // only seed once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (pageSizeProp != null) setPageSize(pageSizeProp);
  }, [pageSizeProp]);

  const activeFilters = remote ? remote.filters : columnFilters;
  const activeSort = (remote ? remote.sort : sort) as SortState<K>;

  const processed = useMemo(
    () => (remote ? items : filterAndSortItems(items, columns, columnFilters, sort as SortState<K>)),
    [remote, items, columns, columnFilters, sort],
  );

  useEffect(() => {
    if (remote) return;
    onFilteredItemsChange?.(processed, hasActiveColumnFilters(columnFilters), columnFilters);
    // onFilteredItemsChange identity isn't expected to be stable across renders; keep this to the data it reports on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processed, columnFilters, remote]);

  const remoteTotalPages = remote ? Math.max(1, Math.ceil(remote.total / remote.pageSize)) : 1;
  const { paginated, safePage, totalPages, rangeStart, rangeEnd, count } = remote
    ? {
        paginated: processed,
        safePage: remote.page,
        totalPages: remoteTotalPages,
        rangeStart: remote.total === 0 ? 0 : (remote.page - 1) * remote.pageSize + 1,
        rangeEnd: Math.min(remote.page * remote.pageSize, remote.total),
        count: remote.total,
      }
    : showPagination
      ? paginateItems(processed, currentPage, pageSize)
      : {
          paginated: processed,
          safePage: 1,
          totalPages: 1,
          rangeStart: processed.length === 0 ? 0 : 1,
          rangeEnd: processed.length,
          count: processed.length,
        };

  const columnFiltersActive = hasActiveColumnFilters(activeFilters);
  const sortIsDefault = remote?.defaultSort
    ? activeSort?.key === remote.defaultSort.key && activeSort?.dir === remote.defaultSort.dir
    : activeSort == null;
  const hasFilters = columnFiltersActive || !sortIsDefault;

  const setFilterValue = (key: K, value: string) => {
    if (!remote) {
      setColumnFilter(key, value);
      return;
    }
    const next = { ...remote.filters };
    if (!value.trim()) delete next[key];
    else next[key] = value;
    remote.onFiltersChange(next);
  };

  const changeSort = (key: K) => {
    if (!remote) {
      toggleSort(key);
      return;
    }
    const prev = remote.sort;
    const next: SortState<K> =
      !prev || prev.key !== key ? { key, dir: 'asc' } : prev.dir === 'asc' ? { key, dir: 'desc' } : null;
    remote.onSortChange(next);
  };

  const clearFilters = () => {
    if (!remote) {
      clearColumnFilters();
      return;
    }
    remote.onFiltersChange({});
    remote.onSortChange(null);
  };

  const clearQueueFilters = () => {
    if (!remote) clearFiltersOnly();
    else remote.onFiltersChange({});
    onClearFilters?.();
  };
  const anyFilterable = columns.some((column) => getColumnFilterConfig(column) != null);

  const selectable = selectedKeys != null && onSelectedKeysChange != null;
  const isRowSelected = (key: DataTableRowKey) => selectedKeys?.has(key) ?? false;
  const pageKeys = selectable ? paginated.map((item, index) => getRowKey(item, index)) : [];
  const pageSelectedCount = pageKeys.filter(isRowSelected).length;
  const allPageSelected = pageKeys.length > 0 && pageSelectedCount === pageKeys.length;
  const totalColumns = columns.length + (selectable ? 1 : 0);

  const togglePageSelection = (checked: boolean) => {
    const next = new Set(selectedKeys);
    for (const key of pageKeys) {
      if (checked) next.add(key);
      else next.delete(key);
    }
    onSelectedKeysChange?.(next);
  };

  const toggleRowSelection = (key: DataTableRowKey, checked: boolean) => {
    const next = new Set(selectedKeys);
    if (checked) next.add(key);
    else next.delete(key);
    onSelectedKeysChange?.(next);
  };

  if (isQueue) {
    const visibleColumns = columns.filter((column) => column.pinned || !hiddenKeys.includes(column.key));
    return (
      <QueueDataTable
        items={paginated}
        columns={visibleColumns}
        allColumns={columns}
        hiddenKeys={hiddenKeys}
        onToggleColumn={(key) => {
          setHiddenKeys((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]));
        }}
        getRowKey={getRowKey}
        entityLabel={entityLabel}
        loading={loading}
        error={error ?? null}
        onRetry={onRetry}
        emptyMessage={emptyMessage}
        noResultsMessage={noResultsMessage}
        toolbarActions={toolbarActions}
        showToolbar={showToolbar}
        minWidth={minWidth}
        tableClassName={tableClassName}
        renderRowClassName={renderRowClassName}
        className={className}
        bordered={bordered}
        activeFilters={activeFilters}
        activeSort={activeSort}
        hasFilters={columnFiltersActive || extraFiltersActive}
        getRowHref={getRowHref}
        setFilterValue={setFilterValue}
        changeSort={changeSort}
        clearFilters={clearQueueFilters}
        selectable={selectable}
        isRowSelected={isRowSelected}
        selectedCount={selectedKeys?.size ?? 0}
        allPageSelected={allPageSelected}
        pageKeyCount={pageKeys.length}
        togglePageSelection={togglePageSelection}
        toggleRowSelection={toggleRowSelection}
        showPagination={showPagination}
        pagination={{
          page: safePage,
          total: totalPages,
          start: rangeStart,
          end: rangeEnd,
          count,
          pageSize: remote ? remote.pageSize : pageSize,
          pageSizeOptions,
          onPageSizeChange: pageSizeOptions
            ? (size) => {
                if (remote) remote.onPageSizeChange(size);
                else {
                  setPageSize(size);
                  setCurrentPage(1);
                }
              }
            : undefined,
          onPrev: () => (remote ? remote.onPageChange(Math.max(1, safePage - 1)) : setCurrentPage(Math.max(1, safePage - 1))),
          onNext: () =>
            remote ? remote.onPageChange(Math.min(totalPages, safePage + 1)) : setCurrentPage(Math.min(totalPages, safePage + 1)),
        }}
      />
    );
  }

  const shellClass = bordered
    ? `overflow-hidden rounded-[14px] border border-[rgba(23,44,113,0.1)] ${className ?? ''}`
    : className ?? '';

  const shellStyle = bordered
    ? { background: 'linear-gradient(180deg,rgba(255,255,255,0.98),rgba(240,246,255,0.94))' }
    : undefined;

  return (
    <div className={shellClass} style={shellStyle}>
      {showToolbar && (anyFilterable || toolbarActions || hint) ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-[rgba(23,44,113,0.07)] bg-[rgba(248,250,255,0.72)] px-4 py-2.5">
          {hint ? (
            <p className="m-0 min-w-[180px] flex-1 text-[0.76rem] text-brand-muted">{hint}</p>
          ) : (
            <span className="flex-1" />
          )}
          {hasFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="h-[32px] cursor-pointer whitespace-nowrap rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-3 text-[0.8rem] font-bold text-brand-text transition-colors hover:bg-[rgba(20,150,243,0.06)]"
            >
              Clear filters
            </button>
          ) : null}
          {toolbarActions}
        </div>
      ) : null}

      {error && !remote ? (
        <div className="grid gap-3 p-8 text-center">
          <p className="m-0 text-[0.88rem] text-[#8d3434]">{error}</p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="mx-auto h-[36px] cursor-pointer rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-4 text-[0.84rem] font-bold text-brand-text"
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : loading && !remote ? (
        <div className="p-10 text-center text-[0.88rem] text-brand-muted">
          <span className="inline-block animate-pulse">Loading {entityLabel}…</span>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table
              className={`w-full border-collapse text-left text-[0.84rem] ${tableClassName ?? ''}`}
              style={{ minWidth }}
            >
              <thead
                className={
                  stickyHeader
                    ? 'sticky top-0 z-[1] bg-[rgba(248,250,255,0.96)] align-top'
                    : 'align-top'
                }
              >
                <tr className="border-b border-[rgba(23,44,113,0.07)] bg-[rgba(248,250,255,0.9)]">
                  {selectable ? (
                    <th className="w-[36px] px-3 py-2 align-top">
                      <SelectionCheckbox
                        checked={allPageSelected}
                        indeterminate={pageSelectedCount > 0 && !allPageSelected}
                        disabled={pageKeys.length === 0}
                        onChange={togglePageSelection}
                        aria-label={`Select all ${entityLabel} on this page`}
                      />
                    </th>
                  ) : null}
                  {columns.map((column) => (
                    <th
                      key={column.key}
                      className={`px-3 py-2 align-top ${column.headerClassName ?? ''}`}
                    >
                      <DataTableColumnHeader
                        label={column.label}
                        sortKey={column.key}
                        sort={activeSort}
                        onSort={(key) => changeSort(key)}
                        sortable={column.sortable !== false && (column.getSortValue != null || column.getFilterValue != null)}
                      >
                        {(() => {
                          const filter = getColumnFilterConfig(column);
                          if (!filter) return null;
                          return (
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
                          );
                        })()}
                      </DataTableColumnHeader>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {loading && remote ? (
                  <tr>
                    <td colSpan={totalColumns} className="px-4 py-12 text-center text-[0.86rem] text-brand-muted">
                      <span className="inline-block animate-pulse">Loading {entityLabel}…</span>
                    </td>
                  </tr>
                ) : error && remote ? (
                  <tr>
                    <td colSpan={totalColumns} className="px-4 py-12 text-center">
                      <p className="m-0 text-[0.88rem] text-[#8d3434]">{error}</p>
                      {onRetry ? (
                        <button
                          type="button"
                          onClick={onRetry}
                          className="mx-auto mt-3 h-[36px] cursor-pointer rounded-[8px] border border-[rgba(23,44,113,0.14)] bg-transparent px-4 text-[0.84rem] font-bold text-brand-text"
                        >
                          Retry
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ) : paginated.length === 0 ? (
                  <tr>
                    <td
                      colSpan={totalColumns}
                      className="px-4 py-12 text-center text-[0.86rem] text-brand-muted"
                    >
                      {(remote ? columnFiltersActive : hasFilters)
                        ? (noResultsMessage ?? `No ${entityLabel} match your filters.`)
                        : (emptyMessage ?? `No ${entityLabel} available right now.`)}
                    </td>
                  </tr>
                ) : (
                  paginated.map((item, index) => {
                    const rowKey = getRowKey(item, index);
                    return (
                      <tr
                        key={rowKey}
                        className={
                          renderRowClassName?.(item, index) ??
                          `border-b border-[rgba(23,44,113,0.05)] transition-colors hover:bg-[rgba(20,150,243,0.025)] ${
                            index === paginated.length - 1 ? 'border-b-0' : ''
                          }`
                        }
                      >
                        {selectable ? (
                          <td className="w-[36px] px-3 py-2.5 align-middle">
                            <SelectionCheckbox
                              checked={isRowSelected(rowKey)}
                              onChange={(checked) => toggleRowSelection(rowKey, checked)}
                              aria-label="Select row"
                            />
                          </td>
                        ) : null}
                        {columns.map((column) => (
                          <td
                            key={column.key}
                            className={`px-3 py-2.5 align-middle ${column.cellClassName ?? ''}`}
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
            <DataTablePagination
              page={safePage}
              total={totalPages}
              start={rangeStart}
              end={rangeEnd}
              count={count}
              entityLabel={entityLabel}
              onPrev={() => (remote ? remote.onPageChange(Math.max(1, safePage - 1)) : setCurrentPage(Math.max(1, safePage - 1)))}
              onNext={() =>
                remote ? remote.onPageChange(Math.min(totalPages, safePage + 1)) : setCurrentPage(Math.min(totalPages, safePage + 1))
              }
              pageSize={remote ? remote.pageSize : pageSize}
              pageSizeOptions={pageSizeOptions}
              onPageSizeChange={
                pageSizeOptions
                  ? (size) => {
                      if (remote) remote.onPageSizeChange(size);
                      else {
                        setPageSize(size);
                        setCurrentPage(1);
                      }
                    }
                  : undefined
              }
            />
          ) : null}
        </>
      )}
    </div>
  );
}

/** Shared Active/Inactive status pill used by masters and eligibility tables. */
export function DataTableStatusPill({ isActive }: { isActive: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-[6px] rounded-full px-3 py-1 text-[0.78rem] font-extrabold ${
        isActive
          ? 'bg-[rgba(34,197,94,0.12)] text-[#166534]'
          : 'bg-[rgba(239,68,68,0.1)] text-[#991b1b]'
      }`}
    >
      <span
        className={`h-[7px] w-[7px] rounded-full ${isActive ? 'bg-[#22c55e]' : 'bg-[#ef4444]'}`}
        aria-hidden
      />
      {isActive ? 'Active' : 'Inactive'}
    </span>
  );
}

export function matchesActiveInactiveFilter(isActive: boolean, filterValue: string): boolean {
  const normalized = filterValue.toLowerCase();
  if (normalized === 'active' || normalized === 'true') return isActive;
  if (normalized === 'inactive' || normalized === 'false') return !isActive;
  return true;
}
