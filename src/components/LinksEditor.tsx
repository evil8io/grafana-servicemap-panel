import React from 'react';
import { StandardEditorProps } from '@grafana/data';
import { Button, Field, Input, RadioButtonGroup, Stack } from '@grafana/ui';
import { LinkOption } from '../types';

export function LinksEditor({ value, onChange }: StandardEditorProps<LinkOption[]>) {
  const links = value ?? [];
  const change = (index: number, patch: Partial<LinkOption>) =>
    onChange(links.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  return (
    <Stack direction="column" gap={2}>
      {links.map((link, i) => (
        <div key={i}>
          <Field label="Title" noMargin>
            <Input value={link.title} onChange={(e) => change(i, { title: e.currentTarget.value })} />
          </Field>
          <Field label="URL" noMargin>
            <Input value={link.url} onChange={(e) => change(i, { url: e.currentTarget.value })} />
          </Field>
          <Stack justifyContent="space-between" alignItems="center">
            <RadioButtonGroup<LinkOption['target']>
              size="sm"
              options={[
                { value: 'service', label: 'Service' },
                { value: 'relation', label: 'Relation' },
              ]}
              value={link.target}
              onChange={(target) => change(i, { target })}
            />
            <Button
              size="sm"
              variant="secondary"
              fill="text"
              icon="trash-alt"
              onClick={() => onChange(links.filter((_, k) => k !== i))}
            >
              Remove
            </Button>
          </Stack>
        </div>
      ))}
      <div>
        <Button
          size="sm"
          variant="secondary"
          icon="plus"
          onClick={() => onChange([...links, { title: '', url: '', target: 'service' }])}
        >
          Add link
        </Button>
      </div>
    </Stack>
  );
}
