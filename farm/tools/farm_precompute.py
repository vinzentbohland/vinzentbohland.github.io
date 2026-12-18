"""Precompute everything the Farm page shows (FLORIS 4.7, GCH, IEA 15 MW, ROWP regular layout).

Writes farm/data/farm.json (layout, wind rose, AEP, wake-steering row) and farm/data/map.bin
(per-turbine wake inputs for the hub-height maps). Needs /tmp/farm_steer_*.npz from
farm_steer_opt.py for the farm-wide wake steering results.

Run from anywhere:  python3 farm/tools/farm_precompute.py
"""
import glob, json, os, sys
import numpy as np
from scipy.stats import weibull_min
from farm_common import *
from floris.optimization.yaw_optimization.yaw_optimizer_sr import YawOptimizationSR
import contextlib, io, logging
logging.disable(logging.INFO)

OUT = os.path.join(HERE, "..", "data")
os.makedirs(OUT, exist_ok=True)
HOURS = 8760.0
x, y, bx, by, centre = load_layout()
NT = len(x)
res = load_resource()
alpha = res["shear"]["alpha"]
href = res["shear"]["h_ref"]
A_hub = np.array(res["weibull_a"]["data"]) * (HH / href) ** alpha   # power-law shear to 150 m
k_sec = np.array(res["weibull_k"]["data"])
f_sec = np.array(res["sector_probability"]["data"]); f_sec = f_sec / f_sec.sum()
sec_dir = np.array(res["wind_direction"])


def run_record(fm, wd, ws, yaw=None):
    fm.set(wind_directions=wd, wind_speeds=ws, turbulence_intensities=ti_of_ws(ws))
    fm.set(yaw_angles=np.zeros((len(wd), NT_cur(fm))) if yaw is None else yaw)
    fm.run()
    P = fm.get_turbine_powers() / 1e3
    r = record_turbines(fm, *fm.get_turbine_layout()[:2])
    return r, P


def NT_cur(fm):
    return len(fm.layout_x)


fm = make_model(x, y)

# ------------------------------------------------------------------ 1. hub-height maps
MAP_WS = [6.0, 9.0, 12.0]
MAP_WD = np.arange(0, 360, 1.0)
blocks = []          # (name, int16 array)
map_meta = {"wd": MAP_WD.tolist(), "ws": MAP_WS, "ti": [round(float(ti_of_ws(w)), 4) for w in MAP_WS],
            "fields": ["ct", "ti", "yaw", "eff", "P"], "scale": [1e4, 1e4, 100, 100, 1]}


def pack(r, P):
    a = np.stack([np.round(r["ct"] * 1e4), np.round(r["ti"] * 1e4), np.round(r["yaw"] * 100),
                  np.round(r["eff"] * 100), np.round(P)], axis=1)   # (nF, 5, NT)
    assert np.abs(a).max() < 32767
    return a.astype("<i2")


farm_eff = {}
for w in MAP_WS:
    wd = MAP_WD; ws = np.full(len(wd), w)
    r, P = run_record(fm, wd, ws)
    fm.run_no_wake(); P0 = fm.get_turbine_powers().sum(1) / 1e3
    blocks.append(("base_%g" % w, pack(r, P)))
    farm_eff["%g" % w] = np.round(P.sum(1) / P0, 4).tolist()
    map_meta.setdefault("P_free", []).append(round(float(P0[0] / NT), 1))   # kW, one turbine in free stream
    print("map", w, "farm efficiency min %.3f max %.3f" % (min(farm_eff["%g" % w]), max(farm_eff["%g" % w])))
map_meta["farm_eff"] = farm_eff

# ------------------------------------------------------------------ farm-wide steering results
steer = sorted(glob.glob(os.environ.get("STEER_GLOB", "/tmp/farm_steer_*.npz")))
S = {k: np.concatenate([np.load(f)[k] for f in steer]) for k in ("wd", "ws", "yaw", "p0", "p1")}
print("steering cases", len(S["wd"]))


def steer_yaw(wd, ws):
    """Optimal yaw for (wd, ws) from the 5 deg x 1 m/s optimisation; zero where not optimised."""
    out = np.zeros((len(wd), NT))
    key = {(round(a, 3), round(b, 3)): i for i, (a, b) in enumerate(zip(S["wd"], S["ws"]))}
    for j, (a, b) in enumerate(zip(wd, ws)):
        i = key.get((round(a % 360, 3), round(b, 3)))
        if i is not None:
            out[j] = S["yaw"][i]
    return out


STEER_MAP_WS = [6.0, 9.0]
STEER_WD = np.arange(0, 360, 5.0)
for w in STEER_MAP_WS:
    ws = np.full(len(STEER_WD), w)
    r, P = run_record(fm, STEER_WD, ws, steer_yaw(STEER_WD, ws))
    blocks.append(("steer_%g" % w, pack(r, P)))
map_meta["steer"] = {"wd": STEER_WD.tolist(), "ws": STEER_MAP_WS}

# ------------------------------------------------------------------ 2. AEP from the wind rose
def rose_bins(dstep):
    """Direction bins (centres every dstep deg), each 30 deg sector spread uniformly; speed bins
    3..25 m/s (1 m/s wide), Weibull of the sector the bin centre falls in."""
    wd_c = np.arange(0, 360, dstep)
    ws_c = np.arange(3, 26, 1.0)
    freq = np.zeros((len(wd_c), len(ws_c)))
    for i, d in enumerate(wd_c):
        # fraction of this direction bin lying in each sector
        lo, hi = d - dstep / 2, d + dstep / 2
        for s, c in enumerate(sec_dir):
            for sh in (-360, 0, 360):
                a, b = max(lo, c - 15 + sh), min(hi, c + 15 + sh)
                if b > a:
                    w = f_sec[s] * (b - a) / 30.0
                    cdf = weibull_min.cdf([ws_c - 0.5, ws_c + 0.5], k_sec[s], scale=A_hub[s])
                    pr = cdf[1] - cdf[0]
                    pr[0] = weibull_min.cdf(3.5, k_sec[s], scale=A_hub[s])   # everything below 3.5 -> 3 m/s bin (no power)
                    pr[-1] = weibull_min.cdf(25.5, k_sec[s], scale=A_hub[s]) - weibull_min.cdf(24.5, k_sec[s], scale=A_hub[s])
                    freq[i] += w * pr
    return wd_c, ws_c, freq


def aep_eval(dstep, yaw_fn=None):
    wd_c, ws_c, freq = rose_bins(dstep)
    wd, ws = [a.ravel() for a in np.meshgrid(wd_c, ws_c, indexing="ij")]
    fm.set(wind_directions=wd, wind_speeds=ws, turbulence_intensities=ti_of_ws(ws))
    fm.set(yaw_angles=np.zeros((len(wd), NT)) if yaw_fn is None else yaw_fn(wd, ws))
    fm.run(); P = fm.get_turbine_powers().reshape(len(wd_c), len(ws_c), NT) / 1e6   # MW
    fm.run_no_wake(); P0 = fm.get_turbine_powers().reshape(len(wd_c), len(ws_c), NT) / 1e6
    return wd_c, ws_c, freq, P, P0


def cached(name, fn):
    """Cache the slow baseline evaluations between runs (delete /tmp/farm_cache_* to refresh)."""
    p = f"/tmp/farm_cache_{name}.npz"
    if os.path.exists(p):
        z = np.load(p); return tuple(z[f"a{i}"] for i in range(len(z.files)))
    r = fn(); np.savez(p, **{f"a{i}": a for i, a in enumerate(r)}); return r


wd5, ws5, fr5, P5, P05 = cached("aep5", lambda: aep_eval(5.0))
_, _, fr1, P1, P01 = cached("aep1", lambda: aep_eval(1.0))
_, _, _, P5s, _ = aep_eval(5.0, steer_yaw)


def turbopark_model():
    """Same farm with FLORIS's TurbOPark-Gauss wake model (Pedersen et al. 2022), for comparison."""
    m = make_model(x, y)
    m.set_param(["wake", "model_strings", "velocity_model"], "turboparkgauss")
    m.set_param(["wake", "model_strings", "deflection_model"], "none")
    for k in ("enable_secondary_steering", "enable_yaw_added_recovery", "enable_transverse_velocities"):
        m.set_param(["wake", k], False)
    return m


def aep_tp():
    global fm
    keep, fm = fm, turbopark_model()
    try:
        return aep_eval(5.0)
    finally:
        fm = keep


_, _, _, P5tp, _ = cached("aep5_tp", aep_tp)
tpm = turbopark_model()
tpm.set(wind_directions=MAP_WD, wind_speeds=np.full(360, 9.0), turbulence_intensities=np.full(360, ti_of_ws(9.0)))
tpm.run(); tp_eff9 = tpm.get_turbine_powers().sum(1); tpm.run_no_wake(); tp_eff9 = tp_eff9 / tpm.get_turbine_powers().sum(1)
E = lambda fr, P: HOURS * np.einsum("ij,ijk->k", fr, P) / 1e3        # GWh per turbine
aep_net, aep_gross = E(fr5, P5), E(fr5, P05)
aep_net1, aep_gross1 = E(fr1, P1), E(fr1, P01)
aep_steer = E(fr5, P5s)
print("AEP 5deg gross %.1f net %.1f loss %.2f%% | 1deg net %.1f loss %.2f%% | steered %.1f (+%.2f%%)" % (
    aep_gross.sum(), aep_net.sum(), 100 * (1 - aep_net.sum() / aep_gross.sum()), aep_net1.sum(),
    100 * (1 - aep_net1.sum() / aep_gross1.sum()), aep_steer.sum(), 100 * (aep_steer.sum() / aep_net.sum() - 1)))

# per 30 deg sector (bins at 5 deg: each sector = bins with centre in [c-15, c+15), boundary bins split)
def by_sector(fr, P):
    e = HOURS * np.einsum("ij,ijk->i", fr, P) / 1e3        # GWh per direction bin
    out = np.zeros(12)
    for i, d in enumerate(wd5):
        for s, c in enumerate(sec_dir):
            dd = (d - c + 180) % 360 - 180
            if abs(dd) < 15: out[s] += e[i]
            elif abs(dd) == 15: out[s] += e[i] / 2
    return out

# wind rose speed classes for the chart
classes = [(3, 7), (7, 11), (11, 15), (15, 26)]
rose = []
for s in range(12):
    row = []
    for lo, hi in classes:
        cdf = weibull_min.cdf([lo, hi], k_sec[s], scale=A_hub[s])
        row.append(round(float(f_sec[s] * (cdf[1] - cdf[0])), 5))
    rose.append(row)

from math import lgamma, exp
mean_ws = [round(A_hub[s] * exp(lgamma(1 + 1 / k_sec[s])), 2) for s in range(12)]
overall_mean = float(np.sum(f_sec * np.array(mean_ws)))

aep = {
    "dir_step": 5, "hours": HOURS,
    "gross_GWh": round(float(aep_gross.sum()), 1), "net_GWh": round(float(aep_net.sum()), 1),
    "net_GWh_1deg": round(float(aep_net1.sum()), 1), "gross_GWh_1deg": round(float(aep_gross1.sum()), 1),
    "steer_GWh": round(float(aep_steer.sum()), 1),
    "turbopark_GWh": round(float(E(fr5, P5tp).sum()), 1),
    "turbopark_eff9": np.round(tp_eff9, 4).tolist(),
    "capacity_MW": 15.0 * NT,
    "turbine_net": np.round(aep_net, 2).tolist(), "turbine_gross": np.round(aep_gross, 2).tolist(),
    "turbine_steer": np.round(aep_steer, 2).tolist(),
    "sector_net": np.round(by_sector(fr5, P5), 1).tolist(),
    "sector_gross": np.round(by_sector(fr5, P05), 1).tolist(),
    "sector_steer": np.round(by_sector(fr5, P5s), 1).tolist(),
}

wind = {"sectors": sec_dir.tolist(), "freq": np.round(f_sec, 5).tolist(), "A_hub": np.round(A_hub, 2).tolist(),
        "k": k_sec.tolist(), "mean_ws": mean_ws, "mean_ws_all": round(overall_mean, 2),
        "classes": [list(c) for c in classes], "rose": rose,
        "ti_ws": res["wind_speed"], "ti": res["turbulence_intensity"]["data"], "shear_alpha": alpha, "h_ref": href}

# steering summary per wind speed and direction (from the optimisation itself)
steer_summary = {"wd": np.arange(0, 360, 5.0).tolist(), "ws": np.arange(4, 12, 1.0).tolist()}
g = np.zeros((72, 8))
for a, b, p0, p1 in zip(S["wd"], S["ws"], S["p0"], S["p1"]):
    g[int(round(a / 5)), int(round(b - 4))] = 100 * (p1 / p0 - 1)
steer_summary["gain_pct"] = np.round(g, 3).tolist()

# ------------------------------------------------------------------ 3. wake steering: 3-turbine row
SP = 7.0
rx, ry = np.array([0, SP * D, 2 * SP * D]), np.zeros(3)
fr = make_model(rx, ry)
ROW_WS, ROW_WD = 9.0, 270.0
Y = np.arange(-30, 30.01, 2.5)
y1, y2 = [a.ravel() for a in np.meshgrid(Y, Y, indexing="ij")]
n = len(y1)
yaw = np.stack([y1, y2, np.zeros(n)], axis=1)
r, P = run_record(fr, np.full(n, ROW_WD), np.full(n, ROW_WS), yaw)
# optimum from FLORIS serial refine (T1 and T2 free, T3 is last in the row)
fr.set(wind_directions=[ROW_WD], wind_speeds=[ROW_WS], turbulence_intensities=ti_of_ws([ROW_WS]),
       yaw_angles=np.zeros((1, 3)))
o = YawOptimizationSR(fr, minimum_yaw_angle=-30, maximum_yaw_angle=30, Ny_passes=[13, 8])
with contextlib.redirect_stdout(io.StringIO()):
    dfo = o.optimize()
yopt = np.stack(dfo.yaw_angles_opt.values)[0]
ro, Po = run_record(fr, np.array([ROW_WD]), np.array([ROW_WS]), yopt[None, :])
print("row opt yaw", yopt.round(1), "power", Po.round(0), "vs base", P[(y1 == 0) & (y2 == 0)].round(0))
row = {"ws": ROW_WS, "wd": ROW_WD, "ti": round(float(ti_of_ws(ROW_WS)), 4), "spacing_D": SP,
       "x": rx.round(2).tolist(), "y": ry.tolist(), "yaw_grid": Y.tolist(),
       "ct": np.round(r["ct"], 4).tolist(), "tiT": np.round(r["ti"], 4).tolist(),
       "eff": np.round(r["eff"], 2).tolist(), "P": np.round(P).tolist(),
       "opt": {"yaw": np.round(yopt, 2).tolist(), "ct": np.round(ro["ct"][0], 4).tolist(),
               "tiT": np.round(ro["ti"][0], 4).tolist(), "eff": np.round(ro["eff"][0], 2).tolist(),
               "P": np.round(Po[0]).tolist()}}

# ------------------------------------------------------------------ write
spac = np.sort(np.hypot(x[:, None] - x[None], y[:, None] - y[None]) + np.eye(NT) * 1e9, 1)[:, 0]
layout = {"x": np.round(x, 1).tolist(), "y": np.round(y, 1).tolist(), "bx": np.round(bx, 1).tolist(),
          "by": np.round(by, 1).tolist(), "centre_epsg25831": [round(c, 1) for c in centre],
          "D": D, "HH": HH, "nearest_D": round(float(spac.mean() / D), 2), "n": NT}

off = 0; index = {}
with open(os.path.join(OUT, "map.bin"), "wb") as f:
    for name, a in blocks:
        b = a.tobytes(); f.write(b)
        index[name] = {"offset": off, "shape": list(a.shape)}; off += len(b)
map_meta["blocks"] = index
model = {"floris": __import__("floris").__version__, "wake": "GCH (gauss + gauss deflection + crespo_hernandez + sosfs)",
         "wake_config": fm.core.as_dict()["wake"], "solver": fm.core.as_dict()["solver"],
         "air_density": fm.core.as_dict()["flow_field"]["air_density"]}
json.dump({"layout": layout, "map": map_meta, "wind": wind, "aep": aep, "steer": steer_summary,
           "row": row, "model": model},
          open(os.path.join(OUT, "farm.json"), "w"), separators=(",", ":"))
print("wrote", os.path.getsize(os.path.join(OUT, "farm.json")), "+", off, "bytes")
