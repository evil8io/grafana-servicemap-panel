import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Button, Icon, LinkButton, useStyles2, useTheme2 } from '@grafana/ui';
import { Source } from '../data/api';
import { Found, TimeShare } from '../data/useDetails';
import { TraceInfo } from '../model/exceptions';
import { SlowOperation } from '../model/slow';
import { timeText } from './format';
import { TraceLogs } from './TraceLogs';
import { TraceResult, TraceSearch, TraceSection } from './TraceSearch';

const SHORT_LIST = 5;
const SLOW_TITLE = 'Slowest operations';

/** The slowest operations in the latest traces, as the exceptions for the errors. */
export function SlowOperations({
  search,
  found,
  logs,
  range,
  limit,
  traceUrl,
  allUrl,
  children,
}: {
  search: TraceSearch;
  found: Found<SlowOperation>;
  logs?: Source;
  range: TimeRange;
  /** Seconds. It is undefined without a latency. */
  limit?: number;
  traceUrl: (trace: TraceInfo) => string;
  allUrl?: string;
  /** The comparison of the slow calls with the others. */
  children?: React.ReactNode;
}) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const [all, setAll] = useState(false);
  if (limit === undefined) {
    return (
      <TraceSection title={SLOW_TITLE} search={search}>
        <div className={s.sub}>There is no latency in this time range.</div>
      </TraceSection>
    );
  }
  const { value } = found;
  const shown = all ? (value ?? []) : (value ?? []).slice(0, SHORT_LIST);
  return (
    <TraceSection title={SLOW_TITLE} search={search}>
      <TraceResult
        title={`Calls above ${limit < 0.001 ? `${Math.round(limit * 1e6)} µs` : timeText(limit)} in the latest traces`}
        none="No slow calls found"
        search={search}
        found={found}
        links={
          !!value?.length &&
          allUrl && (
            <LinkButton size="sm" variant="secondary" icon="search" href={allUrl} target="_blank">
              Find slow traces
            </LinkButton>
          )
        }
      >
        {shown.map((x) => (
          <div key={`${x.name} ${x.detail}`} className={s.operation}>
            <div className={s.row}>
              <span className={s.name}>{x.name}</span>
              <span className={s.number} title="Number of slow calls in the latest 100 traces">
                × {x.count}
              </span>
            </div>
            {x.detail && <div className={s.detail}>{x.detail}</div>}
            <div className={s.row}>
              <span className={s.facts}>
                median {timeText(x.median)} · slowest {timeText(x.max)}
                {x.failed > 0 && (
                  <span style={{ color: theme.colors.error.text }}>
                    {' · '}
                    <Icon name="exclamation-circle" size="xs" /> {x.failed} of {x.count} failed
                  </span>
                )}
              </span>
            </div>
            <div className={s.links}>
              <LinkButton size="sm" variant="secondary" icon="search" href={traceUrl(x.trace)} target="_blank">
                Open slowest trace
              </LinkButton>
              <TraceLogs logs={logs} range={range} trace={x.trace} />
            </div>
          </div>
        ))}
        {(value?.length ?? 0) > shown.length && (
          <Button size="sm" variant="secondary" fill="text" onClick={() => setAll(true)}>
            Show all {value!.length}
          </Button>
        )}
      </TraceResult>
      {children}
    </TraceSection>
  );
}

/** The part of the time that the service waits for its callees. */
export function TimeShares({
  shares,
  name,
  onSelect,
}: {
  shares?: TimeShare[];
  name: string;
  onSelect: (id: string) => void;
}) {
  const s = useStyles2(styles);
  if (!shares?.length) {
    return null;
  }
  const sum = shares.reduce((total, x) => total + x.share, 0);
  const percent = (x: number) => `${(100 * x).toFixed(x < 0.1 ? 1 : 0)} %`;
  const bar = (share: number) => (
    <span className={s.track}>
      <span className={s.fill} style={{ width: `${Math.min(100, 100 * share)}%` }} />
    </span>
  );
  return (
    <section className={s.section}>
      <h6>Where the time goes</h6>
      {shares.map((x) => (
        <button key={x.id} type="button" className={s.share} onClick={() => onSelect(x.id)}>
          <span className={s.name}>{x.name}</span>
          <span className={s.number} title="Waiting time in each call">
            {timeText(x.perCall)}
          </span>
          <span className={s.percent}>{percent(x.share)}</span>
          {bar(x.share)}
        </button>
      ))}
      {sum <= 1 ? (
        <div className={s.share}>
          <span className={s.name}>{name} itself</span>
          <span />
          <span className={s.percent}>{percent(1 - sum)}</span>
          {bar(1 - sum)}
        </div>
      ) : (
        <div className={s.sub}>Some calls run in parallel, so the total is more than 100 %.</div>
      )}
    </section>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  section: css({ marginTop: theme.spacing(2), h6: { marginBottom: theme.spacing(0.5) } }),
  sub: css({ fontSize: 12, color: theme.colors.text.secondary }),
  operation: css({ padding: '6px 0', borderBottom: `1px solid ${theme.colors.border.weak}`, fontSize: 12 }),
  row: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1), marginTop: 2 }),
  name: css({ flex: 1, minWidth: 0, overflowWrap: 'anywhere', textAlign: 'left' }),
  detail: css({
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 3,
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    fontFamily: theme.typography.fontFamilyMonospace,
    fontSize: 11,
    color: theme.colors.text.secondary,
  }),
  links: css({ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(1), margin: theme.spacing(0.5, 0) }),
  facts: css({ flex: 1, color: theme.colors.text.secondary }),
  number: css({ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  percent: css({ textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  share: css({
    display: 'grid',
    gridTemplateColumns: '1fr auto 52px',
    gap: '2px 8px',
    width: '100%',
    padding: '4px 0',
    border: 0,
    background: 'none',
    fontSize: 12,
    'button&:hover': { background: theme.colors.action.hover },
  }),
  track: css({ gridColumn: '1 / -1', height: 4, borderRadius: 2, background: theme.colors.background.secondary }),
  fill: css({
    display: 'block',
    height: '100%',
    borderRadius: 2,
    background: theme.visualization.getColorByName('purple'),
  }),
});
