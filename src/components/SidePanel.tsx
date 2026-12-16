import React, { useState } from 'react';
import { css, cx } from '@emotion/css';
import { dateTimeFormat, GrafanaTheme2, InterpolateFunction, ScopedVars, textUtil, TimeRange } from '@grafana/data';
import { config } from '@grafana/runtime';
import { Button, Icon, IconButton, LinkButton, ScrollContainer, useStyles2, useTheme2 } from '@grafana/ui';
import { Source } from '../data/api';
import {
  graphQueries,
  serviceSelectors,
  useAttributes,
  useApp,
  useCauses,
  useEvents,
  useExceptions,
  useGraphs,
  useInfo,
  useLogs,
} from '../data/useDetails';
import { Metadata } from '../data/useServiceMap';
import { Limits, severity } from '../model/graph';
import { ServiceEvent } from '../model/events';
import { askAboutRelation, askAboutService, Facts } from '../model/explain';
import { normal } from '../model/names';
import { relationSelectors } from '../model/promql';
import {
  Attributes,
  exceptionQuery,
  relationExceptions,
  relationQuery,
  serviceExceptions,
  serviceQuery,
} from '../model/traceql';
import { exploreUrl, jobOf, logLabels, logql, logsDrilldownUrl, TRACES_APP, tracesDrilldownUrl } from '../model/links';
import { Call, EdgeData, Selection, Service, ServiceGraph, ServiceMapOptions, Stats } from '../types';
import { ICONS } from './Elements';
import { ExplainButton } from './ExplainButton';
import { latencyText, rateText, shareText } from './format';
import { Graph } from './Graph';
import { eventColor, problemText } from './theme';

export const SIDE_WIDTH = 380;
export const KIND_TEXT: Partial<Record<Service['kind'], string>> = {
  host: 'Service without spans',
  database: 'Database',
  broker: 'Message broker',
  external: 'External host',
  client: 'Callers without spans',
};

interface Common {
  graph: ServiceGraph;
  source: Source;
  traces?: Source;
  logs?: Source;
  attributes: Attributes;
  metadata: Metadata;
  range: TimeRange;
  timeZone: string;
  options: ServiceMapOptions;
  limits: Limits;
  replaceVariables: InterpolateFunction;
  onSelect: (selection: Selection | undefined) => void;
  onFocus: (id: string, namespace: boolean) => void;
}

export function SidePanel({
  service,
  edge,
  width,
  over,
  ...common
}: Omit<Common, 'attributes'> & { service?: Service; edge?: EdgeData; width: number; over: boolean }) {
  const s = useStyles2(styles);
  const rest = { ...common, attributes: useAttributes(common.traces) };
  const call = edge?.calls.length === 1 ? edge.calls[0] : undefined;
  return (
    <aside className={cx(s.side, over && s.over)} style={{ width }} aria-label="Details">
      <ScrollContainer>
        <div className={s.content}>
          {service && <ServiceDetails key={service.id} service={service} {...rest} />}
          {call && <RelationDetails key={`${call.source} ${call.target}`} call={call} {...rest} />}
          {edge && !call && <RelationList edge={edge} {...rest} />}
        </div>
      </ScrollContainer>
    </aside>
  );
}

function Header({
  icon,
  title,
  sub,
  explain,
  onClose,
}: {
  icon?: Service['kind'];
  title: React.ReactNode;
  sub: string;
  explain?: React.ReactNode;
  onClose: () => void;
}) {
  const s = useStyles2(styles);
  return (
    <div className={s.header}>
      {icon && <Icon name={ICONS[icon]} size="lg" />}
      <div className={s.headerText}>
        <div className={s.headerTitle}>{title}</div>
        {sub && <div className={s.sub}>{sub}</div>}
      </div>
      {explain}
      <IconButton name="times" size="lg" tooltip="Close the details" onClick={onClose} />
    </div>
  );
}

function Values({ stats, limits }: { stats: Stats & { change?: Service['change'] }; limits: Limits }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const old = stats.change?.earlier;
  const cells: Array<[string, string, string | undefined, string | undefined]> = [
    ['Throughput', rateText(stats.rate), old && rateText(old.rate), undefined],
    [
      'p95 latency',
      latencyText(stats),
      old && latencyText(old),
      stats.change?.latency ? theme.colors.warning.text : undefined,
    ],
    ['Errors', shareText(stats), old && shareText(old), problemText(theme, severity(stats, limits))],
  ];
  return (
    <div className={s.values}>
      {cells.map(([name, value, before, color]) => (
        <div key={name}>
          <div className={s.sub}>{name}</div>
          <div className={s.value} style={{ color }}>
            {value}
          </div>
          {before && <div className={s.sub}>before: {before}</div>}
        </div>
      ))}
    </div>
  );
}

function CustomLinks({
  target,
  vars,
  options,
  replaceVariables,
}: { target: 'service' | 'relation'; vars: ScopedVars } & Pick<Common, 'options' | 'replaceVariables'>) {
  return (
    <>
      {(options.links ?? [])
        .filter((l) => l.target === target && l.url && l.title)
        .map((l, i) => (
          <LinkButton
            key={i}
            size="sm"
            variant="secondary"
            icon="external-link-alt"
            href={textUtil.sanitizeUrl(replaceVariables(l.url, vars))}
            target="_blank"
            rel="noopener noreferrer"
          >
            {replaceVariables(l.title, vars)}
          </LinkButton>
        ))}
    </>
  );
}

const tracesUrl = (traces: Source, range: TimeRange, q: string) =>
  exploreUrl(
    config.appSubUrl ?? '',
    traces,
    { queryType: 'traceql', query: q, limit: 50, tableType: 'traces' },
    range.from.valueOf(),
    range.to.valueOf()
  );

function TraceLinks({ all, errors }: { all: string; errors: string }) {
  return (
    <>
      <LinkButton size="sm" variant="secondary" icon="search" href={all} target="_blank">
        Traces
      </LinkButton>
      <LinkButton size="sm" variant="secondary" icon="exclamation-triangle" href={errors} target="_blank">
        Error traces
      </LinkButton>
    </>
  );
}

function ServiceTraceLinks({ service, traces, attributes, range, options }: Common & { service: Service }) {
  const drilldown = useApp(TRACES_APP);
  if (!traces || drilldown === undefined) {
    return null;
  }
  const url = (errors: boolean) =>
    drilldown && service.kind === 'service'
      ? tracesDrilldownUrl(
          config.appSubUrl ?? '',
          traces.uid,
          service,
          attributes,
          errors,
          range.from.valueOf(),
          range.to.valueOf()
        )
      : tracesUrl(traces, range, serviceQuery(service, errors, options.peerAttributes ?? [], attributes));
  return <TraceLinks all={url(false)} errors={url(true)} />;
}

function LogLink({
  logs,
  range,
  service,
  title,
}: {
  logs?: Source;
  range: TimeRange;
  service: Service;
  title: string;
}) {
  const found = useLogs(logs, range);
  const labels = found && service.kind === 'service' ? logLabels(found.names, service) : undefined;
  if (!logs || !found || !labels) {
    return null;
  }
  const sub = config.appSubUrl ?? '';
  const [from, to] = [range.from.valueOf(), range.to.valueOf()];
  const href = found.drilldown
    ? logsDrilldownUrl(sub, logs.uid, labels, from, to)
    : exploreUrl(sub, logs, { expr: logql(found.names, labels), queryType: 'range' }, from, to);
  return (
    <LinkButton size="sm" variant="secondary" icon="gf-logs" href={href} target="_blank">
      {title}
    </LinkButton>
  );
}

/** The exceptions in the spans of the latest traces. */
function Exceptions({
  traces,
  range,
  timeZone,
  attributes,
  service,
  found: { value, error },
}: Pick<Common, 'traces' | 'range' | 'timeZone' | 'attributes'> & {
  service: Service;
  found: ReturnType<typeof useExceptions>;
}) {
  const s = useStyles2(styles);
  const [all, setAll] = useState(false);
  if (!traces || (!error && !value?.length)) {
    return null;
  }
  const shown = all ? (value ?? []) : (value ?? []).slice(0, 5);
  return (
    <Section title="Exceptions in the latest traces">
      {error && <div className={s.sub}>{error}</div>}
      {shown.map((x) => (
        <details key={`${x.type} ${x.message}`} className={s.exception}>
          <summary>
            <span className={s.row}>
              <Icon name="angle-right" className="chevron" />
              <span className={s.wrap}>{x.type || 'Exception'}</span>
              <span className={s.number} title="Spans in the latest 100 traces">
                × {x.count}
              </span>
            </span>
            {x.message && <span className={cx(s.message, 'message')}>{x.message}</span>}
          </summary>
          {x.stacktrace ? <pre className={s.stack}>{x.stacktrace}</pre> : <div className={s.sub}>No stack trace</div>}
          <div className={s.links}>
            <LinkButton
              size="sm"
              variant="secondary"
              icon="search"
              href={tracesUrl(traces, range, exceptionQuery(service, x, attributes))}
              target="_blank"
            >
              All traces with it
            </LinkButton>
            <LinkButton
              size="sm"
              variant="secondary"
              href={tracesUrl(traces, range, x.traceId)}
              target="_blank"
              tooltip={dateTimeFormat(x.time, { timeZone })}
            >
              Latest trace
            </LinkButton>
          </div>
        </details>
      ))}
      {(value?.length ?? 0) > shown.length && (
        <Button size="sm" variant="secondary" fill="text" onClick={() => setAll(true)}>
          Show all {value!.length}
        </Button>
      )}
    </Section>
  );
}

function Graphs({
  source,
  range,
  metadata,
  matchers,
  virtual,
  events,
}: Pick<Common, 'source' | 'range' | 'metadata'> & { matchers: string[]; virtual: boolean; events?: ServiceEvent[] }) {
  const s = useStyles2(styles);
  const { value, error } = useGraphs(source, range, metadata, matchers, virtual);
  const width = SIDE_WIDTH - 34;
  return (
    <Section title="Over time">
      {error && <div className={s.sub}>{error}</div>}
      {!error && (
        <>
          <Graph
            title="Throughput"
            unit="reqps"
            color="blue"
            frames={value?.rate}
            range={range}
            width={width}
            empty="No calls"
            events={events}
          />
          <Graph
            title="p95 latency"
            unit="s"
            color="purple"
            frames={value?.p95}
            range={range}
            width={width}
            empty="No latency below the limit"
            events={events}
          />
          <Graph
            title="Errors"
            unit="percent"
            color="red"
            frames={value?.errors}
            range={range}
            width={width}
            empty="No calls"
            events={events}
          />
        </>
      )}
    </Section>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const s = useStyles2(styles);
  return (
    <section className={s.section}>
      <h6>{title}</h6>
      {children}
    </section>
  );
}

const facts = (c: Common, own: string[], virtual: boolean, errorTraces: string): Facts => ({
  from: c.range.from.valueOf(),
  to: c.range.to.valueOf(),
  queries: { ...graphQueries(c.metadata, own, virtual, '5m'), ...(c.traces ? { errorTraces } : {}) },
});

function ServiceDetails({ service, ...c }: Common & { service: Service }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const causes = useCauses(c.source, c.range, c.metadata, service);
  const { value: info } = useInfo(c.source, c.range, c.metadata, service);
  const { value: events } = useEvents(c.source, c.range, service, info);
  const { matchers } = serviceSelectors(c.metadata.names, service);
  const exceptions = useExceptions(c.traces, c.range, serviceExceptions(service, c.attributes));
  const failed = causes.value?.reduce((sum, x) => sum + x.rate, 0) ?? 0;
  const first = (c.options.firstLabels ?? []).map(normal);
  const order = (name: string) => (first.includes(name) ? first.indexOf(name) : first.length);
  const sorted = [...(info?.labels ?? [])].sort((a, b) => order(a.name) - order(b.name));
  const vars: ScopedVars = {
    job: { text: jobOf(service), value: jobOf(service) },
    service: { text: service.name, value: service.name },
    service_namespace: { text: service.namespace, value: service.namespace },
    labels: { text: 'labels', value: Object.fromEntries((info?.labels ?? []).map((l) => [l.name, l.values[0]])) },
  };
  const callers = c.graph.calls.filter((x) => x.target === service.id);
  const callees = c.graph.calls.filter((x) => x.source === service.id);
  return (
    <>
      <Header
        icon={service.kind}
        title={service.name}
        sub={[KIND_TEXT[service.kind], service.namespace].filter(Boolean).join(', ')}
        explain={
          c.options.assistant !== 'off' && (
            <ExplainButton
              tooltip="Explain with Grafana Assistant"
              sources={[c.source, c.traces, c.logs]}
              ask={() =>
                askAboutService(c.graph, service, {
                  ...facts(
                    c,
                    matchers,
                    service.kind !== 'service' || service.rate === null,
                    serviceQuery(service, true, c.options.peerAttributes ?? [], c.attributes)
                  ),
                  errors: causes.value,
                  exceptions: c.options.assistant === 'on' ? exceptions.value : undefined,
                  events,
                  labels: info?.labels,
                })
              }
            />
          )
        }
        onClose={() => c.onSelect(undefined)}
      />
      <div className={s.links}>
        <Button size="sm" icon="crosshair" onClick={() => c.onFocus(service.id, false)}>
          Focus service
        </Button>
        {service.namespace && (
          <Button
            size="sm"
            variant="secondary"
            icon="crosshair"
            tooltip={`Shows the services of the namespace ${service.namespace}`}
            onClick={() => c.onFocus(service.id, true)}
          >
            Focus namespace
          </Button>
        )}
        <ServiceTraceLinks service={service} {...c} />
        <LogLink logs={c.logs} range={c.range} service={service} title="Logs" />
        <CustomLinks target="service" vars={vars} options={c.options} replaceVariables={c.replaceVariables} />
      </div>
      <Values stats={service.rate === null ? { ...service, rate: service.out } : service} limits={c.limits} />
      {causes.value && causes.value.length > 0 && (
        <Section title="Most frequent errors">
          {causes.value.map((x) => (
            <div key={x.text} className={s.row}>
              <span className={s.grow}>{x.text}</span>
              <span className={s.number}>{rateText(x.rate)}</span>
              <span className={s.share}>{((100 * x.rate) / failed).toFixed(0)} %</span>
            </div>
          ))}
        </Section>
      )}
      <Exceptions {...c} service={service} found={exceptions} />
      <Graphs
        {...c}
        matchers={matchers}
        virtual={service.kind !== 'service' || service.rate === null}
        events={events}
      />
      {events && events.length > 0 && (
        <Section title="Events">
          {[...events].reverse().map((e, i) => (
            <div key={i} className={s.row}>
              <span className={s.dot} style={{ background: eventColor(theme, e.kind) }} />
              <span className={s.number}>
                {dateTimeFormat(e.time, { format: 'MM-DD HH:mm', timeZone: c.timeZone })}
              </span>
              <span className={s.wrap}>{e.text}</span>
            </div>
          ))}
        </Section>
      )}
      <Relations title="Callers" calls={callers} side="source" {...c} />
      <Relations title="Callees" calls={callees} side="target" {...c} />
      {sorted.length > 0 && (
        <Section title="Labels">
          {sorted.map((l) => (
            <div key={l.name} className={s.row}>
              <span className={s.label}>{l.name}</span>
              <span className={s.grow} title={l.values.join(', ')}>
                {l.values.length > 3 ? `${l.values.length} values` : l.values.join(', ')}
              </span>
            </div>
          ))}
        </Section>
      )}
    </>
  );
}

function Relations({ title, calls, side, ...c }: Common & { title: string; calls: Call[]; side: 'source' | 'target' }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  if (!calls.length) {
    return null;
  }
  return (
    <Section title={title}>
      {[...calls]
        .sort((a, b) => b.failed - a.failed || (b.rate ?? 0) - (a.rate ?? 0))
        .map((call) => {
          const service = c.graph.services.get(call[side])!;
          return (
            <button
              key={call[side]}
              type="button"
              className={s.button}
              onClick={() => c.onSelect({ source: call.source, target: call.target })}
            >
              <Icon name={ICONS[service.kind]} size="sm" />
              <span className={s.grow}>{service.name}</span>
              <span className={s.number}>{rateText(call.rate)}</span>
              <span className={s.share} style={{ color: problemText(theme, severity(call, c.limits)) }}>
                {shareText(call)}
              </span>
            </button>
          );
        })}
    </Section>
  );
}

function RelationDetails({ call, ...c }: Common & { call: Call }) {
  const s = useStyles2(styles);
  const source = c.graph.services.get(call.source)!;
  const target = c.graph.services.get(call.target)!;
  const matchers = relationSelectors(c.metadata.names, source.identities, target.identities);
  const peers = c.options.peerAttributes ?? [];
  const exceptions = useExceptions(c.traces, c.range, relationExceptions(source, target, peers, c.attributes));
  const name = (x: Service) => (
    <button type="button" className={s.name} onClick={() => c.onSelect({ service: x.id })}>
      {x.name}
    </button>
  );
  const vars: ScopedVars = {
    client_job: { text: jobOf(source), value: jobOf(source) },
    server_job: { text: jobOf(target), value: jobOf(target) },
    client: { text: source.name, value: source.name },
    client_namespace: { text: source.namespace, value: source.namespace },
    server: { text: target.name, value: target.name },
    server_namespace: { text: target.namespace, value: target.namespace },
  };
  return (
    <>
      <Header
        title={
          <>
            {name(source)} <Icon name="arrow-right" /> {name(target)}
          </>
        }
        sub={[source.namespace, target.namespace].filter(Boolean).join(' → ')}
        explain={
          c.options.assistant !== 'off' && (
            <ExplainButton
              tooltip="Explain with Grafana Assistant"
              sources={[c.source, c.traces, c.logs]}
              ask={() =>
                askAboutRelation(c.graph, call, {
                  ...facts(
                    c,
                    matchers,
                    target.kind !== 'service',
                    relationQuery(source, target, true, peers, c.attributes)
                  ),
                  exceptions: c.options.assistant === 'on' ? exceptions.value : undefined,
                })
              }
            />
          )
        }
        onClose={() => c.onSelect(undefined)}
      />
      <div className={s.links}>
        {c.traces && (
          <TraceLinks
            all={tracesUrl(c.traces, c.range, relationQuery(source, target, false, peers, c.attributes))}
            errors={tracesUrl(c.traces, c.range, relationQuery(source, target, true, peers, c.attributes))}
          />
        )}
        <LogLink logs={c.logs} range={c.range} service={target} title={`Logs of ${target.name}`} />
        <CustomLinks target="relation" vars={vars} options={c.options} replaceVariables={c.replaceVariables} />
      </div>
      <Values stats={call} limits={c.limits} />
      <Exceptions {...c} service={target.kind === 'service' ? target : source} found={exceptions} />
      <Graphs {...c} matchers={matchers} virtual={target.kind !== 'service'} />
    </>
  );
}

function RelationList({ edge, ...c }: Common & { edge: EdgeData }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  return (
    <>
      <Header title={`${edge.calls.length} relations`} sub="Select a relation" onClose={() => c.onSelect(undefined)} />
      {[...edge.calls]
        .sort((a, b) => b.failed - a.failed || (b.rate ?? 0) - (a.rate ?? 0))
        .map((call) => (
          <button
            key={`${call.source} ${call.target}`}
            type="button"
            className={s.button}
            onClick={() => c.onSelect({ source: call.source, target: call.target })}
          >
            <span className={s.grow}>
              {c.graph.services.get(call.source)?.name} → {c.graph.services.get(call.target)?.name}
            </span>
            <span className={s.number}>{rateText(call.rate)}</span>
            <span className={s.share} style={{ color: problemText(theme, severity(call, c.limits)) }}>
              {shareText(call)}
            </span>
          </button>
        ))}
    </>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  side: css({
    flexShrink: 0,
    height: '100%',
    borderLeft: `1px solid ${theme.colors.border.weak}`,
    background: theme.colors.background.primary,
  }),
  over: css({ position: 'absolute', top: 0, right: 0, bottom: 0, zIndex: 10 }),
  content: css({ padding: theme.spacing(1, 2, 2, 2) }),
  header: css({ display: 'flex', alignItems: 'flex-start', gap: theme.spacing(1), marginBottom: theme.spacing(1) }),
  headerText: css({ flex: 1, minWidth: 0 }),
  headerTitle: css({
    fontSize: theme.typography.h5.fontSize,
    fontWeight: 500,
    lineHeight: 1.3,
    overflowWrap: 'anywhere',
  }),
  sub: css({ fontSize: 12, color: theme.colors.text.secondary }),
  name: css({
    border: 0,
    padding: 0,
    background: 'none',
    fontWeight: 500,
    textAlign: 'left',
    '&:hover': { textDecoration: 'underline' },
  }),
  links: css({ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(1), marginBottom: theme.spacing(2) }),
  values: css({
    display: 'grid',
    gridTemplateColumns: '1fr 1fr 1fr',
    gap: theme.spacing(1),
    marginBottom: theme.spacing(1),
  }),
  value: css({ fontSize: 16, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }),
  section: css({ marginTop: theme.spacing(2) }),
  row: css({ display: 'flex', gap: theme.spacing(1), padding: '3px 0', fontSize: 12 }),
  grow: css({ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  exception: css({
    padding: '4px 0',
    borderBottom: `1px solid ${theme.colors.border.weak}`,
    fontSize: 12,
    summary: { cursor: 'pointer', listStyle: 'none' },
    '&[open] .chevron': { transform: 'rotate(90deg)' },
    '&[open] .message': { display: 'block' },
  }),
  message: css({
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    color: theme.colors.text.secondary,
  }),
  stack: css({ margin: theme.spacing(1, 0), maxHeight: 240, overflow: 'auto', fontSize: 11, whiteSpace: 'pre' }),
  wrap: css({ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }),
  dot: css({ width: 8, height: 8, marginTop: 5, borderRadius: '50%', flexShrink: 0 }),
  number: css({ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  share: css({ width: 48, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  label: css({
    width: 150,
    color: theme.colors.text.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  button: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    width: '100%',
    padding: '4px 6px',
    margin: '0 -6px',
    border: 0,
    borderRadius: theme.shape.radius.default,
    background: 'none',
    fontSize: 12,
    textAlign: 'left',
    '&:hover': { background: theme.colors.action.hover },
  }),
});
