"""Weather sites: a few hundred points where weather is fetched; every turbine maps to one site.

Offshore: each farm gets its own site(s) (large farms split by k-means so a site spans < ~10 km).
Onshore: capacity-weighted k-means on position. ~100 sites keeps the Open-Meteo history download
within the free daily quota while keeping sites ~20-30 km apart onshore.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

N_ONSHORE = 75
OFFSHORE_MW_PER_SITE = 300


def make_sites(t: pd.DataFrame, seed: int = 0) -> tuple[pd.Series, pd.DataFrame]:
    """Return (site id per turbine, sites table with lat/lon/offshore/area/mw).

    Only needed to re-freeze the layout (data/sites/ is committed), so scikit-learn is imported here."""
    from sklearn.cluster import KMeans
    site = pd.Series(-1, index=t.index)
    rows = []

    def add(idx, offshore):
        sub = t.loc[idx]
        w = sub.kw.values
        rows.append(dict(lat=np.average(sub.lat, weights=w), lon=np.average(sub.lon, weights=w),
                         offshore=offshore, area=sub.area.mode().iloc[0], mw=w.sum() / 1000,
                         turbines=len(sub), farm=sub.farm.iloc[0] if offshore else ""))
        site[idx] = len(rows) - 1

    off = t[t.offshore]
    for farm, sub in off.groupby("farm"):
        k = max(1, int(np.ceil(sub.kw.sum() / 1000 / OFFSHORE_MW_PER_SITE)))
        lab = KMeans(k, n_init=10, random_state=seed).fit_predict(sub[["lat", "lon"]]) if k > 1 else np.zeros(len(sub), int)
        for j in range(k):
            add(sub.index[lab == j], True)

    on = t[~t.offshore]
    xy = np.c_[on.lat, on.lon * np.cos(np.radians(56))]  # roughly equal-distance axes
    lab = KMeans(N_ONSHORE, n_init=10, random_state=seed).fit_predict(xy, sample_weight=on.kw)
    for j in range(N_ONSHORE):
        idx = on.index[lab == j]
        if len(idx):
            add(idx, False)

    sites = pd.DataFrame(rows)
    sites.index.name = "site"
    return site, sites


def max_turbine_distance_km(t: pd.DataFrame, site: pd.Series, sites: pd.DataFrame) -> pd.Series:
    s = sites.loc[site.values]
    dy = (t.lat.values - s.lat.values) * 111.2
    dx = (t.lon.values - s.lon.values) * 111.2 * np.cos(np.radians(t.lat.values))
    return pd.Series(np.hypot(dx, dy), index=t.index)
