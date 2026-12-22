import { Row } from './graph';

/** A host on the map that is a service in Kubernetes. */
export interface KubernetesHost {
  name: string;
  namespace: string;
}

const text = (x: Row[string]) => (x === null || x === undefined ? '' : String(x));
const NAME = '[a-z0-9](?:[-a-z0-9]*[a-z0-9])?';
const SHORT = new RegExp(`^${NAME}$`);
const WITH_NAMESPACE = new RegExp(`^(${NAME})\\.(${NAME})$`);
const ADDRESS = /^(?:(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?|([0-9a-f]*:[0-9a-f:]*:[0-9a-f]*))$/i;
export const isAddress = (host: string) => ADDRESS.test(host);
const keyOf = ({ namespace, name }: KubernetesHost) => `${namespace}/${name}`;

/** What the text of a host can mean. Only the metrics of the cluster show if the service exists. */
function parse(row: Row): { service?: KubernetesHost; address?: string; short?: boolean } {
  const server = text(row.server);
  if (text(row.server_service_namespace)) {
    return {};
  }
  const address = server.match(ADDRESS);
  if (address) {
    return { address: address[1] ?? address[2] };
  }
  const full = server.match(WITH_NAMESPACE);
  if (full) {
    return { service: { name: full[1], namespace: full[2] } };
  }
  // In Kubernetes, a name without a namespace belongs to a service in the namespace of the caller.
  const namespace = text(row.client_service_namespace);
  return namespace && SHORT.test(server) ? { service: { name: server, namespace }, short: true } : {};
}

/** The name that Tempo gives to a caller without spans and without a name. */
export const UNKNOWN_CALLER = 'user';

/** The row with the caller as the callee. A caller without spans, for example a message broker, then has the same lookup. */
export const swapSides = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).map(([label, value]) => [
      label.replace(/^(client|server)(?=_|$)/, (side) => (side === 'client' ? 'server' : 'client')),
      value,
    ])
  );

/**
 * The values of db.system.name and of the older db.system in the OpenTelemetry conventions. Tempo uses the value as the
 * name of a database when the client does not send an address.
 */
const DATABASE_SYSTEMS = new Set(
  (
    'actian.ingres aws.dynamodb aws.redshift azure.cosmosdb cassandra clickhouse cockroachdb couchbase couchdb derby ' +
    'elasticsearch firebirdsql gcp.spanner geode h2database hbase hive hsqldb ibm.db2 ibm.informix ibm.netezza influxdb ' +
    'instantdb intersystems.cache mariadb memcached microsoft.sql_server mongodb mysql neo4j opensearch oracle.db ' +
    'other_sql postgresql redis sap.hana sap.maxdb softwareag.adabas sqlite teradata trino ' +
    'adabas cosmosdb db2 dynamodb firebird h2 hanadb informix ingres intersystems_cache maxdb mssql netezza oracle ' +
    'redshift spanner sybase vertica'
  ).split(' ')
);

/** The values of messaging.system. Tempo uses the value as the name of a broker that calls a consumer. */
const MESSAGING_SYSTEMS = new Set(
  'activemq aws.sns aws_sqs eventgrid eventhubs gcp_pubsub jms kafka nats pulsar rabbitmq rocketmq servicebus'.split(
    ' '
  )
);
export const isMessagingSystem = (name: string) => MESSAGING_SYSTEMS.has(name);

/** Different databases can have only the name of their system. The namespace of the caller separates them. */
export function unnamedDatabase(row: Row): (KubernetesHost & { short: boolean }) | undefined {
  const [name, namespace] = [text(row.server), text(row.client_service_namespace)];
  return namespace && DATABASE_SYSTEMS.has(name) ? { name, namespace, short: true } : undefined;
}

/** The services and the addresses to look for in the metrics of the cluster. */
export function candidates(rows: Row[]): { services: KubernetesHost[]; addresses: string[] } {
  const callers = rows.filter((row) => text(row.client) !== UNKNOWN_CALLER).map(swapSides);
  const all = [...rows, ...callers].map(parse);
  const services = new Map(all.flatMap(({ service }) => (service ? [[keyOf(service), service] as const] : [])));
  return {
    services: [...services.keys()].sort().map((key) => services.get(key)!),
    addresses: [...new Set(all.flatMap(({ address }) => address ?? []))].sort(),
  };
}

/** The services in one metric. The keys contain the location, because two clusters can use the same names and addresses. */
export interface KnownHosts {
  /** The labels with the location that exist in the metric, for example the name of the cluster. */
  location: string[];
  byKey: ReadonlyMap<string, KubernetesHost>;
}

const placed = (location: Array<Row[string]>, key: string) => JSON.stringify([...location.map(text), key]);

function collect(location: string[], found: Array<{ row: Row; keys: string[]; host: KubernetesHost }>): KnownHosts {
  const byKey = new Map<string, KubernetesHost>();
  const shared = new Set<string>();
  found.forEach(({ row, keys, host }) =>
    keys.forEach((x) => {
      const key = placed(
        location.map((l) => row[l]),
        x
      );
      const old = byKey.get(key);
      // Without the location, one address can belong to different services. Then the map shows the address.
      if (old && keyOf(old) !== keyOf(host)) {
        shared.add(key);
      }
      byKey.set(key, host);
    })
  );
  shared.forEach((key) => byKey.delete(key));
  return { location, byKey };
}

/** The rows of target_info have the job "namespace/name". */
export const hostsOfJobs = (rows: Row[], location: string[]) =>
  collect(
    location,
    rows.flatMap((row) => {
      const [namespace, name] = text(row.job).split('/');
      return name ? [{ row, keys: [`${namespace}/${name}`], host: { namespace, name } }] : [];
    })
  );

/** The rows of kube_service_info also have the address of the service. */
export const hostsOfServices = (rows: Row[], location: string[]) =>
  collect(
    location,
    rows.map((row) => {
      const host = { namespace: text(row.namespace), name: text(row.service) };
      const address = text(row.cluster_ip);
      return { row, keys: [keyOf(host), ...(ADDRESS.test(address) ? [address] : [])], host };
    })
  );

/** A service of the cluster of the caller. */
export function findHost(row: Row, metrics: KnownHosts[]): (KubernetesHost & { short: boolean }) | undefined {
  const { service, address, short } = parse(row);
  const key = address ?? (service && keyOf(service));
  if (!key) {
    return undefined;
  }
  const host = metrics
    // A caller outside Kubernetes can use the same address for another host, so an address needs a caller in a cluster.
    .filter(({ location }) => !address || location.some((l) => l.includes('cluster') && text(row[`client_${l}`])))
    .map(({ location, byKey }) =>
      byKey.get(
        placed(
          location.map((l) => row[`client_${l}`]),
          key
        )
      )
    )
    .find(Boolean);
  return host && { ...host, short: !!short };
}
