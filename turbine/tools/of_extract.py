"""Reduce an OpenFAST IEA-15-240-RWT-Monopile run to a compact binary for the web animation.
usage: extract.py <case.outb> <ElastoDyn_tower.dat> <out.bin> <out_meta.json> <t0> <t1>"""
import sys, json, re, numpy as np
from openfast_io.FAST_output_reader import FASTOutputFile
outb, twr, fbin, fmeta, t0, t1 = sys.argv[1:7]; t0, t1 = float(t0), float(t1)
d = FASTOutputFile(outb).toDataFrame()
d.columns = [c.split('_[')[0] for c in d.columns]
d = d[(d.Time >= t0 - 1e-6) & (d.Time <= t1 - 0.1 + 1e-6)].reset_index(drop=True)
t = d.Time.values - t0; n = len(t); dt = t[1] - t[0]
# ---- blade deflection: ElastoDyn's 3 blade DOFs make (TDx, TDy) along the span exactly rank 3 -> SVD basis + 3 coefficients per blade
NB = 50
def defl(k): return np.hstack([d[[f'B{k}N{i:03d}TD{a}' for i in range(1, NB + 1)]].values for a in 'xy'])
D = [defl(k) for k in (1, 2, 3)]
U, S, Vt = np.linalg.svd(np.vstack(D), full_matrices=False)
basis = Vt[:3]                                                 # (3, 100): x-part then y-part at the 50 nodes
coef = [Dk @ basis.T for Dk in D]
resid = max(np.abs(Dk - c @ basis).max() for Dk, c in zip(D, coef))
print('blade SVD rel. singular values', (S[:5] / S[0]).round(7), 'max reconstruction error [m]', resid)
# ---- tower: 2 fore-aft + 2 side-side ElastoDyn modes, solved from tower-top translation and rotation
txt = open(twr).read()
def shp(name): return np.array([float(re.search(rf'^\s*(\S+)\s+{name}\({k}\)', txt, re.M).group(1)) for k in range(2, 7)])
modes = {m: shp(m) for m in ['TwFAM1Sh', 'TwFAM2Sh', 'TwSSM1Sh', 'TwSSM2Sh']}
L = 144.386 - 15.0
slope = {m: sum(k * c for k, c in zip(range(2, 7), v)) / L for m, v in modes.items()}
def solve(disp, rot, m1, m2):
    A = np.array([[1.0, 1.0], [slope[m1], slope[m2]]])
    return np.linalg.solve(A, np.vstack([disp, rot]))
qFA = solve(d.YawBrTDxp.values, np.radians(d.YawBrRDyt.values), 'TwFAM1Sh', 'TwFAM2Sh')
qSS = solve(d.YawBrTDyp.values, -np.radians(d.YawBrRDxt.values), 'TwSSM1Sh', 'TwSSM2Sh')
# ---- waves: unidirectional linear (Airy) waves along +x -> spectral components of the elevation at x = 0
eta = d.Wave1Elev.values; F = np.fft.rfft(eta); f = np.fft.rfftfreq(n, dt)
sel = (f >= 0.02) & (f <= 0.52)
amp = 2 * np.abs(F[sel]) / n; ph = np.angle(F[sel])
rec = sum(a * np.cos(2 * np.pi * fi * t + p) for a, fi, p in zip(amp, f[sel], ph))
print('wave comps', sel.sum(), 'rms err', np.sqrt(np.mean((rec - eta) ** 2)).round(4), 'Hs(4 sigma)', (4 * eta.std()).round(2))
# ---- channels
ch = {
 'wind': np.hypot(d.Wind1VelX, d.Wind1VelY), 'windDir': np.degrees(np.arctan2(d.Wind1VelY, d.Wind1VelX)), 'windRot': d.RtVAvgxh, 'windV': d.Wind1VelY, 'windW': d.Wind1VelZ, 'azimuth': d.Azimuth, 'rotSpeed': d.RotSpeed,
 'pitch1': d.BldPitch1, 'pitch2': d.BldPitch2, 'pitch3': d.BldPitch3, 'yaw': d.NacYaw,
 'power': d.GenPwr / 1000, 'thrust': d.RotThrust / 1000, 'genTq': d.GenTq / 1000,
 'rootMy1': d.RootMyb1 / 1000, 'rootMx1': d.RootMxb1 / 1000, 'twrBsMy': d.TwrBsMyt / 1000, 'cp': d.RtFldCp, 'tsr': d.RtTSR,
 'tipDx1': d.TipDxb1, 'tipDy1': d.TipDyb1, 'clearance': np.minimum.reduce([d.TipClrnc1, d.TipClrnc2, d.TipClrnc3]),
 'ttDx': d.YawBrTDxp, 'ttDy': d.YawBrTDyp, 'ttDz': d.YawBrTDzp, 'ttRx': d.YawBrRDxt, 'ttRy': d.YawBrRDyt, 'ttRz': d.YawBrRDzt,
 'qFA1': qFA[0], 'qFA2': qFA[1], 'qSS1': qSS[0], 'qSS2': qSS[1],
 'surge': d.PtfmSurge, 'sway': d.PtfmSway, 'heave': d.PtfmHeave, 'roll': d.PtfmRoll, 'ptch': d.PtfmPitch, 'pyaw': d.PtfmYaw,
 'wave': d.Wave1Elev,
}
for k in range(3):
    for j in range(3): ch[f'b{k+1}m{j+1}'] = coef[k][:, j]
names = list(ch); X = np.nan_to_num(np.array([np.asarray(ch[c], float) for c in names]), nan=0.0, posinf=0.0, neginf=0.0)  # Cp, TSR undefined when parked
lo = X.min(1); hi = X.max(1); span = np.where(hi > lo, hi - lo, 1.0)
Q = np.round((X - lo[:, None]) / span[:, None] * 65535 - 32768).clip(-32768, 32767).astype('<i2')
Q.T.copy().tofile(fbin)                                       # frame-major: n x nch int16
rq = (Q.astype(float) + 32768) / 65535 * span[:, None] + lo[:, None]
print('max quantisation error', {c: float(e) for c, e in zip(names, np.abs(rq - X).max(1).round(5)) if c in ('azimuth', 'b1m1', 'wind', 'qFA1')})
stats = {c: {'mean': float(X[i].mean()), 'std': float(X[i].std()), 'min': float(lo[i]), 'max': float(hi[i])} for i, c in enumerate(names)}
r = (np.arange(NB) + 0.5) / NB * (120.97 - 3.97)              # ElastoDyn node positions along the undeflected pitch axis
summary = {'tip_flap_max_m': float(max(d[f'TipDxb{k}'].max() for k in (1, 2, 3))), 'tip_clearance_min_m': float(ch['clearance'].min()),
           'hs_m': float(4 * eta.std()), 'ti': float(d.Wind1VelX.std() / d.Wind1VelX.mean())}  # longitudinal TI at hub
meta = {'summary': summary, 'n': n, 'dt': round(float(dt), 6), 'channels': names, 'lo': lo.tolist(), 'span': span.tolist(), 'stats': stats,
        'blade_r': r.round(4).tolist(), 'blade_basis': basis.round(7).tolist(),
        'tower_modes': {m: v.tolist() for m, v in modes.items()}, 'tower_base': 15.0, 'tower_top': 144.386,
        'waves': {'f': f[sel].round(7).tolist(), 'a': amp.round(6).tolist(), 'phi': ph.round(5).tolist(), 'depth': 30.0}}
json.dump(meta, open(fmeta, 'w'), separators=(',', ':'))
