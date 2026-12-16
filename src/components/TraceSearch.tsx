import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Button, useStyles2 } from '@grafana/ui';
import { searchRange } from '../data/useServiceMap';

export interface TraceSearch {
  /** The time range of the search. */
  range: TimeRange;
  exceptions: boolean;
  slow: boolean;
  /** The button for the part of the search that does not start by itself. */
  control: React.ReactNode;
}

/**
 * A search in the traces reads much data. It starts by itself only for a problem that the metrics show, and only for the
 * last minutes of the time range.
 */
export function useTraceSearch(range: TimeRange, ready: boolean, failing: boolean, isSlow: boolean): TraceSearch {
  const s = useStyles2(styles);
  const [asked, setAsked] = useState(false);
  const [complete, setComplete] = useState(false);
  const [exceptions, slow] = [asked || failing, asked || isSlow];
  const part = searchRange(range);
  const missing = [exceptions ? '' : 'exceptions', slow ? '' : 'slowest operations'].filter(Boolean).join(' and ');
  return {
    range: complete ? range : part,
    exceptions: ready && exceptions,
    slow: ready && slow,
    control: (
      <div className={s.row}>
        {missing && (
          <Button size="sm" variant="secondary" icon="search" onClick={() => setAsked(true)}>
            Find {missing}
          </Button>
        )}
        {(exceptions || slow) && !complete && part !== range && (
          <>
            <span className={s.sub}>Traces of the last 15 minutes.</span>
            <Button size="sm" variant="secondary" fill="text" onClick={() => setComplete(true)}>
              Search the complete time range
            </Button>
          </>
        )}
      </div>
    ),
  };
}

const styles = (theme: GrafanaTheme2) => ({
  row: css({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing(1),
    marginTop: theme.spacing(2),
  }),
  sub: css({ fontSize: 12, color: theme.colors.text.secondary }),
});
