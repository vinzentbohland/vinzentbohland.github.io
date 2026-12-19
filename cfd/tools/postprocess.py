#!/usr/bin/env python3
"""Reduce the Kynema-SGF sampling output to a small bundle for the website.

Run in the run directory after the job (or on a partial run):
    python postprocess.py            # writes cfd_results/ and cfd_results.tar.gz
Contents (all quantised to uint8 / float16, zlib-compressed .npz):
  planes_anim.npz   hub-height (xy) and vertical (xz) vorticity + u frames
  planes_avg.npz    time-averaged u and its standard deviation on both planes
  volume.npz        Q-criterion and u on the near-wake box, 12 phases of one blade passage
  rotor.npz         power, thrust, rpm time series from OpenFAST
  meta.json         grids, times, scales, input file, solver log head
"""
import glob, json, os, re, sys, tarfile
import numpy as np
import netCDF4 as nc

OUT = "cfd_results"
N_ANIM = int(os.environ.get("N_ANIM", 120))      # last N frames of the planes


def files(label):
    return sorted(glob.glob(f"post_processing/{label}[0-9]*.nc"))


def read(label, grp, fields, last=None):
    """Concatenate all output files of one sampler (restarts write new files)."""
    t_all, data = [], {f: [] for f in fields}
    meta = None
    for fn in files(label):
        d = nc.Dataset(fn)
        g = d.groups[grp]
        if meta is None:
            meta = {a: np.array(g.getncattr(a)).tolist() for a in g.ncattrs()}
            xyz = np.array(g["coordinates"][:])
        t = np.array(d["time"][:])
        t_all.append(t)
        for f in fields:
            data[f].append(np.array(g[f][:]))
        d.close()
    if meta is None:
        raise SystemExit(f"no output for {label}")
    t = np.concatenate(t_all)
    t, idx = np.unique(t, return_index=True)          # drop restart overlaps
    for f in fields:
        data[f] = np.concatenate(data[f])[idx]
        if last:
            data[f] = data[f][-last:]
    if last:
        t = t[-last:]
    return t, data, meta, xyz


def grid_shape(meta, xyz):
    """Return (n_slow, ..., n_fast) reshape that matches the point order."""
    dims = [d for d in meta["ijk_dims"] if d > 1]
    # AMR-Wind writes the first axis fastest; check with the coordinates
    step = xyz[1] - xyz[0]
    assert np.argmax(np.abs(step)) in (0, 1, 2)
    return tuple(reversed(dims))


def q8(a, lo, hi, log=False):
    a = np.asarray(a, dtype=np.float32)
    if log:
        a = np.log10(np.maximum(a, 10 ** lo))
    return np.clip(np.round((a - lo) / (hi - lo) * 255), 0, 255).astype(np.uint8)


def main():
    os.makedirs(OUT, exist_ok=True)
    meta = {"note": "Kynema-SGF actuator-line LES, IEA 15 MW, uniform 8 m/s. Indicative."}
    # --- animated planes
    anim = {}
    for lab, grp in [("hub_xy", "xy"), ("hub_xz", "xz")]:
        t, d, m, xyz = read(lab, grp, ["velocityx", "mag_vorticity"], last=N_ANIM)
        shp = grid_shape(m, xyz)
        anim[f"{grp}_vort"] = q8(d["mag_vorticity"].reshape((-1,) + shp), -3.0, 0.3, log=True)
        anim[f"{grp}_u"] = q8(d["velocityx"].reshape((-1,) + shp), 0.0, 12.0)
        anim[f"{grp}_t"] = t.astype(np.float32)
        meta[f"anim_{grp}"] = {"shape": shp, "origin": m["origin"], "axis1": m["axis1"],
                               "axis2": m["axis2"], "t0": float(t[0]), "t1": float(t[-1]),
                               "vort_log10_range": [-3.0, 0.3], "u_range": [0, 12]}
    np.savez_compressed(f"{OUT}/planes_anim.npz", **anim)
    # --- time averages
    avg = {}
    for grp in ["xy", "xz"]:
        t, d, m, xyz = read("avg_planes", grp, ["velocityx", "velocityy", "velocityz"])
        shp = grid_shape(m, xyz)
        u = d["velocityx"].reshape((-1,) + shp)
        avg[f"{grp}_umean"] = u.mean(0).astype(np.float16)
        avg[f"{grp}_ustd"] = u.std(0).astype(np.float16)
        meta[f"avg_{grp}"] = {"shape": shp, "origin": m["origin"], "axis1": m["axis1"],
                              "axis2": m["axis2"], "t0": float(t[0]), "t1": float(t[-1]),
                              "n": int(len(t))}
    np.savez_compressed(f"{OUT}/planes_avg.npz", **avg)
    # --- volume (last 12 snapshots = one blade passage)
    t, d, m, xyz = read("near_vol", "vol", ["velocityx", "q_criterion"], last=12)
    shp = grid_shape(m, xyz)
    q = d["q_criterion"].reshape((-1,) + shp)
    qs = float(np.percentile(q[q > 0], 99.5)) if np.any(q > 0) else 1.0
    np.savez_compressed(f"{OUT}/volume.npz",
                        q=q8(q, 0.0, qs), u=q8(d["velocityx"].reshape((-1,) + shp), 0.0, 12.0),
                        t=t.astype(np.float32))
    meta["volume"] = {"shape": shp, "lo": m["lo"], "hi": m["hi"], "q_range": [0.0, qs],
                      "u_range": [0, 12], "t": t.tolist()}
    # --- rotor performance from OpenFAST binary output
    outb = sorted(glob.glob("openfast/IEA-15-240-RWT-Monopile/*.out"))
    if outb:
        try:
            from openfast_io.FAST_output_reader import FASTOutputFile
            df = FASTOutputFile(outb[-1]).toDataFrame()
            keep = [c for c in df.columns if re.match(r"(Time|RtFld|RtVAvgxh|RtSpeed|RtTSR|RotPwr|RotThrust|RotTorq)", c)]
            np.savez_compressed(f"{OUT}/rotor.npz", **{c.split("_")[0]: df[c].values.astype(np.float32) for c in keep})
        except Exception as e:                      # keep the raw file instead
            print("openfast_io not available, copying .outb:", e)
            os.system(f"cp {outb[-1]} {OUT}/")
    for f in ["iea15_alm.inp"] + sorted(glob.glob("log_*.txt"))[-1:]:
        if os.path.exists(f):
            os.system(f"tail -c 200000 {f} > {OUT}/{os.path.basename(f)}")
    for f in glob.glob("post_processing/actuator*/T0.nc"):
        os.system(f"cp {f} {OUT}/actuator_T0.nc")
    json.dump(meta, open(f"{OUT}/meta.json", "w"), indent=1)
    with tarfile.open("cfd_results.tar.gz", "w:gz") as tf:
        tf.add(OUT)
    print("wrote cfd_results.tar.gz", os.path.getsize("cfd_results.tar.gz") / 1e6, "MB")


if __name__ == "__main__":
    main()
