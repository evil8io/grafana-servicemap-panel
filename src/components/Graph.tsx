import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import {
  createDataFrame,
  DataFrame,
  FieldType,
  GrafanaTheme2,
  LoadingState,
  PanelData,
  TimeRange,
} from '@grafana/data';
import { PanelRenderer } from '@grafana/runtime';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { ServiceEvent } from '../model/events';
import { eventColor } from './theme';

interface Props {
  title: string;
  unit: string;
  color: string;
  frames?: DataFrame[];
  range: TimeRange;
  width: number;
  empty: string;
  events?: ServiceEvent[];
}

export function Graph({ title, unit, color, frames, range, width, empty, events }: Props) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const data = useMemo<PanelData>(() => {
    const series = (frames ?? []).map((frame) => ({
      ...frame,
      fields: frame.fields.map((f) => ({ ...f, labels: undefined, config: { ...f.config, displayNameFromDS: title } })),
    }));
    const annotations = createDataFrame({
      name: 'Events',
      fields: [
        { name: 'time', type: FieldType.time, values: (events ?? []).map((e) => e.time) },
        { name: 'text', type: FieldType.string, values: (events ?? []).map((e) => e.text) },
        { name: 'color', type: FieldType.string, values: (events ?? []).map((e) => eventColor(theme, e.kind)) },
      ],
    });
    return { state: LoadingState.Done, series, annotations: [annotations], timeRange: range };
  }, [frames, range, title, events, theme]);
  // A service with few calls does not have a value at each point. A gap of a few points stays a line.
  const gap = Math.max(120000, (4 * (range.to.valueOf() - range.from.valueOf())) / 120);
  const fieldConfig = useMemo(
    () => ({
      defaults: {
        unit,
        min: 0,
        color: { mode: 'fixed', fixedColor: color },
        custom: { lineWidth: 1, fillOpacity: 10, showPoints: 'never', spanNulls: gap, axisWidth: 72 },
      },
      overrides: [],
    }),
    [unit, color, gap]
  );
  const options = useMemo(() => ({ legend: { showLegend: false }, tooltip: { mode: 'single' } }), []);
  const values = frames?.some((f) =>
    f.fields.some((x) => x.type === 'number' && x.values.some((v) => Number.isFinite(v)))
  );
  return (
    <div className={s.graph}>
      <div className={s.title}>{title}</div>
      {values ? (
        <PanelRenderer
          pluginId="timeseries"
          title={title}
          width={width}
          height={96}
          data={data}
          options={options}
          fieldConfig={fieldConfig as any}
        />
      ) : (
        <div className={s.empty}>{frames ? empty : 'Loading'}</div>
      )}
    </div>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  graph: css({ marginBottom: theme.spacing(1) }),
  title: css({ fontSize: 12, color: theme.colors.text.secondary }),
  empty: css({ height: 96, display: 'grid', placeItems: 'center', fontSize: 12, color: theme.colors.text.secondary }),
});
