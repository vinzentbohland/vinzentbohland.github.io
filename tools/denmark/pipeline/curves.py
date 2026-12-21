"""Power curves: exact matches from windpowerlib, otherwise a generic curve from specific power.

All curves are normalised (P / P_rated) on a common wind-speed grid V (m/s) at standard air
density (1.225 kg/m³). Density correction is applied later in the model.

Generic curve: below rated power, P/P_rated = rho * Cp(v) * v³ / (2 * SP), where SP is specific
power in W/m². So a turbine with SP_t behaves like a library turbine with SP_i at wind speed
v' = v * (SP_i / SP_t)^(1/3). We rescale the k library curves closest in SP this way and average
them, weighted by closeness.
"""
from __future__ import annotations

import warnings

import numpy as np
import pandas as pd

V = np.round(np.arange(0, 30.01, 0.25), 2)
CUT_OUT = 25.0
K_NEAREST = 5


def specific_power(kw, rotor_m):
    return np.asarray(kw) * 1000 / (np.pi * (np.asarray(rotor_m) / 2) ** 2)


def load_library() -> pd.DataFrame:
    """windpowerlib (OpenEnergy database) turbines with a power curve, normalised on V."""
    from windpowerlib import WindTurbine, data as wt

    types = wt.get_turbine_types(print_out=False)
    rows = []
    for _, t in types[types.has_power_curve].iterrows():
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            wtb = WindTurbine(turbine_type=t.turbine_type, hub_height=100)
        pc = wtb.power_curve.sort_values("wind_speed")
        # Some curves stop early (e.g. at 16.5 m/s) while still at rated power: hold the last
        # value up to cut-out instead of treating the missing range as zero output.
        last = pc.value.iloc[-1]
        right = last if last >= 0.95 * wtb.nominal_power else 0
        p = np.interp(V, pc.wind_speed, pc.value, left=0, right=right) / wtb.nominal_power
        p[V >= CUT_OUT] = 0
        rows.append(dict(
            name=t.turbine_type, family=_lib_family(t.manufacturer),
            kw=wtb.nominal_power / 1000, rotor_m=wtb.rotor_diameter,
            curve=np.clip(p, 0, 1),
        ))
    lib = pd.DataFrame(rows)
    lib["sp"] = specific_power(lib.kw, lib.rotor_m)
    return lib


def _lib_family(m: str) -> str:
    m = m.lower()
    for key, fam in [("siemens", "Siemens"), ("vestas", "Vestas"), ("nordex", "Nordex"), ("enercon", "Enercon")]:
        if key in m:
            return fam
    return "Other"


def generic_neighbours(sp: float, pool: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    """Positions (in pool) of the K_NEAREST library curves closest in specific power, and their weights."""
    d = np.abs(np.log(pool.sp.values / sp))
    idx = np.argsort(d, kind="stable")[:K_NEAREST]   # stable: exact ties (same specific power) break the same way on every machine
    return idx, 1 / (d[idx] + 0.02)


def generic_curve(sp: float, lib: pd.DataFrame, exclude: pd.Series | None = None) -> np.ndarray:
    pool = lib if exclude is None else lib[~exclude]
    idx, w = generic_neighbours(sp, pool)
    curves = []
    for i in idx:
        scale = (pool.sp.values[i] / sp) ** (1 / 3)
        c = np.interp(np.minimum(V * scale, CUT_OUT - 0.25), V, pool.curve.values[i])  # scale shape, not cut-out
        curves.append(c)
    p = np.average(curves, axis=0, weights=w)
    p[(V >= CUT_OUT) | (V < 2.5)] = 0
    return np.clip(p, 0, 1)


def find_exact(fam: str, kw: float, rotor: float, lib: pd.DataFrame) -> int | None:
    """Library row index of the same turbine (same family, rotor ±2 m, rating ±10%), else None."""
    m = lib[(lib.family == fam) & (abs(lib.rotor_m - rotor) <= 2) & (abs(lib.kw - kw) / kw <= 0.10)]
    if m.empty:
        return None
    return int((abs(m.kw - kw) / kw + abs(m.rotor_m - rotor) / rotor).idxmin())


def assign_curves(turbines: pd.DataFrame, lib: pd.DataFrame, sp_step: float = 5.0):
    """Return (curve_index per turbine, list of curve dicts)."""
    curves: list[dict] = []
    key_to_idx: dict = {}

    def add(key, meta, curve):
        if key not in key_to_idx:
            key_to_idx[key] = len(curves)
            curves.append({**meta, "p": np.round(curve, 4).tolist()})
        return key_to_idx[key]

    out = []
    for t in turbines.itertuples():
        j = find_exact(t.family, t.kw, t.rotor_m, lib)
        if j is not None:
            row = lib.loc[j]
            out.append(add(("lib", row["name"]), {"source": "windpowerlib", "name": row["name"]}, row.curve))
        else:
            sp = round(specific_power(t.kw, t.rotor_m) / sp_step) * sp_step
            out.append(add(("gen", sp), {"source": "generic", "name": f"generic SP{int(sp)}", "sp": sp},
                           generic_curve(sp, lib)))
    return np.array(out), curves


# ------------------------------------------------------------------------------------------
# Validation of the generic method: leave-one-out against the library's real curves
# ------------------------------------------------------------------------------------------
def weibull_pdf(v, mean, k=2.0):
    from math import gamma
    c = mean / gamma(1 + 1 / k)
    return (k / c) * (v / c) ** (k - 1) * np.exp(-(v / c) ** k)


def capacity_factor(curve, mean_wind):
    w = weibull_pdf(V, mean_wind)
    return float(np.trapezoid(curve * w, V) / np.trapezoid(w, V))


def naive_cubic(sp, cut_in=3.5, rated=13.0):
    p = np.clip((V**3 - cut_in**3) / (rated**3 - cut_in**3), 0, 1)
    p[(V < cut_in) | (V >= CUT_OUT)] = 0
    return p


def validate_generic(lib: pd.DataFrame) -> pd.DataFrame:
    """For each library turbine, rebuild its curve without it (and without siblings of the same
    family and rotor) and compare. Also compares the v0 prototype's naive cubic curve."""
    rows = []
    band = (V >= 3) & (V <= 25)
    for i, r in lib.iterrows():
        excl = (lib.family == r.family) & (abs(lib.rotor_m - r.rotor_m) <= 2)
        g = generic_curve(r.sp, lib, exclude=excl)
        n = naive_cubic(r.sp)
        rows.append(dict(
            name=r["name"], sp=round(r.sp),
            rmse_generic=np.sqrt(np.mean((g[band] - r.curve[band]) ** 2)),
            rmse_naive=np.sqrt(np.mean((n[band] - r.curve[band]) ** 2)),
            **{f"cf{m}_true": capacity_factor(r.curve, m) for m in (7, 9.5)},
            **{f"cf{m}_generic": capacity_factor(g, m) for m in (7, 9.5)},
            **{f"cf{m}_naive": capacity_factor(n, m) for m in (7, 9.5)},
        ))
    return pd.DataFrame(rows)
