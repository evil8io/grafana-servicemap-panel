import { TimeRange } from '@grafana/data';
import { namesOf } from '../model/names';
import { containersOf, ContainerUse, MEMORY, podMatchers, podQueries } from '../model/pods';
import { Service } from '../types';
import { labelNames, query, Source, toRows } from './api';
import { kubeLabels, ServiceInfo, useAsync } from './useDetails';

/** The memory and the CPU of the containers of a service. It is empty without known pods or without cAdvisor. */
export function usePods(source: Source, range: TimeRange, service: Service, info?: ServiceInfo) {
  const key = JSON.stringify(['pods', source, service.id, info?.pods, range.from.valueOf(), range.to.valueOf()]);
  return useAsync<ContainerUse[]>(key, async () => {
    const pods = podMatchers(info?.pods ?? []);
    if (!pods.length) {
      return [];
    }
    const [usage, limits] = await Promise.all([
      labelNames(source, range, `${MEMORY}{${pods[0]}}`).then(namesOf),
      kubeLabels(source, range, pods),
    ]);
    if (!usage.size) {
      return [];
    }
    const own = service.identities[0].labels;
    const result = await query(source, range, podQueries(pods, own, usage, limits.size ? limits : undefined));
    const rows = Object.fromEntries(Object.entries(result).map(([name, frames]) => [name, toRows(frames)]));
    return containersOf(rows, limits.size > 0);
  });
}
