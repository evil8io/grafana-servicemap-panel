# Service map panel

This repository contains a Grafana panel plugin. Read `.config/AGENTS/instructions.md` before you change the code, and `CONTRIBUTING.md` for the layout of the repository.

- Do not change files in `.config`. `@grafana/create-plugin` manages them.
- Keep the panel independent of one installation: no fixed label names, no names of customers or clusters.
- Label and metric names can have dots or underscores. Use the functions in `src/model/names.ts`.
- Put logic without React in `src/model`, with a test.
- Keep implementation details out of `README.md`. Setup goes in `docs/setup.md`, the meaning of the map in `docs/reading-the-map.md`.
- `README.md` and `src/README.md` have the same text.
