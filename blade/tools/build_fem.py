"""Composite shell FE model of the IEA-15-240-RWT blade from its windIO ontology file, for CalculiX (ccx 2.2x).
usage: build_fem.py IEA-15-240-RWT.yaml <out dir>
Writes <out>/model.inc (nodes, S8R elements, materials, composite sections, root clamp) and <out>/mesh.npz.

Frame = ElastoDyn blade frame b at zero pitch: x flapwise (+ downwind, suction side), y toward the trailing edge,
z along the pitch axis from the blade root. Units SI (m, N, Pa, kg).

Modelling choices (indicative model, not a certification model):
* Outer mould line from the airfoil family (interpolated on relative thickness, as in turbine/tools/build_rwt.py);
  flatback trailing edges are closed with a smooth correction over the aft chord.
* Shell reference surface = outer mould line, laminate offset inward (OFFSET=0.5, outward normals).
* windIO layers are lumped into 3 plies per element so CalculiX's per-ply expansion stays affordable:
  outer skin (gelcoat + triax), core level (spar cap / LE+TE uni reinforcement / foam filler, mixed by arc overlap),
  inner skin (triax). Mixed plies get thickness-weighted engineering constants (Voigt), mass is conserved.
* Two shear webs as sandwich shells (biax / foam / biax) between their windIO attachment points, s = 0.1 .. 0.975.
* Material axis 1 = spanwise tangent of each element, 3 = shell normal (per-element orientation)."""
import sys, os, yaml, numpy as np
from scipy.interpolate import PchipInterpolator as P

d = yaml.safe_load(open(sys.argv[1])); out = sys.argv[2]; os.makedirs(out, exist_ok=True)
B = d['components']['blade']; O = B['outer_shape']; S = B['structure']; RA = B['reference_axis']
f = lambda e: P(e['grid'], e['values'])
lin = lambda e: (lambda s: np.interp(s, e['grid'], e['values']))

# ---------------- airfoil family (as build_rwt.py, finer and with closed trailing edge) ----------------
NP = 400
xc = 0.5 * (1 - np.cos(np.linspace(0, np.pi, NP)))
def resample(a):
    x = np.array(a['coordinates']['x']); y = np.array(a['coordinates']['y']); i = np.argmin(x)
    xu, yu = x[:i+1][::-1], y[:i+1][::-1]; xl, yl = x[i:], y[i:]
    return np.interp(xc, xu, yu), np.interp(xc, xl, yl)
fam = sorted([(a['rthick'], *resample(a)) for a in d['airfoils']], key=lambda t: t[0])
def airfoil(rt):
    th = np.array([t[0] for t in fam]); j = np.clip(np.searchsorted(th, rt), 1, len(th) - 1)
    t0, t1 = fam[j-1], fam[j]; w = np.clip((rt - t0[0]) / (t1[0] - t0[0]), 0, 1)
    yu = (1-w)*t0[1] + w*t1[1]; yl = (1-w)*t0[2] + w*t1[2]
    s = rt / max(np.max(yu - yl), 1e-9); yc = 0.5*(yu + yl); yu, yl = yc + s*(yu - yc), yc + s*(yl - yc)
    gm = 0.5*(yu[-1] + yl[-1]); wt = np.clip((xc - 0.92) / 0.08, 0, 1)**2          # close the trailing edge over the last 8 % chord
    return yu - wt*(yu[-1] - gm), yl - wt*(yl[-1] - gm)

def section(s):
    """Closed profile in the b frame at span fraction s: points from TE over the suction side to LE, then pressure side
    back to TE (windIO nd_arc direction). Returns xy (N,2), nd (N,), z, nd of the LE."""
    chord = f(O['chord'])(s); tw = np.radians(f(O['twist'])(s)); off = f(O['section_offset_y'])(s)
    rt = np.clip(f(O['rthick'])(s), 0.18, 1.0)
    yu, yl = airfoil(rt)
    cx = np.concatenate([xc[::-1], xc[1:]]); cy = np.concatenate([yu[::-1], yl[1:]])
    a = off - cx*chord; t = cy*chord                                                # a + toward LE, t + suction side
    rot = a*np.cos(tw) + t*np.sin(tw); flap = -a*np.sin(tw) + t*np.cos(tw)
    xy = np.c_[flap + f(RA['x'])(s), -rot + f(RA['y'])(s)]                         # y_b toward TE
    seg = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]; nd = seg / seg[-1]
    return xy, nd, float(f(RA['z'])(s)), nd[NP-1]

# ---------------- anchors / layers ----------------
A = {a['name']: a for a in S['anchors']}
def handle(ref):
    a = A[ref['anchor']['name']][ref['anchor']['handle']]; return lin(a)
layers = []
for L in S['layers']:
    if 'web' in L: continue
    layers.append(dict(name=L['name'], mat=L['material'], t=lin(L['thickness']),
                       a=handle(L['start_nd_arc']), b=handle(L['end_nd_arc'])))
GROUP = {'UV_protection': 2, 'Shell_skin': 2, 'Shell_skin_inner': 0}                # 0 inner, 1 core, 2 outer
webs = {}
for L in S['layers']:
    if 'web' in L: webs.setdefault(L['web'], []).append((L['material'], lin(L['thickness'])))
wa = {w: (lin(A[w]['start_nd_arc']), lin(A[w]['end_nd_arc'])) for w in ('web0', 'web1')}   # SS / PS attachment
LEa = lin(A['LE']['start_nd_arc'])

M = {}
for m in d['materials']:
    if m['name'] not in ('Gelcoat', 'glass_uni', 'CarbonUD', 'glass_biax', 'glass_triax', 'medium_density_foam'): continue
    if m['orth']:
        E, G, nu = m['E'], m['G'], m['nu']
    else:
        E, G, nu = [m['E']]*3, [m['G']]*3, [m['nu']]*3
    M[m['name']] = dict(E=np.array(E, float), G=np.array(G, float), nu=np.array(nu, float), rho=float(m['rho']),
                        Xt=m['Xt'], Xc=m['Xc'])
MATS = list(M)

# ---------------- mesh topology ----------------
SEG = [14, 6, 10, 10, 6, 14]                       # TE-web1(SS)-web0(SS)-LE-web0(PS)-web1(PS)-TE, elements
NC = sum(SEG); NCOL = 2*NC                         # nodes around (closed, col 0 = TE)
NW = 4                                             # elements across a web
se = np.unique(np.round(np.concatenate([np.linspace(0, 0.1, 9), np.linspace(0.1, 0.55, 76),
                                        np.linspace(0.55, 0.975, 46), np.linspace(0.975, 1, 3)]), 6))
NS = len(se) - 1
srow = np.empty(2*NS + 1); srow[0::2] = se; srow[1::2] = 0.5*(se[:-1] + se[1:])
sw0, sw1 = 0.1, 0.96                                   # webs end at 96 % span (windIO: 97.5 %), see build notes
def breaks(s):
    s = np.clip(s, sw0, sw1)                        # hold the web positions outside the webbed span
    return np.array([0, wa['web1'][0](s), wa['web0'][0](s), LEa(s), wa['web0'][1](s), wa['web1'][1](s), 1.0])
colnd = np.zeros((len(srow), NCOL + 1))
for r, s in enumerate(srow):
    bk = breaks(s); bk[3] = LEa(s); c = 0
    for k, n in enumerate(SEG):
        colnd[r, c:c + 2*n + 1] = np.linspace(bk[k], bk[k+1], 2*n + 1); c += 2*n
X = np.zeros((len(srow), NCOL, 3)); prof = []
for r, s in enumerate(srow):
    xy, nd, z, ndle = section(s); le = LEa(s)
    q = colnd[r, :NCOL]
    m = np.where(q <= le, q*ndle/le, ndle + (q - le)*(1 - ndle)/(1 - le))       # anchor nd -> own nd (match the LE)
    X[r, :, 0] = np.interp(m, nd, xy[:, 0]); X[r, :, 1] = np.interp(m, nd, xy[:, 1]); X[r, :, 2] = z
nid = lambda r, c: r*NCOL + (c % NCOL) + 1
nodes = X.reshape(-1, 3)
elems, ekind, emeta = [], [], []                   # emeta: (s_centre, nd_a, nd_b) for shells, (s, web) for webs
for ie in range(NS):
    r = 2*ie
    for je in range(NC):
        c = 2*je
        elems.append([nid(r, c), nid(r+2, c), nid(r+2, c+2), nid(r, c+2), nid(r+1, c), nid(r+2, c+1), nid(r+1, c+2), nid(r, c+1)])
        ekind.append(0); emeta.append((srow[r+1], colnd[r+1, c], colnd[r+1, c+2]))
# webs
wcol = {'web1': (2*SEG[0], 2*(SEG[0]+SEG[1]+SEG[2]+SEG[3]+SEG[4])),              # (suction col, pressure col)
        'web0': (2*(SEG[0]+SEG[1]), 2*(SEG[0]+SEG[1]+SEG[2]+SEG[3]))}
rows_w = [r for r in range(len(srow)) if sw0 - 1e-9 <= srow[r] <= sw1 + 1e-9]
extra = []; wid = {}
nxt = len(nodes) + 1
for w, (cs, cp) in wcol.items():
    for r in rows_w:
        pa, pb = X[r, cs % NCOL], X[r, cp % NCOL]
        for k in range(2*NW + 1):
            if k == 0: wid[w, r, k] = nid(r, cs)
            elif k == 2*NW: wid[w, r, k] = nid(r, cp)
            else:
                wid[w, r, k] = nxt; nxt += 1; extra.append(pa + (pb - pa)*k/(2*NW))
    for r in rows_w[:-1:2]:
        if r + 2 > rows_w[-1]: break
        for k in range(0, 2*NW, 2):
            W = lambda rr, kk: wid[w, rr, kk]
            elems.append([W(r, k), W(r+2, k), W(r+2, k+2), W(r, k+2), W(r+1, k), W(r+2, k+1), W(r+1, k+2), W(r, k+1)])
            ekind.append(1 if w == 'web0' else 2); emeta.append((srow[r+1], 0, 0))
nodes = np.vstack([nodes, np.array(extra)])
elems = np.array(elems); ekind = np.array(ekind)

# ---------------- layups ----------------
def mix(parts):
    """parts: list of (material, thickness). Returns thickness and Voigt-mixed constants."""
    t = sum(p[1] for p in parts)
    if t <= 0: return 0.0, None
    w = {}
    for m, tt in parts: w[m] = w.get(m, 0) + tt/t
    return t, w
def mat_key(w, q=0.05):
    """Quantise mixture fractions (to keep the number of CalculiX materials small)."""
    items = sorted(w.items(), key=lambda kv: -kv[1]); fr = np.array([v for _, v in items])
    fr = np.round(fr/q)*q; fr[0] = 1 - fr[1:].sum()
    return tuple((m, round(float(v), 3)) for (m, _), v in zip(items, fr) if v > 1e-9)
TMIN = 2e-4
sect = []                                           # per element: list of 3 (thickness, matkey) inner->outer
mass_e = np.zeros(len(elems))
for e, (k, (s, na, nb)) in enumerate(zip(ekind, emeta)):
    if k == 0:
        g = [[], [], []]
        for L in layers:
            t = float(L['t'](s))
            if t <= 0: continue
            a, b = float(L['a'](s)), float(L['b'](s))
            ov = max(0.0, min(nb, b) - max(na, a)) / (nb - na)
            if ov > 0: g[GROUP.get(L['name'], 1)].append((L['mat'], t*ov))
        plies = [mix(parts) for parts in g]
        # a missing ply level is filled by splitting a neighbouring ply (same material), so that every element keeps
        # 3 plies without adding material or very thin soft layers
        for gi in (1, 0):
            if plies[gi][0] < TMIN:
                src = 2 if gi == 1 else 1
                if plies[src][0] < TMIN: src = 2
                t, w = plies[src]; plies[src] = (t/2, w); plies[gi] = (t/2, w)
        plies = [(t, mat_key(w)) for t, w in plies]
    else:
        w = 'web0' if k == 1 else 'web1'; plies = []
        for m, tf in webs[w]:
            plies.append((max(float(tf(s)), TMIN), ((m, 1.0),)))
    sect.append(plies)
mkeys = sorted({p[1] for pl in sect for p in pl})
mname = {k: f'M{i}' for i, k in enumerate(mkeys)}
def props(key):
    E = sum(M[m]['E']*v for m, v in key); G = sum(M[m]['G']*v for m, v in key)
    nu = sum(M[m]['nu']*v for m, v in key); rho = sum(M[m]['rho']*v for m, v in key)
    return E, G, nu, rho

# ---------------- element frames, areas, mass ----------------
def frame(e):
    p = nodes[elems[e, :4] - 1]
    t1 = (p[1] + p[2] - p[0] - p[3]); t2 = (p[3] + p[2] - p[0] - p[1])
    nrm = np.cross(t1, t2); area = 0.5*np.linalg.norm(np.cross(p[2] - p[0], p[3] - p[1]))
    if ekind[e] == 0:
        a = t1 - nrm*np.dot(t1, nrm)/np.dot(nrm, nrm)         # spanwise, in plane
    else:
        a = t1 if abs(t1[2]) > abs(t2[2]) else t2               # web: the edge running along the span
        a = a - nrm*np.dot(a, nrm)/np.dot(nrm, nrm)
    a /= np.linalg.norm(a); b = np.cross(nrm/np.linalg.norm(nrm), a)
    return a, b, area
fr = [frame(e) for e in range(len(elems))]
for e, pl in enumerate(sect):
    mass_e[e] = fr[e][2]*sum(t*props(k)[3] for t, k in pl)

# ---------------- write CalculiX include ----------------
with open(f'{out}/model.inc', 'w') as F:
    F.write('** IEA-15-240-RWT blade, composite S8R shell model generated by blade/tools/build_fem.py\n*NODE,NSET=NALL\n')
    used = np.zeros(len(nodes), bool); used[elems.ravel() - 1] = True   # grid nodes at (odd row, odd column) are not S8R nodes
    for i, p in enumerate(nodes):
        if used[i]: F.write(f'{i+1},{p[0]:.6f},{p[1]:.6f},{p[2]:.6f}\n')
    F.write('*ELEMENT,TYPE=S8R,ELSET=EALL\n')
    for i, c in enumerate(elems): F.write(f'{i+1},' + ','.join(map(str, c)) + '\n')
    F.write('*NSET,NSET=ROOT\n')
    for c in range(NCOL): F.write(f'{nid(0, c)},\n')
    for k in mkeys:
        E, G, nu, rho = props(k)
        F.write(f'*MATERIAL,NAME={mname[k]}\n*ELASTIC,TYPE=ENGINEERING CONSTANTS\n'
                f'{E[0]:.5e},{E[1]:.5e},{E[2]:.5e},{nu[0]:.4f},{nu[1]:.4f},{nu[2]:.4f},{G[0]:.5e},{G[1]:.5e}\n{G[2]:.5e},0.\n'
                f'*DENSITY\n{rho:.3f}\n')
    for e, pl in enumerate(sect):
        a, b, _ = fr[e]
        F.write(f'*ORIENTATION,NAME=O{e+1}\n{a[0]:.5f},{a[1]:.5f},{a[2]:.5f},{b[0]:.5f},{b[1]:.5f},{b[2]:.5f}\n')
        F.write(f'*ELSET,ELSET=E{e+1}\n{e+1}\n')
        F.write(f'*SHELL SECTION,ELSET=E{e+1},COMPOSITE,OFFSET={0.5 if ekind[e] == 0 else 0.0}\n')
        for t, k in pl: F.write(f'{t:.6f},,{mname[k]},O{e+1}\n')
    F.write('*BOUNDARY\nROOT,1,6\n')

# ---------------- layered solid (C3D20R) version: no shell expansion, so no CalculiX "knots" ----------------
# CalculiX expands composite shells into one C3D20R per ply and joins elements of different thickness or direction
# with rigid "knots"; in *BUCKLE those produced spurious buckling factors of 1.0 for this blade. The solid model
# builds the same plies explicitly with shared nodes (ply thicknesses averaged to the nodes), and ties the webs to
# the inner skin with *TIE. It is used for all analyses on the page.
NG = len(X.reshape(-1, 3))                               # skin grid nodes (incl. unused odd/odd ones)
shell_e = np.nonzero(ekind == 0)[0]
cnt = np.zeros(NG); tn = np.zeros((NG, 3)); nrm_n = np.zeros((NG, 3))
for e in shell_e:
    a, b, area = fr[e]; nv = np.cross(a, b)
    for g in elems[e] - 1:
        cnt[g] += area; tn[g] += area*np.array([p[0] for p in sect[e]]); nrm_n[g] += area*nv
usedg = cnt > 0
tn[usedg] /= cnt[usedg, None]
nrm_n[usedg] /= np.linalg.norm(nrm_n[usedg], axis=1)[:, None]
# Limit the laminate to 45 % of the local depth of the section (distance along the inward normal to the opposite
# skin), so that the two skins cannot cross near the closed trailing edge; plies are scaled proportionally.
NR_ = len(srow)
def ray_depth(Pr, i, nv):
    o = Pr[i, :2]; dv = -nv[:2]/max(np.linalg.norm(nv[:2]), 1e-12); best = np.inf; n_ = len(Pr)
    for j in range(n_):
        if j in (i, (i - 1) % n_) : continue
        a, b = Pr[j, :2], Pr[(j + 1) % n_, :2]
        Mx = np.array([dv, a - b]).T
        if abs(np.linalg.det(Mx)) < 1e-14: continue
        tt, uu = np.linalg.solve(Mx, a - o)
        if tt > 1e-6 and -1e-9 <= uu <= 1 + 1e-9: best = min(best, tt)
    return best
scale = np.ones(NG)
for r in range(NR_):
    cols = np.arange(NCOL) if r % 2 == 0 else np.arange(0, NCOL, 2)
    Pr = P0_ = X[r][cols]
    for ii, c in enumerate(cols):
        g = r*NCOL + c
        if not usedg[g]: continue
        dpt = ray_depth(Pr, ii, nrm_n[g]) if c != 0 else np.inf
        if tn[g].sum() > 0.45*dpt: scale[g] = 0.45*dpt/tn[g].sum()
    g0 = r*NCOL                                                   # trailing-edge node: as thin as its neighbours
    nb = [r*NCOL + cols[1], r*NCOL + cols[-1]]
    scale[g0] = min(1.0, min(scale[q]*tn[q].sum() for q in nb)/max(tn[g0].sum(), 1e-9))
tn *= scale[:, None]
# mid-edge nodes take the mean depth and normal of their two corner nodes, so every brick face is consistent
for r in range(NR_):
    for c in range(NCOL):
        g = r*NCOL + c
        if not usedg[g] or (r % 2 == 0 and c % 2 == 0): continue
        a_, b_ = ((r-1)*NCOL + c, (r+1)*NCOL + c) if r % 2 else (r*NCOL + c - 1, r*NCOL + (c + 1) % NCOL)
        tn[g] = 0.5*(tn[a_] + tn[b_]); nn = nrm_n[a_] + nrm_n[b_]; nrm_n[g] = nn/np.linalg.norm(nn)
print(f'laminate clamped at {int((scale < 0.999).sum())} nodes near the trailing edge (min scale {scale[usedg].min():.2f})')
# plies in sect are inner, core, outer; interfaces from the outer mould line inward: 0 OML, 1, 2, 3 inner surface
zint = np.c_[np.zeros(NG), tn[:, 2], tn[:, 2] + tn[:, 1], tn.sum(1)]
P0 = X.reshape(-1, 3)
iid = lambda L, g: L*NG + g + 1                          # interface node id
mid = lambda k, g: 4*NG + k*NG + g + 1                   # mid-ply node id (element corners only)
sol_nodes = {}
for g in np.nonzero(usedg)[0]:
    for L in range(4): sol_nodes[iid(L, g)] = P0[g] - nrm_n[g]*zint[g, L]
corner = set()
for e in shell_e: corner.update((elems[e, :4] - 1).tolist())
for g in corner:
    for k in range(3): sol_nodes[mid(k, g)] = P0[g] - nrm_n[g]*0.5*(zint[g, k] + zint[g, k+1])
bricks = []                                              # (nodes[20], element, ply index into sect, kind)
for e in shell_e:
    c = elems[e] - 1
    for k in range(3):                                   # k: interface k (outer side) .. k+1 (inner side); sect ply 2-k
        bot = [iid(k+1, g) for g in c]; top = [iid(k, g) for g in c]       # bottom = inner side, so the Jacobian is positive
        conn = bot[:4] + top[:4] + bot[4:] + top[4:] + [mid(k, g) for g in c[:4]]
        bricks.append((conn, e, 2 - k, 0))
# webs: three plies across the web thickness, NW elements over the height, from inner skin to inner skin
web_nodes = {}; nxt_id = 7*NG + 1; web_end = []
def wnode(key, p):
    global nxt_id
    if key not in web_nodes: web_nodes[key] = (nxt_id, p); nxt_id += 1
    return web_nodes[key][0]
for wi, (w, (cs, cp)) in enumerate(wcol.items()):
    for r in rows_w:
        gs, gp = nid(r, cs) - 1, nid(r, cp) - 1
        A0 = P0[gs] - nrm_n[gs]*zint[gs, 3]; A1 = P0[gp] - nrm_n[gp]*zint[gp, 3]
        s_ = srow[r]; tw = [max(float(tf(s_)), TMIN) for _, tf in webs[w]]; tt = sum(tw)
        hdir = (A1 - A0)/np.linalg.norm(A1 - A0); tdir = np.cross(hdir, [0, 0, 1.0]); tdir /= np.linalg.norm(tdir)
        off = np.r_[0, np.cumsum(tw)] - tt/2
        for k in range(2*NW + 1):
            base = A0 + (A1 - A0)*k/(2*NW)
            for L in range(4): 
                i_ = wnode((wi, r, k, 'i', L), base + tdir*off[L])
                if k in (0, 2*NW): web_end.append(i_)
            if k % 2 == 0 and r % 2 == 0:
                for q in range(3):
                    i_ = wnode((wi, r, k, 'm', q), base + tdir*0.5*(off[q] + off[q+1]))
                    if k in (0, 2*NW): web_end.append(i_)
    wel = [e for e in range(len(elems)) if ekind[e] == (1 if w == 'web0' else 2)]   # same order as created above
    rws = [r for r in rows_w[:-1:2] if r + 2 <= rows_w[-1]]
    ide = 0
    for r in rws:
        for k in range(0, 2*NW, 2):
            e = wel[ide]; ide += 1
            for q in range(3):
                I = lambda rr, kk, L: web_nodes[(wi, rr, kk, 'i', L)][0]
                M_ = lambda rr, kk: web_nodes[(wi, rr, kk, 'm', q)][0]
                quad = [(r, k), (r+2, k), (r+2, k+2), (r, k+2)]; mids = [(r+1, k), (r+2, k+1), (r+1, k+2), (r, k+1)]
                bot = [I(a, b, q) for a, b in quad] + [I(a, b, q) for a, b in mids]
                top = [I(a, b, q+1) for a, b in quad] + [I(a, b, q+1) for a, b in mids]
                # orientation: bottom->top must follow the right-hand normal of the bottom face
                pb = [web_nodes[(wi, a, b, 'i', q)][1] for a, b in quad]; pt = web_nodes[(wi, r, k, 'i', q+1)][1]
                nb = np.cross(pb[1] - pb[0], pb[3] - pb[0])
                if np.dot(nb, pt - pb[0]) < 0: bot, top = top, bot
                conn = bot[:4] + top[:4] + bot[4:] + top[4:] + [M_(a, b) for a, b in quad]
                bricks.append((conn, e, q, wi + 1))
for key, (i_, p) in web_nodes.items(): sol_nodes[i_] = p
with open(f'{out}/solid.inc', 'w') as F:
    F.write('** IEA-15-240-RWT blade, layered C3D20R model generated by blade/tools/build_fem.py\n*NODE,NSET=NALL\n')
    usedn = sorted({i_ for conn, *_ in bricks for i_ in conn})
    for i_ in usedn: p = sol_nodes[i_]; F.write(f'{i_},{p[0]:.6f},{p[1]:.6f},{p[2]:.6f}\n')
    F.write('*ELEMENT,TYPE=C3D20R,ELSET=EALL\n')
    for j, (conn, e, k, kind) in enumerate(bricks): F.write(f'{j+1},' + ','.join(map(str, conn[:15])) + ',\n' + ','.join(map(str, conn[15:])) + '\n')
    for k in mkeys:
        E, G, nu, rho = props(k)
        F.write(f'*MATERIAL,NAME={mname[k]}\n*ELASTIC,TYPE=ENGINEERING CONSTANTS\n'
                f'{E[0]:.5e},{E[1]:.5e},{E[2]:.5e},{nu[0]:.4f},{nu[1]:.4f},{nu[2]:.4f},{G[0]:.5e},{G[1]:.5e}\n{G[2]:.5e},0.\n'
                f'*DENSITY\n{rho:.3f}\n')
    for e in range(len(elems)):
        a, b, _ = fr[e]
        F.write(f'*ORIENTATION,NAME=O{e+1}\n{a[0]:.5f},{a[1]:.5f},{a[2]:.5f},{b[0]:.5f},{b[1]:.5f},{b[2]:.5f}\n')
    for j, (conn, e, k, kind) in enumerate(bricks):
        F.write(f'*ELSET,ELSET=B{j+1}\n{j+1}\n*SOLID SECTION,ELSET=B{j+1},MATERIAL={mname[sect[e][k][1]]},ORIENTATION=O{e+1}\n\n')
    root_ids = [i_ for L in range(4) for c in range(NCOL) for i_ in [iid(L, nid(0, c) - 1)]] + \
               [mid(k, nid(0, c) - 1) for k in range(3) for c in range(0, NCOL, 2)]
    F.write('*NSET,NSET=ROOT\n' + '\n'.join(map(str, root_ids)) + '\n*BOUNDARY\nROOT,1,3\n')
    F.write('*NSET,NSET=WEBEND\n' + '\n'.join(map(str, sorted(set(web_end)))) + '\n')
    inner = [j for j, (conn, e, k, kind) in enumerate(bricks) if kind == 0 and k == 0]   # inner-skin bricks
    F.write('*ELSET,ELSET=INNER\n' + '\n'.join(str(j+1) for j in inner) + '\n')
    F.write('*SURFACE,NAME=SWEB,TYPE=NODE\nWEBEND\n*SURFACE,NAME=MSKIN\nINNER,S1\n*TIE,NAME=WEBTIE,POSITION TOLERANCE=0.05\nSWEB,MSKIN\n')
print(f'solid model: {len(usedn)} nodes, {len(bricks)} C3D20R')

# ---------------- checks vs. the official beam properties ----------------
EP = S['elastic_properties']['inertia_matrix']
zs = np.array([np.mean(nodes[elems[e, :4] - 1, 2]) for e in range(len(elems))])
off_mass = np.trapezoid(EP['mass'], np.array(EP['grid'])*RA['z']['values'][-1])
print(f'nodes {len(nodes)}, elements {len(elems)} (webs {int((ekind > 0).sum())}), materials {len(mkeys)}')
print(f'shell model mass {mass_e.sum():.0f} kg vs windIO beam mass {off_mass:.0f} kg')
np.savez_compressed(f'{out}/mesh.npz', nodes=nodes, elems=elems, ekind=ekind, srow=srow, colnd=colnd, NCOL=NCOL,
                    NS=NS, mass_e=mass_e, zs=zs, wcol=np.array([wcol['web0'], wcol['web1']]), rows_w=np.array(rows_w),
                    plies=np.array([[p[0] for p in pl] for pl in sect]),
                    core=np.array([dict(sect[e][1][1]).get('CarbonUD', 0)*1 + 2*dict(sect[e][1][1]).get('glass_uni', 0) for e in range(len(elems))]))
