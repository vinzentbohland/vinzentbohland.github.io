# vinzentbohland.github.io

Personal website, static HTML, deployed to GitHub Pages by `.github/workflows/pages.yml` (on every push to `main`,
hourly, and by hand). Pages source: Settings > Pages > Source "GitHub Actions".

## Denmark wind turbine map (`/denmark/`)

A public copy of the local `denmark-wind-map` project. Everything loads from this site:

- `denmark/data/*.json`: register data, refreshed with `python3 tools/denmark_sync.py ~/Claude/denmark-wind-map`
  after a new register release (every two months). The script drops values copied from thewindpower.net, whose
  terms forbid reuse; links to their pages stay. HTML, JS and CSS in `denmark/` are the site's own version and are
  not overwritten by the sync.
- `denmark/data/wind.json`: modelled wind, written by `tools/denmark_wind.py` (Open-Meteo, CC BY 4.0) in the
  hourly workflow run, not committed.
- `denmark/basemap/`: vector tiles from OpenStreetMap via Overture Maps and their fonts; see `tools/basemap/`.
- Tests: `node denmark/test/wind.test.mjs` (also `mesh` and `events`).
