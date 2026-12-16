import React from 'react';
import { config } from '@grafana/runtime';
import { LinkButton } from '@grafana/ui';
import { Source } from '../data/api';
import { aroundTrace, useTraceLogs } from '../data/useDetails';
import { TraceInfo } from '../model/exceptions';
import { exploreUrl } from '../model/links';

/** The logs of all services with the ID of the trace. Without such logs, the button is not there. */
export function TraceLogs({ logs, trace }: { logs?: Source; trace: TraceInfo }) {
  const found = useTraceLogs(logs, trace);
  if (!logs || !found) {
    return null;
  }
  const { from, to } = aroundTrace(trace);
  const query = { expr: found.expr, queryType: 'range' };
  return (
    <LinkButton
      size="sm"
      variant="secondary"
      icon="gf-logs"
      href={exploreUrl(config.appSubUrl ?? '', logs, query, from.valueOf(), to.valueOf())}
      target="_blank"
      tooltip="Logs of all services with the ID of this trace"
    >
      Trace logs ({found.lines})
    </LinkButton>
  );
}
