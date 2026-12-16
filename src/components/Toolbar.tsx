import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import {
  Button,
  Checkbox,
  Combobox,
  FilterInput,
  IconButton,
  MultiCombobox,
  RadioButtonGroup,
  Tooltip,
  useStyles2,
} from '@grafana/ui';
import { labelValues, Source } from '../data/api';
import { PREFIX } from '../model/promql';
import { Compare, Direction, Filter, Operator, View } from '../types';

const OPERATORS: Operator[] = ['=', '!=', '=~', '!~'];
const COMPARE: Array<{ value: Compare; label: string }> = [
  { value: 'off', label: 'No comparison' },
  { value: 'previous', label: 'Previous period' },
  { value: '1h', label: '1 hour earlier' },
  { value: '1d', label: '1 day earlier' },
  { value: '7d', label: '1 week earlier' },
];
const STEPS = [
  { value: 1, label: '1 step' },
  { value: 2, label: '2 steps' },
  { value: 3, label: '3 steps' },
  { value: 0, label: 'All steps' },
];

interface Props {
  /** A small panel shows only the search. A button shows the other controls. */
  compact: boolean;
  source?: Source;
  range: TimeRange;
  view: View;
  /** The names in the metrics, by their normal form. */
  labels: Map<string, string>;
  focusName?: string;
  /** The traces show which services belong to the same requests. */
  canTrace: boolean;
  /** The button for the Grafana Assistant. */
  explain?: React.ReactNode;
  onChange: (patch: Partial<View>) => void;
  onFind: () => void;
  onOpenAll: () => void;
  onCloseAll: () => void;
}

export function Toolbar({
  compact,
  source,
  range,
  view,
  labels,
  focusName,
  canTrace,
  explain,
  onChange,
  onFind,
  onOpenAll,
  onCloseAll,
}: Props) {
  const s = useStyles2(styles);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(false);
  const names = [...new Set([...view.groupBy, ...labels.keys()])];
  const title = (name: string) => labels.get(name) ?? name;
  const controls = (
    <>
      {view.filters.map((f, i) => (
        <span key={`${i} ${f.label}`} className={s.chip}>
          {title(f.label)} {f.operator} {f.value}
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
        onClick={() => onChange({ onlyErrors: !view.onlyErrors })}
      >
        Only errors
      </Button>
      {view.focus && (
        <span className={s.chip}>
          Focus{view.focus.namespace ? ' on namespace' : ''}: {focusName ?? 'service without calls'}
          <Combobox
            width={14}
            aria-label="Steps around the service"
            options={STEPS}
            value={view.focus.steps}
            onChange={(o) => onChange({ focus: { ...view.focus!, steps: o.value } })}
          />
          {canTrace && view.focus.steps !== 1 && (
            <Tooltip content="Shows only the services that occur in the same traces as the focus">
              <span>
                <Checkbox
                  label="Same traces only"
                  value={!view.focus.mixed}
                  onChange={(e) => {
                    const { mixed, ...rest } = view.focus!;
                    onChange({ focus: e.currentTarget.checked ? rest : { ...rest, mixed: true } });
                  }}
                />
              </span>
            </Tooltip>
          )}
          <IconButton
            name="times"
            size="sm"
            tooltip="Show all services"
            onClick={() => onChange({ focus: undefined })}
          />
        </span>
      )}
      <span className={s.space} />
      <div className={s.group}>
        <span className={s.label}>Group by</span>
        <MultiCombobox
          aria-label="Group by"
          placeholder="Group by"
          width="auto"
          minWidth={24}
          maxWidth={60}
          options={names.map((value) => ({ value, label: title(value) }))}
          value={view.groupBy}
          onChange={(list) => onChange({ groupBy: list.map((o) => o.value) })}
        />
      </div>
      <Combobox
        width={22}
        aria-label="Compare with"
        options={COMPARE}
        value={view.compare}
        onChange={(o) => onChange({ compare: o.value })}
      />
      <RadioButtonGroup<Direction>
        options={[
          { value: 'LR', icon: 'arrow-right', description: 'Left to right', ariaLabel: 'Left to right' },
          { value: 'TB', icon: 'arrow-down', description: 'Top to bottom', ariaLabel: 'Top to bottom' },
        ]}
        value={view.direction}
        onChange={(direction) => onChange({ direction })}
      />
      <Button variant="secondary" fill="text" onClick={onOpenAll}>
        Open all
      </Button>
      <Button variant="secondary" fill="text" onClick={onCloseAll}>
        Close all
      </Button>
      {explain}
    </>
  );
  const reduced = view.filters.length > 0 || view.onlyErrors || !!view.focus;
  return (
    <div className={s.toolbar}>
      <div className={s.search}>
        <FilterInput
          placeholder="Find a service or group"
          aria-label="Find a service or group"
          value={view.search}
          escapeRegex={false}
          onChange={(search) => onChange({ search })}
          onKeyDown={(e) => e.key === 'Enter' && onFind()}
        />
      </div>
      {compact && (
        <Button
          variant={reduced ? 'primary' : 'secondary'}
          icon="sliders-v-alt"
          tooltip="Filters and view"
          aria-label="Filters and view"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        />
      )}
      {!compact && controls}
      {compact && open && <div className={s.popover}>{controls}</div>}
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
          { value: 'service', label: 'service' },
          ...[...labels].map(([value, name]) => ({ value, label: name })),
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
  space: css({ flex: 1 }),
  form: css({ display: 'inline-flex', alignItems: 'center', gap: theme.spacing(0.5) }),
  chip: css({
    display: 'inline-flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    minHeight: 32,
    padding: theme.spacing(0, 1),
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
});
