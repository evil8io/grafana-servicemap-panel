import type { Series } from '../data/api';
import { Marks, Service, ServiceGraph } from '../types';
import { ServiceEvent } from './events';
import { errorLevel, errorShare, levelOf, Limits, slowLevel } from './graph';

/** A value that is above the limit in this share of the time counts as above the limit. */
const SUSTAINED = 0.8;

/**
 * The time from which the values stay above the limit. "before" means that they are above it from the start of the time
 * range. The value is undefined when they are not above it at the end.
 */
export function onset(series: Series | undefined, limit: number): number | 'before' | undefined {
  const points = (series?.times ?? [])
    .map((time, i) => ({ time, value: series!.values[i] }))
    .filter((p): p is { time: number; value: number } => typeof p.value === 'number' && !Number.isNaN(p.value));
  if (points.length < 5) {
    return undefined;
  }
  let above = 0;
  let first: number | undefined;
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].value > limit) {
      above += 1;
      if (above / (points.length - i) >= SUSTAINED) {
        first = i;
      }
    }
  }
  return first === undefined ? undefined : first <= 1 ? 'before' : points[first].time;
}

export interface Evidence {
  p95?: Series;
  p50?: Series;
  errors?: Series;
  events?: ServiceEvent[];
}

/** The callers of a service without spans. Their number shows if the problem is in the service or in one of them. */
function callersOf(service: Service, graph: ServiceGraph, limits: Limits) {
  return graph.calls
    .filter((c) => c.target === service.id && c.source !== service.id && c.change?.earlier && c.rate)
    .map((c) => {
      const before = c.change!.earlier!.p95;
      return {
        name: graph.services.get(c.source)!.name,
        // Each caller can have only a few calls, so the number of calls does not count here.
        affected: levelOf(c, limits) > 1 || (c.p95 !== null && !!before && c.p95 >= before * limits.slow),
      };
    });
}

const MINUTE = 60000;
/** The values of the graphs are averages of some minutes, so a change is visible a bit later than its cause. */
const after = (time: number, e: ServiceEvent) => time - e.time > -MINUTE && time - e.time < 10 * MINUTE;
const last = (s: Series | undefined) => {
  const values = (s?.values ?? []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).slice(-10);
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
};

/** What the panel found out about the problem of a service, in sentences. A service can be slow and fail at the same time. */
export function findings(
  service: Service,
  graph: ServiceGraph,
  marks: Marks | undefined,
  limits: Limits,
  evidence: Evidence,
  text: { clock: (time: number) => string; seconds: (x: number) => string }
): string[] {
  const earlier = service.change?.earlier;
  const slow = slowLevel(service, limits) > 1 && !!earlier?.p95;
  const failing = !!service.change?.errors && errorLevel(service, limits) > 1;
  const since = (time: number | 'before' | undefined) => {
    if (time === undefined) {
      return '';
    }
    if (time === 'before') {
      return ', starting before this time range';
    }
    const cause = (evidence.events ?? []).filter((e) => after(time, e)).at(-1);
    const event = cause && (cause.kind === 'version' ? `the rollout of ${cause.text.toLowerCase()}` : 'a restart');
    return ` since ${text.clock(time)}${event ? `, right after ${event} at ${text.clock(cause.time)}` : ''}`;
  };
  const lines: string[] = [];
  const callers = service.kind === 'service' ? [] : callersOf(service, graph, limits);
  if (service.kind !== 'service' && (slow || failing)) {
    lines.push(`${service.name} does not send traces, so its callers measured these values.`);
    const bad = callers.filter((x) => x.affected).map((x) => x.name);
    if (callers.length > 1 && bad.length === callers.length) {
      lines.push(`All ${callers.length} callers see the problem, which points to ${service.name}.`);
    } else if (callers.length > 1 && bad.length) {
      lines.push(
        `Only ${bad.join(' and ')} of ${callers.length} callers ${bad.length > 1 ? 'see' : 'sees'} the problem, which points to ${bad.length > 1 ? 'them' : 'it'} and not to ${service.name}.`
      );
    } else {
      lines.push(`The cause can be ${service.name}, the network, or the connection pool of a caller.`);
    }
  } else if (marks?.origin) {
    const what = marks.origin.kind === 'errors' ? 'errors likely start' : 'slowdown likely starts';
    lines.push(`The ${what} here, not in a service it calls.`);
  }
  if (failing) {
    const old = (earlier && errorShare(earlier)) ?? 0;
    const now = errorShare(service) ?? 0;
    lines.push(`More errors${since(onset(evidence.errors, (old + now) / 2))}.`);
  }
  if (slow) {
    const before = earlier!.p95!;
    const now = service.p95 ?? Infinity;
    const factor = service.change!.slower;
    const times = factor >= 100 ? 'More than 100×' : `${factor >= 10 ? factor.toFixed(0) : factor.toFixed(1)}×`;
    const limit = Number.isFinite(now) ? Math.sqrt(before * now) : before * limits.slow;
    lines.push(`${times} slower${since(onset(evidence.p95, limit))}.`);
    const median = last(evidence.p50);
    if (median !== undefined) {
      lines.push(
        median > before * limits.slow
          ? `Most calls are slow: p50 is ${text.seconds(median)}.`
          : `Only some calls are slow: p50 is ${text.seconds(median)}.`
      );
    }
    const load = earlier?.rate && service.rate !== null ? service.rate / earlier.rate : undefined;
    if (load !== undefined) {
      lines.push(
        load >= 1.5
          ? `Throughput is ${load.toFixed(1)}× higher than before, so extra load may be the cause.`
          : load <= 0.67
            ? 'Throughput is lower than before.'
            : 'Throughput is about the same as before, so extra load is unlikely to be the cause.'
      );
    }
  }
  const loops = marks?.origin
    ? graph.calls
        .filter(
          (c) =>
            c.source === service.id &&
            c.target !== service.id &&
            levelOf(c, limits) > 1 &&
            graph.calls.some((x) => x.source === c.target && x.target === service.id)
        )
        .map((c) => graph.services.get(c.target)!.name)
    : [];
  if (loops.length) {
    lines.push(`${loops.join(' and ')} and this service call each other, so problems can spread both ways.`);
  }
  return lines;
}
