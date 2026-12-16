import { GrafanaTheme2 } from '@grafana/data';
import { EventKind } from '../model/events';

/** The colour of a line or a border. A healthy relation does not have a colour. */
export const problemColor = (theme: GrafanaTheme2, level: number) =>
  level === 3
    ? theme.visualization.getColorByName('red')
    : level === 2
      ? theme.visualization.getColorByName('orange')
      : undefined;

export const problemText = (theme: GrafanaTheme2, level: number) =>
  level === 3 ? theme.colors.error.text : level === 2 ? theme.colors.warning.text : undefined;

export const planeColor = (theme: GrafanaTheme2) => (theme.isDark ? theme.colors.background.secondary : '#eceef1');

export const eventColor = (theme: GrafanaTheme2, kind: EventKind) =>
  theme.visualization.getColorByName(kind === 'version' ? 'blue' : kind === 'oom' ? 'red' : 'orange');
