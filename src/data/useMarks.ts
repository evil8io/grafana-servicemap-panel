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

/** The labels of the groups that exist in the metric, so that the same service in two clusters has two rows. */
const groupLabels = (services: Map<string, Service[]>, names: Names) =>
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
  const selector = `{${INFO}${jobMatcher([...jobs.keys()])}}`;
  const names = namesOf(await labelNames(source, range, selector));
  if (!names.has('service_version')) {
    return new Map();
  }
  const by = ['job', label(names, 'service_version'), ...groupLabels(jobs, names)].join(', ');
  const { versions } = await query(source, range, { versions: `count by (${by}) (${selector})` }, { points: 120 });
  return versionsOfServices(jobs, toSeries(versions));
}

async function loadRestarts(source: Source, range: TimeRange, jobs: Map<string, Service[]>) {
  const seconds = Math.max(60, Math.round((range.to.valueOf() - range.from.valueOf()) / 1000));
  const names = namesOf(await labelNames(source, range, RESTARTS));
  if (!names.size || !jobs.size) {
    return new Map<string, ServiceEvent[]>();
  }
  const by = ['namespace', 'pod', ...groupLabels(jobs, names)].join(', ');
  const result = await query(source, range, {
    restarts: `sum by (${by}) (increase(${RESTARTS}[${seconds}s])) > 0.5`,
  });
  const restarts = toRows(result.restarts).slice(0, MAX_PODS);
  if (!restarts.length) {
    return new Map<string, ServiceEvent[]>();
  }
  const pods = regex(restarts.map((r) => String(r.pod)));
  const info = namesOf(await labelNames(source, range, `{${INFO}${jobMatcher([...jobs.keys()])}}`));
  if (!info.has('k8s_pod_name')) {
    return new Map<string, ServiceEvent[]>();
  }
  const rows = await query(source, range, {
    pods: `last_over_time({${INFO}, ${label(info, 'k8s_pod_name')}=~${pods}}[${seconds}s])`,
    oom: `max by (namespace, pod) (last_over_time(${LAST_REASON}{pod=~${pods}, reason="OOMKilled"}[${seconds}s]))`,
  });
  return restartsOfServices(jobs, toRows(rows.pods), restarts, toRows(rows.oom), range.to.valueOf());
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
        restarts.forEach((list, id) => events.set(id, [...(events.get(id) ?? []), ...list]));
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
