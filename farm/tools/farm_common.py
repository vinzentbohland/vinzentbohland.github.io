"""Shared setup for the Farm page precomputation (FLORIS, IEA 15 MW, Borssele layout).

The page draws hub-height wake maps in the browser from a few numbers per turbine
(position, thrust coefficient, turbulence intensity, yaw and effective yaw). Those
numbers are recorded here from FLORIS's own full-flow solve, and `plane_u` below is
the same formula the page uses (a port of FLORIS's Gauss deficit + Gauss deflection
+ SOSFS combination at hub height). `validate.py` checks it against FLORIS.
"""
import os
import numpy as np
import yaml
from floris import FlorisModel

HERE = os.path.dirname(os.path.abspath(__file__))
D = 242.24          # FLORIS iea_15MW rotor diameter [m]
HH = 150.0          # hub height [m]

# Gauss model constants (FLORIS default GCH parameters, also used in the browser)
ALPHA, BETA, KA, KB = 0.58, 0.077, 0.38, 0.004


class _IncLoader(yaml.SafeLoader):
    pass


_IncLoader.add_constructor("!include", lambda l, n: l.construct_scalar(n))


def load_layout():
    """ROWP regular layout (EPSG:25831), returned relative to the bounding-box centre."""
    d = yaml.load(open(os.path.join(HERE, "ROWP_Regular.yaml")), Loader=_IncLoader)
    c = d["layouts"]["initial_layout"]["coordinates"]
    x, y = np.array(c["x"], float), np.array(c["y"], float)
    site = yaml.load(open(os.path.join(HERE, "Site.yaml")), Loader=_IncLoader)
    poly = site["boundaries"]["polygons"][0]
    bx, by = np.array(poly["x"], float), np.array(poly["y"], float)
    cx, cy = (x.min() + x.max()) / 2, (y.min() + y.max()) / 2
    return x - cx, y - cy, bx - cx, by - cy, (cx, cy)


def load_resource():
    return yaml.safe_load(open(os.path.join(HERE, "Wind_Resource.yaml")))["wind_resource"]


def ti_of_ws(ws):
    """Ambient TI vs hub wind speed from the ROWP resource (4..25 m/s), held constant outside."""
    r = load_resource()
    return np.interp(ws, r["wind_speed"], r["turbulence_intensity"]["data"])


def load_turbine():
    """FLORIS library definition of the IEA 15 MW (passed as a dict; avoids a FLORIS path check)."""
    import floris
    lib = os.path.join(os.path.dirname(floris.__file__), "turbine_library")
    t = yaml.safe_load(open(os.path.join(lib, "iea_15MW.yaml")))
    cp = t["power_thrust_table"]["controller_dependent_turbine_parameters"]
    cp["cp_ct_data_file"] = os.path.join(lib, cp["cp_ct_data_file"])
    return t


def make_model(x, y):
    # FLORIS default configuration (GCH: gauss velocity + gauss deflection +
    # crespo_hernandez turbulence + sosfs combination, with secondary steering)
    import floris
    cfg = yaml.safe_load(open(os.path.join(os.path.dirname(floris.__file__), "default_inputs.yaml")))
    cfg["farm"] = {"layout_x": list(map(float, x)), "layout_y": list(map(float, y)),
                   "turbine_type": [load_turbine()]}
    cfg["flow_field"].update(wind_shear=load_resource()["shear"]["alpha"],
                             wind_directions=[270.0], wind_speeds=[8.0], turbulence_intensities=[0.06])
    fm = FlorisModel(cfg)
    return fm


def record_turbines(fm, x, y, source="turbine"):
    """Run FLORIS's full-flow solver on a dummy point set and record, for every findex and
    turbine, the inputs that its wake models receive: rotated position, ct, TI, yaw and
    effective yaw (yaw + secondary steering). Returns arrays (n_findex, n_turbines) in the
    ORIGINAL turbine order, plus the rotated coordinates."""
    from floris.core.wake_velocity.gauss import GaussVelocityDeficit
    from floris.core.wake_deflection.gauss import GaussVelocityDeflection
    f_d, f_v = GaussVelocityDeflection.function, GaussVelocityDeficit.function
    calls = []

    def d_wrap(self, x_i, y_i, yaw_i, ti_i, ct_i, D_i, **kw):
        calls.append({"x": x_i.copy(), "y": y_i.copy(), "eff": yaw_i.copy(),
                      "ti": ti_i.copy(), "ct": ct_i.copy()})
        return f_d(self, x_i, y_i, yaw_i, ti_i, ct_i, D_i, **kw)

    def v_wrap(self, x_i, y_i, z_i, a_i, defl_i, yaw_i, ti_i, ct_i, hh_i, D_i, **kw):
        calls[-1]["yaw"] = yaw_i.copy()
        return f_v(self, x_i, y_i, z_i, a_i, defl_i, yaw_i, ti_i, ct_i, hh_i, D_i, **kw)

    GaussVelocityDeflection.function, GaussVelocityDeficit.function = d_wrap, v_wrap
    try:
        fm.sample_flow_at_points(np.array([0.0]), np.array([0.0]), np.array([HH]))
    finally:
        GaussVelocityDeflection.function, GaussVelocityDeficit.function = f_d, f_v
    # First half: FLORIS's turbine-grid solve (the one its powers come from). Second half:
    # the full-flow pass used for its plots, which re-evaluates secondary steering with the
    # final transverse-velocity field (incl. a turbine's own), so yawed wakes deflect more
    # there than in the power calculation. The page takes the effective yaw from the
    # turbine-grid solve and everything else (rotor-averaged TI, ct, yaw) from the full-flow pass.
    h = len(calls) // 2
    full = calls[h:]
    if source != "full":
        for cf, ct_ in zip(full, calls[:h]):
            cf["eff"] = ct_["eff"]
    calls = full
    nT = len(calls)
    nF = calls[0]["x"].shape[0]
    g = lambda k: np.stack([c[k].reshape(nF) for c in calls], axis=1)  # (nF, nT) sorted order
    xs, ys = g("x"), g("y")
    out = {k: g(k) for k in ("eff", "ti", "ct", "yaw")}
    # Map sorted order back to original turbine order by matching rotated positions.
    wd = np.asarray(fm.wind_directions)
    xr, yr = rotate(x, y, wd)
    order = np.zeros((nF, nT), int)
    for f in range(nF):
        dist = (xs[f][:, None] - xr[f][None, :]) ** 2 + (ys[f][:, None] - yr[f][None, :]) ** 2
        order[f] = dist.argmin(axis=1)          # sorted slot -> original turbine
        assert len(set(order[f])) == nT
    res = {}
    for k, v in out.items():
        a = np.zeros_like(v)
        for f in range(nF):
            a[f, order[f]] = v[f]
        res[k] = a
    return res


def rotate(x, y, wd):
    """Rotate so that wind from `wd` blows along +x (FLORIS convention, about the origin).
    Relative geometry is all that matters for the wake formulas."""
    th = np.radians(np.asarray(wd)[:, None] - 270.0)
    xr = x[None, :] * np.cos(th) - y[None, :] * np.sin(th)
    yr = x[None, :] * np.sin(th) + y[None, :] * np.cos(th)
    return xr, yr


def plane_u(px, py, x, y, wd, U, ct, ti, yaw, eff):
    """Hub-height streamwise velocity at points (px, py) (map coordinates, y = north),
    for one flow case. Port of FLORIS full_flow_sequential_solver at z = hub height with
    the Gauss velocity deficit, Gauss deflection and SOSFS. Mirrors farm.js exactly."""
    th = np.radians(wd - 270.0)
    c, s = np.cos(th), np.sin(th)
    X = px * c - py * s
    Y = px * s + py * c
    xt = x * c - y * s
    yt = x * s + y * c
    wake = np.zeros_like(X)
    cosd = lambda a: np.cos(np.radians(a))
    for i in range(len(x)):
        Ct, TI = ct[i], ti[i]
        # --- deflection (effective yaw, sign flipped as in FLORIS) ---
        ye = -eff[i]
        uR = U * Ct * cosd(ye) / (2.0 * (1 - np.sqrt(1 - Ct * cosd(ye))))
        u0 = U * np.sqrt(1 - Ct)
        x0d = D * (cosd(ye) * (1 + np.sqrt(1 - Ct * cosd(ye)))) / (
            np.sqrt(2) * (4 * ALPHA * TI + 2 * BETA * (1 - np.sqrt(1 - Ct))))
        k = KA * TI + KB
        C0 = 1 - u0 / U
        M0 = C0 * (2 - C0)
        E0 = C0 ** 2 - 3 * np.exp(1 / 12) * C0 + 3 * np.exp(1 / 3)
        sz0 = D * 0.5 * np.sqrt(uR / (U + u0))
        sy0 = sz0 * cosd(ye)
        dx = X - xt[i]
        th0 = 0.3 * np.radians(ye) / cosd(ye) * (1 - np.sqrt(1 - Ct * cosd(ye)))
        delta0 = np.tan(th0) * x0d
        near = (dx >= 0) & (dx <= x0d)
        far = dx > x0d
        sy = np.where(dx >= x0d, k * (dx - x0d) + sy0, sy0)
        sz = np.where(dx >= x0d, k * (dx - x0d) + sz0, sz0)
        mt = np.sqrt(np.maximum(sy * sz / (sy0 * sz0), 1e-12))
        sM = np.sqrt(M0)
        num = (1.6 + sM) * (1.6 * mt - sM)
        den = (1.6 - sM) * (1.6 * mt + sM)
        with np.errstate(invalid="ignore", divide="ignore"):
            farterm = th0 * E0 / 5.2 * np.sqrt(sy0 * sz0 / (k * k * M0)) * np.log(num / den)
        delta = np.where(near, dx / x0d * delta0, 0.0) + np.where(far, delta0 + np.nan_to_num(farterm), 0.0)
        # --- velocity deficit (actual yaw) ---
        ya = -yaw[i]
        uR = U * Ct / (2.0 * (1 - np.sqrt(1 - Ct)))
        sz0 = D * 0.5 * np.sqrt(uR / (U + u0))
        sy0 = sz0 * cosd(ya)
        x0 = D * cosd(ya) * (1 + np.sqrt(1 - Ct)) / (
            np.sqrt(2) * (4 * ALPHA * TI + 2 * BETA * (1 - np.sqrt(1 - Ct))))
        nw = (dx > 0.1) & (dx < x0)
        fw = dx >= x0
        up = dx / x0
        dn = (x0 - dx) / x0
        syn = dn * 0.501 * D * np.sqrt(Ct / 2) + up * sy0
        szn = dn * 0.501 * D * np.sqrt(Ct / 2) + up * sz0
        syf = k * (dx - x0) + sy0
        szf = k * (dx - x0) + sz0
        sy = np.where(nw, syn, np.where(fw, syf, 1.0))
        sz = np.where(nw, szn, np.where(fw, szf, 1.0))
        r2 = (Y - yt[i] - delta) ** 2 / (2 * sy ** 2)
        dd = np.clip(1 - Ct * cosd(ya) / (8 * sy * sz / D ** 2), 0, 1)
        Cc = 1 - np.sqrt(dd)
        deficit = np.where(nw | fw, Cc * np.exp(-r2), 0.0)
        wake = np.hypot(wake, deficit * U)
    return U - wake
