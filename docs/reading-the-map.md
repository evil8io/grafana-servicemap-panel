# How to read the map

## Colors and marks

| You see                                     | Meaning                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------ |
| Red border and circle                       | At least 5 % errors, or at least 3 times slower than before                          |
| Orange border, triangle, dashed line        | At least 1 % errors, or at least 1.5 times slower than before                        |
| "Errors start here", "Slowdown starts here" | This service has the problem and no service that it calls has it                     |
| Arrow up                                    | More errors or a higher latency than before                                          |
| Tag, circle of arrows, flame, bell          | New version, container restart, out-of-memory restart, firing alert                  |
| Person                                      | Calls from clients that do not send traces, such as browsers without instrumentation |
| Wide line                                   | More calls                                                                           |
| Shade of a group                            | Its level: the outer group is the darkest                                            |

With few requests, a few failed calls look like a problem. So a service with fewer than 1 request per second gets a color only if most of its requests fail: at least 50 %, and at least 20 requests in the last 5 minutes. The last 5 minutes and the average must both reach the limit of 1 request per second. For a small system, set a lower limit in the panel option "Ignore problems below". With 0, the map marks all services.

You can change the limits in the panel options. The question mark on the map opens this legend.

Logos show the programming language of a service, the type of a database, or the cloud provider of a cluster. They need `telemetry.sdk.language` and `cloud.provider` in `target_info`, and `db.system.name` in the span metrics. You can turn them off in the panel options.

## Positions

Calls go from left to right, or from top to bottom. The map uses the direction in which its cards are larger. It selects the direction again when you change the focus, a filter, or "Only problems". You can set a fixed direction under "View".

- Databases and external hosts are in the last column. A database in the open group of its namespace stays in this group.
- An entry point, for example a gateway, is in the first column. Clients without traces are in their own column before it.
- Web pages and mobile apps with traces are in the column of the clients too, because they do not run in the cluster. The card shows "Browser" or "Mobile app", and the group of the service. Give the code of a page another `service.name` than its web server. With the same name, the map shows both as one service in the group.
- With several outer groups, for example two clusters, a service in an outer group stays in the box of that group. Its first or last column is then the first or last column of the box, not of the map.
- A group with one service does not have a box. The card shows the name of the group below the name of the service.
- If one outer group contains the complete map, for example the only cluster, the map does not draw a box for it. The side panel shows its name. The same applies to several levels, for example one environment with one cluster. On a very large map, such a group starts closed. Then it has a box, so that you can close it again.
- Services and groups without a line to another card are below the map, under "No relations on the map". A service in an open group stays in its group if another service of the group has a line. An open outer group moves there only if none of its services has a line.

The metrics do not show which service is an entry point, so the panel uses a rule. An entry point gets calls from clients without traces, it calls at least three services or groups, and it calls at least twice as many as call it. If one entry point calls another, only the caller is in the first column. If two entry points call each other, only the one that calls more services is in the first column. With an equal number, neither of them is.

## Now, average, and before

Cards show the last 5 minutes of the time range. Tooltips and the side panel also show the average of the complete time range and the earlier period. Choose "Average" under "View" to look back at an incident that is over. In a time range of more than an hour, the average is from the last hour.

The errors of a service come from its own spans, if you have span metrics with the status of the span. The errors of a line are the errors that the caller sees. The two can differ: for a caller, a timeout, HTTP 404, and HTTP 409 are also errors. If only the callers see errors, the side panel says so.

The callers of a database measure its errors and latency, also if the database sends spans itself. If only one of several callers has the problem, "start here" marks this caller and not the database. This works only if all callers use the same name for the database.

By default, the map compares with two periods: the period directly before the time range, and the same time one day earlier. The better values of the two are the normal state. So an incident that started a few hours ago does not look normal. The latency of a period in which most calls failed does not count, because failed calls are often fast. Errors count one level less if they did not at least double, if the difference is below 1 percentage point, or if chance explains it. So a service that always has 8 % errors is orange and not red.

If there is no data from one day earlier, the map uses the start of your data instead. The text at the bottom of the map shows the comparison.

After an incident of more than a day, compare with "1 week earlier". "Before the last new version" uses the last new version of any service. Focus on a service to use its own last version.

## Probable causes

The bar above the map answers the question where to look first. It shows at most three services, the most probable cause first. Click a service to open it on the map.

With a focus, the bar shows only causes in the focus: the selected services and all their callers and callees on the map. The panel still looks at all services to decide where a problem starts. If the cause is outside the focus, no service in the focus gets the blame for it. Under "View" or in the panel options, you can show the causes of all services, or turn off the bar and the labels such as "Errors start here".

The panel finds them with fixed rules:

1. It compares each relation with the earlier period and gives it a level: critical, warning, or healthy. A change counts only with at least 3 failed calls, or at least 10 calls for the latency.
2. It keeps only the most important problems. New critical problems come first, then new warnings, then problems that were there before. The called service has to have the problem too, not only one of its callers.
3. It follows the calls down. A service is a probable cause if it has such a problem and does not call another service that has one. If services call each other in a loop, the one with the most failed calls counts.
4. It sorts by level, then by the number of affected calls per second.

A consumer that does not receive messages any more is also a probable cause, if its producer still sends them. Such a consumer often reports its problem only in its logs, for example after it lost the connection to the message broker. The map compares the last 5 minutes with the messages of the last 24 hours, also with a shorter time range. A consumer with less than 10 expected messages does not get this mark. Neither does a consumer with a replacement for the same producer.

This is a starting point and not a proof. The panel only knows the services in your service graph. If a disk is full or DNS fails, it shows the service where the effect starts.

## Slow services

For a slow service, the side panel shows:

- since when it is slow, if most calls are slow or only some, and if more load can be the cause
- "Where the time goes": how long the service waits for each service it calls, and how much time it needs itself. If it calls several services at the same time, the total can be more than 100 %
- "Slowest operations": the slow calls in the latest 100 traces, with their query or route, and how many of them failed
- "What the slow calls have in common": the attributes that are more frequent in the slow calls than in the others, for example one pod, route, version, or customer

"Errors" and "Slowest operations" are open for a service with that problem, and closed for a healthy service. Open one to start its search. Callers without spans do not have these sections. The search reads the last 15 minutes, and a button extends it to the complete time range.

The comparison under "Slowest operations" reads all calls of the same period, not only the latest traces. This needs TraceQL metrics in Tempo. Without them, the comparison is not there.

- It shows at most five attributes. For example, `http.route = /api/tape` with 20 % of the slow calls and 0 % of the others means that this route is a part of the problem, but not all of it.
- An attribute counts only if the difference is at least 10 percentage points and chance does not explain it. A value that is also frequent in the other calls needs a larger difference: with 50 % of the others, it needs at least 75 % of the slow calls.
- "At least" and "at most" mean that Tempo did not count all calls. This occurs for an attribute with more than 50 values. The list then shows a value only if its difference is certain.
- Several attributes can describe the same calls, for example a pod and its node. The list then shows one of them, and its tooltip shows the others.
- Technical IDs, ports, and sizes are not in the list. The attributes that the panel uses to find the calls are not there either.
- It needs at least 30 slow calls and 30 other calls. With fewer calls, chance often makes one value look important. For a service with few requests, search the complete time range.

For a service with traces, "Compare in Traces Drilldown" opens the same kind of comparison for all attributes. Traces Drilldown selects the slow calls itself, so its values can differ.

Databases, message brokers, and external systems usually do not send traces. Their values come from the services that call them. If such a system is slow, the side panel compares its callers: if all of them see the problem, the system itself is the likely cause. If only one does, look at that caller and the network between them. The panel also links to the logs of the callers.

For a message broker, the map shows the messages that the producers send, without a latency. The consumers have their own line from the producer.

## Pods

The section "Pods" in the side panel shows if a service is slow or restarts because of the limits of its pods. It has one entry for each container name. Each value is from the pod with the highest value in the last 5 minutes:

| Value                      | Meaning                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| Memory                     | Share of the memory limit. A container that goes above its limit restarts                     |
| CPU                        | Share of the CPU request. It can be more than 100 %, because a request is not a limit         |
| Throttled by the CPU limit | Share of the CPU periods in which the container had to wait, because it reached its CPU limit |
| Waits for CPU              | Share of the time in which a process of the container waited for a CPU                        |

Without a limit or a request, you see the used amount. Only containers with a CPU limit show if they are throttled. "Waits for CPU" does not have a warning, because there is no official limit for it.

The section is closed for a healthy service, with the highest memory next to the title. It opens, and the list of findings above it gets a line, if a container uses at least 90 % of its memory limit, or if more than 25 % of its CPU periods are throttled. The 25 % is the default of the alert `CPUThrottlingHigh` in kubernetes-mixin. The color of the service on the map does not change.

Databases without spans, hosts, and callers without spans do not have this section, because the panel does not know their pods. For a service with more than 200 pods in one namespace, the panel reads 200 of them, and the running pods come first.

## Proxies without client spans

Tempo adds a line only when the caller creates a client span and the callee creates a server span. Some proxies, for example nginx with its own tracing module, create only a server span. The map then does not have a line from the proxy to the next service.

- The next service shows its requests and errors from the span metrics, without a latency.
- With a focus on the proxy or on the next service, the panel finds the line in the traces of the last 15 minutes. This needs TraceQL metrics in Tempo.

## Filters

Filters and "Only matches" follow the same rule: the map keeps the services that match and their direct callers and callees. Neighbors that do not match have a lighter card. "Only problems" keeps the calls with a problem and the services on both ends. The text at the bottom of the map shows how many services are visible.

With a label filter, the values count only the calls that match the filter.

## Focus

Select a service, a namespace, or another group in the "Focus on" list. The list contains the groups of each "Group by" label. You can also click a service and choose "Focus service" or "Focus namespace". The map then shows all direct and indirect callers and callees. To see less, select only callers or only callees, or fewer steps. If the panel option "Focus" contains a dashboard variable, a new value of the variable also moves the focus.

With a Tempo data source, a focus with more than one step shows only services from the same traces. The toolbar shows how many services it hides, and a click brings them back. The panel reads the latest 600 traces for this, so a rare service can be missing. For a consumer that stopped, it reads the traces of its last messages. For databases and hosts without spans, it uses TraceQL metrics and the option "Peer attributes". Without TraceQL metrics, all hosts of the remaining services stay on the map.

## Good to know

- A line between two closed groups combines several relations. Its latency is the highest p95 of these relations.
- A service with fewer than 10 calls in the last 5 minutes is not marked as slower, because a single call would change the result. With "Average", the limit is 10 calls in the time range.
- "Ignore calls longer than" applies only to the latency. Throughput and errors still count long calls.
- Databases, message brokers, and hosts with a Kubernetes DNS name are in the group of their namespace and in the cluster of their caller. The same applies to a short name such as `postgres` and to the IP address of a Kubernetes Service, if `kube_service_info` contains the service. For a short name, `target_info` is also sufficient. The panel looks only in the cluster of the caller. For this, the map needs groups for a cluster label that the metric also contains. Without these groups, an address stays an address. The same applies to a caller outside Kubernetes.
- A database that has only the name of its type, for example `postgresql`, is in the group of its caller. The spans of the caller then do not contain an address, so two namespaces can use different databases.
- A line can show calls that only the caller sees, for example calls that fail before they reach the callee. Tempo adds this line if the span of the caller contains the name of the callee, for example in `peer.service`. The side panel then says that the caller measured the values, and the traces and errors come from the caller.
- A message broker calls its consumers. The map shows it one time if the consumer uses the name of a service in its own namespace, or a name with the namespace, for example `nats.messaging`.
- Repeated panels share one view, because Grafana gives them the same panel ID.
