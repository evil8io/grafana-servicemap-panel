import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, PanelProps } from '@grafana/data';
import { locationService, RefreshEvent } from '@grafana/runtime';
import { Alert, LoadingBar, useStyles2 } from '@grafana/ui';
import { ReactFlowProvider } from '@xyflow/react';
import { findSource } from '../data/api';
import { useProxyRelations, useSameTraces } from '../data/useDetails';
import { useLogos } from '../data/useLogos';
import { useMarks } from '../data/useMarks';
import { averageSeconds, rangeSeconds, recentSeconds, useServiceMap } from '../data/useServiceMap';
import {
  buildVisibleGraph,
  groupStates,
  hasProblem,
  markQuiet,
  markStopped,
  problemOrigins,
  toggleGroup,
} from '../model/graph';
import { askAboutMap } from '../model/explain';
import { matcherValue, parseMatchers } from '../model/promql';
import { addRelations } from '../model/requests';
import {
  choiceOfTarget,
  contextOf,
  focusChoices,
  focusOn,
  focusTarget,
  foldClients,
  inTraces,
  marksOf,
  matches,
  onlyProblems,
  onlySearch,
  searchesOf,
  searchNames,
} from '../model/scope';
import { defaultView, fromParam, toParam } from '../model/urlState';
import { EdgeData, Focus, ServiceMapOptions, View } from '../types';
import { Causes } from './Causes';
import { ExplainButton } from './ExplainButton';
import { ListView } from './ListView';
import { MapHandle, MapView } from './MapView';
import { SIDE_WIDTH, SidePanel } from './SidePanel';
import { Toolbar } from './Toolbar';
import { useHeight } from './useHeight';

const NO_LABELS = new Map<string, string>();
const MIN_MAP_WIDTH = 320;
const COMPACT_WIDTH = 820;
const COMPACT_HEIGHT = 360;

export function ServiceMapPanel(props: PanelProps<ServiceMapOptions>) {
  return (
    <ReactFlowProvider>
      <ServiceMap {...props} />
    </ReactFlowProvider>
  );
}

/** The URL contains the view, so that a user can share it and the Back button works. */
function useView(id: number, options: ServiceMapOptions, job: string): [View, (patch: Partial<View>) => void] {
  const name = `servicemap-${id}`;
  const [param, setParam] = useState(() => locationService.getSearch().get(name));
  useEffect(() => {
    const sub = locationService
      .getLocationObservable()
      .subscribe((l) => setParam(new URLSearchParams(l.search).get(name)));
    return () => sub.unsubscribe();
  }, [name]);
  const defaults = useMemo(() => defaultView(options, job), [options, job]);
  const view = useMemo(() => fromParam(param, defaults), [param, defaults]);
  const change = useCallback(
    (patch: Partial<View>) => {
      const current = fromParam(locationService.getSearch().get(name), defaults);
      // Undefined would give the focus of the options again.
      const focus = 'focus' in patch ? { focus: patch.focus ?? null } : {};
      const next = toParam({ ...current, ...patch, ...focus }, defaults);
      setParam(next);
      const replace = 'search' in patch || 'selected' in patch || 'groups' in patch;
      locationService.partial({ [name]: next }, replace && !('focus' in patch));
    },
    [name, defaults]
  );
  // A new value of a dashboard variable is a new focus, also when the user selected another focus on the map.
  const oldJob = useRef(job);
  useEffect(() => {
    if (oldJob.current && job && oldJob.current !== job) {
      change({ focus: defaults.focus, selected: undefined });
    }
    oldJob.current = job;
  }, [job, defaults, change]);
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
  onChangeTimeRange,
}: PanelProps<ServiceMapOptions>) {
  const s = useStyles2(styles);
  const [view, setView] = useView(id, options, replaceVariables(options.focus ?? '').trim());
  const [refresh, setRefresh] = useState(0);
  const [toggled, setToggled] = useState<{ anchor?: string; count: number }>({ count: 0 });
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
  // The filters of the panel options apply to the caller or the callee, as the filters of the toolbar.
  const own = replaceVariables(options.serviceFilter ?? '', undefined, matcherValue);
  const filters = useMemo(() => [...parseMatchers(own), ...view.filters], [own, view.filters]);
  const query = useMemo(() => ({ ...view, filters }), [view, filters]);
  const {
    graph: loaded,
    metadata,
    scope,
    loading,
    error,
    notices,
    comparedWith,
  } = useServiceMap(source, options, query, filter, timeRange, refresh);

  const minRate = options.minRate ?? 1;
  const recent = view.values === 'recent' ? recentSeconds(timeRange) : undefined;
  const seconds = recent ?? averageSeconds(timeRange);

  const limits = useMemo(
    () => ({
      warning: options.warningErrors,
      critical: options.criticalErrors,
      slow: options.warningLatency ?? 1.5,
      verySlow: options.criticalLatency ?? 3,
    }),
    [options.warningErrors, options.criticalErrors, options.warningLatency, options.criticalLatency]
  );
  const { selected } = view;
  // Each change of the URL creates a new view, also when the focus is the same.
  const focusKey = JSON.stringify(view.focus ?? null);
  const focus = useMemo<Focus | null>(() => JSON.parse(focusKey), [focusKey]);
  const target = useMemo(() => (loaded && focus ? focusTarget(loaded, focus) : undefined), [loaded, focus]);
  const center = target?.center;
  const loadedGroups = useMemo<string[]>(() => (scope ? JSON.parse(scope)[0] : []), [scope]);
  const relations = useProxyRelations(traces, timeRange, loadedGroups, center);
  const graph = useMemo(
    () =>
      loaded &&
      markStopped(
        markQuiet(addRelations(loaded, relations.total, relations.failed, loadedGroups), minRate, seconds),
        seconds
      ),
    [loaded, relations, loadedGroups, minRate, seconds]
  );
  const focusOptions = useMemo(() => (graph ? focusChoices(graph, center) : []), [graph, center]);
  const { events, alerts } = useMarks(source, timeRange, graph);
  const logos = useLogos(options.logos ?? true, source, timeRange, metadata, graph);
  // The direct callers and callees are always related, so they do not need the traces.
  const lastMessages = graph?.calls
    .filter((c) => c.stopped && c.target === center?.id)
    .flatMap((c) => c.usual?.last ?? []);
  const peers = options.peerAttributes ?? [];
  const { searching, names, hosts } = useSameTraces(
    traces,
    timeRange,
    peers,
    loaded && focus && target && focus.steps !== 1 && !focus.mixed
      ? (attributes) => searchesOf(loaded, focus, target, peers, attributes)
      : undefined,
    lastMessages?.length ? Math.max(...lastMessages) : undefined
  );
  const focused = useMemo(() => (graph && focus ? focusTarget(graph, focus).ids : []), [graph, focus]);
  const near = useMemo(() => {
    if (!graph || !focus) {
      return { graph, hidden: 0 };
    }
    const distance = searching ? 1 : focus.steps;
    const all = focusOn(graph, focused, distance, focus.direction);
    const related = names ? focusOn(inTraces(graph, focused, names, hosts), focused, distance, focus.direction) : all;
    return { graph: related, hidden: all.services.size - related.services.size };
  }, [graph, focused, focus, searching, names, hosts]);
  // The search narrows the map only with "Only matches". A change of the text then also changes the map.
  const only = view.searchOnly ? view.search : '';
  const selectedClient = selected && ('service' in selected ? selected.service : selected.source);
  const { scoped, entry, removed, context } = useMemo(() => {
    if (!near.graph) {
      return { scoped: undefined, entry: new Map<string, number>(), removed: 0, context: [] };
    }
    const found = only.trim() ? onlySearch(near.graph, only) : near.graph;
    const failing = view.onlyErrors ? onlyProblems(found, limits) : found;
    const folded = foldClients(
      failing,
      [...focused, selectedClient].filter((x) => x !== undefined)
    );
    return {
      scoped: folded.graph,
      entry: folded.entry,
      removed: folded.removed,
      context: focus ? [] : contextOf(folded.graph, filters, only),
    };
  }, [near, only, view.onlyErrors, filters, limits, focused, focus, selectedClient]);
  // A filter can hide the service where the problem starts, so the filters do not change the causes.
  const inFocus = focus && view.causes !== 'all' ? near.graph?.services : undefined;
  const origins = useMemo(() => (graph ? problemOrigins(graph, limits, inFocus) : []), [graph, limits, inFocus]);
  const marks = useMemo(
    () => (scoped ? marksOf(scoped, { origins, events, alerts, entry, context }) : new Map()),
    [scoped, origins, events, alerts, entry, context]
  );
  const visible = useMemo(
    () => scoped && buildVisibleGraph(scoped, groupStates(scoped, view.groups), options.collapseAbove, limits, marks),
    [scoped, view.groups, options.collapseAbove, limits, marks]
  );
  const found = useMemo(
    () =>
      scoped && view.search.trim()
        ? [...scoped.services.values()].filter((x) => matches(searchNames(scoped, x), view.search)).length
        : 0,
    [scoped, view.search]
  );
  const fitKey = JSON.stringify([
    scope,
    view.direction,
    focus,
    searching,
    relations.total.length > 0,
    view.onlyErrors,
    only,
    toggled.count,
  ]);

  // The search text changes with each key, so it does not change the direction.
  const topic = JSON.stringify([scope, focus, view.onlyErrors, !!only.trim()]);

  const groupSelected =
    !!graph &&
    !!selected &&
    'source' in selected &&
    ![selected.source, selected.target].every((x) => graph.services.has(x));
  const toggle = useCallback(
    (group: string, open: boolean) => {
      setToggled((old) => ({ anchor: group, count: old.count + 1 }));
      if (graph) {
        setView({
          groups: toggleGroup(graph, view.groups, group, open),
          // The line between two groups does not exist after one of them opens.
          ...(groupSelected ? { selected: undefined } : {}),
        });
      }
    },
    [graph, view.groups, groupSelected, setView]
  );
  /** Shows the service on the map: opens its groups, and leaves a focus that does not contain the service. */
  const reveal = (id: string) => {
    const path = graph?.services.get(id)?.path ?? [];
    const groups = path.reduce((state, group) => toggleGroup(graph!, state, group, true), view.groups);
    setToggled((old) => ({ anchor: path[path.length - 1], count: old.count + 1 }));
    setView({
      groups,
      selected: { service: id },
      ...(near.graph?.services.has(id) ? {} : { focus: undefined }),
      ...(scoped?.services.has(id) ? {} : { searchOnly: false }),
    });
  };
  const openProblems = () => {
    const paths = [...(scoped?.services.values() ?? [])]
      .filter((x) => hasProblem(x, limits))
      .flatMap((x) => x.path.map((_, i) => x.path.slice(0, i + 1)));
    const titles = paths.map((path) => path.map((id) => scoped!.groups.get(id)!.title));
    const unique = [...new Map(titles.map((x) => [JSON.stringify(x), x])).values()];
    setToggled((old) => ({ count: old.count + 1 }));
    setView({ groups: { all: false, open: unique, closed: [] } });
  };
  const toggleAll = (open: boolean) => {
    setToggled((old) => ({ count: old.count + 1 }));
    setView({ groups: { all: open, open: [], closed: [] } });
  };
  const change = (patch: Partial<View>) => {
    if (patch.groupBy || 'focus' in patch || 'direction' in patch || 'onlyErrors' in patch || 'searchOnly' in patch) {
      // The map shows all its services again, not the group that the user opened before.
      setToggled((old) => ({ count: old.count + 1 }));
    }
    // The identity of a service contains its groups, so it does not exist after a change of the groups.
    setView(
      patch.groupBy ? { ...patch, focus: undefined, selected: undefined, groups: { open: [], closed: [] } } : patch
    );
  };
  const narrowed = view.filters.length > 0 || view.onlyErrors || !!focus || !!only.trim();
  const reset = () => setView({ filters: [], onlyErrors: false, focus: undefined, search: '', searchOnly: false });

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
  const count = scoped?.services.size ?? 0;
  const total = (graph?.services.size ?? 0) - removed;
  const status = [
    count === total ? `${total} services` : `${count} of ${total} services`,
    recent
      ? 'last 5 minutes'
      : averageSeconds(timeRange) < rangeSeconds(timeRange)
        ? 'average of the last hour'
        : 'average of the time range',
    comparedWith ? `compared with ${comparedWith}` : '',
    filters.length ? 'only the calls that match the filter' : '',
  ]
    .filter(Boolean)
    .join(', ');
  const select = useCallback((next: View['selected']) => setView({ selected: next }), [setView]);
  const selectService = useCallback((service: string) => select({ service }), [select]);

  return (
    <div
      className={s.panel}
      // After a click on the map, the panel gets the Escape key.
      tabIndex={-1}
      style={{ width, height }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (selected || focus) && !(e.target as HTMLElement).closest('input')) {
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          if (selected) {
            setView({ selected: undefined });
          } else {
            change({ focus: undefined });
          }
        }
      }}
    >
      <div ref={top}>
        <Toolbar
          compact={compact}
          height={height}
          source={source}
          range={timeRange}
          view={view}
          labels={metadata?.labels ?? NO_LABELS}
          focusName={focus?.group?.at(-1) ?? focus?.job}
          focusChoice={graph && focus && target ? choiceOfTarget(graph, focus, target) : undefined}
          focusOptions={focusOptions}
          hidden={names && !searching ? near.hidden : undefined}
          found={found}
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
                    filters.map((f) => `${f.label}${f.operator}${f.value}`),
                    {
                      from: timeRange.from.valueOf(),
                      to: timeRange.to.valueOf(),
                      recent,
                    },
                    origins,
                    marks,
                    comparedWith
                  )
                }
              />
            )
          }
          onChange={change}
          onFind={() => map.current?.findNext()}
          onOpenAll={() => toggleAll(true)}
          onCloseAll={() => toggleAll(false)}
          onOpenProblems={openProblems}
        />
        {graph && !error && view.causes !== 'off' && (
          <Causes
            graph={graph}
            origins={origins}
            inFocus={!!inFocus}
            events={events}
            limits={limits}
            timeZone={timeZone}
            onSelect={reveal}
          />
        )}
        {(error || layoutError) && (
          <Alert title="The service map could not be loaded" severity="error">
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
        {scoped && view.mode === 'list' && width - side > 0 && (
          <ListView
            graph={scoped}
            marks={marks}
            logos={logos}
            causeLabels={view.causeLabels}
            limits={limits}
            selected={service?.id}
            timeZone={timeZone}
            width={width - side}
            height={mapHeight}
            onSelect={selectService}
          />
        )}
        {scoped && visible && view.mode === 'map' && width - side > 0 && (
          <MapView
            id={`servicemap-${id}`}
            graph={scoped}
            visible={visible}
            direction={view.direction}
            fitKey={fitKey}
            topic={topic}
            searching={searching}
            anchor={toggled.anchor}
            focused={focused}
            logos={logos}
            causeLabels={view.causeLabels}
            status={status}
            onReset={narrowed ? reset : undefined}
            missing={
              focus && target && !target.ids.length
                ? (focus.group?.at(-1) ?? focus.job ?? 'The service in the focus')
                : undefined
            }
            search={view.search}
            searchOnly={view.searchOnly}
            selected={selected}
            limits={limits}
            width={width - side}
            height={mapHeight}
            handle={map}
            onToggle={toggle}
            onSelect={select}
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
            marks={marks}
            logos={logos}
            recent={recent}
            onChangeTimeRange={onChangeTimeRange}
            onSelect={select}
            onFocus={(target, namespace) =>
              change({
                focus: { id: target, steps: focus?.steps ?? 0, ...(namespace ? { namespace } : {}) },
                search: '',
              })
            }
          />
        )}
      </div>
    </div>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  panel: css({ outline: 'none', position: 'relative', display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
  body: css({ position: 'relative', display: 'flex' }),
  loading: css({ position: 'absolute', top: 0, left: 0, zIndex: 5 }),
  notice: css({ paddingBottom: theme.spacing(0.5), fontSize: 12, color: theme.colors.text.secondary }),
});
