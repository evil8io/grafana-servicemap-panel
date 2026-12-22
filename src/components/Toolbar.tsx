import React, { useEffect, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Button, Combobox, FilterInput, IconButton, MultiCombobox, RadioButtonGroup, useStyles2 } from '@grafana/ui';
import { labelValues, Source } from '../data/api';
import { labelTitles } from '../model/names';
import { PREFIX } from '../model/promql';
import { FocusChoice } from '../model/scope';
import { Causes, Compare, Direction, Filter, FocusDirection, Operator, Values, View } from '../types';

const OPERATORS: Operator[] = ['=', '!=', '=~', '!~'];
const COMPARE: Array<{ value: Compare; label: string; description?: string }> = [
  { value: 'auto', label: 'Automatic', description: 'The previous period and 1 day earlier' },
  { value: 'off', label: 'No comparison' },
  { value: 'previous', label: 'Previous period' },
  { value: '1h', label: '1 hour earlier' },
  { value: '1d', label: '1 day earlier' },
  { value: '7d', label: '1 week earlier' },
  { value: 'version', label: 'Before the last new version' },
];
const FOCUS: Array<{ value: FocusDirection; label: string }> = [
  { value: 'both', label: 'Callers and callees' },
  { value: 'callers', label: 'Only callers' },
  { value: 'callees', label: 'Only callees' },
];
const STEPS = [
  { value: 0, label: 'All steps' },
  { value: 1, label: '1 step' },
  { value: 2, label: '2 steps' },
  { value: 3, label: '3 steps' },
];

/** The distance between the top of the button "View" and its menu. */
const MENU_OFFSET = 36;

interface Props {
  /** A small panel shows only the search. A button shows the other controls. */
  compact: boolean;
  /** The height of the panel. */
  height: number;
  source?: Source;
  range: TimeRange;
  view: View;
  /** The names in the metrics, by their normal form. */
  labels: Map<string, string>;
  /** The name in the focus that the map does not have. */
  focusName?: string;
  focusChoice?: string;
  focusOptions: FocusChoice[];
  /** The number of services near the focus that are not in the same traces. It is undefined without a search in the traces. */
  hidden?: number;
  /** The number of services that match the search. */
  found: number;
  /** The button for the Grafana Assistant. */
  explain?: React.ReactNode;
  onChange: (patch: Partial<View>) => void;
  onFind: () => void;
  onOpenAll: () => void;
  onCloseAll: () => void;
  /** Opens the groups that contain a service with a problem. */
  onOpenProblems: () => void;
}

export function Toolbar({
  compact,
  height,
  source,
  range,
  view,
  labels,
  focusName,
  focusChoice,
  focusOptions,
  hidden,
  found,
  explain,
  onChange,
  onFind,
  onOpenAll,
  onCloseAll,
  onOpenProblems,
}: Props) {
  const s = useStyles2(styles);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [menuTop, setMenuTop] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) {
      return;
    }
    // The lists of the controls are outside of the menu in the page.
    const close = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (!menuRef.current?.contains(target) && !target.closest('#grafana-portal-container, [role="listbox"]')) {
        setMenu(false);
      }
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menu]);
  const names = [...new Set([...view.groupBy, ...labels.keys()])];
  const title = labelTitles(names);
  const focus = view.focus;
  const settings = (
    <>
      <Field label="Group by">
        <MultiCombobox
          aria-label="Group by"
          placeholder="Group by"
          options={names.map((value) => ({ value, label: title(value), description: labels.get(value) ?? value }))}
          value={view.groupBy}
          onChange={(list) => onChange({ groupBy: list.map((o) => o.value) })}
        />
      </Field>
      <Field label="Groups">
        <div className={s.group}>
          <Button variant="secondary" onClick={onOpenAll}>
            Open all
          </Button>
          <Button variant="secondary" onClick={onCloseAll}>
            Close all
          </Button>
          <Button variant="secondary" onClick={onOpenProblems}>
            Open problems
          </Button>
        </div>
      </Field>
      <Field label="Direction">
        <RadioButtonGroup<Direction>
          fullWidth
          options={[
            { value: 'auto', label: 'Automatic' },
            { value: 'LR', label: 'Right', description: 'Left to right' },
            { value: 'TB', label: 'Down', description: 'Top to bottom' },
          ]}
          value={view.direction}
          onChange={(direction) => onChange({ direction })}
        />
      </Field>
      <Field label="Values">
        <RadioButtonGroup<Values>
          fullWidth
          options={[
            { value: 'recent', label: 'Last 5 minutes' },
            { value: 'average', label: 'Average' },
          ]}
          value={view.values}
          onChange={(values) => onChange({ values })}
        />
      </Field>
      <Field label="Compare with">
        <Combobox
          aria-label="Compare with"
          options={COMPARE}
          value={view.compare}
          onChange={(o) => onChange({ compare: o.value })}
        />
      </Field>
      <Field label="Look here first">
        <RadioButtonGroup<Causes>
          fullWidth
          options={[
            { value: 'focus', label: 'Follow the focus', description: 'Only problems of the services in the focus' },
            { value: 'all', label: 'All services' },
            { value: 'off', label: 'Off' },
          ]}
          value={view.causes}
          onChange={(causes) => onChange({ causes })}
        />
      </Field>
      <Field label='Labels such as "Errors start here"'>
        <RadioButtonGroup<boolean>
          fullWidth
          options={[
            { value: true, label: 'On' },
            { value: false, label: 'Off' },
          ]}
          value={view.causeLabels}
          onChange={(causeLabels) => onChange({ causeLabels })}
        />
      </Field>
    </>
  );
  const filters = (
    <>
      {view.filters.map((f, i) => (
        <span key={`${i} ${f.label}`} className={s.chip}>
          {f.label === 'service' ? 'Service' : title(f.label)} {f.operator} {f.value}
          <IconButton
            name="times"
            size="sm"
            tooltip="Remove the filter"
            onClick={() => onChange({ filters: view.filters.filter((_, k) => k !== i) })}
          />
        </span>
      ))}
      {adding ? (
        <FilterForm
          source={source}
          range={range}
          labels={labels}
          onAdd={(filter) => {
            onChange({ filters: [...view.filters, filter] });
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <Button variant="secondary" icon="plus" onClick={() => setAdding(true)}>
          Filter
        </Button>
      )}
      <Button
        variant={view.onlyErrors ? 'primary' : 'secondary'}
        icon="exclamation-triangle"
        aria-pressed={view.onlyErrors}
        tooltip="Show only calls with errors or calls that got slower"
        onClick={() => onChange({ onlyErrors: !view.onlyErrors })}
      >
        Only problems
      </Button>
      <Combobox
        width={focus ? 32 : 20}
        aria-label="Focus"
        prefixIcon="crosshair"
        placeholder={focusName ?? 'Focus on'}
        options={focusOptions.map(({ groupLabel, ...o }) => ({
          ...o,
          group: groupLabel ? title(groupLabel) : 'Service',
        }))}
        value={focusChoice ?? null}
        onChange={(o) =>
          onChange({
            focus: {
              ...JSON.parse(o.value),
              steps: focus?.steps ?? 0,
              ...(focus?.direction && { direction: focus.direction }),
            },
          })
        }
      />
      {focus && (
        <span className={s.chip}>
          <Combobox
            width={24}
            aria-label="Direction of the focus"
            options={FOCUS}
            value={focus.direction ?? 'both'}
            onChange={(o) => onChange({ focus: { ...focus, direction: o.value } })}
          />
          <Combobox
            width={14}
            aria-label="Steps around the focus"
            options={STEPS}
            value={focus.steps}
            onChange={(o) => onChange({ focus: { ...focus, steps: o.value } })}
          />
          {(hidden !== undefined || focus.mixed) && (
            <Button
              size="sm"
              variant="secondary"
              fill="text"
              disabled={!hidden && !focus.mixed}
              tooltip={
                focus.mixed
                  ? 'Show only the services that appear in the same traces'
                  : hidden
                    ? 'These services are close to the focus but never appear in the same traces. Click to show them.'
                    : 'All services appear in the same traces, so there is nothing to hide'
              }
              onClick={() => {
                const { mixed, ...rest } = focus;
                onChange({ focus: mixed ? rest : { ...rest, mixed: true } });
              }}
            >
              {focus.mixed ? 'Hide unrelated' : hidden ? `${hidden} unrelated hidden` : 'None unrelated'}
            </Button>
          )}
          <IconButton
            name="times"
            size="sm"
            tooltip="Show all services"
            onClick={() => onChange({ focus: undefined })}
          />
        </span>
      )}
    </>
  );
  const searching = !!view.search.trim();
  const reduced = view.filters.length > 0 || view.onlyErrors || !!focus;
  return (
    <div className={s.toolbar}>
      <div className={s.search}>
        <FilterInput
          placeholder="Find a service or group"
          aria-label="Find a service or group"
          value={view.search}
          escapeRegex={false}
          onChange={(search) => onChange({ search, ...(search.trim() ? {} : { searchOnly: false }) })}
          onKeyDown={(e) => e.key === 'Enter' && onFind()}
        />
      </div>
      {searching && (
        <>
          <span className={s.label} aria-live="polite">
            {found === 1 ? '1 match' : `${found} matches`}
          </span>
          <Button
            variant={view.searchOnly ? 'primary' : 'secondary'}
            aria-pressed={view.searchOnly}
            tooltip="Show only the matches and their direct callers and callees"
            onClick={() => onChange({ searchOnly: !view.searchOnly })}
          >
            Only matches
          </Button>
        </>
      )}
      {compact && (
        <Button
          variant={reduced ? 'primary' : 'secondary'}
          icon="filter"
          tooltip="Filters"
          aria-label="Filters"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        />
      )}
      {!compact && filters}
      <div className={s.end}>
        <RadioButtonGroup<View['mode']>
          options={[
            { value: 'map', icon: 'sitemap', description: 'Map', ariaLabel: 'Map' },
            { value: 'list', icon: 'list-ul', description: 'List', ariaLabel: 'List' },
          ]}
          value={view.mode}
          onChange={(mode) => onChange({ mode })}
        />
        <div ref={menuRef} className={s.menuParent}>
          <Button
            variant="secondary"
            icon="sliders-v-alt"
            aria-label="View"
            aria-expanded={menu}
            tooltip={compact ? 'View' : undefined}
            onClick={() => {
              setMenuTop((menuRef.current?.offsetTop ?? 0) + MENU_OFFSET);
              setMenu(!menu);
            }}
          >
            {compact ? undefined : 'View'}
          </Button>
          {menu && (
            <div
              className={s.menu}
              role="dialog"
              style={{ maxHeight: height - menuTop }}
              aria-label="View"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setMenu(false);
                }
              }}
            >
              {settings}
            </div>
          )}
        </div>
        {explain}
      </div>
      {compact && open && <div className={s.popover}>{filters}</div>}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const s = useStyles2(styles);
  return (
    <div className={s.field}>
      <div className={s.label}>{label}</div>
      {children}
    </div>
  );
}

interface FormProps {
  source?: Source;
  range: TimeRange;
  labels: Map<string, string>;
  onAdd: (filter: Filter) => void;
  onCancel: () => void;
}

function FilterForm({ source, range, labels, onAdd, onCancel }: FormProps) {
  const s = useStyles2(styles);
  const title = labelTitles([...labels.keys()]);
  const [label, setLabel] = useState('service');
  const [operator, setOperator] = useState<Operator>('=');
  const load = async (input: string) => {
    if (!source) {
      return [];
    }
    const name = labels.get(label) ?? label;
    const sides = label === 'service' ? ['client', 'server'] : [`client_${name}`, `server_${name}`];
    const lists = await Promise.all(sides.map((l) => labelValues(source, range, `${PREFIX}_total`, l)));
    return [...new Set(lists.flat())]
      .filter((v) => v && v.toLowerCase().includes(input.toLowerCase()))
      .sort()
      .slice(0, 500)
      .map((value) => ({ value, label: value }));
  };
  return (
    <span className={s.form}>
      <Combobox
        width={26}
        aria-label="Label"
        options={[
          { value: 'service', label: 'Service' },
          ...[...labels].map(([value, name]) => ({ value, label: title(value), description: name })),
        ]}
        value={label}
        onChange={(o) => setLabel(o.value)}
      />
      <Combobox
        width={9}
        aria-label="Operator"
        options={OPERATORS.map((value) => ({ value, label: value }))}
        value={operator}
        onChange={(o) => setOperator(o.value)}
      />
      <Combobox<string>
        key={`${label} ${operator.length > 1 && operator !== '!='}`}
        width={28}
        aria-label="Value"
        placeholder="Value"
        // A part of a name is useful only in a regular expression.
        createCustomValue={operator === '=~' || operator === '!~'}
        autoFocus
        options={load}
        value={null}
        onChange={(o) => onAdd({ label, operator, value: o.value })}
      />
      <IconButton name="times" tooltip="Cancel" onClick={onCancel} />
    </span>
  );
}

const styles = (theme: GrafanaTheme2) => ({
  menuParent: css({ position: 'relative' }),
  menu: css({
    position: 'absolute',
    top: MENU_OFFSET,
    right: 0,
    zIndex: 25,
    width: 440,
    maxWidth: '90vw',
    overflow: 'auto',
    display: 'grid',
    gap: theme.spacing(1.5),
    padding: theme.spacing(2),
    background: theme.colors.background.elevated,
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    boxShadow: theme.shadows.z3,
  }),
  field: css({ display: 'grid', gap: theme.spacing(0.5), justifyItems: 'stretch' }),
  popover: css({
    position: 'absolute',
    top: 36,
    left: 0,
    right: 0,
    zIndex: 15,
    maxHeight: 'calc(100% - 40px)',
    overflow: 'auto',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(1),
    background: theme.colors.background.elevated,
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    boxShadow: theme.shadows.z3,
  }),
  toolbar: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    paddingBottom: theme.spacing(1),
    flexWrap: 'wrap',
  }),
  search: css({ flex: '0 1 240px', minWidth: 120 }),
  group: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1) }),
  label: css({
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
    whiteSpace: 'nowrap',
  }),
  // In a narrow panel, these controls move to the next row. The menu needs the space on their left side.
  end: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1), marginLeft: 'auto' }),
  form: css({ display: 'inline-flex', alignItems: 'center', gap: theme.spacing(0.5) }),
  chip: css({
    display: 'inline-flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    minHeight: 32,
    padding: theme.spacing(0, 1),
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
});
