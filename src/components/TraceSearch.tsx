import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Button, Icon, useStyles2 } from '@grafana/ui';
import { Found } from '../data/useDetails';
import { searchRange } from '../data/useServiceMap';

export interface TraceSearch extends OpenSection {
  /** The time range of the search. */
  range: TimeRange;
  /** The time range that the user selected. A refresh does not change it. */
  id: string;
  /** The search can run. */
  on: boolean;
  /** The time range in words, for example "the last 15 minutes". */
  period: string;
  /** Searches the complete time range. It is undefined when the search already does. */
  onComplete?: () => void;
}

export interface OpenSection {
  open: boolean;
  onToggle: () => void;
}

/** A section that opens by itself for a problem. */
export function useOpenSection(problem: boolean): OpenSection {
  const [found, setFound] = useState(problem);
  const [choice, setChoice] = useState<boolean>();
  // The section stays open when the problem ends, because the user can be reading it.
  if (problem && !found) {
    setFound(true);
  }
  const open = choice ?? found;
  return { open, onToggle: () => setChoice(!open) };
}

/**
 * A search in the traces reads much data. It starts by itself only for a problem that the metrics show, and only for the
 * last minutes of the time range. Without a problem, it starts when the user opens the section.
 */
export function useTraceSearch(range: TimeRange, ready: boolean, problem: boolean): TraceSearch {
  const section = useOpenSection(problem);
  const [complete, setComplete] = useState(false);
  const part = searchRange(range);
  const all = complete || part === range;
  return {
    range: all ? range : part,
    id: JSON.stringify([range.raw, all]),
    ...section,
    on: ready && section.open,
    period: all ? 'this time range' : 'the last 15 minutes',
    onComplete: all ? undefined : () => setComplete(true),
  };
}

/**
 * The value of the time when the section opened, or when the user selected another time range. A new value at each refresh
 * would be a new search.
 */
export function useKept<T>(value: T, { id, open }: TraceSearch): T {
  const key = JSON.stringify([id, open]);
  const [kept, setKept] = useState({ key, value });
  if (kept.key !== key || kept.value === undefined) {
    if (value !== kept.value || kept.key !== key) {
      setKept({ key, value });
    }
    return value;
  }
  return kept.value;
}

/** A section of the side panel that the user can open. It is closed when the service does not have the problem. */
export function TraceSection({
  title,
  note,
  search,
  children,
}: {
  title: string;
  /** The text next to the title of a closed section. */
  note?: string;
  search: OpenSection;
  children: React.ReactNode;
}) {
  const s = useStyles2(styles);
  return (
    <section className={s.section}>
      <h6 className={s.title}>
        <button type="button" className={s.toggle} aria-expanded={search.open} onClick={search.onToggle}>
          <Icon name={search.open ? 'angle-down' : 'angle-right'} />
          {title}
          {!search.open && note && <span className={s.sub}>{note}</span>}
        </button>
      </h6>
      {search.open && children}
    </section>
  );
}

/** The result of a search, or the reason that there is no result. */
export function TraceResult({
  title,
  none,
  search,
  found: { value, error, impossible },
  links,
  children,
}: {
  title: string;
  none: string;
  search: TraceSearch;
  found: Found<unknown>;
  links?: React.ReactNode;
  children: React.ReactNode;
}) {
  const s = useStyles2(styles);
  if (impossible) {
    return <div className={s.sub}>The panel cannot search the traces for these calls.</div>;
  }
  return (
    <>
      <div className={s.sub}>
        {title} of {search.period}
      </div>
      {error ? (
        <div className={s.state}>{error}</div>
      ) : !value ? (
        <div className={s.state}>Searching</div>
      ) : value.length ? (
        children
      ) : (
        <div className={s.state}>{none}</div>
      )}
      {(links || search.onComplete) && (
        <div className={s.row}>
          {links}
          {search.onComplete && (
            <Button size="sm" variant="secondary" icon="search" onClick={search.onComplete}>
              Search the complete time range
            </Button>
          )}
        </div>
      )}
    </>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  section: css({ marginTop: theme.spacing(2) }),
  title: css({ margin: 0 }),
  toggle: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    width: '100%',
    // The text of the title starts at the same position as the other titles.
    margin: '0 -4px',
    padding: '4px 0',
    border: 0,
    borderRadius: theme.shape.radius.default,
    background: 'none',
    font: 'inherit',
    textAlign: 'left',
    '&:hover': { background: theme.colors.action.hover },
  }),
  row: css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: theme.spacing(1), marginTop: 8 }),
  state: css({ padding: '4px 0', fontSize: 12 }),
  sub: css({ fontSize: 12, fontWeight: 400, color: theme.colors.text.secondary }),
});
