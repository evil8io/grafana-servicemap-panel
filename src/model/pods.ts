import { formattedValueToString, getValueFormat } from '@grafana/data';
import type { Row } from './graph';
import { label, Names } from './names';

/** The metric of cAdvisor that each running container has. */
export const MEMORY = 'container_memory_working_set_bytes';
const CPU = 'container_cpu_usage_seconds_total';
const PERIODS = 'container_cpu_cfs_periods_total';
const THROTTLED = 'container_cpu_cfs_throttled_periods_total';
const WAITING = 'container_pressure_cpu_waiting_seconds_total';
const WINDOW = '5m';

/** The share of the memory limit from which a container is about to restart. */
const HIGH_MEMORY = 0.9;
/** The default of the alert CPUThrottlingHigh in kubernetes-mixin. */
const HIGH_THROTTLING = 0.25;

/** The values of the pod that uses the most, for all containers with the same name. A share is from 0 to 1. */
export interface ContainerUse {
  container: string;
  /** Bytes. */
  memory: number;
  memoryShare?: number;
  noMemoryLimit?: boolean;
  /** Cores. */
  cpu?: number;
  cpuShare?: number;
  noCpuRequest?: boolean;
  /** The part of the CPU periods. Only a container with a CPU limit has it. */
  throttled?: number;
  /** The part of the time in which a process of the container waits for CPU. */
  waiting?: number;
}

/** The pods of a service in one namespace. */
export interface PodList {
  namespace: string;
  pods: string[];
}

/** A longer list of pods makes the query too large. */
const MAX_PODS = 200;

/** The pods in the rows of target_info. The limit does not remove a pod of the recent rows for another pod. */
export function podsOf(rows: Row[], recent: Row[] = []): PodList[] {
  const found = new Map<string, Set<string>>();
  [recent, rows].forEach((list) =>
    list
      .filter((row) => row.k8s_pod_name && row.k8s_namespace_name)
      .map((row) => [String(row.k8s_namespace_name), String(row.k8s_pod_name)])
      .sort(([, a], [, b]) => (a < b ? -1 : a > b ? 1 : 0))
      .forEach(([namespace, pod]) => found.set(namespace, (found.get(namespace) ?? new Set()).add(pod)))
  );
  // The same pods always have the same order, so that a refresh finds the label names in the cache.
  return [...found.keys()]
    .sort()
    .map((namespace) => ({ namespace, pods: [...found.get(namespace)!].slice(0, MAX_PODS).sort() }));
}

/** One matcher for each namespace. */
export const podMatchers = (pods: PodList[]) =>
  pods.map(
    (p) =>
      `namespace=${JSON.stringify(p.namespace)}, pod=~${JSON.stringify(p.pods.map((x) => x.replace(/[.]/g, '\\.')).join('|'))}`
  );

/** The labels of the groups that the metric has. */
export const ownGroups = (names: Names, own: Record<string, string>) => Object.keys(own).filter((l) => names.has(l));

/** Each query has one row for each container name. The limits are undefined without kube-state-metrics. */
export function podQueries(
  pods: string[],
  own: Record<string, string>,
  usage: Names,
  limits?: Names
): Record<string, string> {
  const by = (what: string, expr: string) => `${what} by (namespace, pod, container) (${expr})`;
  const select = (names: Names, more: string) => {
    // The same namespace and pod can exist in another cluster.
    const groups = ownGroups(names, own)
      .filter((l) => own[l])
      .map((l) => `${label(names, l)}=${JSON.stringify(own[l])}`);
    return pods.map((p) => [p, ...groups, more].join(', '));
  };
  // The other rows are the sum of the pod and the container that only holds its network.
  const containers = select(usage, 'container!="", container!="POD"');
  const rate = (metric: string) => containers.map((m) => `rate(${metric}{${m}}[${WINDOW}])`).join(' or ');
  // A sidecar with its own restart policy is an init container for kube-state-metrics.
  const resource = (what: 'limits' | 'requests', name: string) => {
    const metrics = `__name__=~"kube_pod_container_resource_${what}|kube_pod_init_container_resource_${what}"`;
    return by(
      'max',
      select(limits!, `resource="${name}"`)
        .map((m) => `{${metrics}, ${m}}`)
        .join(' or ')
    );
  };
  const memory = by('max', containers.map((m) => `${MEMORY}{${m}}`).join(' or '));
  // The metric can contain a container twice, for example from two endpoints of the kubelet or from two replicas.
  const cpu = by('max', rate(CPU));
  const highest = (expr: string) => `max by (container) (${expr})`;
  return {
    memory: highest(memory),
    cpu: highest(cpu),
    throttled: highest(`${by('sum', rate(THROTTLED))} / ${by('sum', rate(PERIODS))}`),
    waiting: highest(rate(WAITING)),
    ...(limits
      ? {
          memoryShare: highest(`${memory} / ${resource('limits', 'memory')}`),
          cpuShare: highest(`${cpu} / ${resource('requests', 'cpu')}`),
        }
      : {}),
  };
}

const isHigh = (x: ContainerUse) => (x.memoryShare ?? 0) >= HIGH_MEMORY;
const isThrottled = (x: ContainerUse) => (x.throttled ?? 0) > HIGH_THROTTLING;
export const isLimited = (x: ContainerUse) => isHigh(x) || isThrottled(x);

/** The containers from the rows of the queries. The containers with a problem are the first. */
export function containersOf(rows: Record<string, Row[]>, limitsKnown: boolean): ContainerUse[] {
  const values = (name: string) =>
    new Map(
      (rows[name] ?? []).flatMap(({ container, value }) =>
        container && typeof value === 'number' && Number.isFinite(value) ? [[String(container), value] as const] : []
      )
    );
  const [memoryShare, cpu, cpuShare] = [values('memoryShare'), values('cpu'), values('cpuShare')];
  const [throttled, waiting] = [values('throttled'), values('waiting')];
  // A container that stopped still has a CPU rate for some minutes, but no memory.
  return [...values('memory')]
    .map(([container, memory]) => ({
      container,
      memory,
      memoryShare: memoryShare.get(container),
      noMemoryLimit: limitsKnown && !memoryShare.has(container),
      cpu: cpu.get(container),
      cpuShare: cpuShare.get(container),
      // A new pod does not have a CPU rate yet, so its share is also not there.
      noCpuRequest: limitsKnown && cpu.has(container) && !cpuShare.has(container),
      throttled: throttled.get(container),
      waiting: waiting.get(container),
    }))
    .sort((a, b) => Number(isLimited(b)) - Number(isLimited(a)) || a.container.localeCompare(b.container));
}

const percent = (share: number) => {
  const x = 100 * share;
  return x === 0 ? '0 %' : x < 0.1 ? '<0.1 %' : `${x.toFixed(x < 10 ? 1 : 0)} %`;
};
const coresText = (x: number) => (x > 0 && x < 0.01 ? '<0.01 cores' : `${x.toFixed(2)} cores`);
const memoryText = (x: ContainerUse) =>
  x.memoryShare !== undefined
    ? `${percent(x.memoryShare)} of the limit`
    : `${formattedValueToString(getValueFormat('bytes')(x.memory))}${x.noMemoryLimit ? ', no limit' : ''}`;

export interface ContainerLine {
  name: string;
  text: string;
  /** The value is above the limit of the panel. */
  high?: boolean;
}

export const containerLines = (x: ContainerUse): ContainerLine[] => [
  { name: 'Memory', text: memoryText(x), high: isHigh(x) },
  ...(x.cpuShare !== undefined
    ? [{ name: 'CPU', text: `${percent(x.cpuShare)} of the request` }]
    : x.cpu !== undefined
      ? [{ name: 'CPU', text: `${coresText(x.cpu)}${x.noCpuRequest ? ', no request' : ''}` }]
      : []),
  ...(x.throttled !== undefined
    ? [{ name: 'Throttled by the CPU limit', text: `${percent(x.throttled)} of the periods`, high: isThrottled(x) }]
    : []),
  ...(x.waiting !== undefined ? [{ name: 'Waits for CPU', text: `${percent(x.waiting)} of the time` }] : []),
];

/** The most important value, for the title of the closed section. */
export function podsNote(list: ContainerUse[]): string {
  const highest = (value: (x: ContainerUse) => number) => [...list].sort((a, b) => value(b) - value(a))[0];
  const throttled = highest((x) => x.throttled ?? 0);
  const memory = list.some((x) => x.memoryShare !== undefined)
    ? highest((x) => x.memoryShare ?? -1)
    : highest((x) => x.memory);
  return isThrottled(throttled) && !isHigh(memory)
    ? `CPU throttled in ${percent(throttled.throttled!)} of the periods`
    : `memory ${memoryText(memory)}`;
}

/** The sentences for the list of findings. */
export const podFindings = (list: ContainerUse[]): string[] =>
  list.flatMap((x) => [
    ...(isHigh(x)
      ? [
          `The container ${x.container} uses ${percent(x.memoryShare!)} of its memory limit. Above the limit, it restarts.`,
        ]
      : []),
    ...(isThrottled(x)
      ? [
          `The container ${x.container} reaches its CPU limit in ${percent(x.throttled!)} of the CPU periods. Then it waits, which can make the service slower.`,
        ]
      : []),
  ]);
