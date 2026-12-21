"""Fleet used for historical modelling: all turbines incl. recently decommissioned, mapped to sites.

The site layout is FROZEN in data/sites/ (committed to git): weather history is downloaded per
site, so re-clustering would silently pair turbines with weather from elsewhere. Turbines that
are not in the frozen mapping (e.g. after a register update) go to the nearest existing site of
the same kind (their own farm's sites for offshore turbines).
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline.sites import make_sites

from pipeline.paths import BUILD, DATA
SITES = DATA / "sites"


def freeze_sites(t: pd.DataFrame) -> None:
    site, sites = make_sites(t)
    SITES.mkdir(parents=True, exist_ok=True)
    sites.to_csv(SITES / "sites.csv")
    pd.DataFrame({"gsrn": t.gsrn, "site": site.values}).drop_duplicates("gsrn").to_csv(SITES / "turbine_sites.csv", index=False)


def assign_sites(t: pd.DataFrame, sites: pd.DataFrame, mapping: pd.DataFrame) -> pd.Series:
    site = t.gsrn.map(mapping.set_index("gsrn").site)
    for i in t.index[site.isna()]:
        r = t.loc[i]
        cand = sites[sites.offshore == r.offshore]
        if r.offshore and (cand.farm == r.farm).any():
            cand = cand[cand.farm == r.farm]
        dist = np.hypot(cand.lat - r.lat, (cand.lon - r.lon) * np.cos(np.radians(r.lat)))
        site[i] = dist.idxmin()
    return site.astype(int)


@lru_cache
def load_fleet():
    t = pd.read_csv(BUILD / "turbines_history.csv", dtype={"gsrn": str}, parse_dates=["connected", "decommissioned"])
    t["farm"] = t.farm.fillna("")
    if not (SITES / "sites.csv").exists():
        freeze_sites(t)
    sites = pd.read_csv(SITES / "sites.csv", index_col="site")
    sites["farm"] = sites.farm.fillna("")
    mapping = pd.read_csv(SITES / "turbine_sites.csv", dtype={"gsrn": str})
    t["site"] = assign_sites(t, sites, mapping).values
    pc = json.loads((BUILD / "power_curves_history.json").read_text())
    curves = np.array([c["p"] for c in pc["curves"]])
    return t, sites, np.array(pc["wind_speed"]), curves
