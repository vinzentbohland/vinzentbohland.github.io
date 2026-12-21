"""Group offshore turbines into named wind farms."""
from __future__ import annotations

import numpy as np
import pandas as pd

# Approximate farm centres (lat, lon). Used only to attach a name to each turbine cluster.
KNOWN_OFFSHORE = {
    "Thor": (56.35, 7.70),
    "Horns Rev 1": (55.49, 7.84),
    "Horns Rev 2": (55.60, 7.58),
    "Horns Rev 3": (55.70, 7.68),
    "Vesterhav Nord": (56.59, 8.03),
    "Vesterhav Syd": (56.08, 7.95),
    "Anholt": (56.60, 11.21),
    "Kriegers Flak": (55.03, 12.95),
    "Rødsand 2": (54.56, 11.55),
    "Nysted (Rødsand 1)": (54.55, 11.71),
    "Middelgrunden": (55.69, 12.67),
    "Avedøre Holme": (55.60, 12.46),
    "Samsø": (55.72, 10.58),
    "Sprogø": (55.34, 10.96),
    "Tunø Knob": (55.97, 10.35),
    "Rønland": (56.66, 8.22),
    "Nissum Bredning": (56.65, 8.25),
    "Frederikshavn": (57.44, 10.56),
    "Vindeby": (54.97, 11.13),          # 1991-2017, the first offshore farm (removed; for the time slider)
}
MAX_NAME_DIST_KM = 10


def _km(lat1, lon1, lat2, lon2):
    dy = (lat2 - lat1) * 111.2
    dx = (lon2 - lon1) * 111.2 * np.cos(np.radians((lat1 + lat2) / 2))
    return np.hypot(dx, dy)


def _cluster(lat, lon, eps_km=3.0):
    """Single-linkage clustering for turbines without a park id."""
    n = len(lat)
    labels = -np.ones(n, int)
    cur = 0
    for i in range(n):
        if labels[i] >= 0:
            continue
        stack, labels[i] = [i], cur
        while stack:
            j = stack.pop()
            near = np.where((labels < 0) & (_km(lat[j], lon[j], lat, lon) < eps_km))[0]
            labels[near] = cur
            stack.extend(near)
        cur += 1
    return labels


def assign_farms(t: pd.DataFrame) -> tuple[pd.Series, pd.DataFrame]:
    """Return (farm name per turbine, '' for onshore; farm summary table)."""
    off = t[t.offshore].copy()
    group = off.park_id.astype(object)
    nopark = group.isna()
    if nopark.any():
        lab = _cluster(off.lat[nopark].values, off.lon[nopark].values)
        group[nopark] = [f"cluster{l}" for l in lab]
    off["group"] = group

    names = {}
    used_model = {}
    for g, sub in off.groupby("group"):
        clat, clon = sub.lat.mean(), sub.lon.mean()
        d = {n: _km(clat, clon, *ll) for n, ll in KNOWN_OFFSHORE.items()}
        best = min(d, key=d.get)
        # Rønland and Nissum Bredning are ~2 km apart: the 7 MW Siemens turbines are Nissum Bredning.
        if best in ("Rønland", "Nissum Bredning"):
            best = "Nissum Bredning" if sub.kw.max() >= 7000 else "Rønland"
        names[g] = best if d[best] <= MAX_NAME_DIST_KM else f"Offshore {sub.municipality.iloc[0]}"
        used_model[g] = sub.model.mode().iloc[0]

    off["farm"] = off.group.map(names)
    farm = pd.Series("", index=t.index)
    farm[off.index] = off.farm

    summary = (off.groupby("farm").agg(
        turbines=("kw", "size"), mw=("kw", lambda s: s.sum() / 1000),
        lat=("lat", "mean"), lon=("lon", "mean"), area=("area", "first"),
        model=("model", lambda s: s.mode().iloc[0]), hub_m=("hub_m", "median"),
        first_connected=("connected", "min"))
        .sort_values("mw", ascending=False, kind="stable").reset_index())
    return farm, summary
