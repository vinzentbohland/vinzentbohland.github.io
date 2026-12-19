"""Turn ElastoDyn section loads at the peak instant of an OpenFAST run into CalculiX nodal loads on the shell model.
usage: fem_loads.py <mesh.npz> <case.outb> <out.inc> <out.json> <mode> <tmin>
mode: maxMy (largest flapwise root moment) | maxM (largest resultant root bending moment), searched for t >= tmin
The applied load on each ElastoDyn segment is the jump of the section force (FLxNT, FLyNT, FLz: aero + inertia + gravity,
in the pitched blade frame) and is spread over the spar box nodes of the shell rows inside that segment; the torsion
jump (MLz) is applied as a closed-cell shear flow. Root reactions of the shell model therefore equal OpenFAST's root forces."""
import sys, json, numpy as np
from openfast_io.FAST_output_reader import FASTOutputFile
mesh, outb, inc, js, mode = sys.argv[1:6]; tmin = float(sys.argv[6])
m = np.load(mesh); X = m['nodes']; NCOL = int(m['NCOL']); srow = m['srow']; nr = len(srow)
d = FASTOutputFile(outb).toDataFrame(); d = d.loc[:, ~d.columns.duplicated()]
d = d[d['Time_[s]'] >= tmin].reset_index(drop=True)
my, mx = d['RootMyb1_[kN-m]'].values, d['RootMxb1_[kN-m]'].values
i = int(np.argmax(my)) if mode == 'maxMy' else int(np.argmax(np.hypot(mx, my)))
row = d.iloc[i]; N = 50; L = 117.0
r = np.r_[0.0, (np.arange(1, N + 1) - 0.5)/N*L, L]
def chan(c, root):
    return np.r_[row[root], [row[f'B1N{j:03d}{c}'] for j in range(1, N + 1)], 0.0]*1e3     # kN -> N
V = np.c_[chan('FLxNT_[kN]', 'RootFxb1_[kN]'), chan('FLyNT_[kN]', 'RootFyb1_[kN]'), chan('FLz_[kN]', 'RootFzb1_[kN]')]
Mz = chan('MLz_[kN-m]', 'RootMzb1_[kN-m]')
Msec = np.c_[chan('MLxNT_[kN-m]', 'RootMxb1_[kN-m]'), chan('MLyNT_[kN-m]', 'RootMyb1_[kN-m]')]
nid = lambda rr, c: rr*NCOL + (c % NCOL)                                   # 0-based
ws1, ws0 = m['wcol'][1][0], m['wcol'][0][0]; wp0, wp1 = m['wcol'][0][1], m['wcol'][1][1]
box = list(range(ws1 + 1, ws0)) + list(range(wp0 + 1, wp1))          # skip web-junction nodes (CalculiX knots drop CLOADs there)
bset = set(box)
F = np.zeros_like(X)
zrow = X[[nid(rr, 0) for rr in range(nr)], 2]
for k in range(len(r) - 1):
    dF = V[k] - V[k + 1]; dT = Mz[k] - Mz[k + 1]
    rows = [rr for rr in range(nr) if r[k] <= zrow[rr] < r[k + 1]] or [int(np.argmin(np.abs(zrow - 0.5*(r[k] + r[k+1]))))]
    for rr in rows:
        cols = np.arange(NCOL) if rr % 2 == 0 else np.arange(0, NCOL, 2)   # odd rows: S8R has no node at odd columns
        P = X[[nid(rr, c) for c in cols]]
        seg = np.linalg.norm(np.roll(P, -1, 0) - P, axis=1); trib = 0.5*(seg + np.roll(seg, 1))
        ib = np.array([k for k, c in enumerate(cols) if c in bset])
        wb = trib[ib]/trib[ib].sum(); fr = dF/len(rows)
        for k, w in zip(ib, wb): F[nid(rr, cols[k])] += fr*w
        cb = (P[ib]*wb[:, None]).sum(0)
        t_box = cb[0]*fr[1] - cb[1]*fr[0]                                   # torque of the box forces about the pitch axis
        T = dT/len(rows) - t_box
        A2 = np.sum(P[:, 0]*np.roll(P[:, 1], -1) - np.roll(P[:, 0], -1)*P[:, 1])   # 2 x signed enclosed area
        q = T/A2                                                            # shear flow giving torque T (sign from A2)
        tang = np.roll(P, -1, 0) - P
        for k, c in enumerate(cols):
            F[nid(rr, c), :2] += 0.5*q*(tang[k, :2] + tang[k - 1, :2])
with open(inc, 'w') as f:
    f.write(f'** nodal loads from {outb.split("/")[-1]} at t = {row["Time_[s]"]:.1f} s\n*CLOAD\n')
    for n in np.nonzero(np.abs(F).sum(1) > 0)[0]:
        for k in range(3):
            if F[n, k] != 0: f.write(f'{n+1},{k+1},{F[n, k]:.4e}\n')
p = X
res = dict(time=float(row['Time_[s]']), pitch=float(row['BldPitch1_[deg]']), azimuth=float(row['Azimuth_[deg]']),
           rpm=float(row['RotSpeed_[rpm]']), wind=float(row['Wind1VelX_[m/s]']),
           root_of=dict(Fx=V[0, 0], Fy=V[0, 1], Fz=V[0, 2], Mx=Msec[0, 0], My=Msec[0, 1], Mz=Mz[0]),
           root_fe=dict(Fx=F[:, 0].sum(), Fy=F[:, 1].sum(), Fz=F[:, 2].sum(),
                        Mx=float(np.sum(p[:, 1]*F[:, 2] - p[:, 2]*F[:, 1])), My=float(np.sum(p[:, 2]*F[:, 0] - p[:, 0]*F[:, 2])),
                        Mz=float(np.sum(p[:, 0]*F[:, 1] - p[:, 1]*F[:, 0]))),
           tip_of=dict(dx=float(row['TipDxb1_[m]']), dy=float(row['TipDyb1_[m]'])),
           r=r.tolist(), My_of=Msec[:, 1].tolist(), Mx_of=Msec[:, 0].tolist())
json.dump(res, open(js, 'w'), indent=1)
print(json.dumps({k: (v if not isinstance(v, dict) else {a: round(b/1e6, 3) for a, b in v.items()}) for k, v in res.items() if k not in ('r', 'My_of', 'Mx_of')}))
