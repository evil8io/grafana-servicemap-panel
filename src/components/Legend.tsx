import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, IconButton, IconName, useStyles2, useTheme2 } from '@grafana/ui';
import { Limits } from '../model/graph';
import { EVENT_ICON, eventColor, PROBLEM_ICON, problemColor, problemText } from './theme';

export function Legend({ limits, onClose }: { limits: Limits; onClose: () => void }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const problem = (level: number): [React.ReactNode, string] => [
    <React.Fragment key={level}>
      <svg width={26} height={10} aria-hidden>
        <path
          d="M0,5H26"
          stroke={problemColor(theme, level)}
          strokeWidth={2.5}
          strokeDasharray={level === 2 ? '7 4' : undefined}
        />
      </svg>
      <Icon name={PROBLEM_ICON[level]} style={{ color: problemColor(theme, level) }} />
    </React.Fragment>,
    level === 3
      ? `At least ${limits.critical} % errors, or ${limits.verySlow} times slower`
      : `At least ${limits.warning} % errors, or ${limits.slow} times slower`,
  ];
  const icon = (name: IconName, text: string, color?: string): [React.ReactNode, string] => [
    <Icon key={name} name={name} style={{ color }} />,
    text,
  ];
  const rows = [
    problem(3),
    problem(2),
    icon('arrow-up', 'More errors or slower than before'),
    icon(EVENT_ICON.version, 'New version in this time range', eventColor(theme, 'version')),
    icon(EVENT_ICON.restart, 'Container restart', eventColor(theme, 'restart')),
    icon(EVENT_ICON.oom, 'Out-of-memory restart', eventColor(theme, 'oom')),
    icon('bell', 'Firing alert', problemText(theme, 3)),
    icon('user', 'Calls from clients that do not send traces, such as browsers without instrumentation'),
  ];
  return (
    <div className={s.legend} role="dialog" aria-label="Legend">
      <div className={s.head}>
        <strong>Legend</strong>
        <IconButton name="times" tooltip="Close the legend" onClick={onClose} />
      </div>
      <table>
        <tbody>
          {rows.map(([mark, text]) => (
            <tr key={text}>
              <td>{mark}</td>
              <td>{text}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Errors that did not at least double count one level lower. The wider a line, the more calls. A service with few
        requests has no color, also with errors.
      </p>
      <p>
        &quot;Errors start here&quot; and &quot;Slowdown starts here&quot; mark a service that has a problem while the
        services it calls do not. &quot;Inside&quot; means a service in the closed group.
      </p>
      <p>
        Cards with a dashed border do not send traces. Faded cards do not match your filters, but they call a match or
        are called by one.
      </p>
    </div>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  legend: css({
    position: 'absolute',
    left: 52,
    bottom: 40,
    zIndex: 18,
    width: 340,
    maxWidth: 'calc(100% - 60px)',
    maxHeight: 'calc(100% - 50px)',
    overflow: 'auto',
    padding: theme.spacing(1, 1.5),
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.elevated,
    boxShadow: theme.shadows.z3,
    fontSize: 12,
    'td:first-of-type': { width: 60, whiteSpace: 'nowrap', verticalAlign: 'top' },
    td: { padding: '3px 0' },
    p: { margin: theme.spacing(1, 0, 0, 0), color: theme.colors.text.secondary },
  }),
  head: css({ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }),
});
