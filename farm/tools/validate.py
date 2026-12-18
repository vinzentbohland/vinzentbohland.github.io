"""Check that plane_u (the formula used in the browser) reproduces FLORIS's horizontal plane."""
import numpy as np, sys
from farm_common import *
x, y, bx, by, _ = load_layout()
cases = [(270, 9, None), (222, 9, None), (300, 6, None), (240, 12, None)]
for wd, ws, _y in cases + [(270, 9, 'yaw')]:
    if _y:   # 3-turbine row with yaw
        xx, yy = np.array([0, 7 * D, 14 * D]), np.zeros(3)
        fm = make_model(xx, yy); yaws = np.array([[25.0, -15.0, 0.0]])
    else:
        xx, yy = x, y; fm = make_model(x, y); yaws = None
    ti = float(ti_of_ws(ws))
    fm.set(wind_directions=[wd], wind_speeds=[ws], turbulence_intensities=[ti])
    if yaws is not None: fm.set(yaw_angles=yaws)
    fm.run()
    r = record_turbines(fm, xx, yy, source="full")
    rt = record_turbines(fm, xx, yy)
    if yaws is not None: fm.set(yaw_angles=yaws)
    lim = (xx.min() - 2000, xx.max() + 6000, yy.min() - 2000, yy.max() + 2000)
    pl = fm.calculate_horizontal_plane(height=HH, x_resolution=120, y_resolution=90,
                                       x_bounds=lim[:2], y_bounds=lim[2:])
    df = pl.df
    u_ref = df.u.values
    u = plane_u(df.x1.values, df.x2.values, xx, yy, wd, ws, r["ct"][0], r["ti"][0], r["yaw"][0], r["eff"][0])
    err = np.abs(u - u_ref)
    u2 = plane_u(df.x1.values, df.x2.values, xx, yy, wd, ws, rt["ct"][0], rt["ti"][0], rt["yaw"][0], rt["eff"][0])
    print("   using turbine-solve effective yaw instead: max|du| = %.2f m/s" % np.abs(u2 - u_ref).max())
    print(wd, ws, _y, "max|du| = %.2e m/s, mean %.1e, min u %.2f" % (err.max(), err.mean(), u_ref.min()),
          "eff yaw range", r["eff"][0].min().round(3), r["eff"][0].max().round(3))
