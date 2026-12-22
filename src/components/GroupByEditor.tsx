import React, { useEffect, useState } from 'react';
import { getDefaultTimeRange, StandardEditorProps } from '@grafana/data';
import { MultiCombobox } from '@grafana/ui';
import { findSource, labelNames } from '../data/api';
import { labelTitles, normal } from '../model/names';
import { PREFIX } from '../model/promql';
import { ServiceMapOptions } from '../types';

/** The labels that the metrics have for the caller and for the callee. */
export function GroupByEditor({ value, onChange, context }: StandardEditorProps<string[], unknown, ServiceMapOptions>) {
  const name = context.replaceVariables?.(context.options?.dataSource ?? '') ?? context.options?.dataSource ?? '';
  const [labels, setLabels] = useState<string[]>([]);
  useEffect(() => {
    const source = findSource(name);
    let current = true;
    if (source) {
      labelNames(source, getDefaultTimeRange(), `${PREFIX}_total`).then(
        (list) => {
          const names = new Set(list.map(normal));
          const both = [...names].filter((l) => l.startsWith('client_') && names.has(l.replace('client_', 'server_')));
          if (current) {
            setLabels(both.map((l) => l.slice('client_'.length)).sort());
          }
        },
        () => undefined
      );
    }
    return () => {
      current = false;
    };
  }, [name]);
  const selected = (value ?? []).filter(Boolean).map(normal);
  const all = [...new Set([...selected, ...labels])];
  const title = labelTitles(all);
  return (
    <MultiCombobox
      aria-label="Group by"
      placeholder="Select labels"
      createCustomValue
      options={all.map((l) => ({ value: l, label: title(l), description: l }))}
      value={selected}
      onChange={(list) => onChange(list.map((o) => o.value))}
    />
  );
}
