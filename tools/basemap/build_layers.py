"""Build the GeoJSON layers of the Denmark basemap (denmark/basemap/denmark.pmtiles) from Overture Maps.

Overture's base, transportation and divisions themes are OpenStreetMap data (ODbL). The script reads only the
row groups inside the Denmark box straight from Overture's public S3 bucket (no account needed) and writes one
line-delimited GeoJSON file per layer into the current folder. Then run build.sh (tippecanoe) to make the tiles.

    pip install pyarrow shapely
    python3 build_layers.py 2026-12-16.0      # an Overture release from s3://overturemaps-us-west-2/release/
"""
from __future__ import annotations

import json
import sys

import pyarrow.dataset as ds
import pyarrow.fs as fs
from shapely import prepared, wkb
from shapely.geometry import box, mapping

X0, Y0, X1, Y1 = 7.0, 54.3, 15.6, 58.0          # detail: roads, places, forests, towns
OUTER = (3.5, 52.8, 19.0, 59.6)                  # land and large lakes at zoom <= 9, so there is no hard edge
EARTH = box(6.5, 54.0, 16.0, 58.2)               # land at every zoom (the map's maxBounds in denmark/app.js)
BOX = box(X0, Y0, X1, Y1)
S3 = fs.S3FileSystem(anonymous=True, region="us-west-2")
ROAD_Z = {"motorway": 5, "trunk": 6, "primary": 7, "secondary": 9, "tertiary": 11, "rail": 8}
PLACE_Z = {"city": 5, "town": 7, "village": 10, "hamlet": 12}
PLACE_RANK = {"city": 4, "town": 3, "village": 2, "hamlet": 1}


def rows(release, theme, typ, cols, extra=None, outer=False):
    x0, y0, x1, y1 = OUTER if outer else (X0, Y0, X1, Y1)
    clip = box(x0, y0, x1, y1)
    d = ds.dataset(f"overturemaps-us-west-2/release/{release}/theme={theme}/type={typ}", filesystem=S3, format="parquet")
    f = (ds.field("bbox", "xmin") < x1) & (ds.field("bbox", "xmax") > x0) & (ds.field("bbox", "ymin") < y1) & (ds.field("bbox", "ymax") > y0)
    if extra is not None:
        f = f & extra
    for r in d.to_table(columns=cols + ["geometry"], filter=f).to_pylist():
        g = wkb.loads(r["geometry"])
        if not g.intersects(clip):
            continue
        if not clip.contains(g):
            g = g.intersection(clip)
        if not g.is_empty:
            yield r, g


def name(r):
    return (r.get("names") or {}).get("primary")


def write(path, feats):
    n = 0
    with open(path, "w") as o:
        for props, g, minzoom, *maxzoom in feats:
            f = {"type": "Feature", "properties": {k: v for k, v in props.items() if v is not None}, "geometry": mapping(g)}
            if minzoom is not None:
                f["tippecanoe"] = {"minzoom": minzoom}
            if maxzoom:
                f["tippecanoe"] = {"maxzoom": maxzoom[0]}
            o.write(json.dumps(f, separators=(",", ":")) + "\n")
            n += 1
    print(path, n)


def main(release):
    area = [wkb.loads(r["geometry"]) for r in ds.dataset(
        f"overturemaps-us-west-2/release/{release}/theme=divisions/type=division_area", filesystem=S3, format="parquet"
    ).to_table(columns=["class", "geometry"], filter=(ds.field("country") == "DK") & (ds.field("subtype") == "country")).to_pylist()
        if r["class"] == "land"][0]
    dk = prepared.prep(area.buffer(0.01))
    in_dk = lambda g: dk.intersects(g.representative_point())  # noqa: E731
    poly = lambda g: g.geom_type in ("Polygon", "MultiPolygon")  # noqa: E731

    def earth():
        for r, g in rows(release, "base", "land", ["subtype"], ds.field("subtype") == "land", outer=True):
            if not poly(g):
                continue
            inner = g.intersection(EARTH) if g.intersects(EARTH) else None
            if inner is not None and not inner.is_empty and poly(inner):
                yield {}, inner, None
            if not EARTH.contains(g):
                rest = g.difference(EARTH)
                if not rest.is_empty and poly(rest):
                    yield {}, rest, None, 9
    write("earth.geojsonl", earth())
    land = list(rows(release, "base", "land", ["subtype"], ds.field("subtype") == "forest"))
    # forests in Denmark only (keeps the file under 50 MB)
    write("forest.geojsonl", (({"kind": "forest"}, g, None) for r, g in land if r["subtype"] == "forest" and poly(g) and in_dk(g)))
    # water areas: all inside the detail box at every zoom; outside it only lakes above about 1 km², up to zoom 9
    def water():
        for r, g in rows(release, "base", "water", ["subtype", "class"],
                         ds.field("subtype").isin(["lake", "reservoir", "river", "water", "canal"]), outer=True):
            if not poly(g) or r["class"] in ("swimming_pool", "wastewater", "ditch", "drain", "fairway"):
                continue
            props = {"kind": r["subtype"]}
            if BOX.contains(g):
                yield props, g, None
                continue
            if g.intersects(BOX):
                inner = g.intersection(BOX)
                if not inner.is_empty and poly(inner):
                    yield props, inner, None
            if g.area > 1.5e-4:
                rest = g.difference(BOX)
                if not rest.is_empty and poly(rest):
                    yield props, rest, None, 9
    write("water.geojsonl", water())
    write("landuse.geojsonl", (({"kind": "urban" if r["subtype"] == "residential" else "industrial"}, g, None)
                               for r, g in rows(release, "base", "land_use", ["subtype"],
                                                ds.field("subtype").isin(["residential", "developed"])) if in_dk(g)))

    def road(r):
        if r["subtype"] == "rail":
            return "rail" if r["class"] in ("standard_gauge", "unknown", "narrow_gauge") else None
        return r["class"]
    write("roads.geojsonl", (({"kind": road(r), "name": name(r)}, g, ROAD_Z[road(r)])
                             for r, g in rows(release, "transportation", "segment", ["subtype", "class", "names"],
                                              (ds.field("subtype") == "rail") | ds.field("class").isin(list(ROAD_Z)))
                             if road(r) and (road(r) in ("motorway", "trunk", "primary", "rail") or in_dk(g))))
    write("boundaries.geojsonl", (({"kind": r["subtype"]}, g, None)
                                  for r, g in rows(release, "divisions", "division_boundary", ["subtype", "class"])
                                  if r["class"] == "land" and r["subtype"] in ("country", "county")))
    write("places.geojsonl", (({"kind": r["class"], "name": name(r), "rank": PLACE_RANK[r["class"]]}, g, PLACE_Z[r["class"]])
                              for r, g in rows(release, "divisions", "division", ["subtype", "class", "names"],
                                               ds.field("subtype") == "locality")
                              if r["class"] in PLACE_Z and name(r) and g.geom_type == "Point"
                              and (r["class"] in ("city", "town") or in_dk(g))))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "2026-12-16.0")
