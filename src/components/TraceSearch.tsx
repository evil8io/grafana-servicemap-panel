import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Button, Icon, useStyles2 } from '@grafana/ui';
import { searchRange } from '../data/useServiceMap';

export interface TraceSearch {
  /** The time range of the search. */
  range: TimeRange;
  /** The search can run. */
  on: boolean;
  open: boolean;
  onToggle: () => void;
  /** The time range in words, for example "the last 15 minutes". */
  period: string;
  /** Searches the complete time range. It is undefined when the search already does. */
  onComplete?: () => void;
}

/**
 * A search in the traces reads much data. It starts by itself only for a problem that the metrics show, and only for the
 * last minutes of the time range. Without a problem, it starts when the user opens the section.
 */
export function useTraceSearch(range: TimeRange, ready: boolean, problem: boolean): TraceSearch {
  const [found, setFound] = useState(problem);
  const [asked, setAsked] = useState(false);
  const [choice, setChoice] = useState<boolean>();
  const [complete, setComplete] = useState(false);
  // The section stays open when the problem ends, because the user can be reading it.
  if (problem && !found) {
    setFound(true);
  }
  const open = choice ?? found;
  const part = searchRange(range);
  const all = complete || part === range;
  return {
    range: all ? range : part,
    on: ready && (found || asked),
    open,
    onToggle: () => {
      setChoice(!open);
      setAsked(true);
    },
    period: all ? 'this time range' : 'the last 15 minutes',
    onComplete: all ? undefined : () => setComplete(true),
  };
}

/** A section of the side panel that is always there. It is closed when the service does not have the problem. */
export function TraceSection({
  title,
  note,
  search,
  children,
}: {
  title: string;
  /** The text next to the title of a closed section. */
  note?: string;
  search: TraceSearch;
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
  found: { value, error },
  links,
  children,
}: {
  title: string;
  none: string;
  search: TraceSearch;
  found: { value?: unknown[]; error?: string };
  links?: React.ReactNode;
  children: React.ReactNode;
}) {
  const s = useStyles2(styles);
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
