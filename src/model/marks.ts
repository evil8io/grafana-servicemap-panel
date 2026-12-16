import type { Series } from '../data/api';
import { FiringAlert, Service, ServiceGraph } from '../types';
import { inSameGroup, restartEvents, ServiceEvent, versionEvents } from './events';
import { Row } from './graph';
import { jobOf } from './links';

/** The services of the map by their label "job", which is "namespace/name". */
export function byJob(graph: ServiceGraph): Map<string, Service[]> {
  const jobs = new Map<string, Service[]>();
  graph.services.forEach((s) => {
    if (s.kind === 'service') {
      jobs.set(jobOf(s), [...(jobs.get(jobOf(s)) ?? []), s]);
    }
  });
  return jobs;
}

export const findServices = (jobs: Map<string, Service[]>, labels: Record<string, unknown>) =>
  (jobs.get(String(labels.job ?? '')) ?? []).filter((s) => inSameGroup(labels, s.identities[0].labels));

const add = <T>(map: Map<string, T[]>, id: string, list: T[]) =>
  list.length && map.set(id, [...(map.get(id) ?? []), ...list]);

export function versionsOfServices(jobs: Map<string, Service[]>, series: Series[]): Map<string, ServiceEvent[]> {
  const own = new Map<string, Series[]>();
  series.forEach((s) => findServices(jobs, s.labels).forEach((service) => add(own, service.id, [s])));
  const events = new Map<string, ServiceEvent[]>();
  own.forEach((list, id) => add(events, id, versionEvents(list)));
  return events;
}

/** The rows of target_info show the service of each pod. */
export function restartsOfServices(
  jobs: Map<string, Service[]>,
  pods: Row[],
  restarts: Series[],
  oom: Series[]
): Map<string, ServiceEvent[]> {
  const byPod = new Map<string, Row[]>();
  pods.forEach((p) => add(byPod, JSON.stringify([p.k8s_namespace_name, p.k8s_pod_name]), [p]));
  // The same pod name can exist in two clusters, so the labels of the groups must also match.
  const servicesOf = ({ labels }: Series) => [
    ...new Set(
      (byPod.get(JSON.stringify([labels.namespace, labels.pod])) ?? [])
        .flatMap((p) => findServices(jobs, p))
        .filter((s) => inSameGroup(labels, s.identities[0].labels))
    ),
  ];
  const group = (list: Series[]) => {
    const own = new Map<string, Series[]>();
    list.forEach((s) => servicesOf(s).forEach((service) => add(own, service.id, [s])));
    return own;
  };
  const killed = group(oom);
  const events = new Map<string, ServiceEvent[]>();
  group(restarts).forEach((list, id) =>
    add(
      events,
      id,
      restartEvents(list, killed.get(id) ?? []).sort((a, b) => a.time - b.time)
    )
  );
  return events;
}

/** The alert rules decide which labels an alert has. An alert belongs to a service when its labels contain the service. */
export function alertsOfServices(graph: ServiceGraph, rows: Row[]): Map<string, FiringAlert[]> {
  const alerts = new Map<string, FiringAlert[]>();
  rows.forEach((raw) => {
    // An alert on the service graph metrics has the labels of the callee, for example "server_service_namespace".
    const callee = Object.entries(raw).flatMap(([l, v]) =>
      l.startsWith('server_') ? [[l.slice('server_'.length), v]] : []
    );
    const row: Row = { ...Object.fromEntries(callee), ...raw };
    const name = row.service_name ?? row.service ?? row.server;
    graph.services.forEach((s) => {
      const namespace = row.service_namespace;
      const own =
        (name === s.name && (!namespace || namespace === s.namespace)) ||
        (!!row.job && s.kind === 'service' && row.job === jobOf(s));
      if (own && inSameGroup(row, s.identities[0].labels)) {
        const alert = { name: String(row.alertname ?? 'Alert'), severity: String(row.severity ?? '') };
        if (!alerts.get(s.id)?.some((a) => a.name === alert.name)) {
          add(alerts, s.id, [alert]);
        }
      }
    });
  });
  return alerts;
}
