import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, PanelProps } from '@grafana/data';
import { locationService, RefreshEvent } from '@grafana/runtime';
import { Alert, LoadingBar, useStyles2 } from '@grafana/ui';
import { ReactFlowProvider } from '@xyflow/react';
import { findSource } from '../data/api';
import { useSameTraces } from '../data/useDetails';
import { useServiceMap } from '../data/useServiceMap';
import { buildVisibleGraph } from '../model/graph';
import { askAboutMap } from '../model/explain';
import { matcherValue } from '../model/promql';
import { focusOn, inNamespace, inTraces, onlyErrors } from '../model/scope';
import { defaultView, fromParam, toParam } from '../model/urlState';
import { EdgeData, ServiceMapOptions, View } from '../types';
import { ExplainButton } from './ExplainButton';
import { MapHandle, MapView } from './MapView';
import { SIDE_WIDTH, SidePanel } from './SidePanel';
import { Toolbar } from './Toolbar';
import { useHeight } from './useHeight';

const NO_LABELS = new Map<string, string>();
const MIN_MAP_WIDTH = 320;
const COMPACT_WIDTH = 640;
const COMPACT_HEIGHT = 360;

export function ServiceMapPanel(props: PanelProps<ServiceMapOptions>) {
  return (
    <ReactFlowProvider>
      <ServiceMap {...props} />
    </ReactFlowProvider>
  );
}

/** The URL contains the view, so that a user can share it and the Back button works. */
function useView(id: number, options: ServiceMapOptions): [View, (patch: Partial<View>) => void] {
  const name = `servicemap-${id}`;
  const [param, setParam] = useState(() => locationService.getSearch().get(name));
  useEffect(() => {
    const sub = locationService
      .getLocationObservable()
      .subscribe((l) => setParam(new URLSearchParams(l.search).get(name)));
    return () => sub.unsubscribe();
  }, [name]);
  const defaults = useMemo(() => defaultView(options), [options]);
  const view = useMemo(() => fromParam(param, defaults), [param, defaults]);
  const change = useCallback(
    (patch: Partial<View>) => {
      const current = fromParam(locationService.getSearch().get(name), defaults);
      const next = toParam({ ...current, ...patch }, defaults);
      setParam(next);
      const replace = 'search' in patch || 'selected' in patch;
      locationService.partial({ [name]: next }, replace && !('focus' in patch));
    },
    [name, defaults]
  );
  return [view, change];
}

function ServiceMap({
  id,
  options,
  timeRange,
  timeZone,
  width,
  height,
  eventBus,
  replaceVariables,
}: PanelProps<ServiceMapOptions>) {
  const s = useStyles2(styles);
  const [view, setView] = useView(id, options);
  const [refresh, setRefresh] = useState(0);
  const [toggled, setToggled] = useState<{ state: Map<string, boolean>; anchor?: string; count: number }>({
    state: new Map(),
    count: 0,
  });
  const [layoutError, setLayoutError] = useState('');
  const [top, topHeight] = useHeight();
  const map = useRef<MapHandle>(null);

  useEffect(() => {
    const sub = eventBus.getStream(RefreshEvent).subscribe(() => setRefresh((n) => n + 1));
    return () => sub.unsubscribe();
  }, [eventBus]);

  const sourceName = replaceVariables(options.dataSource ?? '');
  const traceName = replaceVariables(options.traceDataSource ?? '');
  const source = useMemo(() => findSource(sourceName), [sourceName]);
  const traces = useMemo(() => findSource(traceName), [traceName]);
  const logName = replaceVariables(options.logDataSource ?? '');
  const logs = useMemo(() => findSource(logName), [logName]);
  const filter = replaceVariables(options.filter ?? '', undefined, matcherValue);
  const { graph, metadata, scope, loading, error, notices } = useServiceMap(
    source,
    options,
    view,
    filter,
    timeRange,
    refresh
  );

  const limits = useMemo(
    () => ({ warning: options.warningErrors, critical: options.criticalErrors }),
    [options.warningErrors, options.criticalErrors]
  );
  const { focus, selected } = view;
  const focusId = focus?.id;
  const steps = focus?.steps;
  const focusNamespace = !!focus?.namespace;
  const center = focusId === undefined ? undefined : graph?.services.get(focusId);
  // The direct callers and callees are always related, so they do not need the traces.
  const { searching, names } = useSameTraces(
    traces,
    timeRange,
    options.peerAttributes ?? [],
    steps !== 1 && !focus?.mixed,
    !!focus?.namespace,
    center
  );
  const scoped = useMemo(() => {
    const ids = graph && center && focusNamespace ? inNamespace(graph, center) : focusId === undefined ? [] : [focusId];
    const related = graph && names && focusId !== undefined ? inTraces(graph, ids, names) : graph;
    const focused = related && focusId !== undefined ? focusOn(related, ids, searching ? 1 : (steps ?? 1)) : graph;
    return focused && view.onlyErrors ? onlyErrors(focused, limits) : focused;
  }, [graph, center, focusId, focusNamespace, steps, searching, names, view.onlyErrors, limits]);
  const visible = useMemo(
    () => scoped && buildVisibleGraph(scoped, toggled.state, options.collapseAbove, limits),
    [scoped, toggled.state, options.collapseAbove, limits]
  );
  const fitKey = JSON.stringify([scope, view.direction, focus, searching, view.onlyErrors, toggled.count]);

  const groupSelected =
    !!graph &&
    !!selected &&
    'source' in selected &&
    ![selected.source, selected.target].every((x) => graph.services.has(x));
  const toggle = useCallback(
    (group: string, open: boolean) => {
      setToggled((old) => ({ state: new Map(old.state).set(group, open), anchor: group, count: old.count + 1 }));
      if (groupSelected) {
        // The line between two groups does not exist after one of them opens.
        setView({ selected: undefined });
      }
    },
    [groupSelected, setView]
  );
  const toggleAll = (open: boolean) =>
    scoped &&
    setToggled((old) => ({
      state: new Map([...scoped.groups.values()].map((g) => [g.id, open || g.groups.length > 0])),
      count: old.count + 1,
    }));
  const change = (patch: Partial<View>) => {
    if (patch.groupBy) {
      setToggled((old) => ({ state: new Map(), count: old.count + 1 }));
    }
    // The identity of a service contains its groups, so it does not exist after a change of the groups.
    setView(patch.groupBy ? { ...patch, focus: undefined, selected: undefined } : patch);
  };

  const service = graph && selected && 'service' in selected ? graph.services.get(selected.service) : undefined;
  const edge = useMemo<EdgeData | undefined>(() => {
    if (!graph || !selected || !('source' in selected)) {
      return undefined;
    }
    const line = visible?.edges.find((e) => e.source === selected.source && e.target === selected.target);
    const call = graph.calls.find((c) => c.source === selected.source && c.target === selected.target);
    return line ?? (call && { ...call, id: '', calls: [call], level: 0 });
  }, [graph, visible, selected]);
  const details = source && metadata && graph && (service || edge);
  const mapHeight = Math.max(0, height - topHeight);
  // In a small panel, the details are above the map and the map keeps its width.
  const over = width < SIDE_WIDTH + MIN_MAP_WIDTH;
  const sideWidth = Math.min(SIDE_WIDTH, width);
  const side = details && !over ? sideWidth : 0;
  const compact = width < COMPACT_WIDTH || height < COMPACT_HEIGHT;

  return (
    <div
      className={s.panel}
      style={{ width, height }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && selected && !(e.target as HTMLElement).closest('input')) {
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          setView({ selected: undefined });
        }
      }}
    >
      <div ref={top}>
        <Toolbar
          compact={compact}
          source={source}
          range={timeRange}
          view={view}
          labels={metadata?.labels ?? NO_LABELS}
          focusName={focusNamespace ? center?.namespace : center?.name}
          canTrace={!!traces}
          explain={
            scoped &&
            options.assistant !== 'off' && (
              <ExplainButton
                tooltip="Explain the problems on the map with Grafana Assistant"
                sources={[source, traces, logs]}
                ask={() =>
                  askAboutMap(
                    scoped,
                    limits,
                    view.filters.map((f) => `${f.label}${f.operator}${f.value}`),
                    { from: timeRange.from.valueOf(), to: timeRange.to.valueOf() }
                  )
                }
              />
            )
          }
          onChange={change}
          onFind={() => map.current?.findNext()}
          onOpenAll={() => toggleAll(true)}
          onCloseAll={() => toggleAll(false)}
        />
        {(error || layoutError) && (
          <Alert title="The service map has a problem" severity="error">
            {error || layoutError}
          </Alert>
        )}
        {!error &&
          notices.map((n) => (
            <div key={n} className={s.notice}>
              {n}
            </div>
          ))}
      </div>
      <div className={s.body} style={{ height: mapHeight }}>
        {(loading || searching) && (
          <div className={s.loading}>
            <LoadingBar width={width - side} />
          </div>
        )}
        {scoped && visible && width - side > 0 && (
          <MapView
            id={`servicemap-${id}`}
            graph={scoped}
            visible={visible}
            direction={view.direction}
            fitKey={fitKey}
            anchor={toggled.anchor}
            search={view.search}
            selected={selected}
            limits={limits}
            width={width - side}
            height={mapHeight}
            handle={map}
            onToggle={toggle}
            onSelect={(next) => setView({ selected: next })}
            onError={setLayoutError}
          />
        )}
        {details && (
          <SidePanel
            width={sideWidth}
            over={over}
            service={service}
            edge={edge}
            graph={graph}
            source={source}
            traces={traces}
            logs={logs}
            metadata={metadata}
            range={timeRange}
            timeZone={timeZone}
            options={options}
            limits={limits}
            replaceVariables={replaceVariables}
            onSelect={(next) => setView({ selected: next })}
            onFocus={(target, namespace) =>
              setView({ focus: { id: target, steps: steps ?? 1, ...(namespace ? { namespace } : {}) }, search: '' })
            }
          />
        )}
      </div>
    </div>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  panel: css({ position: 'relative', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
  body: css({ position: 'relative', display: 'flex' }),
  loading: css({ position: 'absolute', top: 0, left: 0, zIndex: 5 }),
  notice: css({ paddingBottom: theme.spacing(0.5), fontSize: 12, color: theme.colors.text.secondary }),
});
