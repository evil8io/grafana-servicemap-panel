import { ServiceMapOptions } from '../types';
import { normal } from './names';

/** A series of a TraceQL metrics query. */
export interface TraceSeries {
  labels?: Array<{ key: string; value?: Record<string, unknown> }>;
  value?: number;
  samples?: Array<{ value?: number }>;
}

export interface AttributeValue {
  /** The name in TraceQL, for example "span.http.route". */
  attribute: string;
  value: string;
}

/** A value that is more frequent in the slow calls than in the other calls. */
export interface Difference extends AttributeValue {
  /** The part of the slow calls and of the other calls with this value, from 0 to 1. */
  slow: number;
  other: number;
  /** Tempo did not count all calls. The share of the slow calls is then the lowest possible share. */
  atLeast: boolean;
  /** The share of the other calls is then the highest possible share. */
  atMost: boolean;
  /** Other attributes with the same shares, which usually describe the same calls. */
  same: AttributeValue[];
}

/**
 * The number of values that Tempo returns for each attribute. An attribute with more values, for example with many pods or
 * customers, does not have exact shares and is then often not in the result.
 */
export const COMPARED_VALUES = 50;
const MAX_DIFFERENCES = 5;

/**
 * With fewer calls, chance often gives one of the many values a large share. The other calls need the same number, for
 * example when nearly all calls are slow.
 */
const MIN_CALLS = 30;
/** A smaller difference explains less than a tenth of the slow calls. */
const MIN_DIFFERENCE = 0.1;
/**
 * The odds of the value in the slow calls, divided by its odds in the other calls. A value that is also frequent in the
 * other calls does not lead to the cause, so with 50 % of the other calls it needs 75 % of the slow calls.
 */
const MIN_ODDS = 3;
/** In standard errors. It is higher than for a single value, because one comparison contains many values. */
const MIN_SIGNIFICANCE = 4;
/** A few calls can be without one of two attributes that describe the same calls. */
const SAME_SHARE = 0.02;

/** The fields of each span that can lead to a cause. The other ones are IDs, times, or derived from other spans. */
const INTRINSICS: Record<string, string> = {
  name: 'operation',
  status: 'status',
  statusMessage: 'status message',
  rootName: 'first operation of the trace',
  rootServiceName: 'first service of the trace',
};

const SCOPE = /^(resource|span)\./;
const nameOf = (attribute: string) => attribute.replace(SCOPE, '').replaceAll('"', '');
/** The name for the user, for example "http.route". */
export const attributeTitle = (attribute: string) => INTRINSICS[attribute] ?? nameOf(attribute);

/** Numbers that a process or a connection gets by chance. */
const TECHNICAL = /(^|_)(uid|pid|port|thread)(_|$)|(connection|trace|span)_id$/;
/** A long hexadecimal number, for example in a UUID or the ID of a container. */
const MACHINE_ID = /[0-9a-f]{12}/i;
/** Text that a span can have for an attribute without a value. */
const NO_VALUE = new Set(['', 'nil', 'unset']);

function isUseful(attribute: string, value: string, isNumber: boolean): boolean {
  if (NO_VALUE.has(value)) {
    return false;
  }
  const [, scope] = SCOPE.exec(attribute) ?? [];
  if (!scope) {
    return attribute in INTRINSICS;
  }
  const name = normal(nameOf(attribute)).toLowerCase();
  if (TECHNICAL.test(name)) {
    return false;
  }
  // Another number is a measurement, for example a duration or a size.
  if (isNumber) {
    return /_(code|id)$/.test(name);
  }
  // A machine or a container also has a name. The ID of a customer is in the span and can be the only name.
  return !(scope === 'resource' && name.endsWith('_id') && MACHINE_ID.test(value));
}

/** The best names for the same calls. The caller is before its version, because each service has its own versions. */
const FIRST = [
  /^error_type$/,
  /^service_name$/,
  /^service_version$/,
  /image_tags?$/,
  /revision$/,
  /^(http_route|url_template)$/,
  /pod_name$/,
  /^db_(query_|statement$)/,
  /_name$/,
  /^name$/,
];
const LAST = [/_(id|code|address)$/, /^(status|statusMessage|rootName|rootServiceName)$/];

function rank({ attribute, value }: AttributeValue): number {
  const name = normal(nameOf(attribute));
  const [first, last] = [FIRST, LAST].map((list) => list.findIndex((x) => x.test(name)));
  // The same status can be a number and a word, for example 10 and "ABORTED".
  return (first >= 0 ? first : FIRST.length + last + 1) + (/^\d+$/.test(value) ? 0.5 : 0);
}

interface Side {
  counts: Map<string, number>;
  total: number;
}
const newSide = (): Side => ({ counts: new Map(), total: 0 });

/** The attributes in the conditions of a query. */
const conditions = (query: string) => new Set(query.match(/\b(resource|span)\.("[^"]*"|[\w.]+)/g));

/**
 * The values that are clearly more frequent in the slow calls, from the answer to a query with "compare". It is undefined
 * when there are not enough calls.
 */
export function differences(series: TraceSeries[], query: string): Difference[] | undefined {
  const attributes = new Map<string, { slow: Side; other: Side; numbers: Set<string> }>();
  series.forEach((s) => {
    const own = s.labels?.find((l) => !l.key.startsWith('__meta_'));
    const type = String(s.labels?.find((l) => l.key === '__meta_type')?.value?.stringValue ?? '');
    const [kind, content] = Object.entries(own?.value ?? {})[0] ?? [];
    if (!own || !/^(selection|baseline)(_total)?$/.test(type)) {
      return;
    }
    const entry = attributes.get(own.key) ?? { slow: newSide(), other: newSide(), numbers: new Set() };
    attributes.set(own.key, entry);
    const side = type.startsWith('selection') ? entry.slow : entry.other;
    const count = Number(s.value ?? s.samples?.[0]?.value ?? 0);
    if (type.endsWith('_total')) {
      side.total = count;
    } else if (typeof content !== 'object') {
      const value = String(content);
      side.counts.set(value, count);
      if (kind === 'intValue' || kind === 'doubleValue') {
        entry.numbers.add(value);
      }
    }
  });
  // Each span has a name, and the total of another attribute contains only the spans with this attribute.
  const names = attributes.get('name');
  const [slowCalls, otherCalls] = [names?.slow.total ?? 0, names?.other.total ?? 0];
  if (Math.min(slowCalls, otherCalls) < MIN_CALLS) {
    return undefined;
  }

  // Tempo counts an attribute in the conditions twice for a part of the spans, so its shares are wrong.
  const used = conditions(query);
  const found: Difference[] = [];
  attributes.forEach(({ slow, other, numbers }, attribute) => {
    if (used.has(attribute)) {
      return;
    }
    // Tempo can count some attributes one time with the value and one time as "nil".
    const calls = (side: Side, all: number) => Math.max(all, side.total - (side.counts.get('nil') ?? 0));
    const [slowTotal, otherTotal] = [calls(slow, slowCalls), calls(other, otherCalls)];
    // Tempo adds the most frequent values of many parts of the traces. A part does not report its rare values, so each of
    // the calls without a value can belong to each value.
    const missing = (side: Side) =>
      Math.max(0, Math.round(side.total - [...side.counts.values()].reduce((sum, x) => sum + x, 0)));
    const [slowMissing, otherMissing] = [missing(slow), missing(other)];
    slow.counts.forEach((count, value) => {
      const otherCount = Math.min(otherTotal, (other.counts.get(value) ?? 0) + otherMissing);
      const x: Difference = {
        attribute,
        value,
        slow: count / slowTotal,
        other: otherCount / otherTotal,
        atLeast: slowMissing > 0,
        atMost: otherMissing > 0,
        same: [],
      };
      const mean = (count + otherCount) / (slowTotal + otherTotal);
      const error = Math.sqrt(mean * (1 - mean) * (1 / slowTotal + 1 / otherTotal));
      const difference = x.slow - x.other;
      if (
        difference >= MIN_DIFFERENCE &&
        difference > MIN_SIGNIFICANCE * error &&
        x.slow * (1 - x.other) >= MIN_ODDS * x.other * (1 - x.slow) &&
        isUseful(attribute, value, numbers.has(value))
      ) {
        found.push(x);
      }
    });
  });

  // The best name of each group is the first one, so the others are only in its list.
  const rows: Difference[] = [];
  found
    .sort((a, b) => rank(a) - rank(b))
    .forEach((x) => {
      const row = rows.find(
        (r) =>
          Math.abs(r.slow - x.slow) <= SAME_SHARE &&
          Math.abs(r.other - x.other) <= SAME_SHARE &&
          // Two values of one attribute are always different calls.
          ![r, ...r.same].some((y) => y.attribute === x.attribute)
      );
      if (row) {
        row.same.push({ attribute: x.attribute, value: x.value });
      } else {
        rows.push(x);
      }
    });
  return rows.sort((a, b) => b.slow - b.other - (a.slow - a.other)).slice(0, MAX_DIFFERENCES);
}

/**
 * The attributes whose values are names from the code or the infrastructure. Each other attribute can contain data, for
 * example a query or the name of a customer.
 */
const WITHOUT_DATA = new RegExp(
  `^(${[
    'error_type',
    '(\\w+_)?status_code',
    'service_(name|namespace|version|instance_id)',
    'deployment_environment(_name)?',
    'k8s_[a-z]+_name',
    'container_(name|image_name|image_tags?)',
    'host_(name|type|arch)',
    'os_(type|version)',
    'cloud_(provider|platform|region|availability_zone)',
    'vcs_ref_head_(name|revision)',
    'telemetry_(sdk|distro)_(name|language|version)',
    'process_runtime_(name|version)',
    'http_(route|method|request_method)',
    'url_(template|scheme)',
    'network_protocol_(name|version)',
    'rpc_(system|service|method)',
    'db_(system|system_name|operation|operation_name|collection_name|namespace)',
    'messaging_(system|operation|operation_name|operation_type|destination_name|consumer_group_name)',
    '(peer_service|server_address)',
  ].join('|')})$`
);
const isWithoutData = (attribute: string) =>
  SCOPE.test(attribute)
    ? WITHOUT_DATA.test(normal(nameOf(attribute)).toLowerCase())
    : attribute in INTRINSICS && attribute !== 'statusMessage';

/** The differences for the Assistant. Without texts, an attribute that can contain data has an empty value. */
export const withoutTexts = (list: Difference[] | undefined, assistant: ServiceMapOptions['assistant']) =>
  assistant === 'on'
    ? list
    : list?.map(({ attribute, value, same, ...shares }): Difference => {
        const all = [{ attribute, value }, ...same].map((x) => (isWithoutData(x.attribute) ? x : { ...x, value: '' }));
        const first = all.find((x) => x.value) ?? all[0];
        return { ...first, ...shares, same: all.filter((x) => x !== first) };
      });
