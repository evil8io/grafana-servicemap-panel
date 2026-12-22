import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { dateTimeFormat, GrafanaTheme2 } from '@grafana/data';
import { Column, Icon, InteractiveTable, ScrollContainer, useStyles2, useTheme2 } from '@grafana/ui';
import { summarize } from '../model/events';
import { errorLevel, errorShare, levelOf, Limits, slowLevel } from '../model/graph';
import { Logos } from '../model/logos';
import { Marks, Service, ServiceGraph } from '../types';
import { ICONS, MiddleText, originText } from './Elements';
import { Logo } from './Logo';
import { latencyText, rateText, shareText, slowerText } from './format';
import { EVENT_ICON, eventColor, PROBLEM_ICON, problemColor, problemText } from './theme';

interface Row {
  id: string;
  service: Service;
  marks: Marks;
  level: number;
  name: string;
  group: string;
  rate: number;
  p95: number;
  errors: number;
}

/** The sort type "number" of the table ignores the minus sign, so a service without a value would not be the last one. */
const byValue = (a: { original: Row }, b: { original: Row }, id: string) =>
  (a.original[id as 'rate'] ?? 0) - (b.original[id as 'rate'] ?? 0) || 0;

/** The width of the columns without the name and the group. */
const OTHER_COLUMNS = 480;
const MIN_NAMES = 180;

interface Props {
  graph: ServiceGraph;
  marks: Map<string, Marks>;
  logos: Logos;
  causeLabels: boolean;
  limits: Limits;
  selected?: string;
  timeZone: string;
  width: number;
  height: number;
  onSelect: (id: string) => void;
}

export function ListView(props: Props) {
  const { graph, marks, logos, causeLabels, limits, selected, timeZone, width, height, onSelect } = props;
  // A long name must not move the throughput, the latency, and the errors out of the list.
  const names = Math.max(MIN_NAMES, width - OTHER_COLUMNS);
  const s = useStyles2(styles);
  const theme = useTheme2();
  const data = useMemo<Row[]>(
    () =>
      [...graph.services.values()].map((service) => {
        const own = marks.get(service.id) ?? {};
        return {
          id: service.id,
          service,
          marks: own,
          // The services where a problem starts are the first rows.
          level: levelOf(service, limits) + (own.origin ? 0.5 - (own.origin.rank ?? 1) / 10 : 0),
          name: service.name,
          group: service.path.map((id) => graph.groups.get(id)!.title).join(' / '),
          rate: service.rate ?? -1,
          p95: service.p95 ?? (service.long ? Infinity : -1),
          errors: errorShare(service) ?? -1,
        };
      }),
    [graph, marks, limits]
  );
  const columns = useMemo<Array<Column<Row>>>(
    () => [
      {
        id: 'level',
        header: 'State',
        sortType: byValue,
        sortDescFirst: true,
        disableGrow: true,
        cell: ({ row: { original: r } }) => {
          const level = Math.floor(r.level);
          return (
            <span className={s.state}>
              {level > 1 && <Icon name={PROBLEM_ICON[level]} style={{ color: problemColor(theme, level) }} />}
              {causeLabels && r.marks.origin && originText(r.marks.origin, false)}
            </span>
          );
        },
      },
      {
        id: 'name',
        header: 'Service',
        sortType: 'string',
        cell: ({ row: { original: r } }) => (
          <button
            type="button"
            className={s.name}
            aria-label={r.name}
            aria-current={r.id === selected || undefined}
            onClick={() => onSelect(r.id)}
          >
            <Logo name={logos.get(r.id)} icon={ICONS[r.service.kind]} size={logos.has(r.id) ? 18 : 16} />
            <span className={s.text} style={{ maxWidth: names * 0.6 }} title={r.name}>
              <MiddleText text={r.name} />
            </span>
          </button>
        ),
      },
      {
        id: 'group',
        header: 'Group',
        sortType: 'string',
        cell: ({ row: { original: r } }) => (
          <span className={s.text} style={{ maxWidth: names * 0.4 }} title={r.group}>
            <MiddleText text={r.group} />
          </span>
        ),
      },
      {
        id: 'rate',
        header: 'Throughput',
        sortType: byValue,
        sortDescFirst: true,
        cell: ({ row: { original: r } }) => rateText(r.service.rate),
      },
      {
        id: 'p95',
        header: 'p95 latency',
        sortType: byValue,
        sortDescFirst: true,
        cell: ({ row: { original: r } }) => (
          <span style={{ color: problemText(theme, slowLevel(r.service, limits)) }}>
            {latencyText(r.service)}
            {slowLevel(r.service, limits) > 0 && ` ▲ ${slowerText(r.service.change)}`}
          </span>
        ),
      },
      {
        id: 'errors',
        header: 'Errors',
        sortType: byValue,
        sortDescFirst: true,
        cell: ({ row: { original: r } }) => (
          <span style={{ color: problemText(theme, errorLevel(r.service, limits)) }}>
            {shareText(r.service)}
            {r.service.change?.errors && ' ▲'}
          </span>
        ),
      },
      {
        id: 'marks',
        header: 'Events',
        cell: ({ row: { original: r } }) => (
          <span className={s.state}>
            {summarize(r.marks.events ?? []).map(({ kind, text, last }) => (
              <span
                key={kind}
                title={`Last: ${dateTimeFormat(last.time, { format: 'MM-DD HH:mm', timeZone })}, ${last.text}`}
              >
                <Icon name={EVENT_ICON[kind]} style={{ color: eventColor(theme, kind) }} /> {text}
              </span>
            ))}
            {!!r.marks.alerts?.length && (
              <span title={r.marks.alerts.map((a) => a.name).join(', ')}>
                <Icon name="bell" style={{ color: problemText(theme, 3) }} /> {r.marks.alerts[0].name}
                {r.marks.alerts.length > 1 && ` (+${r.marks.alerts.length - 1})`}
              </span>
            )}
          </span>
        ),
      },
    ],
    [causeLabels, limits, logos, names, onSelect, s, selected, theme, timeZone]
  );
  const sort = useMemo(() => [{ id: 'level', desc: true }], []);
  return (
    <div style={{ width, height }}>
      <ScrollContainer>
        <InteractiveTable
          className={s.table}
          columns={columns}
          data={data}
          getRowId={(r) => r.id}
          pageSize={100}
          initialSortBy={sort}
          autoResetPage={false}
        />
      </ScrollContainer>
    </div>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  table: css({
    'td, th': { whiteSpace: 'nowrap' },
    th: { position: 'sticky', top: 0, zIndex: 1, background: theme.colors.background.primary },
  }),
  state: css({ display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle', gap: theme.spacing(1) }),
  text: css({
    display: 'inline-flex',
    verticalAlign: 'middle',
  }),
  name: css({
    display: 'inline-flex',
    alignItems: 'center',
    gap: theme.spacing(0.75),
    verticalAlign: 'middle',
    padding: 0,
    border: 0,
    background: 'none',
    fontWeight: theme.typography.fontWeightMedium,
    '&:hover': { textDecoration: 'underline' },
    '&[aria-current]': { color: theme.colors.primary.text },
  }),
});
