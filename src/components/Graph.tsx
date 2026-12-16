import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import {
  AbsoluteTimeRange,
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
  /** The names of the lines, for a graph with more than one line. */
  names?: string[];
  /** The value of the earlier period, as a dashed line. */
  before?: number | null;
  onChangeTimeRange?: (range: AbsoluteTimeRange) => void;
}

export function Graph(props: Props) {
  const { title, unit, color, frames, range, width, empty, events, names, before, onChangeTimeRange } = props;
  const s = useStyles2(styles);
  const theme = useTheme2();
  const data = useMemo<PanelData>(() => {
    const series = (frames ?? []).map((frame, i) => ({
      ...frame,
      fields: frame.fields.map((f) => ({
        ...f,
        labels: undefined,
        config: { ...f.config, displayNameFromDS: names?.[i] ?? title },
      })),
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
  }, [frames, range, title, events, names, theme]);
  const many = (frames?.length ?? 0) > 1;
  // Without this value, the dashed line is outside of the graph when the current values are lower.
  const limit = typeof before === 'number' && Number.isFinite(before) ? before : undefined;
  // A service with few calls does not have a value at each point. A gap of a few points stays a line.
  const gap = Math.max(120000, (4 * (range.to.valueOf() - range.from.valueOf())) / 120);
  const fieldConfig = useMemo(
    () => ({
      defaults: {
        unit,
        min: 0,
        color: many ? { mode: 'palette-classic' } : { mode: 'fixed', fixedColor: color },
        ...(limit === undefined
          ? {}
          : {
              thresholds: {
                mode: 'absolute',
                steps: [
                  { value: -Infinity, color: 'transparent' },
                  { value: limit, color: theme.colors.text.secondary },
                ],
              },
            }),
        custom: {
          thresholdsStyle: { mode: limit === undefined ? 'off' : 'dashed' },
          axisSoftMax: limit,
          lineWidth: 1,
          fillOpacity: many ? 0 : 10,
          showPoints: 'never',
          spanNulls: gap,
          axisWidth: 72,
        },
      },
      overrides: [],
    }),
    [unit, color, gap, many, limit, theme]
  );
  const options = useMemo(
    () => ({
      legend: { showLegend: many, displayMode: 'list', placement: 'bottom' },
      tooltip: { mode: many ? 'multi' : 'single' },
    }),
    [many]
  );
  const values = frames?.some((f) =>
    f.fields.some((x) => x.type === 'number' && x.values.some((v) => Number.isFinite(v)))
  );
  return (
    <div className={s.graph}>
      <div className={s.title}>
        {title}
        {limit !== undefined && <span className={s.before}> ┄ earlier average</span>}
      </div>
      {values ? (
        <PanelRenderer
          pluginId="timeseries"
          title={title}
          width={width}
          height={many ? 120 : 96}
          onChangeTimeRange={onChangeTimeRange}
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
  before: css({ float: 'right' }),
  empty: css({ height: 96, display: 'grid', placeItems: 'center', fontSize: 12, color: theme.colors.text.secondary }),
});
