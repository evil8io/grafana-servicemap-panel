import type { ServiceEvent } from './model/events';

export type Direction = 'auto' | 'TB' | 'LR';
export type Histograms = 'auto' | 'native' | 'classic';
export type SpanSource = 'auto' | 'none' | 'tempo' | 'otel' | 'otelDots';
export type Compare = 'auto' | 'off' | 'previous' | '1h' | '1d' | '7d' | 'version';
/** "recent" shows the last minutes of the time range, "average" shows the complete time range. */
export type Values = 'recent' | 'average';
export type FocusDirection = 'both' | 'callers' | 'callees';
/** The services that "Look here first" can show. */
export type Causes = 'focus' | 'all' | 'off';

export interface LinkOption {
  title: string;
  url: string;
  target: 'service' | 'relation';
}

export interface ServiceMapOptions {
  dataSource: string;
  traceDataSource: string;
  logDataSource: string;
  filter: string;
  /** Label matchers without the prefix of the caller or the callee. */
  serviceFilter: string;
  /** The service in the focus at the start, as in the label "job". */
  focus: string;
  focusSteps: number;
  causes: Causes;
  /** The map and the list show a label at the services where a problem starts. */
  causeLabels: boolean;
  histograms: Histograms;
  spanSource: SpanSource;
  spanNamespace: string;
  groupBy: string[];
  direction: Direction;
  logos: boolean;
  collapseAbove: number;
  compare: Compare;
  values: Values;
  ignoreLongerThan: number;
  /** Requests per second. */
  minRate: number;
  warningErrors: number;
  criticalErrors: number;
  warningLatency: number;
  criticalLatency: number;
  peerAttributes: string[];
  firstLabels: string[];
  links: LinkOption[];
  assistant: 'on' | 'withoutExceptions' | 'off';
}

export type Operator = '=' | '!=' | '=~' | '!~';
export interface Filter {
  label: string;
  operator: Operator;
  value: string;
}

/** The part of the map that the user looks at. The panel stores it in the URL. */
export interface View {
  groupBy: string[];
  direction: Direction;
  compare: Compare;
  values: Values;
  mode: 'map' | 'list';
  filters: Filter[];
  search: string;
  /** The map shows only the services that match the search, with their direct callers and callees. */
  searchOnly: boolean;
  onlyErrors: boolean;
  causes: Causes;
  causeLabels: boolean;
  groups: GroupState;
  /** Null removes the focus of the panel options. */
  focus?: Focus | null;
  selected?: Selection;
}
export interface Focus {
  /** The ID of a service, or the job from the panel options. */
  id?: string;
  job?: string;
  /** The titles of a group, from the outer group to the inner group. The focus is on all services in the group. */
  group?: string[];
  /** The label of the inner group in the path. Two groups can have the same titles and another label. */
  groupLabel?: string;
  /** The focus is on all services in the namespace of the service. */
  namespace?: boolean;
  steps: number;
  direction?: FocusDirection;
  /** The map also shows services that are never in the same trace. */
  mixed?: boolean;
}

/** The groups that the user opened or closed, by the titles from the outer group to the inner group. */
export interface GroupState {
  all?: boolean;
  open: string[][];
  closed: string[][];
}
export type Selection = { service: string } | { source: string; target: string };

export type Kind = 'service' | 'host' | 'client' | 'database' | 'broker' | 'external';

export interface Stats {
  /** Requests per second. It is null for a service that only calls other services. */
  rate: number | null;
  /** Failed requests per second. */
  failed: number;
  /** Seconds. */
  p95: number | null;
  /** All calls are longer than the limit of the panel, so the latency does not have a value. */
  long: boolean;
  /** The service has fewer requests than the limit of the panel, so its errors and its latency are not a problem. */
  quiet?: boolean;
  /** The messages do not arrive in the last minutes, but the producer still sends them. */
  stopped?: boolean;
}

export interface Change {
  isNew: boolean;
  /** The share of errors is clearly higher than in the earlier period. */
  errors: boolean;
  /** The latency divided by the earlier latency. It is 1 without a clear difference. */
  slower: number;
  earlier?: Stats;
}

/** The labels of one side of a relation in the metrics. */
export interface Identity {
  name: string;
  labels: Record<string, string>;
  /** The side of the relations that has this name, for a name without labels. */
  side?: 'client' | 'server';
  /** The labels of the other side, for a short name. Another group can have a host with the same name. */
  other?: Record<string, string>;
}

export type Device = 'browser' | 'mobile';

export interface Service extends Stats {
  id: string;
  name: string;
  namespace: string;
  kind: Kind;
  out: number;
  path: string[];
  identities: Identity[];
  /** The values of this message broker are from the spans of the producers. They do not contain a latency. */
  producerSpans?: boolean;
  /** The requests are from the span metrics, because the service graph metrics do not contain a caller. */
  requestSpans?: boolean;
  /** The errors are from the spans of the service itself. Its callers can see more errors, for example HTTP 409. */
  ownErrors?: boolean;
  /**
   * A database that also sends spans: most calls from other services to it are database calls. Its own spans are often in
   * other traces, without the errors of its callers.
   */
  calledAsDatabase?: boolean;
  /** The service runs on the device of a user. It is outside of the cluster, also when its labels contain a cluster. */
  device?: Device;
  change?: Change;
  /** The complete time range, when the other values are from the last minutes. */
  average?: Stats;
}

export interface Call extends Stats {
  source: string;
  target: string;
  /** The latency that the caller measures. */
  callerP95: number | null;
  /** The relation is from the traces, because the caller does not create client spans. */
  fromTraces?: boolean;
  /** Only the caller has a span for these calls, for example because they fail before they reach the callee. */
  onlyCaller?: boolean;
  /** The target consumes messages of the source. */
  messages?: boolean;
  /** The rate in the last day, and the time of the last messages, for a consumer that does not receive them now. */
  usual?: { rate: number; last: number };
  change?: Change;
  average?: Stats;
}

export type ProblemKind = 'errors' | 'latency' | 'traffic';
export interface FiringAlert {
  name: string;
  severity: string;
}
export interface Origin {
  service: Service;
  kind: ProblemKind;
  /** The problem is not in the earlier period. It is undefined without a comparison. */
  isNew?: boolean;
}
/** The facts about a service that are not in the service graph metrics. */
export interface Marks {
  /** The service is a probable cause: it has the problem and its callees do not. */
  origin?: {
    kind: ProblemKind;
    /** The most probable cause has rank 1. Without a rank, there is one cause. */ rank?: number;
  };
  events?: ServiceEvent[];
  alerts?: FiringAlert[];
  /** The calls of clients without spans, when the map does not show these clients as a card. */
  entry?: number;
  /** The service does not match the filters. It calls a service that matches, or a service that matches calls it. */
  context?: boolean;
}

export interface Group {
  id: string;
  title: string;
  label: string;
  /** The kind of the services in a group that is not from a label, for example the databases outside of a cluster. */
  kind?: Kind;
  depth: number;
  parent: string | null;
  groups: string[];
  services: string[];
}

export interface ServiceGraph {
  services: Map<string, Service>;
  calls: Call[];
  groups: Map<string, Group>;
}

export interface CardData extends Stats {
  id: string;
  title: string;
  subtitle: string;
  /** The groups of the card that do not have a box around it, for example "prod-eu / shop". */
  place: string;
  kind: Kind | 'group';
  calledAsDatabase?: boolean;
  device?: Device;
  /** The kind of all services in a closed group. It is "service" for a group with more than one kind. */
  groupKind?: Kind;
  /** The group with a box around the card, or an empty text. */
  parent: string;
  out: number;
  size: number;
  failing: number;
  slow: number;
  level: number;
  words: string;
  change?: Change;
  average?: Stats;
  marks: Marks;
  /** The services in the card. */
  ids: string[];
  /** The names of the services and their groups, for the search. */
  names: string[];
}

export interface EdgeData extends Stats {
  id: string;
  source: string;
  target: string;
  calls: Call[];
  level: number;
  change?: Change;
  average?: Stats;
}

export interface VisibleGraph {
  cards: Map<string, CardData>;
  edges: EdgeData[];
  /** The groups with a box, with their number of services. */
  open: Map<string, number>;
  /** The outer groups that contain the complete map. They do not have a box. */
  onlyOuter: string[];
  /** The cards and the open groups without a line. They are in a grid below the map. */
  loose: string[];
  /** The clients without spans, the browsers, and the mobile apps. They are in their own column before the first column. */
  clients: string[];
  /** The cards in the first and the last column. */
  first: string[];
  last: string[];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Layout {
  key: string;
  boxes: Map<string, Box>;
  routes: Map<string, Array<[number, number]>>;
}
