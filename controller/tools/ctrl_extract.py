"""Data for controller.html from the cases of run_ctrl_cases.sh.
usage: ctrl_extract.py <work dir> <out.json>
Time series are resampled (staircase 5 Hz, turbulence 4 Hz, steps 10 Hz). Steady values are means of the last 20 s of each
60 s staircase level. DEL as on the Simulation page: rainflow (ASTM E1049, half cycles 0.5), N_eq = 600, m = 4 tower, 10 blade."""
import sys, os, json, numpy as np, pandas as pd, rainflow
from openfast_io.FAST_output_reader import FASTOutputFile
sys.path.insert(0, os.path.dirname(__file__)); import make_wind as MW
W, out = sys.argv[1:3]
OUT = {'Time': 't', 'Wind1VelX': 'wind', 'RotSpeed': 'rpm', 'BldPitch1': 'pitch', 'GenTq': 'torque', 'GenPwr': 'power',
       'RotThrust': 'thrust', 'TwrBsMyt': 'twrMy', 'RootMyb1': 'flap', 'TipDxb1': 'tipx'}
SCALE = {'torque': 1e-3, 'power': 1e-3, 'thrust': 1e-3, 'twrMy': 1e-3, 'flap': 1e-3}   # -> MN m, MW, MN
def load(name):
    D = f'{W}/{name}/IEA-15-240-RWT-Monopile'
    d = FASTOutputFile(f'{D}/{name}.outb').toDataFrame(); d.columns = [c.split('_[')[0] for c in d.columns]
    d = d[list(OUT)].rename(columns=OUT)
    for k, s in SCALE.items(): d[k] *= s
    g = pd.read_csv(f'{D}/{name}.RO.dbg', sep=r'\s+', skiprows=[0, 2], usecols=['Time', 'WE_Vw', 'PC_MinPit', 'VS_RefSpd', 'PC_RefSpd'])
    g = g.iloc[::20]   # 0.005 s -> 0.1 s
    t = d.t.values
    d['west'] = np.interp(t, g.Time, g.WE_Vw); d['minpit'] = np.interp(t, g.Time, np.degrees(g.PC_MinPit))
    # speed target: the torque loop's (VS_RefSpd) while the blades sit on their minimum pitch, the pitch loop's
    # (PC_RefSpd, rated speed) once they pitch above it
    vs, pc = np.interp(t, g.Time, g.VS_RefSpd * 30 / np.pi), np.interp(t, g.Time, g.PC_RefSpd * 30 / np.pi)
    d['refrpm'] = np.where(d.pitch.values > d.minpit.values + 0.05, pc, vs)
    return d
DEC = {'t': 2, 'wind': 2, 'west': 2, 'rpm': 3, 'pitch': 2, 'minpit': 2, 'refrpm': 3, 'torque': 3, 'power': 3, 'thrust': 3, 'twrMy': 1, 'flap': 2, 'tipx': 2}
def series(d, hz, t0=0, t1=1e9, keys=None):
    d = d[(d.t >= t0 - 1e-6) & (d.t <= t1 + 1e-6)].iloc[::int(round(10 / hz))]
    r = {k: np.round(d[k].values, DEC[k]).tolist() for k in (keys or DEC) if k != 't'}
    r['t0'] = round(float(d.t.values[0]), 2); r['hz'] = hz; return r
def DEL(x, m, neq=600.0):
    c = np.array([(r, n) for r, mean, n, i0, i1 in rainflow.extract_cycles(x)])
    return float((np.sum(c[:, 1] * c[:, 0] ** m) / neq) ** (1 / m))
res = {'levels': MW.LEVELS, 'dwell': MW.DWELL}
# 1. staircase
for key, name in (('base', 'STAIR_BASE'), ('ps80', 'STAIR_PS80')):
    d = load(name); st = []
    for i, u in enumerate(MW.LEVELS):
        w = d[(d.t >= (i + 1) * MW.DWELL - 20) & (d.t < (i + 1) * MW.DWELL)]
        st.append({k: round(float(w[k].mean()), 4) for k in ('wind', 'west', 'rpm', 'pitch', 'torque', 'power', 'thrust', 'twrMy', 'tipx')})
    keys = ['wind', 'west', 'rpm', 'refrpm', 'pitch', 'minpit', 'torque', 'power', 'thrust', 'twrMy'] if key == 'base' else ['rpm', 'pitch', 'minpit', 'power', 'thrust', 'twrMy']
    res['stair_' + key] = {'steady': st, 'ts': series(d, 5, keys=keys)}
# 2. pitch-loop bandwidth steps
res['steps'] = {}
for key, name in (('0.1', 'STEP_BW01'), ('0.2', 'STEP_BW02'), ('0.3', 'STEP_BW03'), ('0.4', 'STEP_BW04')):
    d = load(name); s = series(d, 10, 20, 240, ['t', 'wind', 'rpm', 'pitch', 'power', 'thrust', 'twrMy'])
    a = d[(d.t >= 40) & (d.t < 130)]; rated = 7.56
    over = float(a.rpm.max() - rated); ok = np.abs(a.rpm.values - rated) > 0.02 * rated
    settle = float(a.t.values[ok][-1] - 40) if ok.any() else 0.0
    dp = np.diff(d.pitch.values) / 0.1
    s['metrics'] = {'rpm_peak': float(a.rpm.max()), 'over_pct': 100 * over / rated, 'settle_s': settle,
                    'pitch_rate_max': float(np.abs(dp).max()), 'twr_peak': float(a.twrMy.max()), 'thrust_peak': float(a.thrust.max()),
                    'power_peak': float(a.power.max())}
    if key == '0.4': s = {'metrics': s['metrics'], 'rpm_min': float(d[d.t >= 20].rpm.min())}   # unstable: numbers only
    res['steps'][key] = s
# 3. turbulent 11 m/s, peak shaving off/on
res['turb'] = {}
for key, name in (('base', 'TURB_BASE'), ('ps80', 'TURB_PS80')):
    d = load(name); a = d[(d.t >= 60) & (d.t < 660)]
    res['turb'][key] = {'ts': series(d, 4, 60, 660, ['t', 'wind', 'rpm', 'pitch', 'minpit', 'power', 'thrust', 'twrMy']),
        'stats': {'power_mean': float(a.power.mean()), 'thrust_mean': float(a.thrust.mean()), 'thrust_max': float(a.thrust.max()),
                  'thrust_std': float(a.thrust.std()), 'twr_max': float(a.twrMy.max()), 'twr_del': DEL(a.twrMy.values, 4),
                  'flap_del': DEL(a.flap.values, 10), 'tipx_max': float(a.tipx.max()), 'pitch_travel': float(np.abs(np.diff(a.pitch.values)).sum())}}
# ROSCO tuning predictions (steady schedule, min-pitch tables)
res['tuning'] = {}
for key in ('base', 'ps80'):
    j = json.load(open(f'{W}/disc/{key}.IN.json'))
    res['tuning'][key] = {k: np.round(j[k], 3).tolist() for k in ('v', 'pitch_op', 'ps_min_bld_pitch', 'omega_op')}
json.dump(res, open(out, 'w'), separators=(',', ':'))
print('wrote', out, os.path.getsize(out) // 1024, 'kB')
