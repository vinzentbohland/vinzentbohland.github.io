"""Pack the CalculiX results of the blade model for blade.html.
usage: fem_export.py <work dir> <IEA-15-240-RWT.yaml> <out dir>
Writes <out>/blade.json (metadata, layup, statistics, validation) and <out>/blade.bin (Int16/Uint8 arrays).
Display surface = outer mould line at the element-boundary rows of the mesh (every node around the section)."""
import sys, os, json, numpy as np, yaml
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import frd
W, Y, OUT = sys.argv[1:4]; os.makedirs(OUT, exist_ok=True)
m = np.load(f'{W}/mesh.npz'); X = m['nodes']; NCOL = int(m['NCOL']); srow = m['srow']; NS = int(m['NS'])
res = json.load(open(f'{W}/results.json'))
rows = np.arange(0, 2*NS + 1, 2); NR = len(rows)
gid = (rows[:, None]*NCOL + np.arange(NCOL)[None, :])                  # grid index (0-based) of display vertices
V = X[gid.ravel()]                                                      # (NR*NCOL, 3)
# spanwise unit tangent and outward normal per vertex
Vg = V.reshape(NR, NCOL, 3)
ts = np.gradient(Vg, axis=0); ta = np.roll(Vg, -1, 1) - np.roll(Vg, 1, 1)
nv = np.cross(ts, ta); nv /= np.linalg.norm(nv, axis=2, keepdims=True)
ts = ts - nv*np.sum(ts*nv, axis=2, keepdims=True); ts /= np.linalg.norm(ts, axis=2, keepdims=True)
ts = ts.reshape(-1, 3); nv = nv.reshape(-1, 3)
blobs = []; offset = 0
def add(name, arr, dtype):
    global offset
    a = np.ascontiguousarray(arr, dtype=dtype); b = a.tobytes(); pad = (-len(b)) % 4
    blobs.append(b + b'\0'*pad); d = dict(offset=offset, dtype=np.dtype(dtype).name, shape=list(a.shape)); offset += len(b) + pad
    return d
def q16(a, lo=None, hi=None):
    lo = float(np.min(a)) if lo is None else lo; hi = float(np.max(a)) if hi is None else hi
    sp = (hi - lo) or 1.0
    return np.round((a - lo)/sp*65535 - 32768).astype(np.int16), lo, sp
meta = dict(nrows=NR, ncol=NCOL, span=srow[rows].tolist(), z=Vg[:, 0, 2].round(3).tolist())
qv, lo, sp = q16(V, V.min(), V.max()); meta['pos'] = dict(add('pos', qv, np.int16), lo=lo, span=sp)

# ---------- layup per element (rows of elements x 60 elements around) ----------
NC = NCOL//2; pl = m['plies']; ek = m['ekind']
shell = np.nonzero(ek == 0)[0]
core = m['core']                     # carbon fraction + 2 * glass-uni fraction of the core ply (from build_fem)
# recover fractions: build_fem stores carbon + 2*uni; rebuild exactly from the model include instead
inc = open(f'{W}/model.inc').read()
import re
mats = {}
for mm in re.finditer(r'\*MATERIAL,NAME=(M\d+)\n\*ELASTIC,TYPE=ENGINEERING CONSTANTS\n([^\n]*)\n', inc):
    mats[mm.group(1)] = float(mm.group(2).split(',')[0])
secs = re.findall(r'\*SHELL SECTION,ELSET=E(\d+),COMPOSITE[^\n]*\n([^\n]*)\n([^\n]*)\n([^\n]*)\n', inc)
E1 = np.zeros((len(ek), 3)); T = np.zeros((len(ek), 3))
for e, *ln in secs:
    e = int(e) - 1
    for k, l in enumerate(ln):
        a = l.split(','); T[e, k] = float(a[0]); E1[e, k] = mats[a[2]]
lay = dict(nrows=NS, nel=NC)
lay['t'] = add('lay_t', np.round(T[shell].reshape(NS, NC, 3)*1e4).astype(np.uint16), np.uint16)      # 0.1 mm
lay['E'] = add('lay_E', np.round(E1[shell].reshape(NS, NC, 3)/1e8).astype(np.uint16), np.uint16)     # 0.1 GPa
web = np.nonzero(ek > 0)[0]
lay['web_t'] = [[float(T[e].sum()) for e in web if ek[e] == w] for w in (1, 2)]
lay['web_cols'] = m['wcol'].tolist(); lay['web_rows'] = [int(m['rows_w'][0]), int(m['rows_w'][-1])]
# dominant material class per vertex for the 3D layup view: 0 skin only/root, 1 carbon cap, 2 glass-uni, 3 foam core
d = yaml.safe_load(open(Y)); MAT = {mm['name']: mm for mm in d['materials']}
# dominant material of the core ply, from build_fem's own layup code (run up to the element frames, writes nothing)
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'build_fem.py')).read().split('# ---------------- element frames')[0]
ns = {'__name__': 'layup'}; argv0 = sys.argv; sys.argv = ['build_fem.py', Y, '/tmp/blade_layup_scratch']; exec(src, ns); sys.argv = argv0
CLS = {'CarbonUD': 1, 'glass_uni': 2, 'medium_density_foam': 3}
dom = np.array([CLS.get(max(dict(ns['sect'][e][1][1]).items(), key=lambda kv: kv[1])[0], 0) for e in shell], np.uint8)
cls_e = dom
lay['cls'] = add('lay_cls', dom.reshape(NS, NC), np.uint8)
cls_v = np.zeros((NR, NCOL), np.uint8)
ce = cls_e.reshape(NS, NC)
for r in range(NR):
    for c in range(NCOL):
        er = min(r, NS - 1); ec = (c//2) % NC
        cls_v[r, c] = ce[er, ec]
meta['cls'] = add('cls', cls_v.ravel(), np.uint8)

# ---------- static results and buckling modes ----------
ZMAX = 0.97*117.0
meta['zmax'] = ZMAX
cases = {}
for case in ('U12', 'ECD', 'PARK'):
    L = json.load(open(f'{W}/load_{case}.json'))
    C, B = frd.read(f'{W}/static_{case}.frd')
    U = B[[b['name'] for b in B].index('DISP')]['data']; Es = B[[b['name'] for b in B].index('TOSTRAIN')]['data']
    ids = gid.ravel() + 1
    u = np.array([U[i] for i in ids])
    e6 = np.array([Es[i] for i in ids])                                   # exx eyy ezz exy eyz ezx (tensor)
    Et = np.zeros((len(ids), 3, 3))
    Et[:, 0, 0], Et[:, 1, 1], Et[:, 2, 2] = e6[:, 0], e6[:, 1], e6[:, 2]
    Et[:, 0, 1] = Et[:, 1, 0] = e6[:, 3]; Et[:, 1, 2] = Et[:, 2, 1] = e6[:, 4]; Et[:, 0, 2] = Et[:, 2, 0] = e6[:, 5]
    eps = np.einsum('ni,nij,nj->n', ts, Et, ts)                            # spanwise strain at the outer surface
    tip = np.nonzero(np.isin(np.arange(len(ids))//NCOL, [NR - 1]))[0]
    cq = {}
    qu, ulo, usp = q16(u); cq['disp'] = dict(add(f'{case}_disp', qu, np.int16), lo=ulo, span=usp)
    qe, elo, esp = q16(eps); cq['strain'] = dict(add(f'{case}_strain', qe, np.int16), lo=elo, span=esp)
    epsr = eps.reshape(NR, NCOL)
    ok = Vg[:, 0, 2] <= ZMAX                                              # outermost 3 % left out (tip closure, see page)
    cq['strain_max'] = [round(float(v), 7) if o else None for v, o in zip(epsr.max(1), ok)]
    cq['strain_min'] = [round(float(v), 7) if o else None for v, o in zip(epsr.min(1), ok)]
    em = np.where(np.repeat(ok, NCOL), eps, 0.0); k = np.argmax(em); j = np.argmin(em)
    cq['peak_t'] = dict(v=float(eps[k]), z=float(V[k, 2]), col=int(k % NCOL)); cq['peak_c'] = dict(v=float(eps[j]), z=float(V[j, 2]), col=int(j % NCOL))
    cq['tip'] = dict(fe_dx=float(u[tip, 0].mean()), fe_dy=float(u[tip, 1].mean()), of_dx=L['tip_of']['dx'], of_dy=L['tip_of']['dy'])
    cq['of'] = {k_: L[k_] for k_ in ('time', 'pitch', 'azimuth', 'rpm', 'wind')}
    cq['root_of'] = L['root_of']; cq['root_fe'] = L['root_fe']
    cq['My_of'] = dict(r=L['r'], v=L['My_of'])
    # buckling mode (pass 2): pick the frd block whose factor * scale is the lowest positive factor
    R = res[case]; s = R['mode_scale']; lam = R['lam']
    Cb, Bb = frd.read(f'{W}/buckle_{case}.frd')
    blk = min((b for b in Bb if b['name'] == 'DISP' and b['value'] > 0), key=lambda b: abs(b['value']*s - lam))
    um = np.array([blk['data'][i] for i in ids]); un = np.sum(um*nv, axis=1); un /= np.max(np.abs(un))
    qn, nlo, nsp = q16(un, -1.0, 1.0); cq['mode'] = dict(add(f'{case}_mode', qn, np.int16), lo=nlo, span=nsp)
    kk = np.argmax(np.abs(un)); cq['lam'] = lam; cq['lams'] = R['buckling'][-1]['lambdas'][:4]
    cq['mode_at'] = dict(z=float(V[kk, 2]), col=int(kk % NCOL))
    cq['scan'] = R.get('scan', [])
    cases[case] = cq
meta['cases'] = cases; meta['layup'] = lay
meta['freq_fe'] = res.get('freq')
Cf, Bf = frd.read(f'{W}/freq.frd'); tipids = (rows[-1]*NCOL + np.arange(NCOL)) + 1
meta['freq_dir'] = ['flap' if abs(np.mean([b['data'][i][0] for i in tipids])) > abs(np.mean([b['data'][i][1] for i in tipids])) else 'edge'
                    for b in Bf if b['name'] == 'DISP'][:4]
import beam_check as bc
zz = np.linspace(0, 117, 2001); LU = json.load(open(f'{W}/load_U12.json'))
meta['validation'] = dict(mass_fe=res['grav']['mass'], mass_ref=bc.mass(Y), sag_fe=res['grav']['tip_ux'], sag_ref=bc.gravity_sag(Y),
                          f_fe=res['freq'][:4], f_ref=bc.freqs(Y),
                          tipU12_beam=bc.deflection(Y, zz, np.interp(zz, LU['r'], LU['My_of'])))
meta['allow'] = {n: dict(et=MAT[n]['Xt'][0]/MAT[n]['E'][0] if isinstance(MAT[n]['E'], list) else MAT[n]['Xt']/MAT[n]['E'],
                         ec=MAT[n]['Xc'][0]/MAT[n]['E'][0] if isinstance(MAT[n]['E'], list) else MAT[n]['Xc']/MAT[n]['E'])
                 for n in ('CarbonUD', 'glass_triax', 'glass_uni')}
open(f'{OUT}/blade.bin', 'wb').write(b''.join(blobs))
json.dump(meta, open(f'{OUT}/blade.json', 'w'), separators=(',', ':'))
print('blade.bin', offset, 'bytes; blade.json', os.path.getsize(f'{OUT}/blade.json'), 'bytes')
