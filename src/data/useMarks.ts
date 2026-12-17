import { useEffect, useState } from 'react';
import { TimeRange } from '@grafana/data';
import { alertsOfServices, byJob, restartsOfServices, versionsOfServices } from '../model/marks';
import { ServiceEvent } from '../model/events';
import { label, Names, namesOf } from '../model/names';
import { FiringAlert, Service, ServiceGraph } from '../types';
import { labelNames, query, Source, toRows, toSeries } from './api';

const INFO = '__name__=~"target_info|traces_target_info"';
const RESTARTS = 'kube_pod_container_status_restarts_total';
const LAST_REASON = 'kube_pod_container_status_last_terminated_reason';
/** A longer list makes the query too large. Then the query reads all jobs. */
const MAX_JOBS = 200;
const MAX_PODS = 200;

const regex = (list: string[]) =>
  JSON.stringify([...new Set(list)].map((x) => x.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('|'));
const jobMatcher = (jobs: string[]) => (jobs.length <= MAX_JOBS ? `, job=~${regex(jobs)}` : '');
export const jobSelector = (jobs: string[]) => `{${INFO}${jobMatcher(jobs)}}`;
export const infoSelector = (jobs: Map<string, Service[]>) => jobSelector([...jobs.keys()]);

/** The labels of the groups that exist in the metric, so that the same service in two clusters has two rows. */
export const groupLabels = (services: Map<string, Service[]>, names: Names) =>
  Object.keys([...services.values()][0]?.[0].identities[0].labels ?? {})
    .filter((l) => names.has(l))
    .map((l) => label(names, l));

/** The versions that did not run at the start of the time range. */
export async function loadVersions(
  source: Source,
  range: TimeRange,
  jobs: Map<string, Service[]>
): Promise<Map<string, ServiceEvent[]>> {
  if (!jobs.size) {
    return new Map();
  }
  const selector = infoSelector(jobs);
  const names = namesOf(await labelNames(source, range, selector));
  if (!names.has('service_version')) {
    return new Map();
  }
  const by = ['job', label(names, 'service_version'), ...groupLabels(jobs, names)].join(', ');
  const { versions } = await query(source, range, { versions: `count by (${by}) (${selector})` }, { points: 120 });
  return versionsOfServices(jobs, toSeries(versions));
}

async function loadRestarts(source: Source, range: TimeRange, jobs: Map<string, Service[]>) {
  const none = new Map<string, ServiceEvent[]>();
  const seconds = Math.max(60, Math.round((range.to.valueOf() - range.from.valueOf()) / 1000));
  const info = infoSelector(jobs);
  const [names, infoNames] = await Promise.all([
    labelNames(source, range, RESTARTS).then(namesOf),
    labelNames(source, range, info).then(namesOf),
  ]);
  if (!names.size || !jobs.size || !infoNames.has('k8s_pod_name') || !infoNames.has('k8s_namespace_name')) {
    return none;
  }
  // The metric store can contain the pods of many other systems, so the namespaces of the services limit the query.
  const namespace = label(infoNames, 'k8s_namespace_name');
  const found = await query(source, range, {
    namespaces: `count by (${namespace}) (last_over_time(${info}[${Math.min(seconds, 3600)}s]))`,
  });
  const namespaces = toRows(found.namespaces).flatMap((r) =>
    r.k8s_namespace_name ? [String(r.k8s_namespace_name)] : []
  );
  if (!namespaces.length) {
    return none;
  }
  const by = ['namespace', 'pod', ...groupLabels(jobs, names)].join(', ');
  const increase = `sum by (${by}) (increase(${RESTARTS}{namespace=~${regex(namespaces)}}[${seconds}s]))`;
  const restarted = toRows((await query(source, range, { restarts: `topk(${MAX_PODS}, ${increase} > 0.5)` })).restarts);
  if (!restarted.length) {
    return none;
  }
  const pods = regex(restarted.map((r) => String(r.pod)));
  const own = `namespace=~${regex(namespaces)}, pod=~${pods}`;
  const series = ['container', by].join(', ');
  const [rows, graphs] = await Promise.all([
    query(source, range, {
      pods: `last_over_time({${INFO}, ${label(infoNames, 'k8s_pod_name')}=~${pods}}[${seconds}s])`,
    }),
    query(
      source,
      range,
      {
        restarts: `max by (${series}) (${RESTARTS}{${own}})`,
        oom: `max by (${series}) (${LAST_REASON}{${own}, reason="OOMKilled"})`,
      },
      { points: 120 }
    ),
  ]);
  return restartsOfServices(jobs, toRows(rows.pods), toSeries(graphs.restarts), toSeries(graphs.oom));
}

const loadAlerts = async (source: Source, range: TimeRange, graph: ServiceGraph) =>
  alertsOfServices(graph, toRows((await query(source, range, { alerts: 'ALERTS{alertstate="firing"}' })).alerts));

export interface MapMarks {
  events: Map<string, ServiceEvent[]>;
  alerts: Map<string, FiringAlert[]>;
}
const NO_MARKS: MapMarks = { events: new Map(), alerts: new Map() };

/** The new versions, the restarts, and the alerts of all services. The map does not wait for them. */
export function useMarks(source: Source | undefined, range: TimeRange, graph?: ServiceGraph): MapMarks {
  const [marks, setMarks] = useState(NO_MARKS);
  useEffect(() => {
    if (!source || !graph) {
      return;
    }
    let current = true;
    const jobs = byJob(graph);
    const none = () => new Map();
    Promise.all([
      loadVersions(source, range, jobs).catch(none),
      loadRestarts(source, range, jobs).catch(none),
      loadAlerts(source, range, graph).catch(none),
    ]).then(([versions, restarts, alerts]) => {
      if (current) {
        const events = new Map<string, ServiceEvent[]>(versions);
        restarts.forEach((list, id) =>
          events.set(
            id,
            [...(events.get(id) ?? []), ...list].sort((a, b) => a.time - b.time)
          )
        );
        setMarks({ events, alerts });
      }
    });
    return () => {
      current = false;
    };
    // The graph changes after each load of the map, also after a change of the time range.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, graph]);
  return marks;
}
