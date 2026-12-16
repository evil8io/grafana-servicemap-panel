export type Direction = 'TB' | 'LR';
export type Histograms = 'auto' | 'native' | 'classic';
export type SpanSource = 'auto' | 'none' | 'tempo' | 'otel' | 'otelDots';
export type Compare = 'off' | 'previous' | '1h' | '1d' | '7d';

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
  histograms: Histograms;
  spanSource: SpanSource;
  spanNamespace: string;
  groupBy: string[];
  direction: Direction;
  collapseAbove: number;
  compare: Compare;
  ignoreLongerThan: number;
  warningErrors: number;
  criticalErrors: number;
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
  filters: Filter[];
  search: string;
  onlyErrors: boolean;
  /**
   * With "namespace", the focus is on all services in the namespace of the service. With "mixed", the focus also contains
   * services that are never in the same trace.
   */
  focus?: { id: string; steps: number; namespace?: boolean; mixed?: boolean };
  selected?: Selection;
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
}

export interface Change {
  isNew: boolean;
  errors: boolean;
  latency: boolean;
  earlier?: Stats;
}

/** The labels of one side of a relation in the metrics. */
export interface Identity {
  name: string;
  labels: Record<string, string>;
}

export interface Service extends Stats {
  id: string;
  name: string;
  namespace: string;
  kind: Kind;
  out: number;
  path: string[];
  identities: Identity[];
  change?: Change;
}

export interface Call extends Stats {
  source: string;
  target: string;
  change?: Change;
}

export interface Group {
  id: string;
  title: string;
  label: string;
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
  kind: Kind | 'group';
  parent: string;
  out: number;
  size: number;
  failing: number;
  level: number;
  words: string;
  change?: Change;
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
}

export interface VisibleGraph {
  cards: Map<string, CardData>;
  edges: EdgeData[];
  open: Map<string, number>;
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
