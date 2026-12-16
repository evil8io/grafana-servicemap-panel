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
    .addSelect({
      path: 'spanSource',
      name: 'Span metrics',
      description: 'The source of the error causes',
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
    .addRadio({
      path: 'direction',
      name: 'Direction',
      category: map,
      defaultValue: 'LR',
      settings: {
        options: [
          { value: 'LR', label: 'Left to right' },
          { value: 'TB', label: 'Top to bottom' },
        ],
      },
    })
    .addNumberInput({
      path: 'collapseAbove',
      name: 'Maximum services with open groups',
      description: 'A map with more services starts with closed groups.',
      category: map,
      defaultValue: 25,
      settings: { min: 0, integer: true },
    })
    .addSelect({
      path: 'compare',
      name: 'Compare with',
      description: 'The map marks services with more errors or a higher latency than in this period.',
      category: values,
      defaultValue: 'previous',
      settings: {
        options: [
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
      description: 'The last minutes show the current state. The average of the time range is in the details.',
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
      description: 'Times the latency of the earlier period',
      category: values,
      defaultValue: 1.5,
      settings: { min: 1 },
      showIf: (o) => o.compare !== 'off',
    })
    .addNumberInput({
      path: 'criticalLatency',
      name: 'Latency, red from',
      description: 'Times the latency of the earlier period',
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
      description: 'Seconds. It applies only to the latency. 0 does not ignore calls.',
      category: values,
      defaultValue: 60,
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
      description: 'The span attributes with the name of a database or an external host, as in the Tempo configuration',
      category: details,
      defaultValue: ['peer.service', 'db.name', 'db.namespace', 'db.system', 'db.system.name', 'server.address'],
      showIf: (o) => !!o.traceDataSource,
    })
    .addStringArray({
      path: 'firstLabels',
      name: 'First labels',
      description: 'Labels at the top of the list in the details of a service',
      category: details,
      defaultValue: [],
    })
    .addRadio({
      path: 'assistant',
      name: 'Explain with AI',
      description:
        'Sends the facts of the panel to the Grafana Assistant. They can contain exception messages and stack traces.',
      category: details,
      defaultValue: 'on',
      settings: {
        options: [
          { value: 'on', label: 'On' },
          { value: 'withoutExceptions', label: 'Without exceptions' },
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
