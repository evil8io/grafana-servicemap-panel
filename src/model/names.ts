/**
 * Some metric stores keep the dots of OpenTelemetry names, for example "service.version". Others contain "service_version".
 * The panel uses the second form in its own data. It finds the name in the metric store for each query.
 */
export const normal = (name: string) => name.replace(/[^a-zA-Z0-9_]/g, '_');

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
