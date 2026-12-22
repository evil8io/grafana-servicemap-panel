import type { Series } from '../data/api';
import { Marks, Service, ServiceGraph, Stats } from '../types';
import { ServiceEvent } from './events';
import { ContainerUse, podFindings } from './pods';
import {
  comparedCallers,
  errorLevel,
  errorShare,
  levelOf,
  Limits,
  measuredByCallers,
  severity,
  slowLevel,
} from './graph';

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
  pods?: ContainerUse[];
}

const MINUTE = 60000;
/** The values of the graphs are averages of some minutes, so a change is visible a bit later than its cause. */
const after = (time: number, e: ServiceEvent) => time - e.time > -MINUTE && time - e.time < 10 * MINUTE;
const last = (s: Series | undefined) => {
  const values = (s?.values ?? []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)).slice(-10);
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
};

const sum = <T>(list: T[], value: (x: T) => number) => list.reduce((total, x) => total + value(x), 0);
const share = (s: Stats) => `${(errorShare(s) ?? 0).toFixed(1)} %`;

const perSecond = (x: number) => (x < 0.01 ? '<0.01' : x.toFixed(x < 1 ? 2 : 1));
const MAX_NAMES = 3;

/**
 * A callee can answer with an error and be healthy, for example with HTTP 409. The service then reports an error, but the
 * cause is not in the code of the service.
 */
function errorsOfCallees(service: Service, graph: ServiceGraph): string | undefined {
  const failing = graph.calls
    .filter((c) => c.source === service.id && c.target !== service.id && c.failed > 0)
    .sort((a, b) => b.failed - a.failed);
  const failed = sum(failing, (c) => c.failed);
  if (!failing.length || !service.failed || failed < service.failed / 2) {
    return undefined;
  }
  const names = failing.slice(0, MAX_NAMES).map((c) => graph.services.get(c.target)!.name);
  const list = names.length > 2 ? `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}` : names.join(' and ');
  return `The calls to ${list} also fail, ${perSecond(failed)} per second. This can explain most of the ${perSecond(service.failed)} errors per second here.`;
}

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
  // The comparison of the callers is also useful for errors that were there before.
  const errors = severity(service, limits) > 1;
  if (measuredByCallers(service) && (slow || errors)) {
    const callers = comparedCallers(service, graph, limits, { errors, slow });
    lines.push(`The callers of ${service.name} measured these values, not ${service.name} itself.`);
    const bad = callers.filter((x) => x.affected).map((x) => x.service.name);
    if (callers.length > 1 && bad.length === callers.length) {
      lines.push(`All ${callers.length} callers see the problem, which points to ${service.name}.`);
    } else if (callers.length > 1 && bad.length) {
      lines.push(
        `Only ${bad.join(' and ')} of ${callers.length} callers ${bad.length > 1 ? 'see' : 'sees'} the problem, which points to ${bad.length > 1 ? 'them' : 'it'} and not to ${service.name}.`
      );
    } else {
      lines.push(`The cause can be ${service.name}, the network, or the connection pool of a caller.`);
    }
  } else if (service.stopped) {
    const stopped = graph.calls.filter((c) => c.target === service.id && c.stopped);
    const producers = stopped.map((c) => graph.services.get(c.source)!.name).join(' and ');
    const rate = sum(stopped, (c) => c.usual?.rate ?? c.average?.rate ?? 0);
    const last = Math.max(...stopped.map((c) => c.usual?.last ?? 0));
    lines.push(
      `${service.name} does not receive messages${last ? ` since about ${text.clock(last)}` : ' now'}, but ${producers} still sends them. Before, it received ${rate.toFixed(rate < 1 ? 2 : 1)} per second.`,
      'A consumer that lost its connection to the broker often reports this only in its logs.'
    );
  } else if (marks?.origin) {
    const what = marks.origin.kind === 'errors' ? 'errors likely start' : 'slowdown likely starts';
    const elsewhere = marks.origin.kind === 'errors' ? errorsOfCallees(service, graph) : undefined;
    lines.push(elsewhere ?? `The ${what} here, not in a service it calls.`);
  }
  const calls = graph.calls.filter((c) => c.target === service.id && c.rate);
  const seen = calls.length
    ? { ...calls[0], rate: sum(calls, (c) => c.rate!), failed: sum(calls, (c) => c.failed) }
    : undefined;
  if (service.ownErrors && !service.quiet && !errors && seen && severity(seen, limits) > 1) {
    lines.push(
      `The callers see ${share(seen)} errors, but ${service.name} reports ${share(service)}. For a caller, a timeout and HTTP 4xx are also errors.`
    );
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
  lines.push(...podFindings(evidence.pods ?? []));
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
