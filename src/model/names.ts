/**
 * Some metric stores keep the dots of OpenTelemetry names, for example "service.version". Others contain "service_version".
 * The panel uses the second form in its own data. It finds the name in the metric store for each query.
 */
export const normal = (name: string) => name.replace(/[^a-zA-Z0-9_]/g, '_');

const titleOf = (name: string) => {
  const words = normal(name)
    .split('_')
    .filter(Boolean)
    .map((w) => (w === 'k8s' ? 'Kubernetes' : w));
  const text = (words.length > 1 && words.at(-1) === 'name' ? words.slice(0, -1) : words).join(' ');
  return text ? text[0].toUpperCase() + text.slice(1) : name;
};

/** A readable name for each label, for example "Kubernetes cluster". Two labels with the same readable name keep their name. */
export function labelTitles(labels: string[]): (label: string) => string {
  const count = new Map<string, number>();
  new Set(labels.map(normal)).forEach((l) => count.set(titleOf(l), (count.get(titleOf(l)) ?? 0) + 1));
  return (label) => ((count.get(titleOf(label)) ?? 0) > 1 ? label : titleOf(label));
}

/** PromQL needs quotes around a name with another character than a letter, a digit, or an underscore. */
export const inPromql = (name: string) => (/^[a-zA-Z_]\w*$/.test(name) ? name : JSON.stringify(name));

/** The label names of a metric, by their normal form. */
export type Names = Map<string, string>;
export const namesOf = (labels: string[]): Names => new Map(labels.map((l) => [normal(l), l]));

/** The label as PromQL. A label that the metric does not have stays as it is. */
export const label = (names: Names, name: string) => inPromql(names.get(normal(name)) ?? name);

/** The path of the label values API does not accept dots. Prometheus has an escape form for them. */
export const inPath = (name: string) =>
  /^[a-zA-Z_]\w*$/.test(name)
    ? name
    : `U__${[...name].map((c) => (c === '_' ? '__' : /[a-zA-Z0-9]/.test(c) ? c : `_${c.codePointAt(0)!.toString(16)}_`)).join('')}`;
