import { GroupState, ServiceMapOptions, View } from '../types';
import { normal } from './names';

const NO_GROUPS: GroupState = { open: [], closed: [] };

export const defaultView = (o: ServiceMapOptions, job = ''): View => ({
  groupBy: (o.groupBy ?? []).filter(Boolean).map(normal),
  direction: o.direction ?? 'auto',
  compare: o.compare ?? 'auto',
  values: o.values ?? 'recent',
  mode: 'map',
  filters: [],
  search: '',
  searchOnly: false,
  onlyErrors: false,
  causes: o.causes ?? 'focus',
  causeLabels: o.causeLabels ?? true,
  groups: NO_GROUPS,
  ...(job ? { focus: { job, steps: o.focusSteps ?? 0 } } : {}),
});

/** Only the values that differ from the panel options are in the URL. */
export function toParam(view: View, defaults: View): string | null {
  const changed = Object.entries(view).filter(
    ([key, value]) =>
      value !== undefined &&
      // Null removes a value of the options, so it is not necessary without such a value.
      !(value === null && !defaults[key as keyof View]) &&
      JSON.stringify(value) !== JSON.stringify(defaults[key as keyof View])
  );
  return changed.length ? JSON.stringify(Object.fromEntries(changed)) : null;
}

const isText = (x: unknown): x is string => typeof x === 'string';
const isPaths = (x: unknown): x is string[][] =>
  Array.isArray(x) && x.every((path) => Array.isArray(path) && path.every(isText));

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
  if (['auto', 'LR', 'TB'].includes(raw.direction)) {
    view.direction = raw.direction;
  }
  if (['auto', 'off', 'previous', '1h', '1d', '7d', 'version'].includes(raw.compare)) {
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
  if (raw.values === 'recent' || raw.values === 'average') {
    view.values = raw.values;
  }
  view.mode = raw.mode === 'list' ? 'list' : 'map';
  view.searchOnly = raw.searchOnly === true;
  view.onlyErrors = raw.onlyErrors === true;
  if (['focus', 'all', 'off'].includes(raw.causes)) {
    view.causes = raw.causes;
  }
  if (typeof raw.causeLabels === 'boolean') {
    view.causeLabels = raw.causeLabels;
  }
  if (raw.groups && typeof raw.groups === 'object') {
    view.groups = {
      ...(typeof raw.groups.all === 'boolean' ? { all: raw.groups.all } : {}),
      open: isPaths(raw.groups.open) ? raw.groups.open : [],
      closed: isPaths(raw.groups.closed) ? raw.groups.closed : [],
    };
  }
  if (raw.focus === null) {
    view.focus = null;
  } else if (isText(raw.focus?.id) || isText(raw.focus?.job) || isPaths([raw.focus?.group])) {
    const steps = Number(raw.focus.steps);
    view.focus = {
      ...(isText(raw.focus.id)
        ? { id: raw.focus.id }
        : isText(raw.focus.job)
          ? { job: raw.focus.job }
          : { group: raw.focus.group, ...(isText(raw.focus.groupLabel) ? { groupLabel: raw.focus.groupLabel } : {}) }),
      steps: Number.isInteger(steps) && steps >= 0 && steps <= 5 ? steps : 0,
      ...(['callers', 'callees'].includes(raw.focus.direction) ? { direction: raw.focus.direction } : {}),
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
