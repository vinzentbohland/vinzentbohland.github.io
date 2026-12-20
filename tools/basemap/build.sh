#!/bin/sh
# Make denmark/basemap/denmark.pmtiles from the layers written by build_layers.py (run it first, same folder).
# Needs tippecanoe (https://github.com/felt/tippecanoe). Zoom 4-12; MapLibre overzooms to 17.5.
# Keep the result under 50 MiB (GitHub warns above 50 MiB and refuses files above 100 MiB).
set -e
T=tippecanoe
$T -q -f -P -o earth.mbtiles -Z4 -z12 -l earth earth.geojsonl --no-tile-size-limit
$T -q -f -P -o water.mbtiles -Z5 -z12 -l water water.geojsonl --drop-densest-as-needed --drop-smallest-as-needed
$T -q -f -P -o landcover.mbtiles -Z8 -z12 -l landcover forest.geojsonl -S 6 --drop-densest-as-needed --drop-smallest-as-needed
$T -q -f -P -o landuse.mbtiles -Z9 -z12 -l landuse landuse.geojsonl -S 2 --drop-densest-as-needed
$T -q -f -P -o roads.mbtiles -Z5 -z12 -l roads roads.geojsonl --drop-densest-as-needed
$T -q -f -P -o small.mbtiles -Z5 -z12 -L'{"file":"boundaries.geojsonl","layer":"boundaries","minzoom":6}' \
  -L'{"file":"places.geojsonl","layer":"places"}' -r1 --no-tile-size-limit
tile-join -q -f --no-tile-size-limit -n "Denmark basemap" -A "© OpenStreetMap contributors, Overture Maps Foundation" \
  -o denmark.pmtiles earth.mbtiles water.mbtiles landcover.mbtiles landuse.mbtiles roads.mbtiles small.mbtiles
ls -l denmark.pmtiles
