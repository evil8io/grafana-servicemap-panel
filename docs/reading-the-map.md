# How to read the map

## Colors and marks

| You see                               | Meaning                                                             |
| ------------------------------------- | ------------------------------------------------------------------- |
| Red border and circle                 | At least 5 % errors, or at least 3 times slower than before         |
| Orange border, triangle, dashed line  | At least 1 % errors, or at least 1.5 times slower than before       |
| "Errors start here", "Slow from here" | This service has the problem and no service that it calls has it    |
| Arrow up                              | More errors or a higher latency than before                         |
| Tag, circle of arrows, flame, bell    | New version, container restart, out-of-memory restart, firing alert |
| Person                                | Calls from clients that do not send traces, such as browsers        |
| Wide line                             | More calls                                                          |

You can change the limits in the panel options. The question mark on the map opens this legend.

## Now, average, and before

Cards show the last 5 minutes of the time range. Tooltips and the side panel also show the average of the complete time range and the earlier period. Choose "Average" under "View" to look back at an incident that is over.

By default, the earlier period is the period directly before the time range. Errors count one level less if they did not at least double, with at least 1 percentage point more. So a service that always has 8 % errors is orange and not red.

If a problem started a long time ago, the previous period contains it too. Compare with "1 day earlier" or "Before the last new version" instead.

## Filters

Filters and "Only matches" follow the same rule: the map keeps the services that match and their direct callers and callees. Neighbors that do not match have a lighter, dashed card. "Only problems" keeps the calls with a problem and the services on both ends. The text at the bottom of the map shows how many services are visible.

With a label filter, the values count only the calls that match the filter.

## Focus

Click a service and choose "Focus service" or "Focus namespace". Then select only callers, only callees, or both, and how many steps to follow.

With a Tempo data source, a focus with more than one step shows only services from the same traces. The toolbar shows how many services it hides, and a click brings them back. The panel reads the latest 600 traces for this, so a rare service can be missing.

## Good to know

- A line between two closed groups combines several relations. Its latency is the highest p95 of these relations.
- A service with fewer than 10 calls in the last 5 minutes is not marked as slower, because a single call would change the result. With "Average", the limit is 10 calls in the time range.
- "Ignore calls longer than" applies only to the latency. Throughput and errors still count long calls.
- Databases and hosts with a Kubernetes DNS name are in the group of their namespace and in the cluster of their caller.
- Repeated panels share one view, because Grafana gives them the same panel ID.
