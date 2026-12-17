import { useEffect, useState } from 'react';
import { TimeRange } from '@grafana/data';
import { Logos, logosOf } from '../model/logos';
import { byJob } from '../model/marks';
import { label, namesOf } from '../model/names';
import { metricSelector } from '../model/spanMetrics';
import { ServiceGraph } from '../types';
import { labelNames, query, Source, toRows } from './api';
import { groupLabels, infoSelector } from './useMarks';
import { averageSeconds, Metadata } from './useServiceMap';

const ADDRESSES = ['server_address', 'db_namespace', 'db_name', 'peer_service', 'server_service_name'];
const SYSTEMS = ['db_system_name', 'db_system', 'messaging_system_name', 'messaging_system'];
const NO_LOGOS: Logos = new Map();

async function loadLogos(source: Source, range: TimeRange, metadata: Metadata, graph: ServiceGraph): Promise<Logos> {
  const window = `[${averageSeconds(range)}s]`;
  const jobs = byJob(graph);
  const info = async () => {
    const selector = infoSelector(jobs);
    const names = namesOf(jobs.size ? await labelNames(source, range, selector) : []);
    const facts = ['telemetry_sdk_language', 'cloud_provider'].filter((l) => names.has(l)).map((l) => label(names, l));
    if (!facts.length) {
      return [];
    }
    const by = ['job', ...facts, ...groupLabels(jobs, names)].join(', ');
    return toRows(
      (await query(source, range, { info: `count by (${by}) (last_over_time(${selector}${window}))` })).info
    );
  };
  const systems = async () => {
    const { spans, spanNames } = metadata;
    const addresses = ADDRESSES.filter((l) => spanNames.has(l)).map((l) => label(spanNames, l));
    const found = SYSTEMS.filter((l) => spanNames.has(l));
    if (!spans || !addresses.length || !found.length) {
      return [];
    }
    const exprs = Object.fromEntries(
      found.map((l) => {
        const system = label(spanNames, l);
        const calls = `last_over_time(${metricSelector(spans, [`${system}!=""`])}${window})`;
        return [l, `count by (${[system, ...addresses].join(', ')}) (${calls})`];
      })
    );
    const result = await query(source, range, exprs);
    return found.flatMap((l) => toRows(result[l]).map(({ [l]: system, ...row }) => ({ ...row, system })));
  };
  const none = () => [];
  const [a, b] = await Promise.all([info().catch(none), systems().catch(none)]);
  return logosOf(graph, a, b);
}

/** The logos of the languages, the databases, and the clouds. They rarely change, so a refresh does not load them again. */
export function useLogos(
  on: boolean,
  source: Source | undefined,
  range: TimeRange,
  metadata?: Metadata,
  graph?: ServiceGraph
): Logos {
  const [logos, setLogos] = useState(NO_LOGOS);
  const ids = graph && JSON.stringify([...graph.services.keys()].sort());
  useEffect(() => {
    if (!on || !source || !graph || !metadata) {
      return;
    }
    let current = true;
    loadLogos(source, range, metadata, graph).then((next) => current && setLogos(next));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, source, ids]);
  return on ? logos : NO_LOGOS;
}
