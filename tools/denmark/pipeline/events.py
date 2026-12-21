"""Damage, repair and maintenance reports: validate the curated catalogue and tie it to register turbines.

Input  data/events/events.toml   (hand-curated; every entry read in its sources, see the file header)
       build/turbines_history.csv            (register incl. turbines de-registered since 2024)
Output denmark/data/events.json

Checks (any failure stops the export, so a mistake cannot reach the site):
  - schema: required fields, allowed values, dates, coordinates in Denmark, https/http source URLs
  - every GSRN exists in the register and was connected before the event (a turbine cannot be damaged
    before it existed: this catches links to a later replacement)
  - every linked turbine lies within MAX_KM of the place given for the event (catches typos in GSRNs and
    places), and candidate / group turbines lie within 2 * MAX_KM of each other
  - farm events name a farm in the register; their turbines are those connected before the event
  - link type matches the number of turbines (inferred: 1, candidates/group: 2 or more)

Run from tools/denmark: python -m pipeline.events
"""
from __future__ import annotations

import json
import math
import re
import tomllib
from pathlib import Path

import pandas as pd

from pipeline.paths import BUILD, DATA, OUT as WEB
SRC = DATA / "events" / "events.toml"
OUT = WEB / "events.json"

KINDS = {"incident", "repair", "maintenance", "outage"}
COMPONENTS = {"blade", "rotor", "drivetrain", "nacelle", "tower", "foundation", "electrical", "yaw", "brake",
              "grid", "turbine"}
CAUSE = {"established", "reported", "preliminary", "unknown", "none"}
LINKS = {"named", "inferred", "candidates", "group", "farm", "area"}
ACCESS = {"free", "paywall", "partial"}
LANGS = {"da", "en", "de", "sv", "nl"}
REQUIRED = ["id", "date", "kind", "component", "title", "summary", "cause_status", "place", "link"]
OPTIONAL = {"lat", "lon", "end", "date_note", "tags", "cause", "outcome", "injuries", "farm", "farm_share", "gsrn", "link_note",
            "source"}
MAX_KM = 3.0            # linked turbine to event coordinates (onshore / candidates)
DATE = re.compile(r"^\d{4}(-\d{2}(-\d{2})?)?$")


class CatalogueError(ValueError):
    pass


def period_end(d: str) -> pd.Timestamp:
    """Last day of the period a (possibly partial) date stands for."""
    if len(d) == 4:
        return pd.Timestamp(f"{d}-12-31")
    if len(d) == 7:
        return pd.Timestamp(f"{d}-01") + pd.offsets.MonthEnd(0)
    return pd.Timestamp(d)


def period_start(d: str) -> pd.Timestamp:
    """First day of the period a (possibly partial) date stands for."""
    return pd.Timestamp(d + {4: "-01-01", 7: "-01"}.get(len(d), ""))


def km(lat1, lon1, lat2, lon2) -> float:
    dy = (lat2 - lat1) * 111.2
    dx = (lon2 - lon1) * 111.2 * math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot(dx, dy)


def _valid_date(d: str) -> bool:
    if not DATE.match(d):
        return False
    try:
        period_end(d)
    except ValueError:
        return False
    return True


def validate(doc: dict) -> list[dict]:
    errs = []
    events = doc.get("event", [])
    if not _valid_date(str(doc.get("checked", ""))) or len(doc["checked"]) != 10:
        errs.append("top-level 'checked' must be a YYYY-MM-DD date")
    seen = set()
    for e in events:
        eid = e.get("id", "?")
        err = lambda m: errs.append(f"{eid}: {m}")
        for k in REQUIRED:
            if k not in e or e[k] in ("", None):
                err(f"missing {k}")
        for k in e:
            if k not in REQUIRED and k not in OPTIONAL:
                err(f"unknown field {k!r}")
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", eid):
            err("id must be lower-case letters, digits and hyphens")
        if eid in seen:
            err("duplicate id")
        seen.add(eid)
        for k in ("date", "end"):
            if k in e and not _valid_date(str(e[k])):
                err(f"bad {k} {e[k]!r}")
        if "end" in e and _valid_date(str(e["end"])) and _valid_date(str(e.get("date", ""))):
            if period_end(e["end"]) < period_start(e["date"]):
                err("end before date")
        if e.get("kind") not in KINDS:
            err(f"kind must be one of {sorted(KINDS)}")
        if e.get("component") not in COMPONENTS:
            err(f"component must be one of {sorted(COMPONENTS)}")
        if e.get("cause_status") not in CAUSE:
            err(f"cause_status must be one of {sorted(CAUSE)}")
        if e.get("cause_status") not in ("none", None) and not e.get("cause"):
            err("cause text required unless cause_status = none")
        if e.get("kind") == "incident" and e.get("cause_status") == "none":
            err("an incident needs a cause status other than none")
        link = e.get("link")
        has_pos = "lat" in e and "lon" in e
        if ("lat" in e) != ("lon" in e):
            err("give both lat and lon, or neither")
        if has_pos and not (54.4 <= float(e["lat"]) <= 57.9 and 7.0 <= float(e["lon"]) <= 15.3):
            err("coordinates outside Denmark")
        if link == "area" and not has_pos:
            err("link = area needs lat/lon of the place")
        if link == "farm" and has_pos:
            err("a farm event takes the farm's position from the register: no lat/lon")
        if link not in LINKS:
            err(f"link must be one of {sorted(LINKS)}")
        g = e.get("gsrn", [])
        if not isinstance(g, list) or not all(isinstance(x, str) and re.fullmatch(r"\d{18}", x) for x in g):
            err("gsrn must be a list of 18-digit strings")
        elif len(set(g)) != len(g):
            err("duplicate gsrn")
        n = {"named": (1, 1), "inferred": (1, 1), "candidates": (2, 99), "group": (2, 999),
             "farm": (0, 0), "area": (0, 0)}.get(link, (0, 0))
        if isinstance(g, list) and not (n[0] <= len(g) <= n[1]):
            err(f"link {link!r} needs {n[0]}-{n[1]} gsrn, got {len(g)}")
        if (link == "farm") != bool(e.get("farm")):
            err("farm is required for link = farm, and only then")
        if link in ("inferred", "candidates", "group", "area") and not e.get("link_note"):
            err("link_note required: say how the turbine(s) were identified, or why not")
        src = e.get("source", [])
        if not src:
            err("at least one source required")
        for s in src:
            for k in ("url", "publisher", "title", "lang", "access"):
                if not s.get(k):
                    err(f"source missing {k}")
            if not re.match(r"^https?://[^\s]+$", s.get("url", "")):
                err(f"bad url {s.get('url')!r}")
            if s.get("access") not in ACCESS:
                err(f"source access must be one of {sorted(ACCESS)}")
            if s.get("lang") not in LANGS:
                err(f"source lang must be one of {sorted(LANGS)}")
            if "date" in s and (not _valid_date(str(s["date"])) or len(s["date"]) != 10):
                err(f"source date must be YYYY-MM-DD: {s['date']!r}")
    if errs:
        raise CatalogueError("events.toml:\n  " + "\n  ".join(errs))
    return events


def load_register() -> pd.DataFrame:
    t = pd.read_csv(BUILD / "turbines_history.csv", dtype={"gsrn": str, "park_id": str},
                    parse_dates=["connected", "decommissioned"])
    return t.set_index("gsrn")


def resolve(events: list[dict], reg: pd.DataFrame) -> list[dict]:
    """Attach register turbines to each event; raise on any inconsistency."""
    errs = []
    farms = reg[reg.offshore & reg.farm.notna()].groupby("farm")[["lat", "lon"]].mean()
    out = []
    for e in events:
        eid, link = e["id"], e["link"]
        err = lambda m: errs.append(f"{eid}: {m}")
        until = period_end(e["date"])
        if link == "farm":
            if e["farm"] not in farms.index:
                err(f"unknown farm {e['farm']!r} (register farms: {', '.join(farms.index)})")
                continue
            members = reg[(reg.farm == e["farm"]) & reg.offshore & (reg.connected <= until)]
            if members.empty:
                err("no turbine of the farm was connected before the event")
            gsrn = list(members.index)
        else:
            gsrn = list(e.get("gsrn", []))
            for g in gsrn:
                if g not in reg.index:
                    err(f"GSRN {g} is not in the register")
                    continue
                r = reg.loc[g]
                if pd.notna(r.connected) and r.connected > until:
                    err(f"GSRN {g} was connected on {r.connected.date()}, after the event")
                if pd.notna(r.decommissioned) and r.decommissioned < period_start(e["date"]):
                    err(f"GSRN {g} was de-registered on {r.decommissioned.date()}, before the event")
                if "lat" in e and (d := km(e["lat"], e["lon"], r.lat, r.lon)) > MAX_KM:
                    err(f"GSRN {g} is {d:.1f} km from the place given for the event")
            if len(gsrn) > 1:
                pts = reg.loc[[g for g in gsrn if g in reg.index], ["lat", "lon"]]
                spread = max(km(a.lat, a.lon, b.lat, b.lon) for a in pts.itertuples() for b in pts.itertuples())
                if spread > 2 * MAX_KM:
                    err(f"linked turbines are {spread:.1f} km apart: not one site")
        ev = {k: e[k] for k in e if k not in ("source", "gsrn", "lat", "lon")}
        if not gsrn:   # place only: where the sources put it
            ev["lat"], ev["lon"], ev["pos_from"] = float(e["lat"]), float(e["lon"]), "place"
        else:   # at the linked turbines (centroid; the farm's turbines for farm events); a given place only checks them
            pts = reg.loc[[g for g in gsrn if g in reg.index], ["lat", "lon"]]
            ev["lat"], ev["lon"], ev["pos_from"] = pts.lat.mean(), pts.lon.mean(), "turbines"
        ev["lat"], ev["lon"] = round(ev["lat"], 5), round(ev["lon"], 5)
        ev["gsrn"] = gsrn
        ev["removed"] = {g: reg.loc[g, "decommissioned"].strftime("%Y-%m-%d")
                         for g in gsrn if g in reg.index and pd.notna(reg.loc[g, "decommissioned"])}
        ev["sources"] = e["source"]
        out.append(ev)
    if errs:
        raise CatalogueError("events.toml does not match the register:\n  " + "\n  ".join(errs))
    return out


def build() -> dict:
    doc = tomllib.loads(SRC.read_text(encoding="utf-8"))
    events = resolve(validate(doc), load_register())
    events.sort(key=lambda e: (e["date"], e["id"]), reverse=True)
    return {"checked": doc["checked"], "events": events}


def main():
    data = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    ev = data["events"]
    by = pd.Series([e["kind"] for e in ev]).value_counts().to_dict()
    tied = {g for e in ev for g in e["gsrn"]}
    print(f"events.json: {len(ev)} events {by}; {len(tied)} turbines linked; "
          f"{sum(len(e['sources']) for e in ev)} sources")


if __name__ == "__main__":
    main()
