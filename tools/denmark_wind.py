"""Fetch the modelled wind for the Denmark map from Open-Meteo and write denmark/data/wind.json.

Run by the scheduled GitHub Action (.github/workflows/pages.yml) before each deploy, so the page loads the wind
from this site and visitors make no request to Open-Meteo. Data: Open-Meteo, best-match model, CC BY 4.0.

Weather sites: denmark/data/sites.json (one per turbine cluster). Sea points: the same grid as seaPoints() in
denmark/wind.js. Hours: 2 h before to 3 h after the current hour, so the page can interpolate in time and stays
valid if a scheduled run is late. Exits 0 without writing if Open-Meteo fails, keeping the previous file.
"""
from __future__ import annotations

import json
import math
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "denmark" / "data"
API = "https://api.open-meteo.com/v1/forecast"
SITE_VARS = ["wind_speed_10m", "wind_speed_80m", "wind_speed_120m", "wind_speed_180m", "wind_direction_80m"]
SEA_VARS = ["wind_speed_100m", "wind_direction_100m"]
CHUNK = 50


def sea_points(sites: dict) -> list[tuple[float, float]]:
    """Same rule as seaPoints() in denmark/wind.js."""
    pts = []
    lat = 54.0
    while lat <= 58.01:
        lon = 6.8
        while lon <= 15.8:
            near = any(math.hypot(la - lat, (lo - lon) * 0.56) < 0.25 for la, lo in zip(sites["lat"], sites["lon"]))
            if not near:
                pts.append((lat, lon))
            lon += 0.75
        lat += 0.5
    return pts


def fetch(points: list[tuple[float, float]], variables: list[str]) -> dict:
    parts = []
    for i in range(0, len(points), CHUNK):
        chunk = points[i:i + CHUNK]
        q = urllib.parse.urlencode({
            "latitude": ",".join(f"{p[0]:.4f}" for p in chunk), "longitude": ",".join(f"{p[1]:.4f}" for p in chunk),
            "hourly": ",".join(variables), "models": "best_match", "past_hours": 2, "forecast_hours": 4,
            "wind_speed_unit": "ms", "timezone": "GMT",
        })
        for attempt in range(4):
            try:
                req = urllib.request.Request(f"{API}?{q}", headers={"User-Agent": "personal-site-wind-map"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    res = json.load(r)
                break
            except Exception as e:  # noqa: BLE001 - retry any network error
                if attempt == 3:
                    raise
                print(f"retry after {e}", file=sys.stderr)
                time.sleep(10 * (attempt + 1))
        parts.extend(res if isinstance(res, list) else [res])
    times = [int(datetime.fromisoformat(t + ":00+00:00").timestamp() * 1000) for t in parts[0]["hourly"]["time"]]
    out: dict = {"times": times}
    for v in variables:
        dec = 0 if v.startswith("wind_direction") else 1
        out[v] = [[None if p["hourly"][v][h] is None else round(p["hourly"][v][h], dec) for p in parts]
                  for h in range(len(times))]
    return out


def main() -> int:
    sites = json.loads((DATA / "sites.json").read_text())
    site_pts = list(zip(sites["lat"], sites["lon"]))
    try:
        snap = {
            "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": "Open-Meteo forecast API, best_match model (CC BY 4.0)",
            "sites": fetch(site_pts, SITE_VARS),
            "sea": fetch(sea_points(sites), SEA_VARS),
        }
    except Exception as e:  # noqa: BLE001
        print(f"Open-Meteo failed, keeping the previous wind.json: {e}", file=sys.stderr)
        return 0
    (DATA / "wind.json").write_text(json.dumps(snap, separators=(",", ":")))
    n = len(site_pts) + len(snap["sea"]["wind_speed_100m"][0])
    print(f"wind.json: {n} points, {len(snap['sites']['times'])} hours")
    return 0


if __name__ == "__main__":
    sys.exit(main())
