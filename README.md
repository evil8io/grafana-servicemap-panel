# Service map panel for Grafana

See which services call each other, which one is failing, and where the problem starts.

![The service map during an incident. The side panel shows the failing service, its alert, and its callers and callees.](https://raw.githubusercontent.com/evil8io/grafana-servicemap-panel/main/src/img/screenshot-map.png)

> This plugin is new and not in the Grafana catalog yet. You can [install it from a release](https://github.com/evil8io/grafana-servicemap-panel/blob/main/docs/setup.md#install-the-plugin).

## What you can do

- **Find the cause.** "Look here first" names the services where errors or slowdowns start. Click one to see it on the map, with new versions, restarts, and firing alerts.
- **Understand your architecture.** See which services, databases, and external systems depend on each other, with live traffic on every connection.
- **See what changed.** Services that got slower or fail more often than before stand out. Errors that are normal for a service do not.
- **Open the details.** Click a service or a line to see its graphs, callers, callees, errors, exceptions with stack traces, slowest operations, and where the time goes.
- **Jump to traces and logs.** Every service and every call links to the matching traces and logs.
- **Keep large systems readable.** Group services by cluster, namespace, or any other label. Open only the groups you need.
- **Focus.** Show one service, namespace, or cluster with its callers and callees, or only the calls with problems.
- **Use a list** when you want to sort services instead of following lines.
- **Share what you see.** The URL contains your view.
- **Ask the Grafana Assistant** to explain a service or the complete map, if you use it.

![The list view, with the services that need attention first.](https://raw.githubusercontent.com/evil8io/grafana-servicemap-panel/main/src/img/screenshot-list.png)

## Get started

You need Grafana 13.2 or later, and service graph metrics from Tempo, Grafana Cloud, Grafana Alloy, or the OpenTelemetry Collector.

- [Requirements and setup](https://github.com/evil8io/grafana-servicemap-panel/blob/main/docs/setup.md)
- [How to read the map](https://github.com/evil8io/grafana-servicemap-panel/blob/main/docs/reading-the-map.md)

Want to try it first? Clone the repository and start the demo shop:

```bash
npm install
npm run build
docker compose up
```

Then open http://localhost:3000.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](https://github.com/evil8io/grafana-servicemap-panel/blob/main/CONTRIBUTING.md).

## License

[Apache-2.0](https://github.com/evil8io/grafana-servicemap-panel/blob/main/LICENSE). Logos come from [Simple Icons](https://simpleicons.org) and [Devicon](https://devicon.dev), and belong to their owners. The plugin contains [elkjs](https://github.com/kieler/elkjs) (EPL-2.0) and [React Flow](https://github.com/xyflow/xyflow) (MIT).
