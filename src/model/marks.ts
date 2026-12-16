import type { Series } from '../data/api';
import { FiringAlert, Service, ServiceGraph } from '../types';
import { inSameGroup, ServiceEvent, versionEvents } from './events';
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

const find = (jobs: Map<string, Service[]>, labels: Record<string, unknown>) =>
  (jobs.get(String(labels.job ?? '')) ?? []).filter((s) => inSameGroup(labels, s.identities[0].labels));

const add = <T>(map: Map<string, T[]>, id: string, list: T[]) =>
  list.length && map.set(id, [...(map.get(id) ?? []), ...list]);

export function versionsOfServices(jobs: Map<string, Service[]>, series: Series[]): Map<string, ServiceEvent[]> {
  const own = new Map<string, Series[]>();
  series.forEach((s) => find(jobs, s.labels).forEach((service) => add(own, service.id, [s])));
  const events = new Map<string, ServiceEvent[]>();
  own.forEach((list, id) => add(events, id, versionEvents(list)));
  return events;
}

export interface PodRestart {
  namespace: string;
  pod: string;
  count: number;
  oom: boolean;
}

/** The rows of target_info show the service of each pod. */
export function restartsOfServices(
  jobs: Map<string, Service[]>,
  pods: Row[],
  restarts: Row[],
  oom: Row[],
  time: number
): Map<string, ServiceEvent[]> {
  const key = (namespace: unknown, pod: unknown) => JSON.stringify([namespace, pod]);
  const killed = new Set(oom.filter((r) => Number(r.value) > 0).map((r) => key(r.namespace, r.pod)));
  const events = new Map<string, ServiceEvent[]>();
  restarts.forEach((r) => {
    const services = new Set(
      pods
        .filter(
          (p) =>
            p.k8s_pod_name === r.pod &&
            p.k8s_namespace_name === r.namespace &&
            inSameGroup(r, p as Record<string, string>)
        )
        .flatMap((p) => find(jobs, p))
    );
    const isOom = killed.has(key(r.namespace, r.pod));
    const count = Math.max(1, Math.round(Number(r.value)));
    services.forEach((s) =>
      add(events, s.id, [
        {
          time,
          kind: isOom ? 'oom' : 'restart',
          text: `${count} ${count === 1 ? 'restart' : 'restarts'}${isOom ? ', out of memory' : ''}: ${r.pod}`,
        },
      ])
    );
  });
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
