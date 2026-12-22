import React, { useMemo, useState } from 'react';
import { css, cx } from '@emotion/css';
import {
  AbsoluteTimeRange,
  dateTimeFormat,
  GrafanaTheme2,
  InterpolateFunction,
  ScopedVars,
  textUtil,
  TimeRange,
  IconName,
} from '@grafana/data';
import { config } from '@grafana/runtime';
import {
  Button,
  ClipboardButton,
  Icon,
  IconButton,
  LinkButton,
  ScrollContainer,
  useStyles2,
  useTheme2,
} from '@grafana/ui';
import { Source, toSeries } from '../data/api';
import {
  Cause,
  graphQueries,
  graphSelectors,
  FromSpans,
  fromSpans,
  Label,
  useAttributes,
  useApp,
  useCauses,
  useDifferences,
  useEvents,
  useExceptions,
  useGraphs,
  useInfo,
  useLatest,
  useLogs,
  useSlow,
  useTimeShares,
} from '../data/useDetails';
import { usePods } from '../data/usePods';
import { averageSeconds, Metadata, rangeSeconds } from '../data/useServiceMap';
import { withoutTexts } from '../model/compare';
import { TraceInfo } from '../model/exceptions';
import { findings } from '../model/findings';
import { Logos } from '../model/logos';
import { SlowOperation, slowLimit } from '../model/slow';
import {
  errorLevel,
  errorShare,
  levelOf,
  Limits,
  relationMeasuredByCaller,
  measuredByCallers,
  severity,
  slowLevel,
  DEVICE_TEXT,
} from '../model/graph';
import { ServiceEvent } from '../model/events';
import { askAboutRelation, askAboutService, Facts } from '../model/explain';
import { normal } from '../model/names';
import { relationSelectors } from '../model/promql';
import {
  Attributes,
  causeQuery,
  compareCalls,
  compareRelation,
  exceptionQuery,
  relationExceptions,
  relationQuery,
  serviceExceptions,
  serviceQuery,
  slowCalls,
  slowRelation,
  withoutSplitNames,
  latest,
} from '../model/traceql';
import { exploreUrl, jobOf, logql, logsDrilldownUrl, PARSED, TRACES_APP, tracesDrilldownUrl } from '../model/links';
import {
  Call,
  CardData,
  Change,
  EdgeData,
  Marks,
  Selection,
  Service,
  ServiceGraph,
  ServiceMapOptions,
  Stats,
} from '../types';
import { iconOf } from './Elements';
import { ExplainButton } from './ExplainButton';
import { latencyText, rateText, shareText, slowerText, timeText } from './format';
import { Graph } from './Graph';
import { Logo } from './Logo';
import { Pods } from './Pods';
import { SlowOperations, TimeShares } from './SlowCalls';
import { SlowComparison } from './SlowComparison';
import { TraceLogs } from './TraceLogs';
import { TraceResult, TraceSearch, TraceSection, useKept, useTraceSearch } from './TraceSearch';
import { eventColor, PROBLEM_ICON, problemColor, problemText } from './theme';

const NO_ATTRIBUTES: Attributes = new Map();
export const SIDE_WIDTH = 380;
const KIND_TEXT: Partial<Record<CardData['kind'], string>> = {
  host: 'Service without spans',
  database: 'Database',
  broker: 'Message broker',
  external: 'External host',
  client: 'Callers without spans',
};
export const kindText = (x: Pick<CardData, 'kind' | 'device'>) =>
  x.device ? DEVICE_TEXT[x.device] : KIND_TEXT[x.kind];

interface Common {
  graph: ServiceGraph;
  source: Source;
  traces?: Source;
  logs?: Source;
  attributes: Attributes;
  /** The attributes are there, so a search in the traces can start. */
  ready: boolean;
  metadata: Metadata;
  range: TimeRange;
  timeZone: string;
  options: ServiceMapOptions;
  limits: Limits;
  marks: Map<string, Marks>;
  logos: Logos;
  /** The seconds at the end of the time range that the values are from. */
  recent?: number;
  replaceVariables: InterpolateFunction;
  onChangeTimeRange: (range: AbsoluteTimeRange) => void;
  onSelect: (selection: Selection | undefined) => void;
  onFocus: (id: string, namespace: boolean) => void;
}

export function SidePanel({
  service,
  edge,
  width,
  over,
  ...common
}: Omit<Common, 'attributes' | 'ready'> & { service?: Service; edge?: EdgeData; width: number; over: boolean }) {
  const s = useStyles2(styles);
  const attributes = useAttributes(common.traces);
  const rest = { ...common, attributes: attributes ?? NO_ATTRIBUTES, ready: !!attributes };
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
  logo,
  title,
  sub,
  explain,
  onClose,
}: {
  icon?: IconName;
  logo?: string;
  title: React.ReactNode;
  sub: string;
  explain?: React.ReactNode;
  onClose: () => void;
}) {
  const s = useStyles2(styles);
  return (
    <div className={s.header}>
      {icon && (
        <span className={s.logo}>
          <Logo name={logo} icon={icon} size={20} />
        </span>
      )}
      <div className={s.headerText}>
        <div className={s.headerTitle}>{title}</div>
        {sub && <div className={s.sub}>{sub}</div>}
      </div>
      {explain}
      <IconButton name="times" size="lg" tooltip="Close the details" onClick={onClose} />
    </div>
  );
}

/** The groups and the namespace of the service, for example "prod-eu / shop". */
export const placeOf = (graph: ServiceGraph, service: Service) => {
  const titles = service.path
    .map((id) => graph.groups.get(id)!)
    .filter((g) => g.label)
    .map((g) => g.title);
  return [...titles, ...(service.namespace && !titles.includes(service.namespace) ? [service.namespace] : [])].join(
    ' / '
  );
};

function Values({
  stats,
  limits,
  callerP95,
}: {
  stats: Stats & { change?: Change; average?: Stats };
  limits: Limits;
  callerP95?: number | null;
}) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const old = stats.change?.earlier;
  const { average } = stats;
  const short = (x: string) => x.replace(' req/s', '/s');
  const cells: Array<[string, (s: Stats) => string, string | undefined]> = [
    ['Throughput', (x) => rateText(x.rate), undefined],
    [
      callerP95 === undefined ? 'p95 latency' : 'p95 at the callee',
      latencyText,
      problemText(theme, slowLevel(stats, limits)),
    ],
    ['Errors', shareText, problemText(theme, errorLevel(stats, limits))],
  ];
  return (
    <>
      <div className={s.values}>
        {cells.map(([name, text, color]) => (
          <div key={name}>
            <div className={s.sub}>{name}</div>
            <div className={s.value} style={{ color }}>
              {text(stats)}
            </div>
            {average && <div className={s.sub}>average {short(text(average))}</div>}
            {old && <div className={s.sub}>before {short(text(old))}</div>}
          </div>
        ))}
      </div>
      {typeof callerP95 === 'number' && (
        <div className={s.row}>
          <span className={s.sub}>p95 seen by the caller</span>
          <span className={s.number}>{timeText(callerP95)}</span>
        </div>
      )}
    </>
  );
}

function Alerts({ alerts }: { alerts?: Marks['alerts'] }) {
  const s = useStyles2(styles);
  if (!alerts?.length) {
    return null;
  }
  return (
    <div className={s.alerts}>
      {alerts.map((a) => (
        <div key={a.name} className={s.alert}>
          <Icon name="bell" />
          <span className={s.wrap}>{a.name}</span>
          <span className={s.number}>{['firing', a.severity].filter(Boolean).join(' · ')}</span>
        </div>
      ))}
    </div>
  );
}

/** What the panel found out about the service. */
function Findings({ lines, level }: { lines: string[]; level: number }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  if (!lines.length) {
    return null;
  }
  return (
    <ul className={s.findings} style={{ borderColor: problemColor(theme, level) ?? theme.colors.border.strong }}>
      {lines.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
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

const tracesUrl = (traces: Source, range: TimeRange, q: string, spanId?: string) =>
  exploreUrl(
    config.appSubUrl ?? '',
    traces,
    // The ID of a trace is not a search.
    {
      queryType: 'traceql',
      query: withoutSplitNames(q.startsWith('{') ? latest(q) : q),
      limit: 50,
      tableType: 'traces',
    },
    range.from.valueOf(),
    range.to.valueOf(),
    spanId
  );

function TraceLinks({ all, errors, slow }: { all: string; errors: string; slow?: string }) {
  return (
    <>
      <LinkButton size="sm" variant="secondary" icon="search" href={all} target="_blank">
        Traces
      </LinkButton>
      <LinkButton size="sm" variant="secondary" icon="exclamation-triangle" href={errors} target="_blank">
        Error traces
      </LinkButton>
      {slow && (
        <LinkButton size="sm" variant="secondary" icon="clock-nine" href={slow} target="_blank">
          Slow traces
        </LinkButton>
      )}
    </>
  );
}

function ServiceTraceLinks({
  service,
  traces,
  attributes,
  range,
  options,
  slow,
}: Common & { service: Service; slow?: string }) {
  const drilldown = useApp(TRACES_APP);
  if (!traces || drilldown === undefined) {
    return null;
  }
  const url = (errors: boolean) =>
    drilldown && !measuredByCallers(service)
      ? tracesDrilldownUrl(
          config.appSubUrl ?? '',
          traces.uid,
          service,
          attributes,
          errors ? 'errors' : 'rate',
          range.from.valueOf(),
          range.to.valueOf()
        )
      : tracesUrl(traces, range, serviceQuery(service, errors, options.peerAttributes ?? [], attributes));
  return <TraceLinks all={url(false)} errors={url(true)} slow={slow} />;
}

function LogLink({
  logs,
  range,
  found,
  title,
}: {
  logs?: Source;
  range: TimeRange;
  found: ReturnType<typeof useLogs>;
  title: string;
}) {
  if (!logs || !found) {
    return null;
  }
  const sub = config.appSubUrl ?? '';
  const [from, to] = [range.from.valueOf(), range.to.valueOf()];
  const href = found.drilldown
    ? logsDrilldownUrl(sub, logs.uid, found.labels, from, to)
    : exploreUrl(sub, logs, { expr: logql(found.names, found.labels) + PARSED, queryType: 'range' }, from, to);
  return (
    <LinkButton
      size="sm"
      variant="secondary"
      icon="gf-logs"
      href={href}
      target="_blank"
      tooltip={found.empty ? 'No logs in the last 15 minutes' : 'The number of error logs is from the last 15 minutes'}
    >
      {title}
      {found.errors ? ` (${found.errors} errors)` : ''}
    </LinkButton>
  );
}

/** A service without spans often does not have logs. The logs of its callers show how they see the problem. */
function CallerLogs({ caller, logs, range }: { caller: Service; logs?: Source; range: TimeRange }) {
  const found = useLogs(logs, range, caller);
  return <LogLink logs={logs} range={range} found={found} title={`Logs of ${caller.name}`} />;
}

const MAX_CALLERS = 3;

/** The links of an error. The latest trace is there only when the search found one. */
function ErrorLinks({
  traces,
  logs,
  range,
  timeZone,
  query,
  trace,
}: Pick<Common, 'logs' | 'range' | 'timeZone'> & { traces: Source; query: string; trace?: TraceInfo }) {
  const s = useStyles2(styles);
  return (
    <div className={s.links}>
      <LinkButton size="sm" variant="secondary" icon="search" href={tracesUrl(traces, range, query)} target="_blank">
        Find traces with this error
      </LinkButton>
      {trace && (
        <>
          <LinkButton
            size="sm"
            variant="secondary"
            href={tracesUrl(traces, range, trace.id, trace.span)}
            target="_blank"
            tooltip={dateTimeFormat(trace.time, { timeZone })}
          >
            Open latest trace
          </LinkButton>
          <TraceLogs logs={logs} range={range} trace={trace} />
        </>
      )}
    </div>
  );
}

/** The search for the latest trace starts when the user opens the row. */
function CauseDetails({
  searchRange,
  ...links
}: Omit<React.ComponentProps<typeof ErrorLinks>, 'trace'> & { searchRange: TimeRange }) {
  const s = useStyles2(styles);
  const { value, error } = useLatest(links.traces, searchRange, links.query);
  return (
    <>
      {error && <div className={s.sub}>{error}</div>}
      {value && !value.trace && <div className={s.sub}>No trace with this error in the last minutes</div>}
      <ErrorLinks {...links} trace={value?.trace} />
    </>
  );
}

/** A frequent error of a service from the span metrics. */
function CauseRow({
  cause,
  share,
  children,
}: {
  cause: Cause;
  share: number;
  /** Undefined without a data source for traces. */
  children?: React.ReactNode;
}) {
  const s = useStyles2(styles);
  const [open, setOpen] = useState(false);
  const row = (
    <span className={s.row}>
      {children && <Icon name="angle-right" className="chevron" />}
      <span className={s.wrap}>{cause.text}</span>
      <span className={s.number}>{rateText(cause.rate)}</span>
      <span className={s.share}>{share.toFixed(0)} %</span>
    </span>
  );
  return children ? (
    <details className={s.exception} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{row}</summary>
      {open && children}
    </details>
  ) : (
    row
  );
}

/** The exceptions and the status messages in the spans of the latest traces. */
function Exceptions({
  search,
  traces,
  logs,
  range,
  timeZone,
  attributes,
  options,
  service,
  found,
}: Pick<Common, 'traces' | 'logs' | 'range' | 'timeZone' | 'attributes' | 'options'> & {
  search: TraceSearch;
  service: Service;
  found: ReturnType<typeof useExceptions>;
}) {
  const s = useStyles2(styles);
  const [all, setAll] = useState(false);
  if (!traces) {
    return null;
  }
  const { value } = found;
  const shown = all ? (value ?? []) : (value ?? []).slice(0, 5);
  return (
    <TraceResult title="Errors in the latest traces" none="No error messages found" search={search} found={found}>
      {shown.map((x) => (
        <details key={`${x.type} ${x.message}`} className={s.exception}>
          <summary>
            <span className={s.row}>
              <Icon name="angle-right" className="chevron" />
              <span className={s.wrap}>{x.type || (x.status ? 'Error' : 'Exception')}</span>
              <span className={s.number} title="Number of traces with this error in the latest 100 traces">
                × {x.count}
              </span>
            </span>
            {x.message && <span className={cx(s.message, 'message')}>{x.message}</span>}
          </summary>
          {x.stacktrace ? (
            <div className={s.stackBox}>
              <pre className={s.stack}>{x.stacktrace}</pre>
              <ClipboardButton
                size="sm"
                variant="secondary"
                icon="copy"
                className={s.copy}
                aria-label="Copy the stack trace"
                tooltip="Copy the stack trace"
                getText={() => x.stacktrace}
              />
            </div>
          ) : (
            <div className={s.sub}>
              {x.status ? 'Status message of a span, without an exception' : 'No stack trace'}
            </div>
          )}
          <ErrorLinks
            traces={traces}
            logs={logs}
            range={range}
            timeZone={timeZone}
            query={exceptionQuery(service, x, options.peerAttributes ?? [], attributes)}
            trace={x.trace}
          />
        </details>
      ))}
      {(value?.length ?? 0) > shown.length && (
        <Button size="sm" variant="secondary" fill="text" onClick={() => setAll(true)}>
          Show all {value!.length}
        </Button>
      )}
    </TraceResult>
  );
}

const RELATION_LATENCY = ['Callee', 'Caller'];
const SERVICE_LATENCY = ['p95', 'p50'];

function Graphs({
  range,
  found: { value, error },
  events,
  relation,
  withoutLatency,
  before,
  onChangeTimeRange,
}: Pick<Common, 'range' | 'onChangeTimeRange'> & {
  found: ReturnType<typeof useGraphs>;
  events?: ServiceEvent[];
  relation?: boolean;
  withoutLatency?: boolean;
  before?: Stats;
}) {
  const s = useStyles2(styles);
  const common = { range, events, onChangeTimeRange, width: SIDE_WIDTH - 34 };
  const versions = useMemo(
    () => value?.versions.map((f) => Object.values(f.fields.find((x) => x.labels)?.labels ?? {})[0] || 'No version'),
    [value]
  );
  const latencies = useMemo(
    () => value && [...value.p95, ...(relation ? value.callerP95 : value.p50)],
    [value, relation]
  );
  return (
    <Section title="Over time">
      {error && <div className={s.sub}>{error}</div>}
      {!error && (
        <>
          <Graph
            {...common}
            title="Errors"
            unit="percent"
            color="red"
            frames={value?.errors}
            before={before && errorShare(before)}
            empty="No calls"
          />
          {!!versions?.length && (
            <Graph
              {...common}
              title="Errors by version"
              unit="percent"
              color="red"
              frames={value?.versions}
              names={versions}
              empty="No calls"
            />
          )}
          {!withoutLatency && (
            <Graph
              {...common}
              title={relation ? 'p95 latency' : 'Latency'}
              unit="s"
              color="purple"
              frames={latencies}
              names={latencies && latencies.length > 1 ? (relation ? RELATION_LATENCY : SERVICE_LATENCY) : undefined}
              before={before?.p95}
              empty="No latency below the limit"
            />
          )}
          <Graph
            {...common}
            title="Throughput"
            unit="reqps"
            color="blue"
            frames={value?.rate}
            before={before?.rate}
            empty="No calls"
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

/** The last minutes or the average of the time range show errors. */
const hasErrors = (s: Stats & { change?: Change; average?: Stats }, limits: Limits) =>
  severity(s, limits) > 1 || !!s.change?.errors || (!!s.average && severity(s.average, limits) > 1);

/** The text of a query can contain data, as the message of an exception. */
const withoutQueries = (list: SlowOperation[] | undefined, assistant: ServiceMapOptions['assistant']) =>
  assistant === 'on' ? list : list?.map((x) => ({ ...x, detail: '' }));

const facts = (
  c: Common,
  own: string[],
  virtual: boolean,
  errorTraces: string,
  found: FromSpans | undefined,
  service?: Service
): Facts => ({
  from: c.range.from.valueOf(),
  to: c.range.to.valueOf(),
  recent: c.recent,
  queries: { ...graphQueries(c.metadata, own, virtual, found, '5m', service), ...(c.traces ? { errorTraces } : {}) },
});

function ServiceDetails({ service, ...c }: Common & { service: Service }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const causes = useCauses(c.source, c.range, c.metadata, service);
  const { value: info } = useInfo(c.source, c.range, c.metadata, service);
  const { value: events } = useEvents(c.source, c.range, service, info);
  const { value: pods } = usePods(c.source, c.range, service, info);
  const matchers = graphSelectors(c.metadata.names, service);
  const isSlow = slowLevel(service, c.limits) > 1;
  const errorSearch = useTraceSearch(c.range, c.ready, hasErrors(service, c.limits));
  const slowSearch = useTraceSearch(c.range, c.ready, isSlow);
  const exceptions = useExceptions(
    c.traces,
    errorSearch,
    errorSearch.on ? serviceExceptions(service, c.options.peerAttributes ?? [], c.attributes) : undefined
  );
  const logs = useLogs(c.logs, c.range, service);
  const virtual = measuredByCallers(service) || service.rate === null;
  const spanSource = fromSpans(service);
  const graphs = useGraphs(c.source, c.range, c.metadata, matchers, virtual, { service, found: spanSource });
  const peers = c.options.peerAttributes ?? [];
  const limit = useKept(service.rate === null ? undefined : slowLimit(service, c.limits), slowSearch);
  const slow = useSlow(
    c.traces,
    slowSearch,
    limit === undefined || !slowSearch.on ? undefined : slowCalls(service, limit, peers, c.attributes)
  );
  const compared = useDifferences(
    c.traces,
    slowSearch,
    limit === undefined || !slowSearch.on ? undefined : compareCalls(service, limit, peers, c.attributes)
  );
  const slowUrl =
    c.traces && limit !== undefined && service.kind !== 'client'
      ? tracesUrl(c.traces, c.range, serviceQuery(service, false, peers, c.attributes, limit))
      : undefined;
  const { value: shares } = useTimeShares(
    c.source,
    c.range,
    c.metadata,
    c.graph,
    service,
    c.recent ?? averageSeconds(c.range)
  );
  const marks = c.marks.get(service.id);
  const found = findings(
    service,
    c.graph,
    marks,
    c.limits,
    {
      p95: toSeries(graphs.value?.p95 ?? [])[0],
      p50: toSeries(graphs.value?.p50 ?? [])[0],
      errors: toSeries(graphs.value?.errors ?? [])[0],
      events,
      pods,
    },
    { clock: (time) => dateTimeFormat(time, { format: 'HH:mm', timeZone: c.timeZone }), seconds: timeText }
  );
  const failed = causes.value?.reduce((sum, x) => sum + x.rate, 0) ?? 0;
  const first = (c.options.firstLabels ?? []).map(normal);
  const order = (name: string) => (first.includes(name) ? first.indexOf(name) : first.length);
  // Labels with two underscores are internal labels of the metric store.
  const sorted = (info?.labels ?? [])
    .filter((l) => !l.name.startsWith('__'))
    .sort((a, b) => order(a.name) - order(b.name));
  const shown = sorted.filter((l) => first.includes(l.name)).length;
  const vars: ScopedVars = {
    job: { text: jobOf(service), value: jobOf(service) },
    service: { text: service.name, value: service.name },
    service_namespace: { text: service.namespace, value: service.namespace },
    labels: { text: 'labels', value: Object.fromEntries((info?.labels ?? []).map((l) => [l.name, l.values[0]])) },
  };
  const callers = c.graph.calls.filter((x) => x.target === service.id);
  const callees = c.graph.calls.filter((x) => x.source === service.id);
  // A service can be slow and fail at the same time, so both parts are always there. The larger problem is the first.
  const slowFirst = slowLevel(service, c.limits) > errorLevel(service, c.limits);
  const latencyDetails = (
    <>
      <TimeShares shares={shares} name={service.name} onSelect={(id) => c.onSelect({ service: id })} />
      {c.traces && service.kind !== 'client' && (
        <SlowOperations
          search={slowSearch}
          found={slow}
          logs={c.logs}
          range={c.range}
          limit={limit}
          traceUrl={(trace) => tracesUrl(c.traces!, c.range, trace.id, trace.span)}
          allUrl={slowUrl}
        >
          <SlowComparison {...c} found={compared} period={slowSearch.period} service={service} />
        </SlowOperations>
      )}
    </>
  );
  const frequent = causes.value ?? [];
  const errorDetails = (frequent.length > 0 || (c.traces && service.kind !== 'client')) && (
    <TraceSection
      title="Errors"
      note={frequent.length ? `${frequent.length} ${frequent.length === 1 ? 'type' : 'types'}` : undefined}
      search={errorSearch}
    >
      {frequent.length > 0 && (
        <div className={s.part}>
          <div className={s.sub}>
            {averageSeconds(c.range) < rangeSeconds(c.range)
              ? 'Top errors in the last hour'
              : 'Top errors in this time range'}
          </div>
          {frequent.map((x) => (
            <CauseRow key={x.text} cause={x} share={(100 * x.rate) / failed}>
              {c.traces && (
                <CauseDetails
                  traces={c.traces}
                  logs={c.logs}
                  range={c.range}
                  searchRange={errorSearch.range}
                  timeZone={c.timeZone}
                  query={causeQuery(service, x.attributes, c.attributes)}
                />
              )}
            </CauseRow>
          ))}
        </div>
      )}
      <Exceptions {...c} search={errorSearch} service={service} found={exceptions} />
    </TraceSection>
  );
  return (
    <>
      <Header
        icon={iconOf(service)}
        logo={c.logos.get(service.id)}
        title={service.name}
        sub={[kindText(service), placeOf(c.graph, service)].filter(Boolean).join(', ')}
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
                    virtual,
                    serviceQuery(service, true, c.options.peerAttributes ?? [], c.attributes),
                    spanSource,
                    service
                  ),
                  errors: causes.value,
                  exceptions: c.options.assistant === 'on' ? exceptions.value : undefined,
                  slowOperations: withoutQueries(slow.value, c.options.assistant),
                  differences: withoutTexts(compared.value?.rows, c.options.assistant),
                  timeShares: shares,
                  findings: found,
                  pods,
                  events,
                  origin: marks?.origin?.kind,
                  alerts: marks?.alerts,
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
            tooltip={`Show only the services around the namespace ${service.namespace}`}
            onClick={() => c.onFocus(service.id, true)}
          >
            Focus namespace
          </Button>
        )}
        <ServiceTraceLinks service={service} {...c} slow={isSlow ? slowUrl : undefined} />
        <LogLink logs={c.logs} range={c.range} found={logs} title="Logs" />
        {measuredByCallers(service) &&
          [...callers]
            .sort((a, b) => levelOf(b, c.limits) - levelOf(a, c.limits) || (b.rate ?? 0) - (a.rate ?? 0))
            .map((x) => c.graph.services.get(x.source)!)
            .filter((x) => x.kind === 'service' && x !== service)
            .slice(0, MAX_CALLERS)
            .map((x) => <CallerLogs key={x.id} caller={x} logs={c.logs} range={c.range} />)}
        <CustomLinks target="service" vars={vars} options={c.options} replaceVariables={c.replaceVariables} />
      </div>
      <Values
        // The earlier values do not contain the outgoing calls.
        stats={
          service.rate === null ? { ...service, rate: service.out, average: undefined, change: undefined } : service
        }
        limits={c.limits}
      />
      <Alerts alerts={marks?.alerts} />
      <Findings lines={found} level={levelOf(service, c.limits)} />
      <Relations title="Callees" calls={callees} side="target" {...c} />
      <Relations title="Callers" calls={callers} side="source" {...c} />
      {slowFirst && latencyDetails}
      {errorDetails}
      {!slowFirst && latencyDetails}
      <Pods containers={pods ?? []} />
      <Graphs {...c} found={graphs} events={events} withoutLatency={!!spanSource} before={service.change?.earlier} />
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
      {sorted.length > 0 && (
        <Section title="Labels">
          <Labels list={sorted.slice(0, shown)} />
          {sorted.length > shown && (
            <details className={s.fold}>
              <summary>
                <Icon name="angle-right" className="chevron" /> {shown ? 'Other labels' : 'All labels'} (
                {sorted.length - shown})
              </summary>
              <Labels list={sorted.slice(shown)} />
            </details>
          )}
        </Section>
      )}
    </>
  );
}

function Labels({ list }: { list: Label[] }) {
  const s = useStyles2(styles);
  return list.map((l) => (
    <div key={l.name} className={s.row}>
      <span className={s.label} title={l.name}>
        {l.name}
      </span>
      <span className={s.grow} title={l.values.join(', ')}>
        {l.values.length > 3 ? `${l.values.length} values` : l.values.join(', ')}
      </span>
    </div>
  ));
}

const SHORT_LIST = 6;

function Relations({ title, calls, side, ...c }: Common & { title: string; calls: Call[]; side: 'source' | 'target' }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const [all, setAll] = useState(false);
  // A call of a service to itself does not show a dependency.
  const others = calls.filter((x) => x.source !== x.target);
  const own = calls.find((x) => x.source === x.target);
  if (!calls.length) {
    return null;
  }
  const sorted = [...others].sort(
    (a, b) => levelOf(b, c.limits) - levelOf(a, c.limits) || b.failed - a.failed || (b.rate ?? 0) - (a.rate ?? 0)
  );
  return (
    <Section title={title}>
      {(all ? sorted : sorted.slice(0, SHORT_LIST)).map((call) => {
        const service = c.graph.services.get(call[side])!;
        const level = levelOf(call, c.limits);
        const loop = c.graph.calls.some((x) => x.source === call.target && x.target === call.source);
        return (
          <button
            key={call[side]}
            type="button"
            className={s.button}
            onClick={() => c.onSelect({ source: call.source, target: call.target })}
          >
            <span className={s.logo} style={{ color: problemColor(theme, level) }}>
              <Logo
                name={PROBLEM_ICON[level] ? undefined : c.logos.get(service.id)}
                icon={PROBLEM_ICON[level] ?? iconOf(service)}
                size={13}
              />
            </span>
            <span className={s.grow}>
              {service.name}
              {loop && (
                <span title="These services call each other">
                  {' '}
                  <Icon name="exchange-alt" size="xs" />
                </span>
              )}
              <span className={s.place}>{placeOf(c.graph, service)}</span>
            </span>
            <span className={s.numbers}>
              <span>{rateText(call.rate)}</span>
              <span>
                <span style={{ color: problemText(theme, slowLevel(call, c.limits)) }}>{latencyText(call)}</span>
                {' · '}
                <span style={{ color: problemText(theme, errorLevel(call, c.limits)) }}>{shareText(call)}</span>
              </span>
            </span>
          </button>
        );
      })}
      {sorted.length > SHORT_LIST && !all && (
        <Button size="sm" variant="secondary" fill="text" onClick={() => setAll(true)}>
          Show all {sorted.length}
        </Button>
      )}
      {own && side === 'target' && <div className={s.sub}>Calls itself: {rateText(own.rate)}</div>}
      {!sorted.length && side === 'source' && <div className={s.sub}>Called only by itself</div>}
    </Section>
  );
}

function RelationDetails({ call, ...c }: Common & { call: Call }) {
  const s = useStyles2(styles);
  const source = c.graph.services.get(call.source)!;
  const target = c.graph.services.get(call.target)!;
  const proxy = !!call.fromTraces;
  const matchers = relationSelectors(c.metadata.names, source.identities, target.identities);
  const peers = c.options.peerAttributes ?? [];
  const errorSearch = useTraceSearch(c.range, c.ready, hasErrors(call, c.limits));
  const slowSearch = useTraceSearch(c.range, c.ready, slowLevel(call, c.limits) > 1);
  const exceptions = useExceptions(
    c.traces,
    errorSearch,
    errorSearch.on ? relationExceptions(source, target, peers, c.attributes, call) : undefined
  );
  const logs = useLogs(c.logs, c.range, target);
  const virtual = relationMeasuredByCaller(source, target, call);
  const spanSource = fromSpans(target, source);
  const graphs = useGraphs(c.source, c.range, c.metadata, matchers, virtual, {
    caller: true,
    found: spanSource,
  });
  const limit = useKept(slowLimit(call, c.limits), slowSearch);
  const slow = useSlow(
    c.traces,
    slowSearch,
    limit === undefined || !slowSearch.on ? undefined : slowRelation(source, target, limit, peers, c.attributes, call)
  );
  const compared = useDifferences(
    c.traces,
    slowSearch,
    limit === undefined || !slowSearch.on
      ? undefined
      : compareRelation(source, target, limit, peers, c.attributes, call)
  );
  const slowUrl =
    c.traces && limit !== undefined
      ? tracesUrl(c.traces, c.range, relationQuery(source, target, false, peers, c.attributes, limit, call))
      : undefined;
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
        sub={[...new Set([source, target].map((x) => placeOf(c.graph, x)).filter(Boolean))].join(' → ')}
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
                    virtual,
                    relationQuery(source, target, true, peers, c.attributes, undefined, call),
                    spanSource
                  ),
                  exceptions: c.options.assistant === 'on' ? exceptions.value : undefined,
                  slowOperations: withoutQueries(slow.value, c.options.assistant),
                  differences: withoutTexts(compared.value?.rows, c.options.assistant),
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
            all={tracesUrl(
              c.traces,
              c.range,
              relationQuery(source, target, false, peers, c.attributes, undefined, call)
            )}
            errors={tracesUrl(
              c.traces,
              c.range,
              relationQuery(source, target, true, peers, c.attributes, undefined, call)
            )}
            slow={slowLevel(call, c.limits) > 1 ? slowUrl : undefined}
          />
        )}
        <LogLink logs={c.logs} range={c.range} found={logs} title={`Logs of ${target.name}`} />
        <CustomLinks target="relation" vars={vars} options={c.options} replaceVariables={c.replaceVariables} />
      </div>
      <Values stats={call} limits={c.limits} callerP95={virtual ? undefined : call.callerP95} />
      {call.onlyCaller && (
        <div className={s.sub}>
          {source.name} measured these values. {target.name} did not send a span for these calls. They possibly failed
          before they reached {target.name}.
        </div>
      )}
      {logs?.errors !== undefined && (
        <div className={s.row}>
          <span className={s.sub}>Error logs of {target.name}</span>
          <span className={s.number}>{logs.errors}</span>
        </div>
      )}
      {c.traces && (
        <>
          <TraceSection title="Errors" search={errorSearch}>
            <Exceptions {...c} search={errorSearch} service={virtual ? source : target} found={exceptions} />
          </TraceSection>
          <SlowOperations
            search={slowSearch}
            found={slow}
            logs={c.logs}
            range={c.range}
            limit={limit}
            traceUrl={(trace) => tracesUrl(c.traces!, c.range, trace.id, trace.span)}
            allUrl={slowUrl}
          >
            <SlowComparison {...c} found={compared} period={slowSearch.period} />
          </SlowOperations>
        </>
      )}
      {proxy ? (
        <Section title="Over time">
          <div className={s.sub}>
            These values are from the traces of the last 15 minutes. {source.name} does not create client spans for
            these calls, so the metrics do not contain them.
          </div>
        </Section>
      ) : (
        <Graphs {...c} found={graphs} relation withoutLatency={!!spanSource} before={call.change?.earlier} />
      )}
    </>
  );
}

function RelationList({ edge, ...c }: Common & { edge: EdgeData }) {
  const s = useStyles2(styles);
  const theme = useTheme2();
  const name = (id: string) => {
    const group = c.graph.groups.get(id);
    const parent = group?.parent ? `${c.graph.groups.get(group.parent)!.title} / ` : '';
    return group ? `${parent}${group.title}` : c.graph.services.get(id)?.name;
  };
  return (
    <>
      <Header
        title={`${name(edge.source)} → ${name(edge.target)}`}
        sub={`${edge.calls.length} relations. Select one for details.`}
        onClose={() => c.onSelect(undefined)}
      />
      {[...edge.calls]
        .sort(
          (a, b) => levelOf(b, c.limits) - levelOf(a, c.limits) || b.failed - a.failed || (b.rate ?? 0) - (a.rate ?? 0)
        )
        .map((call) => {
          const level = levelOf(call, c.limits);
          const slow = slowLevel(call, c.limits);
          return (
            <button
              key={`${call.source} ${call.target}`}
              type="button"
              className={s.button}
              onClick={() => c.onSelect({ source: call.source, target: call.target })}
            >
              <Icon
                name={PROBLEM_ICON[level] ?? 'arrow-right'}
                size="sm"
                style={{ color: problemColor(theme, level) }}
              />
              <span className={s.grow}>
                {c.graph.services.get(call.source)?.name} → {c.graph.services.get(call.target)?.name}
              </span>
              <span className={s.numbers}>
                <span>{rateText(call.rate)}</span>
                <span>
                  <span style={{ color: problemText(theme, slow) }}>
                    {latencyText(call)}
                    {slow > 0 && ` ▲ ${slowerText(call.change)}`}
                  </span>
                  {' · '}
                  <span style={{ color: problemText(theme, errorLevel(call, c.limits)) }}>{shareText(call)}</span>
                </span>
              </span>
            </button>
          );
        })}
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
  logo: css({ display: 'inline-flex', marginTop: 2 }),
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
  part: css({ marginBottom: theme.spacing(1.5) }),
  fold: css({
    summary: { cursor: 'pointer', listStyle: 'none', fontSize: 12 },
    '&[open] .chevron': { transform: 'rotate(90deg)' },
  }),
  alerts: css({
    margin: theme.spacing(1.5, 0),
    border: `1px solid ${theme.colors.error.border}`,
    borderRadius: theme.shape.radius.default,
    background: theme.colors.error.transparent,
  }),
  alert: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.75, 1),
    fontSize: 12,
    fontWeight: 500,
    color: theme.colors.error.text,
  }),
  findings: css({
    margin: theme.spacing(1.5, 0),
    padding: theme.spacing(0.75, 1, 0.75, 3),
    li: { padding: '1px 0' },
    borderLeft: '3px solid',
    background: theme.colors.background.secondary,
    fontSize: 12,
  }),
  place: css({
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontSize: 11,
    color: theme.colors.text.secondary,
  }),
  numbers: css({
    display: 'grid',
    justifyItems: 'end',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  }),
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
  stackBox: css({ position: 'relative' }),
  // The scroll bar of the stack trace is at the right side.
  copy: css({ position: 'absolute', top: theme.spacing(0.5), right: theme.spacing(2) }),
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
