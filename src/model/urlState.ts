import { ServiceMapOptions, View } from '../types';
import { normal } from './names';

export const defaultView = (o: ServiceMapOptions): View => ({
  groupBy: (o.groupBy ?? []).filter(Boolean).map(normal),
  direction: o.direction,
  compare: o.compare,
  filters: [],
  search: '',
  onlyErrors: false,
});

/** Only the values that differ from the panel options are in the URL. */
export function toParam(view: View, defaults: View): string | null {
  const changed = Object.entries(view).filter(
    ([key, value]) => value !== undefined && JSON.stringify(value) !== JSON.stringify(defaults[key as keyof View])
  );
  return changed.length ? JSON.stringify(Object.fromEntries(changed)) : null;
}

const isText = (x: unknown): x is string => typeof x === 'string';

/** A URL is input from outside, so each value needs a check. */
export function fromParam(param: unknown, defaults: View): View {
  let raw: any;
  try {
    raw = isText(param) ? JSON.parse(param) : undefined;
  } catch {
    raw = undefined;
  }
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
  const view = { ...defaults };
  if (Array.isArray(raw.groupBy) && raw.groupBy.every(isText)) {
    view.groupBy = raw.groupBy.map(normal);
  }
  if (raw.direction === 'LR' || raw.direction === 'TB') {
    view.direction = raw.direction;
  }
  if (['off', 'previous', '1h', '1d', '7d'].includes(raw.compare)) {
    view.compare = raw.compare;
  }
  if (Array.isArray(raw.filters)) {
    view.filters = raw.filters
      .filter((f: any) => isText(f?.label) && ['=', '!=', '=~', '!~'].includes(f.operator) && isText(f.value))
      .map((f: any) => ({ label: normal(f.label), operator: f.operator, value: f.value }));
  }
  if (isText(raw.search)) {
    view.search = raw.search;
  }
  view.onlyErrors = raw.onlyErrors === true;
  if (isText(raw.focus?.id)) {
    const steps = Number(raw.focus.steps);
    view.focus = {
      id: raw.focus.id,
      steps: Number.isInteger(steps) && steps >= 0 && steps <= 5 ? steps : 1,
      ...(raw.focus.namespace === true ? { namespace: true } : {}),
      ...(raw.focus.mixed === true ? { mixed: true } : {}),
    };
  }
  if (isText(raw.selected?.service)) {
    view.selected = { service: raw.selected.service };
  } else if (isText(raw.selected?.source) && isText(raw.selected?.target)) {
    view.selected = { source: raw.selected.source, target: raw.selected.target };
  }
  return view;
}
