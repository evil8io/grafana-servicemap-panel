import { GrafanaTheme2 } from '@grafana/data';
import { IconName } from '@grafana/ui';
import { EventKind } from '../model/events';

/** The colour of a line or a border. A healthy relation does not have a colour. */
export const problemColor = (theme: GrafanaTheme2, level: number) =>
  level < 2
    ? undefined
    : // The colours of the graphs do not have enough contrast on a light background.
      theme.isDark
      ? theme.visualization.getColorByName(level === 3 ? 'red' : 'orange')
      : problemText(theme, level);

/** Each level also has its own shape, because some users do not see the difference between the colours. */
export const PROBLEM_ICON: Record<number, IconName> = { 2: 'exclamation-triangle', 3: 'exclamation-circle' };
export const EVENT_ICON: Record<EventKind, IconName> = { version: 'tag-alt', restart: 'sync', oom: 'fire' };

export const problemText = (theme: GrafanaTheme2, level: number) =>
  level === 3 ? theme.colors.error.text : level === 2 ? theme.colors.warning.text : undefined;

/** The background of white text. */
export const problemFill = (theme: GrafanaTheme2, level: number) =>
  level === 3 ? theme.colors.error.main : theme.isDark ? '#a35200' : '#8a4600';

export const planeColor = (theme: GrafanaTheme2) => (theme.isDark ? theme.colors.background.secondary : '#eceef1');
/** From the outer group to the inner group. A deeper group has the last colour. */
const OUTER_PLANES = {
  dark: ['#182034', '#212e4a', '#2b3b5e'],
  light: ['#cfdcf2', '#e0e9f8', '#eff4fc'],
};
/** A group that contains other groups. */
export const outerPlaneColor = (theme: GrafanaTheme2, depth: number) => {
  const colors = OUTER_PLANES[theme.isDark ? 'dark' : 'light'];
  return colors[Math.min(depth, colors.length - 1)];
};

export const eventColor = (theme: GrafanaTheme2, kind: EventKind) =>
  theme.visualization.getColorByName(kind === 'version' ? 'blue' : kind === 'oom' ? 'red' : 'orange');
