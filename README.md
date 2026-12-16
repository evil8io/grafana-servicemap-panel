# Service map panel for Grafana

A Grafana panel that shows which services call each other, with the throughput, latency, and errors of each service and each relation. It reads the service graph metrics of Grafana Tempo from Prometheus, Mimir, or Grafana Cloud Metrics.

> This plugin is in development. There is no release yet.

## What it does

- Draws services as cards and calls as lines, from left to right or from top to bottom.
- Groups services by any label in your metrics, also nested: for example by cluster, then by namespace.
- Closes the groups of a large map. Click a group to open it, click its title to close it.
- Finds services by the name of the service or its group, filters by label, and hides everything without errors.
- Focuses on one service or one namespace with its callers and callees, one or more steps away. With Tempo, it shows only services from the same traces.
- Compares with an earlier period, and marks new relations, more errors, and higher latency.
- Opens a side panel for a service or a relation, with graphs, error causes, exceptions with stack traces, labels, and links.
- Marks new versions, container restarts, and out-of-memory restarts in the graphs of a service.
- Links to Traces Drilldown, Logs Drilldown, and Explore. The traces of a relation are searched by caller and callee.
- Stores the view in the URL, so you can share it.

## Requirements

- Grafana 13.2 or later.
- A Prometheus-compatible data source with service graph metrics.
- Prometheus 3.11 or later, or a recent Mimir, to ignore long calls in native histograms. Set "Ignore calls longer than" to 0 on an older version.

## Set up the panel

1. Add a panel and select the visualization "Service map".
2. Select the Prometheus data source with the service graph metrics.
3. Select the labels for "Group by", from the outer group to the inner group. The panel suggests labels in its toolbar.
4. Under "Details", select a Tempo data source for traces and exceptions, and a Loki data source for links to logs.

## Metrics

### Service graph metrics (required)

The panel reads these metrics:

| Metric                                        | Used for                                |
| --------------------------------------------- | --------------------------------------- |
| `traces_service_graph_request_total`          | Throughput                              |
| `traces_service_graph_request_failed_total`   | Errors                                  |
| `traces_service_graph_request_server_seconds` | Latency                                 |
| `traces_service_graph_request_client_seconds` | Latency of databases and external hosts |

Native and classic histograms both work. Labels and metrics can have underscores (`service_namespace`) or dots (`service.namespace`).

To group services, the metrics need the label twice: once for the caller (`client_`) and once for the callee (`server_`). Without these labels, the map works but has no groups.

#### Tempo

Add the attributes that you want to group by to `dimensions`, and turn on the prefix:

```yaml
metrics_generator:
  processor:
    service_graphs:
      enable_client_server_prefix: true
      dimensions:
        - service.namespace
        - k8s.cluster.name
        - deployment.environment.name
      peer_attributes:
        - peer.service
        - db.namespace
        - db.system.name
        - server.address
overrides:
  defaults:
    metrics_generator:
      processors: [service-graphs]
```

Add these attributes to the panel option "Peer attributes" too. The panel uses them to find the traces of databases and external hosts. Tempo names a database after `peer.service`, `server.address`, or the database name.

#### Grafana Cloud

Turn on the metrics generation with service graph metrics for your traces. The metrics have the same names as in Tempo. Grafana Support can add dimensions if you want to group by more labels.

#### OpenTelemetry Collector or Grafana Alloy

Use the `servicegraph` connector:

```yaml
connectors:
  servicegraph:
    dimensions: [service.namespace, k8s.cluster.name]
    virtual_node_peer_attributes: [peer.service, db.namespace, db.system.name, server.address]
    metrics_flush_interval: 15s
```

### Span metrics (optional)

With span metrics, the side panel shows the most frequent errors of a service. The panel finds the metrics automatically, or you select the source:

| Source                         | Metric                            |
| ------------------------------ | --------------------------------- |
| Tempo or Grafana Cloud         | `traces_spanmetrics_calls_total`  |
| OpenTelemetry                  | `traces_span_metrics_calls_total` |
| OpenTelemetry, names with dots | `traces.span.metrics.calls`       |

Set "Span metrics namespace" if your metrics have another prefix.

Add `service.namespace`, `error.type`, `http.response.status_code`, and `rpc.grpc.status_code` to the dimensions of your span metrics.

### Labels, versions, and restarts of a service (optional)

The side panel reads these metrics if they exist:

| Metric                                             | Used for                                                                          |
| -------------------------------------------------- | --------------------------------------------------------------------------------- |
| `target_info` or `traces_target_info`              | Labels of the service, for example its team, and new versions (`service.version`) |
| `kube_pod_container_status_restarts_total`         | Container restarts                                                                |
| `kube_pod_container_status_last_terminated_reason` | Out-of-memory restarts                                                            |

The restart metrics come from kube-state-metrics. To find the pods of a service, `target_info` needs `k8s.pod.name` and `k8s.namespace.name`.

"First labels" moves the important labels to the top of the list.

## Traces and logs (optional)

- Exceptions come from the span events in Tempo, not from metrics. The side panel groups the exceptions of the latest 100 traces by type and message.
- A service opens in Traces Drilldown and Logs Drilldown. Without these apps, the links open Explore.
- A relation always opens in Explore, because Traces Drilldown cannot search by caller and callee.
- The link to logs needs the label `service_name` in Loki.

## Good to know

- With a filter, a card shows only the calls that match the filter, not all calls of the service.
- The latency of a combined line is the highest p95 of its relations. A closed group does not show a latency.
- "Ignore calls longer than" applies only to the latency. Throughput and errors still count long calls.
- The comparison doubles the number of queries of the map.
- With classic histograms, the limit for long calls is the next bucket limit.
- A focus with more than one step uses the latest 600 traces of the service. A rare service can be missing. Turn off "Same traces only" to see all possible relations.
- Databases and hosts with a Kubernetes DNS name are in the group of their namespace and in the cluster of their caller.
- The links limit the search to the group of the service, if the traces and logs have the same label.
- Repeated panels share one view, because Grafana gives them the same panel ID.

## Explain with AI (optional)

With the [Grafana Assistant](https://grafana.com/docs/grafana-cloud/platform/grafana-assistant/), the panel has a sparkle button in the toolbar and in the side panel. It opens the Assistant with a question, the facts on the screen, and your data sources. Nothing is sent before you send the question.

The facts can contain exception messages and stack traces. Select "Without exceptions" or "Off" in the panel option "Explain with AI" if you do not want that. A self-managed Grafana needs a connection to a Grafana Cloud stack for the Assistant.

## Links

Add your own links to the side panel with "Links". Use these variables in the title or the URL:

- Service: `${job}`, `${service}`, `${service_namespace}`, and `${labels.<name>}` for each label in the side panel
- Relation: `${client_job}`, `${client}`, `${client_namespace}`, `${server_job}`, `${server}`, `${server_namespace}`

`${job}` is `namespace/name`, or only the name when the service has no namespace.

Example: `/d/my-dashboard?var-job=${job:percentencode}&from=${__from}&to=${__to}`

## Development

The Docker Compose file starts Grafana with the panel, Tempo, Prometheus, an OpenTelemetry Collector, and a generator that sends traces of a demo shop.

```bash
npm install
npm run build
docker compose up
```

Then open http://localhost:3000. `npm run dev` builds again after each change.

```bash
npm run typecheck
npm run lint
npm run test:ci
npm run e2e
```

## License

Apache-2.0. The plugin contains [elkjs](https://github.com/kieler/elkjs) (EPL-2.0) and [React Flow](https://github.com/xyflow/xyflow) (MIT).
