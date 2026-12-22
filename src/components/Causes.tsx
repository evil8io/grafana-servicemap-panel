import React from 'react';
import { css } from '@emotion/css';
import { dateTimeFormat, GrafanaTheme2 } from '@grafana/data';
import { Icon, useStyles2, useTheme2 } from '@grafana/ui';
import { errorLevel, levelOf, Limits, slowLevel } from '../model/graph';
import { ServiceEvent } from '../model/events';
import { Origin, ServiceGraph } from '../types';
import { latencyText, shareText, slowerText } from './format';
import { placeOf } from './SidePanel';
import { PROBLEM_ICON, problemColor } from './theme';

interface Props {
  graph: ServiceGraph;
  origins: Origin[];
  /** The causes are only from the focus. */
  inFocus: boolean;
  events: Map<string, ServiceEvent[]>;
  limits: Limits;
  timeZone: string;
  onSelect: (id: string) => void;
}

/** The answer to the first question during an incident: where to look. */
export function Causes({ graph, origins, inFocus, events, limits, timeZone, onSelect }: Props) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  if (!origins.length) {
    return null;
  }
  const old = origins[0].isNew === false;
  return (
    <div className={s.bar} role="group" aria-label="Probable causes">
      <span className={s.label}>
        {/* A new problem can start outside the focus. */}
        {!old ? 'Look here first:' : inFocus ? 'Ongoing in the focus:' : 'No new problems. Ongoing:'}
      </span>
      {origins.map(({ service, kind }, i) => {
        const level = Math.max(2, levelOf(service, limits));
        const version = events
          .get(service.id)
          ?.filter((e) => e.kind === 'version')
          .at(-1);
        const factor = slowerText(service.change);
        const facts = [
          kind === 'traffic' ? 'receives no messages' : '',
          kind === 'errors' || (kind === 'latency' && errorLevel(service, limits) > 1)
            ? `${shareText(service)} errors`
            : '',
          kind === 'latency' || (kind === 'errors' && slowLevel(service, limits) > 1)
            ? `${latencyText(service)}${factor && `, ${factor} slower`}`
            : '',
          version && !old
            ? `${version.text.toLowerCase()} since ${dateTimeFormat(version.time, { format: 'HH:mm', timeZone })}`
            : '',
        ].filter(Boolean);
        return (
          <button key={service.id} type="button" className={s.cause} onClick={() => onSelect(service.id)}>
            {origins.length > 1 && !old && <strong>{i + 1}</strong>}
            <Icon name={PROBLEM_ICON[level]} size="sm" style={{ color: problemColor(theme, level) }} />
            <span className={s.name}>{service.name}</span>
            <span className={s.sub}>{[placeOf(graph, service), ...facts].filter(Boolean).join(' · ')}</span>
          </button>
        );
      })}
    </div>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  bar: css({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing(0.5, 1),
    paddingBottom: theme.spacing(1),
    fontSize: 12,
  }),
  label: css({ color: theme.colors.text.secondary }),
  cause: css({
    display: 'inline-flex',
    alignItems: 'center',
    gap: theme.spacing(0.75),
    maxWidth: '100%',
    minHeight: 26,
    padding: theme.spacing(0, 1),
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.secondary,
    '&:hover': { background: theme.colors.action.hover },
  }),
  name: css({ fontWeight: 500, whiteSpace: 'nowrap' }),
  sub: css({
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: theme.colors.text.secondary,
  }),
});
