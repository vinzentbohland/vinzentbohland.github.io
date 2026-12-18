"""Summary data for turbine-simulation.html: steady-state performance curve, 10-min statistics and damage-equivalent loads.
usage: of_summary.py <IEA-15-240-RWT_tabular.xlsx> <out.json> <case_id>=<case.outb> ... [campbell=<of_campbell.json>]
DEL: rainflow counting (ASTM E1049, half cycles weighted 0.5, no mean-stress correction) of the 600 s analysis window,
DEL = (sum n_i S_i^m / N_eq)^(1/m) with N_eq = 600 (1 Hz equivalent), Woehler exponent m = 10 for the composite blade
root and m = 4 for the steel tower base."""
import sys, json, numpy as np, pandas as pd, rainflow
from openfast_io.FAST_output_reader import FASTOutputFile
xlsx, out = sys.argv[1:3]; cases = dict(a.split('=', 1) for a in sys.argv[3:])
campbell = json.load(open(cases.pop('campbell'))) if 'campbell' in cases else None
T0, T1, NEQ = 60.0, 660.0, 600.0
t = pd.read_excel(xlsx, sheet_name='Rotor Performance')
u = pd.to_numeric(t.iloc[:, 0], errors='coerce'); ok = u.notna()
col = lambda k: t.loc[ok, [c for c in t.columns if c.startswith(k)][0]].astype(float).round(5).tolist()
steady = {'wind': col('Wind'), 'pitch': col('Pitch'), 'power': col('Power [MW]'), 'cp': col('Power Coefficient'),
          'rpm': col('Rotor Speed'), 'thrust': col('Thrust [MN]')}
LOADS = {'bladeFlap': ('RootMyb1', 10, 'Blade root, flapwise'), 'bladeEdge': ('RootMxb1', 10, 'Blade root, edgewise'),
         'towerFA': ('TwrBsMyt', 4, 'Tower base, fore-aft'), 'towerSS': ('TwrBsMxt', 4, 'Tower base, side-side')}
def DEL(x, m):
    c = np.array([(r, n) for r, mean, n, i0, i1 in rainflow.extract_cycles(x)])
    return float((np.sum(c[:, 1] * c[:, 0] ** m) / NEQ) ** (1 / m))
res = {}
for cid, path in cases.items():
    d = FASTOutputFile(path).toDataFrame(); d.columns = [c.split('_[')[0] for c in d.columns]
    d = d[(d.Time >= T0) & (d.Time < T1)]
    st = lambda c, f=1.0: {'mean': float(d[c].mean() * f), 'std': float(d[c].std() * f)}
    res[cid] = {'windHub': st('Wind1VelX'), 'windRot': st('RtVAvgxh'), 'power': st('GenPwr', 1e-3), 'thrust': st('RotThrust', 1e-3),
                'pitch': st('BldPitch1'), 'rpm': st('RotSpeed'),
                'del': {k: DEL(d[c].values / 1e3, m) for k, (c, m, _) in LOADS.items()}}            # MN m
    print(cid, {k: round(v, 1) for k, v in res[cid]['del'].items()})
json.dump({'steady': steady, 'cases': res, 'loads': {k: {'label': l, 'm': m} for k, (c, m, l) in LOADS.items()},
           'del_neq': NEQ, 'window_s': T1 - T0, **({'campbell': campbell} if campbell else {})}, open(out, 'w'), separators=(',', ':'))
