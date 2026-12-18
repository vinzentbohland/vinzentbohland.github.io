"""Farm-wide wake steering: FLORIS serial-refine yaw optimisation for every 5 deg direction
and 4..11 m/s (above ~11 m/s the turbines are near rated and steering gains vanish).
Usage: python3 farm_steer_opt.py CHUNK NCHUNKS   -> writes /tmp/farm_steer_CHUNK.npz"""
import sys, numpy as np
from farm_common import *
from floris.optimization.yaw_optimization.yaw_optimizer_sr import YawOptimizationSR
import logging; logging.disable(logging.INFO)
chunk, n = int(sys.argv[1]), int(sys.argv[2])
x, y, *_ = load_layout()
WD = np.arange(0, 360, 5.0)[chunk::n]
WS = np.arange(4, 12, 1.0)
wd, ws = [a.ravel() for a in np.meshgrid(WD, WS, indexing="ij")]
fm = make_model(x, y)
fm.set(wind_directions=wd, wind_speeds=ws, turbulence_intensities=ti_of_ws(ws))
opt = YawOptimizationSR(fm, minimum_yaw_angle=-25.0, maximum_yaw_angle=25.0,
                        Ny_passes=[5, 4], exclude_downstream_turbines=True)
import io, contextlib
with contextlib.redirect_stdout(io.StringIO()):
    df = opt.optimize()
yaw = np.stack(df.yaw_angles_opt.values)
np.savez(f"/tmp/farm_steer_{chunk}.npz", wd=wd, ws=ws, yaw=yaw,
         p0=df.farm_power_baseline.values, p1=df.farm_power_opt.values)
print("done", chunk, len(wd))
