# vinzentbohland.github.io

Personal website, static HTML, deployed to GitHub Pages by `.github/workflows/pages.yml` (on every push to `main`,
hourly, and by hand). Pages source: Settings > Pages > Source "GitHub Actions".

## Denmark wind turbine map (`/denmark/`)

Built entirely from this repository; nothing depends on another project.

- `denmark/data/*.json` (except `wind.json`): turbines, types, production, removed turbines, reports and history,
  built by the pipeline in `tools/denmark/` from the Danish Energy Agency's turbine register.
  `.github/workflows/denmark-data.yml` downloads the register every Monday (it is released about every two months),
  rebuilds and tests the data, and commits it to `main` when anything changed. It also runs when the curated inputs
  in `tools/denmark/data/` change on `main`, and by hand. See `tools/denmark/README.md`.
- `denmark/data/wind.json`: modelled wind, written by `tools/denmark_wind.py` (Open-Meteo, CC BY 4.0) in the
  hourly workflow run, not committed.
- `denmark/basemap/`: vector tiles from OpenStreetMap via Overture Maps and their fonts; see `tools/basemap/`.
- Tests: `node denmark/test/wind.test.mjs` (also `mesh` and `events`).
