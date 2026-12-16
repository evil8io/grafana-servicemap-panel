import type { Series } from '../data/api';

export type EventKind = 'version' | 'restart' | 'oom';
export interface ServiceEvent {
  time: number;
  kind: EventKind;
  text: string;
}

const has = (s: Series, i: number) => typeof s.values[i] === 'number' && Number.isFinite(s.values[i]);

/** A version that did not run at the start of the time range. */
export function versionEvents(series: Series[]): ServiceEvent[] {
  const first = new Map<string, number>();
  series.forEach((s) => {
    const i = s.times.findIndex((_, k) => has(s, k));
    const version = s.labels.service_version;
    if (i >= 0 && version) {
      first.set(version, Math.min(first.get(version) ?? Infinity, s.times[i]));
    }
  });
  const start = Math.min(...first.values());
  return [...first]
    .filter(([, time]) => time > start)
    .map(([version, time]) => ({ time, kind: 'version' as const, text: `Version ${version}` }))
    .sort((a, b) => a.time - b.time);
}

/** An increase of the restart counter. The last reason of the container tells if the kernel stopped it for its memory. */
export function restartEvents(restarts: Series[], oom: Series[]): ServiceEvent[] {
  const key = (s: Series) => JSON.stringify([s.labels.pod, s.labels.container]);
  const killed = new Map(oom.map((s) => [key(s), s]));
  return restarts.flatMap((s) => {
    const events: ServiceEvent[] = [];
    let last: number | undefined;
    s.values.forEach((value, i) => {
      if (!has(s, i)) {
        return;
      }
      if (last !== undefined && value! > last) {
        const reason = killed.get(key(s));
        const at = reason?.times.indexOf(s.times[i]) ?? -1;
        // The reason can be one point later than the counter.
        const isOom = !!reason && at >= 0 && [at, at + 1].some((k) => has(reason, k) && reason.values[k]! > 0);
        events.push({
          time: s.times[i],
          kind: isOom ? 'oom' : 'restart',
          text: `${isOom ? 'Out of memory' : 'Restart'}: ${s.labels.container} in ${s.labels.pod}`,
        });
      }
      last = value!;
    });
    return events;
  });
}

/** The rows of another cluster can have the same pod name. */
export const inSameGroup = (row: Record<string, unknown>, own: Record<string, string>) =>
  Object.entries(own).every(([name, value]) => !value || !row[name] || row[name] === value);

/** One entry for each type of event, because a service can restart many times. The events are in the order of their time. */
export function summarize(events: ServiceEvent[]): Array<{ kind: EventKind; text: string; last: ServiceEvent }> {
  return (['version', 'oom', 'restart'] as const).flatMap((kind) => {
    const own = events.filter((e) => e.kind === kind);
    const last = own.at(-1);
    if (!last) {
      return [];
    }
    const name = kind === 'version' ? last.text : kind === 'oom' ? 'Out of memory' : 'Restart';
    const more = own.length === 1 ? '' : kind === 'version' ? ` (+${own.length - 1})` : ` ×${own.length}`;
    return [{ kind, text: name + more, last }];
  });
}
