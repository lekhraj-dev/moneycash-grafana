'use client';

import {
  createEntityNote,
  listEntityNotes,
  type EntityNoteItem,
  type EntityNoteScope,
  type EntityNoteType,
} from '@/lib/api';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './entity-notes-section.module.css';

const NOTE_MAX = 2000;

type FilterId = 'all' | 'this' | 'LEAD' | 'APPLICATION' | 'LOAN';

type EntityNotesSectionProps = {
  scope: EntityNoteScope;
  entityUuid: string;
  token: string | null;
  /** Kept for call-site compatibility; popup UI is the same everywhere. */
  variant?: 'workspace' | 'review';
};

const NOTE_TONES = [
  styles.toneButter,
  styles.toneSky,
  styles.toneMint,
  styles.tonePeach,
  styles.toneLavender,
  styles.toneRose,
] as const;

function toneForNote(uuid: string): string {
  let hash = 0;
  for (let i = 0; i < uuid.length; i += 1) {
    hash = (hash * 31 + uuid.charCodeAt(i)) >>> 0;
  }
  return NOTE_TONES[hash % NOTE_TONES.length]!;
}

function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diffMs = Date.now() - date.getTime();
  const sec = Math.round(diffMs / 1000);
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 7) return `${day}d ago`;
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatAbsoluteTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function sourceLabel(type: EntityNoteType): string {
  if (type === 'LEAD') return 'Lead';
  if (type === 'APPLICATION') return 'Application';
  return 'Loan';
}

function NoteBody({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const needsClamp = text.length > 280 || text.split('\n').length > 8;

  return (
    <div>
      <p className={`${styles.noteBody}${!expanded && needsClamp ? ` ${styles.noteClamped}` : ''}`}>{text}</p>
      {needsClamp ? (
        <button type="button" className={styles.showMore} onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  );
}

function BoardSkeleton() {
  return (
    <div className={styles.skeletonGrid} aria-hidden>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className={styles.skeletonCard} />
      ))}
    </div>
  );
}

/**
 * Compact Keep-style launcher + modal notes board for lead / application / loan details.
 * Notes load when the popup opens (and a quiet count prefetch runs on mount for the badge).
 */
export function EntityNotesSection({ scope, entityUuid, token }: EntityNotesSectionProps) {
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [items, setItems] = useState<EntityNoteItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [filter, setFilter] = useState<FilterId>('all');
  const [highlightUuid, setHighlightUuid] = useState<string | null>(null);
  const [countKnown, setCountKnown] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const load = useCallback(async () => {
    if (!token || !entityUuid) {
      setError('Sign in required to load notes.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await listEntityNotes(token, scope, entityUuid);
      setItems(result.items ?? []);
      setCountKnown(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load notes.');
    } finally {
      setLoading(false);
    }
  }, [token, scope, entityUuid]);

  /** Quiet badge count after page load — does not block the page. */
  useEffect(() => {
    if (!token || !entityUuid) return;
    let cancelled = false;
    void listEntityNotes(token, scope, entityUuid)
      .then((result) => {
        if (cancelled) return;
        setItems(result.items ?? []);
        setCountKnown(true);
      })
      .catch(() => {
        /* badge stays empty until popup opens */
      });
    return () => {
      cancelled = true;
    };
  }, [token, scope, entityUuid]);

  useEffect(() => {
    if (!open) return;
    void load();
    setFilter('all');
    setComposerOpen(false);
    setDraft('');
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !submitting) setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, submitting]);

  useEffect(() => {
    if (!highlightUuid) return;
    const timer = window.setTimeout(() => setHighlightUuid(null), 900);
    return () => window.clearTimeout(timer);
  }, [highlightUuid]);

  useEffect(() => {
    if (!composerOpen) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 88), 200)}px`;
  }, [composerOpen, draft]);

  const filtered = useMemo(() => {
    if (filter === 'all') return items;
    if (filter === 'this') return items.filter((item) => item.entityUuid === entityUuid);
    return items.filter((item) => item.entityType === filter);
  }, [items, filter, entityUuid]);

  const trimmed = draft.trim();
  const canSubmit = Boolean(token && trimmed && trimmed.length <= NOTE_MAX && !submitting);

  const handleSubmit = useCallback(async () => {
    if (!canSubmit || !token) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await createEntityNote(token, scope, entityUuid, trimmed);
      setItems((prev) => [created, ...prev.filter((item) => item.uuid !== created.uuid)]);
      setCountKnown(true);
      setDraft('');
      setComposerOpen(false);
      setHighlightUuid(created.uuid);
      setFilter('all');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to add note.');
    } finally {
      setSubmitting(false);
    }
  }, [canSubmit, token, scope, entityUuid, trimmed]);

  const filters: Array<{ id: FilterId; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'this', label: 'This record' },
    { id: 'LEAD', label: 'Lead' },
    { id: 'APPLICATION', label: 'Application' },
    { id: 'LOAN', label: 'Loan' },
  ];

  const modal =
    open && mounted
      ? createPortal(
          <div
            className={styles.overlay}
            role="presentation"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !submitting) setOpen(false);
            }}
          >
            <div
              className={styles.dialog}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
            >
              <header className={styles.header}>
                <div className={styles.brandRow}>
                  <span className={styles.brandMark} aria-hidden>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                      <path
                        d="M6 3.75h8.5A2.75 2.75 0 0 1 17.25 6.5v11.25a.75.75 0 0 1-1.2.6l-2.55-1.9H6A2.75 2.75 0 0 1 3.25 13.7V6.5A2.75 2.75 0 0 1 6 3.75Z"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinejoin="round"
                      />
                      <path d="M7.5 8h6M7.5 11h4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                    </svg>
                  </span>
                  <div>
                    <h2 id={titleId} className={styles.title}>
                      Notes
                    </h2>
                    <p className={styles.subtitle}>
                      Sticky notes for this journey · lead, application &amp; loan
                    </p>
                  </div>
                </div>
                <div className={styles.headerActions}>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => void load()}
                    disabled={loading || submitting}
                    aria-label="Refresh notes"
                    title="Refresh"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                      <path
                        d="M20 12a8 8 0 1 1-2.34-5.66"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                      <path
                        d="M20 4v5h-5"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => setOpen(false)}
                    aria-label="Close notes"
                    title="Close"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                      <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                  </button>
                </div>
              </header>

              <div className={styles.composerShell}>
                <div className={`${styles.composer}${composerOpen ? ` ${styles.composerOpen}` : ''}`}>
                  {!composerOpen ? (
                    <button
                      type="button"
                      className={styles.composerCollapsed}
                      onClick={() => setComposerOpen(true)}
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
                        <path
                          d="M12 5v14M5 12h14"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                        />
                      </svg>
                      Take a note…
                    </button>
                  ) : (
                    <div className={styles.composerBody}>
                      <label className="sr-only" htmlFor={`keep-note-${scope}-${entityUuid}`}>
                        Take a note
                      </label>
                      <textarea
                        id={`keep-note-${scope}-${entityUuid}`}
                        ref={textareaRef}
                        className={styles.textarea}
                        value={draft}
                        maxLength={NOTE_MAX}
                        placeholder="Call update, decision, follow-up…"
                        disabled={!token || submitting}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            void handleSubmit();
                          }
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            setComposerOpen(false);
                            setDraft('');
                          }
                        }}
                      />
                      <div className={styles.composerFooter}>
                        <p className={styles.composerHint}>
                          <span className={draft.length > NOTE_MAX * 0.9 ? styles.counterWarn : undefined}>
                            {draft.length} / {NOTE_MAX}
                          </span>
                          {' · '}
                          ⌘/Ctrl + Enter
                        </p>
                        <div className={styles.composerActions}>
                          <button
                            type="button"
                            className={styles.closeComposerBtn}
                            onClick={() => {
                              setComposerOpen(false);
                              setDraft('');
                            }}
                            disabled={submitting}
                          >
                            Close
                          </button>
                          <button
                            type="button"
                            className={styles.submitBtn}
                            disabled={!canSubmit}
                            onClick={() => void handleSubmit()}
                            aria-busy={submitting}
                          >
                            {submitting ? <span className={styles.spinner} aria-hidden /> : null}
                            {submitting ? 'Saving…' : 'Save note'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className={styles.filters} role="radiogroup" aria-label="Filter notes">
                {filters.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    role="radio"
                    aria-checked={filter === chip.id}
                    className={`${styles.filterChip}${filter === chip.id ? ` ${styles.filterChipActive}` : ''}`}
                    onClick={() => setFilter(chip.id)}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              <div className={styles.board}>
                {error ? (
                  <div className={styles.errorStrip} role="alert">
                    <span>{error}</span>
                    <button type="button" className={styles.retryBtn} onClick={() => void load()}>
                      Retry
                    </button>
                  </div>
                ) : null}

                {loading && items.length === 0 ? <BoardSkeleton /> : null}

                {!loading && !error && filtered.length === 0 ? (
                  <div className={styles.empty}>
                    <span className={styles.emptyIcon} aria-hidden>
                      <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
                        <path
                          d="M7 3.5h7.5A2.5 2.5 0 0 1 17 6v12.2a.8.8 0 0 1-1.28.64L13.2 17H7A2.5 2.5 0 0 1 4.5 14.5v-9A2.5 2.5 0 0 1 7 3.5Z"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </span>
                    <p className={styles.emptyTitle}>
                      {filter === 'all' ? 'No notes yet' : 'Nothing in this filter'}
                    </p>
                    <p className={styles.emptyCopy}>
                      {filter === 'all'
                        ? 'Tap “Take a note…” to pin the first update — it stays with this journey everywhere.'
                        : 'Try All, or add a note on this record.'}
                    </p>
                  </div>
                ) : null}

                {filtered.length > 0 ? (
                  <div className={styles.grid}>
                    {filtered.map((item) => {
                      const onThisRecord = item.entityUuid === entityUuid;
                      return (
                        <article
                          key={item.uuid}
                          className={`${styles.noteCard} ${toneForNote(item.uuid)}${
                            highlightUuid === item.uuid ? ` ${styles.noteCardHighlight}` : ''
                          }`}
                        >
                          <div className={styles.noteMeta}>
                            <span className={styles.sourcePill}>{sourceLabel(item.entityType)}</span>
                            {onThisRecord ? <span className={styles.onThis}>This record</span> : null}
                          </div>
                          <NoteBody text={item.note} />
                          <div className={styles.noteFoot}>
                            <span className={styles.author}>{item.createdBy.fullName}</span>
                            <time
                              className={styles.time}
                              dateTime={item.createdAt}
                              title={formatAbsoluteTime(item.createdAt)}
                            >
                              {formatRelativeTime(item.createdAt)}
                            </time>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button type="button" className={styles.trigger} onClick={() => setOpen(true)}>
        <span className={styles.triggerIcon} aria-hidden>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
            <path
              d="M7 3.5h7.5A2.5 2.5 0 0 1 17 6v12.2a.8.8 0 0 1-1.28.64L13.2 17H7A2.5 2.5 0 0 1 4.5 14.5v-9A2.5 2.5 0 0 1 7 3.5Z"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        Notes
        {countKnown && items.length > 0 ? <span className={styles.badge}>{items.length}</span> : null}
      </button>
      {modal}
    </>
  );
}
