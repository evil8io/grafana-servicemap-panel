import React from 'react';
import { TimeRange } from '@grafana/data';
import { config } from '@grafana/runtime';
import { LinkButton } from '@grafana/ui';
import { Source } from '../data/api';
import { useTraceLogs } from '../data/useDetails';
import { TraceInfo } from '../model/exceptions';
import { exploreUrl } from '../model/links';

const MINUTE = 60000;

/** The logs of all services with the ID of the trace. */
export function TraceLogs({ logs, range, trace }: { logs?: Source; range: TimeRange; trace: TraceInfo }) {
  const expr = useTraceLogs(logs, range, trace);
  if (!logs || !expr) {
    return null;
  }
  // The query reads all logs of the services, so the time range is short.
  const [from, to] = [trace.time - MINUTE, trace.time + trace.duration + MINUTE].map(Math.round);
  return (
    <LinkButton
      size="sm"
      variant="secondary"
      icon="gf-logs"
      href={exploreUrl(config.appSubUrl ?? '', logs, { expr, queryType: 'range' }, from, to)}
      target="_blank"
      tooltip="Logs of all services with the ID of this trace"
    >
      Trace logs
    </LinkButton>
  );
}
