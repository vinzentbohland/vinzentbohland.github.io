#!/usr/bin/env python3
"""Write a Kynema-SGF (formerly AMR-Wind) actuator-line LES case of the IEA 15 MW RWT.

Uniform 8 m/s inflow, no shear, no turbulence, rigid rotor at the BEM operating
point of the official IEA tabular data (TSR 9.0, pitch 0 deg -> 5.698 rpm).
The OpenFAST deck is the official IEA-15-240-RWT-Monopile deck with only the
changes needed for actuator-line coupling (listed in OPENFAST_EDITS below).

Usage:
  python make_case.py --iea /path/to/IEA-15-240-RWT --out run_prod  --res prod
  python make_case.py --iea /path/to/IEA-15-240-RWT --out run_coarse --res coarse
"""
import argparse, math, os, re, shutil

U = 8.0                      # inflow [m/s]
RHO = 1.225
MU = 1.81e-5                 # dynamic viscosity [kg/m/s]
D, R, ZHUB = 240.0, 120.0, 150.0
RPM = 5.6976                 # IEA tabular, TSR 9.0 at 8 m/s
PERIOD = 60.0 / RPM          # one revolution [s]
NSUB = 5                     # OpenFAST sub-steps per CFD step

# resolution presets. dx0 = level-0 spacing; nlev refinement levels (factor 2)
PRESETS = {
    # finest 2.5 m (D/96) around the rotor and the near wake
    "prod":   dict(dx0=20.0, nlev=3, steps_per_passage=144, stop=600.0,
                   anim_start=540.0, avg_start=300.0, vol_start=596.0),
    # finest 10 m: quick plumbing test only (not for the page)
    "coarse": dict(dx0=20.0, nlev=1, steps_per_passage=36, stop=60.0,
                   anim_start=40.0, avg_start=30.0, vol_start=56.0),
}

# domain (turbine tower base at x = y = 0, sea level z = 0)
XLO, XHI = -480.0, 2880.0     # 2 D upstream, 12 D downstream
YLO, YHI = -800.0, 800.0      # 6.7 D wide (blockage 3.5 %)
ZLO, ZHI = 0.0, 800.0

# refinement boxes: (x0, x1, y0, y1, z0, z1); index i refines level i -> i+1
BOXES = [
    (-360.0, 2640.0, -400.0, 400.0, 0.0, 440.0),    # -> 10 m, whole wake
    (-240.0, 1680.0, -210.0, 210.0, 10.0, 300.0),   # -> 5 m, to 7 D
    (-120.0,  720.0, -150.0, 150.0, 20.0, 280.0),   # -> 2.5 m, to 3 D
]


def openfast_edits(dt_cfd):
    dt_of = dt_cfd / NSUB
    fst = {"TMax": 5000.0, "DT": dt_of, "CompInflow": 2, "CompServo": 0,
           "CompSeaSt": 0, "CompHydro": 0, "CompSub": 0, "AirDens": RHO,
           "DT_Out": 10 * dt_cfd, "OutFileFmt": 1, "ChkptTime": 99999.0}
    ed = {k: "False" for k in [
        "FlapDOF1", "FlapDOF2", "EdgeDOF", "DrTrDOF", "GenDOF", "YawDOF",
        "TwFADOF1", "TwFADOF2", "TwSSDOF1", "TwSSDOF2", "PtfmSgDOF",
        "PtfmSwDOF", "PtfmHvDOF", "PtfmRDOF", "PtfmPDOF", "PtfmYDOF"]}
    ed.update({"RotSpeed": RPM, "BlPitch(1)": 0.0, "BlPitch(2)": 0.0,
               "BlPitch(3)": 0.0, "NacYaw": 0.0, "Azimuth": 0.0})
    ad = {"Wake_Mod": 0, "TwrPotent": 0, "TwrShadow": 0, "TwrAero": "True",
          "UA_Mod": 0, "DBEMT_Mod": 0, "AirDens": RHO, "KinVisc": MU / RHO}
    return fst, ed, ad


def edit_keys(path, edits):
    """Replace the value in 'value  Key  - comment' lines of an OpenFAST file."""
    lines = open(path).read().splitlines()
    done = set()
    for i, ln in enumerate(lines):
        parts = ln.split()
        if len(parts) >= 2 and parts[1] in edits and parts[1] not in done:
            k = parts[1]
            v = edits[k]
            v = repr(v) if isinstance(v, float) else str(v)
            rest = ln.split(k, 1)[1]
            lines[i] = f"{v:<22} {k}{rest}"
            done.add(k)
    missing = set(edits) - done
    if missing:
        raise SystemExit(f"{path}: keys not found {sorted(missing)}")
    open(path, "w").write("\n".join(lines) + "\n")


def dedup_tower(path):
    """The official AeroDyn tower table repeats each station 1 mm higher (step
    changes in diameter). OpenFAST's single-precision ExtInfw mesh mapping then
    sees zero-length elements and aborts, so drop nodes closer than 0.1 m."""
    lines = open(path).read().splitlines()
    i = next(k for k, l in enumerate(lines) if "NumTwrNds" in l)
    n = int(lines[i].split()[0])
    rows = lines[i + 3:i + 3 + n]
    keep, last = [], None
    for r in rows:
        z = float(r.split()[0])
        if last is None or z - last > 0.1:
            keep.append(r); last = z
    lines[i] = f"{len(keep):<22} NumTwrNds" + lines[i].split("NumTwrNds", 1)[1]
    lines[i + 3:i + 3 + n] = keep
    open(path, "w").write("\n".join(lines) + "\n")


def write_openfast(iea, out, dt):
    src = os.path.join(iea, "OpenFAST")
    dst = os.path.join(out, "openfast")
    for sub in ["IEA-15-240-RWT", "IEA-15-240-RWT-Monopile"]:
        shutil.copytree(os.path.join(src, sub), os.path.join(dst, sub),
                        dirs_exist_ok=True)
    m = os.path.join(dst, "IEA-15-240-RWT-Monopile")
    fst, ed, ad = openfast_edits(dt)
    edit_keys(os.path.join(m, "IEA-15-240-RWT-Monopile.fst"), fst)
    edit_keys(os.path.join(m, "IEA-15-240-RWT-Monopile_ElastoDyn.dat"), ed)
    edit_keys(os.path.join(m, "IEA-15-240-RWT-Monopile_AeroDyn15.dat"), ad)
    dedup_tower(os.path.join(m, "IEA-15-240-RWT-Monopile_AeroDyn15.dat"))
    return "openfast/IEA-15-240-RWT-Monopile/IEA-15-240-RWT-Monopile.fst"


def box_tag(name, lev, b):
    x0, x1, y0, y1, z0, z1 = b
    p = f"tagging.{name}"
    return [f"{p}.type = GeometryRefinement", f"{p}.shapes = {name}",
            f"{p}.level = {lev}", f"{p}.{name}.type = box",
            f"{p}.{name}.origin = {x0} {y0} {z0}",
            f"{p}.{name}.xaxis = {x1 - x0} 0.0 0.0",
            f"{p}.{name}.yaxis = 0.0 {y1 - y0} 0.0",
            f"{p}.{name}.zaxis = 0.0 0.0 {z1 - z0}"]


def plane(label, origin, a1, a2, n, extra):
    p = f"{label}"
    return [f"{p}.type = PlaneSampler", f"{p}.origin = {origin}",
            f"{p}.axis1 = {a1}", f"{p}.axis2 = {a2}",
            f"{p}.num_points = {n[0]} {n[1]}"] + extra


def write_inp(out, preset, fst_path):
    P = PRESETS[preset]
    dt = PERIOD / 3.0 / P["steps_per_passage"]
    dxf = P["dx0"] / 2 ** P["nlev"]
    eps = 2.0 * dxf
    nx = round((XHI - XLO) / P["dx0"]); ny = round((YHI - YLO) / P["dx0"])
    nz = round((ZHI - ZLO) / P["dx0"])
    L = []
    a = L.append
    a(f"# IEA 15 MW actuator-line LES, uniform {U} m/s, preset '{preset}'")
    a(f"# finest dx = {dxf} m, epsilon = {eps} m, dt = {dt:.8f} s "
      f"({P['steps_per_passage']} steps per blade passage)")
    a(f"time.stop_time = {P['stop']}")
    a("time.max_step = -1")
    a(f"time.fixed_dt = {dt:.12f}")
    a("time.plot_interval = -1")
    a("time.checkpoint_interval = 2000")
    a("io.check_file = chk")
    a("io.plot_file = plt")
    a("io.outputs = velocity p")
    a("io.derived_outputs = q_criterion mag_vorticity")
    a("incflo.physics = FreeStream Actuator")
    a("incflo.use_godunov = true")
    a("incflo.godunov_type = weno_z")
    a("incflo.verbose = 0")
    a("turbulence.model = Smagorinsky")
    a("Smagorinsky_coeffs.Smagorinsky.Cs = 0.135")
    a(f"incflo.density = {RHO}")
    a(f"incflo.velocity = {U} 0.0 0.0")
    a(f"transport.viscosity = {MU}")
    a(f"ConstValue.density.value = {RHO}")
    a(f"ConstValue.velocity.value = {U} 0.0 0.0")
    a("ICNS.source_terms = ActuatorForcing")
    a("nodal_proj.mg_rtol = 1e-6")
    a("nodal_proj.mg_atol = 1e-10")
    a("mac_proj.mg_rtol = 1e-6")
    a("mac_proj.mg_atol = 1e-10")
    a("diffusion.mg_rtol = 1e-6")
    a("diffusion.mg_atol = 1e-10")
    a("")
    a(f"geometry.prob_lo = {XLO} {YLO} {ZLO}")
    a(f"geometry.prob_hi = {XHI} {YHI} {ZHI}")
    a(f"amr.n_cell = {nx} {ny} {nz}")
    a(f"amr.max_level = {P['nlev']}")
    a("amr.max_grid_size = 64")
    a("amr.blocking_factor = 8")
    a("geometry.is_periodic = 0 1 0")
    a("xlo.type = mass_inflow")
    a(f"xlo.density = {RHO}")
    a(f"xlo.velocity = {U} 0.0 0.0")
    a("xhi.type = pressure_outflow")
    a("zlo.type = slip_wall")
    a("zhi.type = slip_wall")
    a("")
    names = [f"lev{i}_box" for i in range(P["nlev"])]
    a("tagging.labels = " + " ".join(names))
    for i, nm in enumerate(names):
        L.extend(box_tag(nm, i, BOXES[i]))
    a("")
    a("Actuator.labels = T0")
    a("Actuator.T0.type = TurbineFastLine")
    a(f"Actuator.T0.openfast_input_file = {fst_path}")
    a("Actuator.T0.base_position = 0.0 0.0 0.0")
    a(f"Actuator.T0.rotor_diameter = {D}")
    a(f"Actuator.T0.hub_height = {ZHUB}")
    a(f"Actuator.T0.num_points_blade = {max(30, round(R / dxf * 1.25))}")
    a("Actuator.T0.num_points_tower = 20")
    a(f"Actuator.T0.epsilon = {eps} {eps} {eps}")
    a(f"Actuator.T0.epsilon_tower = {eps} {eps} {eps}")
    a("Actuator.T0.openfast_start_time = 0.0")
    a("Actuator.T0.openfast_stop_time = 5000.0")
    a("Actuator.T0.fllc = false")
    a("Actuator.T0.nacelle_drag_coeff = 0.5")
    a("Actuator.T0.nacelle_area = 49.0")
    a(f"Actuator.T0.density = {RHO}")
    a("Actuator.T0.num_blades = 3")
    a("Actuator.T0.output_interval = 10")
    a("")
    # sampling. Spacing = finest dx on the planes; volume only covers level-max box
    s = dxf
    x0, x1 = -240.0, 2400.0
    nxp = round((x1 - x0) / s) + 1
    ny_h = round(600.0 / s) + 1
    nz_v = round(400.0 / s) + 1
    passage = PERIOD / 3.0
    labels = ["hub_xy", "hub_xz", "avg_planes", "near_vol", "inflow"]
    a("incflo.post_processing = " + " ".join(labels))
    # animated planes: every 1/12 blade passage? too much: every 0.25 s
    for lab, smp in [("hub_xy", "xy"), ("hub_xz", "xz")]:
        a(f"{lab}.type = Sampling")
        a(f"{lab}.output_format = netcdf")
        a(f"{lab}.output_time_interval = 0.25")
        a(f"{lab}.output_time_delay = {P['anim_start']}")
        a(f"{lab}.labels = {smp}")
        a(f"{lab}.fields = velocity")
        a(f"{lab}.derived_fields = mag_vorticity")
        if smp == "xy":
            L.extend(plane(f"{lab}.{smp}", f"{x0} -300.0 {ZHUB}",
                           f"{x1 - x0} 0.0 0.0", "0.0 600.0 0.0", (nxp, ny_h), []))
        else:
            L.extend(plane(f"{lab}.{smp}", f"{x0} 0.0 0.0",
                           f"{x1 - x0} 0.0 0.0", "0.0 0.0 400.0", (nxp, nz_v), []))
    # coarse planes for time averages (every 1 s)
    sa = max(5.0, s)
    a("avg_planes.type = Sampling")
    a("avg_planes.output_format = netcdf")
    a("avg_planes.output_time_interval = 1.0")
    a(f"avg_planes.output_time_delay = {P['avg_start']}")
    a("avg_planes.labels = xy xz")
    a("avg_planes.fields = velocity")
    L.extend(plane("avg_planes.xy", f"{x0} -300.0 {ZHUB}", f"{x1 - x0} 0.0 0.0",
                   "0.0 600.0 0.0", (round((x1 - x0) / sa) + 1, round(600 / sa) + 1), []))
    L.extend(plane("avg_planes.xz", f"{x0} 0.0 0.0", f"{x1 - x0} 0.0 0.0",
                   "0.0 0.0 400.0", (round((x1 - x0) / sa) + 1, round(400 / sa) + 1), []))
    # near-wake volume: 12 snapshots across one blade passage (loopable)
    bx = BOXES[P["nlev"] - 1]
    vlo = (-60.0, -140.0, 25.0)
    vhi = (min(bx[1] - 20.0, 700.0), 140.0, 275.0)
    nv = [round((vhi[i] - vlo[i]) / s) + 1 for i in range(3)]
    steps_vol = P["steps_per_passage"] // 12
    a("near_vol.type = Sampling")
    a("near_vol.output_format = netcdf")
    a(f"near_vol.output_interval = {steps_vol}")
    a(f"near_vol.output_delay = {round(P['vol_start'] / dt)}")
    a(f"near_vol.output_start = {round(P['vol_start'] / dt)}")
    a("near_vol.labels = vol")
    a("near_vol.fields = velocity")
    a("near_vol.derived_fields = q_criterion")
    a("near_vol.vol.type = VolumeSampler")
    a(f"near_vol.vol.lo = {vlo[0]} {vlo[1]} {vlo[2]}")
    a(f"near_vol.vol.hi = {vhi[0]} {vhi[1]} {vhi[2]}")
    a(f"near_vol.vol.num_points = {nv[0]} {nv[1]} {nv[2]}")
    # inflow check line 2 D upstream
    a("inflow.type = Sampling")
    a("inflow.output_format = netcdf")
    a("inflow.output_time_interval = 1.0")
    a("inflow.labels = line")
    a("inflow.fields = velocity")
    a("inflow.line.type = LineSampler")
    a("inflow.line.num_points = 41")
    a(f"inflow.line.start = -480.0 0.0 {ZHUB - R}")
    a(f"inflow.line.end = -480.0 0.0 {ZHUB + R}")
    open(os.path.join(out, "iea15_alm.inp"), "w").write("\n".join(L) + "\n")
    return dt, dxf, nv, steps_vol


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--iea", required=True, help="clone of IEAWindSystems/IEA-15-240-RWT")
    ap.add_argument("--out", required=True)
    ap.add_argument("--res", choices=PRESETS, default="prod")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    P = PRESETS[a.res]
    dt = PERIOD / 3.0 / P["steps_per_passage"]
    fst = write_openfast(a.iea, a.out, dt)
    dt, dxf, nv, sv = write_inp(a.out, a.res, fst)
    print(f"wrote {a.out}: dt={dt:.6f} s, finest dx={dxf} m, "
          f"steps={math.ceil(P['stop'] / dt)}, volume {nv} every {sv} steps")


if __name__ == "__main__":
    main()
