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

/** The services and the addresses to look for in the metrics of the cluster. */
export function candidates(rows: Row[]): { services: KubernetesHost[]; addresses: string[] } {
  const all = rows.map(parse);
  const services = new Map(all.flatMap(({ service }) => (service ? [[keyOf(service), service] as const] : [])));
  return {
    services: [...services.keys()].sort().map((key) => services.get(key)!),
    addresses: [...new Set(all.flatMap(({ address }) => address ?? []))].sort(),
  };
}

/** The services that exist, by "namespace/name" and by their address. */
export type KnownHosts = ReadonlyMap<string, KubernetesHost>;

/** The rows of target_info have the job "namespace/name". The rows of kube_service_info have the address of the service. */
export function knownHosts(jobs: Row[], services: Row[]): KnownHosts {
  const known = new Map<string, KubernetesHost>();
  const shared = new Set<string>();
  const add = (key: string, host: KubernetesHost) => {
    const old = known.get(key);
    // Two clusters can use the same address for different services.
    if (old && keyOf(old) !== keyOf(host)) {
      shared.add(key);
    }
    known.set(key, host);
  };
  jobs.forEach((row) => {
    const [namespace, name] = text(row.job).split('/');
    if (name) {
      add(`${namespace}/${name}`, { namespace, name });
    }
  });
  services.forEach((row) => {
    const host = { namespace: text(row.namespace), name: text(row.service) };
    add(keyOf(host), host);
    if (ADDRESS.test(text(row.cluster_ip))) {
      add(text(row.cluster_ip), host);
    }
  });
  shared.forEach((key) => known.delete(key));
  return known;
}

export function findHost(row: Row, known: KnownHosts): (KubernetesHost & { short: boolean }) | undefined {
  const { service, address, short } = parse(row);
  const host = known.get(address ?? (service ? keyOf(service) : ''));
  return host && { ...host, short: !!short };
}
