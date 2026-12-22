# Contributing

## Start the demo

The Docker Compose file starts Grafana with the panel, Tempo, Prometheus, Loki, an OpenTelemetry Collector, and a generator that sends traces of a demo shop. You need Node.js 24.5 or later.

```bash
npm install
npm run dev
```

`npm run dev` builds the panel again after each change. Start the demo in a second terminal and open http://localhost:3000:

```bash
docker compose up
```

The demo shop has problems on purpose: failing payments, a service that gets new versions, and containers that restart. Some spans are incomplete on purpose: a consumer starts its own trace, and a database client does not send an address. `EXTRA_SERVICES=200 docker compose up` adds services to test a large map.

## Check your change

```bash
npm run typecheck
npm run lint
npm run test:ci
npm run e2e # needs the running demo
```

## Find your way

| Directory         | Content                                                                     |
| ----------------- | --------------------------------------------------------------------------- |
| `src/model/`      | Queries, the service graph, filters, and links. No React, covered by tests  |
| `src/data/`       | Requests to Grafana and the hooks that load the data                        |
| `src/components/` | The map, the list, the side panel, and the toolbar                          |
| `src/layout.ts`   | The positions of the cards and lines, calculated by elkjs in a web worker   |
| `demo/`           | The demo shop and the configuration of its collector, Tempo, and Prometheus |
| `provisioning/`   | The data sources and the dashboard of the demo                              |
| `.config/`        | Build configuration from `@grafana/create-plugin`. Do not change it by hand |

Both README files have the same text. Grafana shows `src/README.md` in the plugin catalog.

## Release

Use a [conventional commit](https://www.conventionalcommits.org/) title for your pull request, for example `fix: keep the selection after a refresh`. After a merge, release-please updates the release pull request. The merge of that pull request creates the release with the plugin as a zip file.
