import { Service, ServiceGraph } from '../types';
import { inSameGroup } from './events';
import { Row } from './graph';
import { byJob, findServices } from './marks';

/** The values of telemetry.sdk.language. */
const LANGUAGES: Record<string, string> = {
  cpp: 'cplusplus',
  dotnet: 'dotnet',
  elixir: 'elixir',
  erlang: 'erlang',
  go: 'go',
  java: 'java',
  nodejs: 'nodedotjs',
  php: 'php',
  python: 'python',
  ruby: 'ruby',
  rust: 'rust',
  swift: 'swift',
  webjs: 'javascript',
};

/** The values of db.system.name and messaging.system, and the usual names of these systems. */
const SYSTEMS: Record<string, string> = {
  cassandra: 'apachecassandra',
  clickhouse: 'clickhouse',
  cockroachdb: 'cockroachlabs',
  couchbase: 'couchbase',
  couchdb: 'apachecouchdb',
  duckdb: 'duckdb',
  elasticsearch: 'elasticsearch',
  etcd: 'etcd',
  hbase: 'apachehbase',
  influxdb: 'influxdb',
  kafka: 'apachekafka',
  mariadb: 'mariadb',
  minio: 'minio',
  mongo: 'mongodb',
  mongodb: 'mongodb',
  mysql: 'mysql',
  nats: 'natsdotio',
  neo4j: 'neo4j',
  opensearch: 'opensearch',
  postgres: 'postgresql',
  postgresql: 'postgresql',
  pulsar: 'apachepulsar',
  rabbitmq: 'rabbitmq',
  redis: 'redis',
  snowflake: 'snowflake',
  solr: 'apachesolr',
  sqlite: 'sqlite',
  trino: 'trino',
};

/** The external systems that a host name contains. */
const HOSTS: Record<string, string> = {
  adyen: 'adyen',
  anthropic: 'anthropic',
  auth0: 'auth0',
  cloudflare: 'cloudflare',
  datadoghq: 'datadog',
  github: 'github',
  gitlab: 'gitlab',
  googleapis: 'googlecloud',
  grafana: 'grafana',
  hubspot: 'hubspot',
  huggingface: 'huggingface',
  klarna: 'klarna',
  okta: 'okta',
  paypal: 'paypal',
  sentry: 'sentry',
  shopify: 'shopify',
  stripe: 'stripe',
  supabase: 'supabase',
  zendesk: 'zendesk',
};

/** The values of cloud.provider. The logos of AWS and Azure do not have a free license, so they are a text. */
const CLOUDS: Record<string, string> = {
  alibaba_cloud: 'alibabacloud',
  aws: 'AWS',
  azure: 'Azure',
  digitalocean: 'digitalocean',
  gcp: 'googlecloud',
  hetzner: 'hetzner',
  ovh: 'ovh',
  scaleway: 'scaleway',
};

const words = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/);
/** A word of the name, for example "redis" in "redis-sessions". */
const byWord = (names: Record<string, string>, text: string) => {
  const found = words(text).find((w) => Object.hasOwn(names, w));
  return found && names[found];
};
const own = (names: Record<string, string>, key: unknown) =>
  typeof key === 'string' && Object.hasOwn(names, key.toLowerCase()) ? names[key.toLowerCase()] : undefined;

/** The logo of each service and each group, by its ID. */
export type Logos = Map<string, string>;

/**
 * @param info The rows of target_info, with the language and the cloud provider of each service.
 * @param systems The rows of the span metrics, with the type of the database of each address.
 */
export function logosOf(graph: ServiceGraph, info: Row[], systems: Row[]): Logos {
  const logos: Logos = new Map();
  // The instrumentation can detect a wrong type for a single call, so the type with the most series is first.
  const types = [...systems].sort((a, b) => Number(b.value) - Number(a.value));
  const jobs = byJob(graph);
  const clouds = new Map<string, Set<string>>();
  info.forEach((row) =>
    findServices(jobs, row).forEach((s) => {
      const language = own(LANGUAGES, row.telemetry_sdk_language);
      if (language && !s.device) {
        logos.set(s.id, language);
      }
      if (typeof row.cloud_provider === 'string' && row.cloud_provider) {
        const provider = row.cloud_provider;
        s.path.forEach((id) => clouds.set(id, (clouds.get(id) ?? new Set<string>()).add(provider)));
      }
    })
  );
  const bySystem = (s: Service) => {
    const names = new Set(s.identities.map((i) => i.name));
    const row = types.find(
      (r) =>
        Object.entries(r).some(([label, value]) => label !== 'system' && names.has(String(value))) &&
        inSameGroup(
          r,
          Object.fromEntries(s.path.map((id) => [graph.groups.get(id)!.label, graph.groups.get(id)!.title]))
        )
    );
    // The type can have a vendor before the name, for example "aws.redshift".
    return row && byWord(SYSTEMS, String(row.system));
  };
  graph.services.forEach((s) => {
    if (s.kind === 'database' || s.kind === 'broker' || s.calledAsDatabase) {
      const logo = bySystem(s) ?? byWord(SYSTEMS, s.name);
      if (logo) {
        logos.set(s.id, logo);
      }
    } else if (s.kind === 'external' || s.kind === 'host') {
      const logo = byWord(HOSTS, s.name) ?? byWord(SYSTEMS, s.name);
      if (logo) {
        logos.set(s.id, logo);
      }
    }
  });
  graph.groups.forEach((g) => {
    if (/cloud_provider/.test(g.label)) {
      const logo = own(CLOUDS, g.title);
      if (logo) {
        logos.set(g.id, logo);
      }
    } else if (/cluster/.test(g.label)) {
      const providers = [...(clouds.get(g.id) ?? [])];
      const logo = providers.length === 1 ? own(CLOUDS, providers[0]) : undefined;
      logos.set(g.id, logo ?? 'kubernetes');
    }
  });
  return logos;
}
