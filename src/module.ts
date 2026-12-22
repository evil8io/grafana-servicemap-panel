import React from 'react';
import { PanelPlugin, StandardEditorProps } from '@grafana/data';
import { DataSourcePicker } from '@grafana/runtime';
import { GroupByEditor } from './components/GroupByEditor';
import { LinksEditor } from './components/LinksEditor';
import { ServiceMapPanel } from './components/ServiceMapPanel';
import { ServiceMapOptions } from './types';

const picker = (type: string) =>
  function DataSourceEditor({ value, onChange }: StandardEditorProps<string>) {
    return React.createElement(DataSourcePicker, {
      current: value || null,
      type,
      noDefault: true,
      variables: true,
      onChange: (ds) => onChange(ds.uid),
      onClear: () => onChange(''),
    });
  };

export const plugin = new PanelPlugin<ServiceMapOptions>(ServiceMapPanel).setPanelOptions((builder) => {
  const metrics = ['Metrics'];
  const map = ['Map'];
  const values = ['Latency and errors'];
  const details = ['Details'];
  builder
    .addCustomEditor({
      id: 'dataSource',
      path: 'dataSource',
      name: 'Data source',
      description: 'The Prometheus data source with the service graph metrics',
      category: metrics,
      defaultValue: '',
      editor: picker('prometheus'),
    })
    .addTextInput({
      path: 'filter',
      name: 'Query filter',
      description: 'Label matchers for all queries, for example client_deployment_environment="prod"',
      category: metrics,
      defaultValue: '',
    })
    .addTextInput({
      path: 'serviceFilter',
      name: 'Service filter',
      description:
        'Label matchers without client_ or server_. Shows the matching services with their callers and callees, for example team=~"$team"',
      category: metrics,
      defaultValue: '',
    })
    .addSelect({
      path: 'spanSource',
      name: 'Span metrics',
      description: 'Used for the top errors of a service',
      category: metrics,
      defaultValue: 'auto',
      settings: {
        options: [
          { value: 'auto', label: 'Find automatically' },
          { value: 'tempo', label: 'Tempo or Grafana Cloud', description: 'traces_spanmetrics_calls_total' },
          { value: 'otel', label: 'OpenTelemetry', description: 'traces_span_metrics_calls_total' },
          { value: 'otelDots', label: 'OpenTelemetry, names with dots', description: 'traces.span.metrics.calls' },
          { value: 'none', label: 'None' },
        ],
      },
    })
    .addTextInput({
      path: 'spanNamespace',
      name: 'Span metrics namespace',
      description: 'The part of the metric name before "calls". Empty uses the default of the source.',
      category: metrics,
      defaultValue: '',
      showIf: (o) => o.spanSource !== 'none',
    })
    .addCustomEditor({
      id: 'groupBy',
      path: 'groupBy',
      name: 'Group by',
      description: 'The labels of the groups, from the outer group to the inner group',
      category: map,
      defaultValue: ['service_namespace'],
      editor: GroupByEditor,
    })
    .addTextInput({
      path: 'focus',
      name: 'Focus',
      description: 'The service in the focus at the start, as namespace/name. For example a variable: $service',
      category: map,
      defaultValue: '',
    })
    .addNumberInput({
      path: 'focusSteps',
      name: 'Steps around the focus',
      description: '0 shows all callers and callees',
      category: map,
      defaultValue: 0,
      settings: { min: 0, max: 3, integer: true },
      showIf: (o) => !!o.focus,
    })
    .addRadio({
      path: 'causes',
      name: 'Look here first',
      description: 'The buttons above the map with the services where a problem probably starts',
      category: map,
      defaultValue: 'focus',
      settings: {
        options: [
          { value: 'focus', label: 'Follow the focus' },
          { value: 'all', label: 'All services' },
          { value: 'off', label: 'Off' },
        ],
      },
    })
    .addBooleanSwitch({
      path: 'causeLabels',
      name: 'Label the services where a problem starts',
      description: 'For example "Errors start here"',
      category: map,
      defaultValue: true,
    })
    .addRadio({
      path: 'direction',
      name: 'Direction',
      category: map,
      defaultValue: 'auto',
      settings: {
        options: [
          { value: 'auto', label: 'Automatic' },
          { value: 'LR', label: 'Left to right' },
          { value: 'TB', label: 'Top to bottom' },
        ],
      },
    })
    .addBooleanSwitch({
      path: 'logos',
      name: 'Logos',
      description: 'Shows the language, the database, or the cloud provider',
      category: map,
      defaultValue: true,
    })
    .addNumberInput({
      path: 'collapseAbove',
      name: 'Close groups above this number of services',
      description: 'Groups start closed if the map has more services than this',
      category: map,
      defaultValue: 25,
      settings: { min: 0, integer: true },
    })
    .addSelect({
      path: 'compare',
      name: 'Compare with',
      description: 'Highlights services that fail more often or got slower since this period',
      category: values,
      defaultValue: 'auto',
      settings: {
        options: [
          { value: 'auto', label: 'Automatic', description: 'The previous period and 1 day earlier' },
          { value: 'off', label: 'No comparison' },
          { value: 'previous', label: 'Previous period' },
          { value: '1h', label: '1 hour earlier' },
          { value: '1d', label: '1 day earlier' },
          { value: '7d', label: '1 week earlier' },
          { value: 'version', label: 'Before the last new version' },
        ],
      },
    })
    .addRadio({
      path: 'values',
      name: 'Values',
      description: 'The last 5 minutes show what is happening now. The side panel also shows the average.',
      category: values,
      defaultValue: 'recent',
      settings: {
        options: [
          { value: 'recent', label: 'Last 5 minutes' },
          { value: 'average', label: 'Average of the time range' },
        ],
      },
    })
    .addNumberInput({
      path: 'warningLatency',
      name: 'Latency, orange from',
      description: 'Factor compared with the earlier latency, for example 1.5',
      category: values,
      defaultValue: 1.5,
      settings: { min: 1 },
      showIf: (o) => o.compare !== 'off',
    })
    .addNumberInput({
      path: 'criticalLatency',
      name: 'Latency, red from',
      description: 'Factor compared with the earlier latency, for example 1.5',
      category: values,
      defaultValue: 3,
      settings: { min: 1 },
      showIf: (o) => o.compare !== 'off',
    })
    .addRadio({
      path: 'histograms',
      name: 'Histograms',
      category: values,
      defaultValue: 'auto',
      settings: {
        options: [
          { value: 'auto', label: 'Automatic' },
          { value: 'native', label: 'Native' },
          { value: 'classic', label: 'Classic' },
        ],
      },
    })
    .addNumberInput({
      path: 'ignoreLongerThan',
      name: 'Ignore calls longer than',
      description: 'In seconds. Applies to latency only. 0 includes all calls.',
      category: values,
      defaultValue: 60,
      settings: { min: 0 },
    })
    .addNumberInput({
      path: 'minRate',
      name: 'Ignore problems below',
      description:
        'In requests per second. A service with fewer requests is marked only when most of them fail. 0 marks all.',
      category: values,
      defaultValue: 1,
      settings: { min: 0 },
    })
    .addNumberInput({
      path: 'warningErrors',
      name: 'Errors, orange from',
      description: 'Percent',
      category: values,
      defaultValue: 1,
      settings: { min: 0 },
    })
    .addNumberInput({
      path: 'criticalErrors',
      name: 'Errors, red from',
      description: 'Percent',
      category: values,
      defaultValue: 5,
      settings: { min: 0 },
    })
    .addCustomEditor({
      id: 'traceDataSource',
      path: 'traceDataSource',
      name: 'Trace data source',
      description: 'The Tempo data source for the links to traces',
      category: details,
      defaultValue: '',
      editor: picker('tempo'),
    })
    .addCustomEditor({
      id: 'logDataSource',
      path: 'logDataSource',
      name: 'Log data source',
      description: 'The Loki data source for the links to logs',
      category: details,
      defaultValue: '',
      editor: picker('loki'),
    })
    .addStringArray({
      path: 'peerAttributes',
      name: 'Peer attributes',
      description:
        'Span attributes that contain the name of a database or external host. Use the same list as in Tempo.',
      category: details,
      defaultValue: ['peer.service', 'db.name', 'db.namespace', 'db.system', 'db.system.name', 'server.address'],
      showIf: (o) => !!o.traceDataSource,
    })
    .addStringArray({
      path: 'firstLabels',
      name: 'First labels',
      description: 'Labels to show first in the side panel',
      category: details,
      defaultValue: [],
    })
    .addRadio({
      path: 'assistant',
      name: 'Explain with AI',
      description:
        'Adds a button that sends the data on screen to Grafana Assistant. This can include error messages, stack traces, and database queries.',
      category: details,
      defaultValue: 'on',
      settings: {
        options: [
          { value: 'on', label: 'On' },
          { value: 'withoutExceptions', label: 'Without error messages' },
          { value: 'off', label: 'Off' },
        ],
      },
    })
    .addCustomEditor({
      id: 'links',
      path: 'links',
      name: 'Links',
      description:
        'Service: ${job}, ${service}, ${service_namespace}, ${labels.name_of_the_label}. Relation: ${client_job}, ${client}, ${client_namespace}, ${server_job}, ${server}, ${server_namespace}.',
      category: details,
      defaultValue: [],
      editor: LinksEditor,
    });
});
