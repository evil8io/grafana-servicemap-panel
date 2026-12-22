# Requirements and setup

## Requirements

| You need                                                                 | For                                                       |
| ------------------------------------------------------------------------ | --------------------------------------------------------- |
| Grafana 13.2 or later                                                    | The panel                                                 |
| Prometheus, Mimir, or Grafana Cloud Metrics                              | [Service graph metrics](#service-graph-metrics)           |
| Optional: Tempo or Grafana Cloud Traces                                  | Links to traces, error messages, and a more precise focus |
| Optional: Loki or Grafana Cloud Logs                                     | Links to logs and the number of error logs                |
| Optional: [span metrics](#span-metrics)                                  | The most frequent errors, and the errors by version       |
| Optional: [target and Kubernetes metrics](#versions-restarts-and-alerts) | New versions, restarts, and labels of a service           |
| Optional: [container metrics](#cpu-and-memory-of-the-pods)               | The CPU and memory of the pods of a service               |

To ignore very long calls in native histograms, you need Prometheus 3.11 or later, or a recent Mimir. On an older version, set "Ignore calls longer than" to 0.

## Install the plugin

The plugin is not in the Grafana catalog yet, so it does not have a signature. To install it:

1. Download the zip file of the [latest release](https://github.com/evil8io/grafana-servicemap-panel/releases/latest).
2. Extract it into the plugin directory of Grafana, for example `/var/lib/grafana/plugins`.
3. Allow the plugin in the Grafana configuration:

   ```ini
   [plugins]
   allow_loading_unsigned_plugins = evil8io-servicemap-panel
   ```

4. Restart Grafana.

With the Grafana container image, you can use environment variables instead:

```bash
GF_PLUGINS_PREINSTALL_SYNC=evil8io-servicemap-panel@<version>@https://github.com/evil8io/grafana-servicemap-panel/releases/download/v<version>/evil8io-servicemap-panel-<version>.zip
GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=evil8io-servicemap-panel
```

Grafana Cloud does not load plugins without a signature.

## Set up the panel

1. Add a panel and select the visualization "Service map".
2. Select the Prometheus data source with the service graph metrics.
3. Select the labels for "Group by", from the outer group to the inner group. For example `k8s_cluster_name`, then `service_namespace`.
4. Under "Details", select your Tempo and Loki data sources.

## Use dashboard variables

The options accept dashboard variables. Three options help to use the panel in an existing dashboard:

| Option         | Example                                          | Effect                                                                 |
| -------------- | ------------------------------------------------ | ---------------------------------------------------------------------- |
| Service filter | `team=~"$team", service_namespace=~"$namespace"` | Shows the services that match, with their direct callers and callees   |
| Query filter   | `client_k8s_cluster_name=~"$cluster"`            | Adds the matcher to all queries. Use the prefix `client_` or `server_` |
| Focus          | `$service`, as `namespace/name`                  | Starts with a focus on one service. A user can remove the focus        |

A service filter applies to the caller or the callee. A negative matcher, for example `team!="a"`, applies to both.

## Service graph metrics

The panel reads these metrics:

| Metric                                        | Used for                                |
| --------------------------------------------- | --------------------------------------- |
| `traces_service_graph_request_total`          | Throughput                              |
| `traces_service_graph_request_failed_total`   | Errors                                  |
| `traces_service_graph_request_server_seconds` | Latency                                 |
| `traces_service_graph_request_client_seconds` | Latency of databases and external hosts |

Native and classic histograms both work. Labels and metrics can have underscores (`service_namespace`) or dots (`service.namespace`).

To group services, the metrics need each label twice: once for the caller (`client_`) and once for the callee (`server_`). Without these labels, the map works but has no groups.

### Tempo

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

Add the peer attributes to the panel option "Peer attributes" too. The panel uses them to find the traces of databases and external hosts.

### Grafana Cloud

Turn on the metrics generation with service graph metrics for your traces. Grafana Support can add dimensions if you want to group by more labels.

### OpenTelemetry Collector or Grafana Alloy

Use the `servicegraph` connector:

```yaml
connectors:
  servicegraph:
    dimensions: [service.namespace, k8s.cluster.name]
    virtual_node_peer_attributes: [peer.service, db.namespace, db.system.name, server.address]
    metrics_flush_interval: 15s
```

## Span metrics

The panel finds span metrics automatically. You can also select the source:

| Source                         | Metric                            |
| ------------------------------ | --------------------------------- |
| Tempo or Grafana Cloud         | `traces_spanmetrics_calls_total`  |
| OpenTelemetry                  | `traces_span_metrics_calls_total` |
| OpenTelemetry, names with dots | `traces.span.metrics.calls`       |

Set "Span metrics namespace" if your metrics have another prefix.

Add these dimensions to your span metrics:

- `service.namespace`, and the other attributes that you group by
- `error.type`, `http.response.status_code`, and `rpc.grpc.status_code` for the most frequent errors
- `service.version` for the errors by version
- `db.system.name` and `server.address` for the logos of databases
- `messaging.system` for message brokers, and the peer attributes if they contain the name of the broker

Without `messaging.system`, a message broker shows only the messages that no consumer received. Tempo connects all other messages directly to their consumer.

## Versions, restarts, and alerts

| Metric                                             | Used for                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `target_info` or `traces_target_info`              | New versions (`service.version`), browsers, mobile apps, and the labels of a service |
| `kube_service_info`                                | The namespace of a host with a short name or an IP address                           |
| `kube_pod_container_status_restarts_total`         | Container restarts                                                                   |
| `kube_pod_container_status_last_terminated_reason` | Out-of-memory restarts                                                               |
| `ALERTS`                                           | Firing alerts                                                                        |

The metrics with `kube_` come from kube-state-metrics. To find the pods of a service, `target_info` needs `k8s.pod.name` and `k8s.namespace.name`.

The panel shows a service without callers as a browser or a mobile app if `target_info` has one of these values:

| Attribute                | Value                         | Shown as   |
| ------------------------ | ----------------------------- | ---------- |
| `os.name`                | `Android`, `iOS`, or `iPadOS` | Mobile app |
| `telemetry.sdk.language` | `dart`                        | Mobile app |
| `telemetry.sdk.language` | `webjs`                       | Browser    |

The OpenTelemetry SDKs for browsers and Android set these values, and so does Grafana Faro for browsers and Flutter. For iOS, install the resource extension of the OpenTelemetry SDK for Swift.

Prometheus and Mimir write `ALERTS` for their own alert rules. An alert belongs to a service if one of these labels has the name of the service:

- `service_name`, `service`, or `server`
- `job`, as `namespace/name`

If the alert also has `service_namespace` or a label that you group by, that label has to match too.

## CPU and memory of the pods

| Metric                                                                                    | Used for                                                            |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `container_memory_working_set_bytes`                                                      | Memory. Without it, the side panel does not have the section "Pods" |
| `container_cpu_usage_seconds_total`                                                       | CPU                                                                 |
| `container_cpu_cfs_throttled_periods_total` and `container_cpu_cfs_periods_total`         | Throttled CPU periods                                               |
| `container_pressure_cpu_waiting_seconds_total`                                            | The time that a container waits for CPU                             |
| `kube_pod_container_resource_limits` and `kube_pod_container_resource_requests`           | The limits and requests                                             |
| `kube_pod_init_container_resource_limits` and `kube_pod_init_container_resource_requests` | The limits and requests of sidecars that are init containers        |

The metrics with `container_` come from cAdvisor, which is part of the kubelet. The kubelet has the metric with `pressure` by default since Kubernetes 1.34, on nodes with cgroup v2 and pressure stall information in the Linux kernel.

The metrics with `kube_` come from kube-state-metrics. The panel shows "no limit" and "no request" only if `kube_pod_container_status_restarts_total` contains the pods. Without this metric, you see only the used amounts.

The panel finds the pods in `target_info`, as for the restarts. If you have more than one cluster, these metrics need the cluster label that you group by. Otherwise, the panel cannot separate pods with the same name and namespace in two clusters.

## Traces

- The errors under "Top errors" come from the span metrics. Open a row to find the failed requests with the same error type and status code. The row "No error attribute" needs Tempo 2.10 or later for this.
- Error messages come from the exceptions and the status messages of the spans in Tempo. The side panel groups the errors of the latest 100 traces by type and message. For a database, it shows the errors of the calls to the database.
- The slowest operations also come from Tempo. The text of a database query is visible if the spans have `db.query.text` or `db.statement`.
- A service opens in Traces Drilldown. A relation opens in Explore, because Traces Drilldown cannot search by caller and callee.
- Links search only in the group of the service, if the traces have the same attributes as the metrics.
- The links and the searches ask for the latest traces. This needs Tempo 2.8 or later. The editor in Explore can show a warning for `nestedSetParent`, but Tempo accepts it.

## Logs

- Loki needs the label `service_name`. Databases and hosts without traces have a link only if Loki has logs for their name.
- The number of error logs uses the detected level of Loki.
- "Trace logs" opens the logs of all services in one trace. It finds the trace ID in the text of the logs and in the structured metadata `trace_id`.
- A link that opens Explore parses the logs as JSON and logfmt, like Logs Drilldown does.

## Links to your own tools

Add links to the side panel with the option "Links". Use these variables in the title or the URL:

- Service: `${job}`, `${service}`, `${service_namespace}`, and `${labels.<name>}` for each label in the side panel
- Relation: `${client_job}`, `${client}`, `${client_namespace}`, `${server_job}`, `${server}`, `${server_namespace}`

`${job}` is `namespace/name`, or only the name if the service has no namespace.

Example: `/d/my-dashboard?var-job=${job:percentencode}&from=${__from}&to=${__to}`

## Grafana Assistant

If your Grafana has the [Grafana Assistant](https://grafana.com/docs/grafana-cloud/platform/grafana-assistant/), the toolbar and the side panel have a button with a sparkle. It opens the Assistant with a question, the facts on your screen, and your data sources. Nothing is sent before you send the question.

The facts can contain error messages, stack traces, database queries, and attributes of slow calls, for example a route or the ID of a customer. In the option "Explain with AI", "Without error messages" removes the messages, the stack traces, and the queries. For an attribute that can contain data, it sends only the name. "Off" removes the button. A self-managed Grafana needs a connection to a Grafana Cloud stack for the Assistant.

## Large systems

The map and the list read only metrics. The load depends on the number of relations and not on the number of requests.

- Groups start closed if the map has many services. Change the limit with "Close groups above this number of services".
- Use "Query filter" to read only a part of the metrics, for example `client_deployment_environment_name="prod"`.
- Averages are from at most one hour, also in a longer time range.
- The panel keeps the earlier values and the label names for 5 minutes. Other values are new at each refresh.
- Set "Compare with" to "No comparison" and "Values" to "Average of the time range" to send fewer queries. "Automatic" compares with two periods.

Searches in traces and logs can read much data in a system with many requests:

- The panel searches traces only when you open the details of a service or a relation, or focus on services.
- It searches for error messages and slow calls by itself only if the metrics show errors or a slowdown. For a healthy service, open "Errors" or "Slowest operations" in the side panel.
- A search covers the last 15 minutes of the time range. Click "Search the complete time range" for more.
- The panel keeps the result of a search for 5 minutes.
