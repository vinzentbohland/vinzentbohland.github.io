# Denmark basemap

`denmark/basemap/denmark.pmtiles` holds the vector tiles behind the Denmark wind map (zoom 4 to 12, overzoomed by
MapLibre up to 17.5). It is built from OpenStreetMap data as published by Overture Maps, so the site needs no tile
server and visitors load nothing from other hosts.

Layers: `earth` (land), `water` (lakes, rivers, canals), `landcover` (forest, Denmark only), `landuse` (urban and
industrial, Denmark only), `roads` (motorway to tertiary, rail; outside Denmark only motorway, trunk, primary and
rail), `boundaries` (country, municipalities), `places` (cities, towns, villages, hamlets). The style lives in
`denmark/basemap.js`; glyphs (Noto Sans, OFL) in `denmark/basemap/fonts/` come from protomaps/basemaps-assets.

Rebuild (about 5 minutes):

```sh
pip install pyarrow shapely
mkdir /tmp/dk && cd /tmp/dk
python3 /path/to/tools/basemap/build_layers.py 2026-12-16.0   # Overture release
sh /path/to/tools/basemap/build.sh                            # needs tippecanoe and tile-join
cp denmark.pmtiles /path/to/denmark/basemap/
```

Keep the file under 50 MiB (GitHub warns above that and refuses files above 100 MiB). Licence: ODbL, "© OpenStreetMap contributors, Overture Maps Foundation" in the map.
