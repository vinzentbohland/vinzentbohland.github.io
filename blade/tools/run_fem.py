"""Run the CalculiX analyses on the layered solid blade model (solid.inc from build_fem.py) in <work dir>.
usage: run_fem.py <work dir> <case> [<case> ...]     (cases need load_<case>.inc from fem_loads.py; 'freq' = modal check)
       run_fem.py <work dir> scan <case> [<case> ...]   (buckling spectrum scan, see below)
Static: *STATIC with the OpenFAST section loads -> displacements and strains.
Buckling: CalculiX's *BUCKLE (ARPACK, buckling mode) uses a fixed shift of 1, so it returns the factors closest to 1, not
the lowest. The reference load is therefore scaled by s = 0.1 so that every positive factor is above 1 (pass 1), and then
by s = lambda_est/1.5 (pass 2) to confirm the lowest factor and get its mode; lambda = s * reported factor.
Scan: because the shift is fixed at 1, a reference load scaled by s returns the factors closest to s. Repeating this for
several s maps the buckling spectrum, and each mode is assigned to the region of its largest skin displacement, so that
the first buckling of the main load path (spar caps, inboard panels) can be told apart from the thin outboard panels."""
import sys, os, re, subprocess, json
W = sys.argv[1]; cases = sys.argv[2:]
CCX = os.environ.get('CCX', 'ccx')
def ccx(job):
    subprocess.run([CCX, job], cwd=W, stdout=open(f'{W}/{job}.log', 'w'), stderr=subprocess.STDOUT, check=True)
def scaled(case, s):
    out = []
    for ln in open(f'{W}/load_{case}.inc'):
        if ln.startswith('*'): out.append(ln); continue
        a = ln.strip().split(','); out.append(f'{a[0]},{a[1]},{float(a[2])*s:.6e}\n')
    name = f'load_{case}_s.inc'; open(f'{W}/{name}', 'w').writelines(out); return name
def factors(job):
    t = open(f'{W}/{job}.dat').read().split('B U C K L I N G')[1]
    return [float(v) for v in re.findall(r'^\s+\d+\s+(\S+)\s*$', t, flags=re.M)]
res = json.load(open(f'{W}/results.json')) if os.path.exists(f'{W}/results.json') else {}
SCAN = cases[:1] == ['scan']
if SCAN:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import frd, numpy as np
    m = np.load(f'{W}/mesh.npz'); NCOL = int(m['NCOL']); NG = len(m['srow'])*NCOL; z_r = m['nodes'][::NCOL, 2][:len(m['srow'])]
    wc = m['wcol']
    def where(nid):
        if nid > 7*NG: return dict(z=None, part='web')
        g = (nid - 1) % NG; r, c = divmod(g, NCOL)
        side = 'suction' if c < NCOL//2 else 'pressure'
        if c < wc[1][0] or c > wc[1][1]: part = 'trailing-edge panel'
        elif c <= wc[0][0] or c >= wc[0][1]: part = 'spar cap'
        else: part = 'leading-edge panel'
        return dict(z=float(m['srow'][r]*117.0), part=part, side=side)
    for case in cases[1:]:
        found = []
        for lc in (0.03, 0.15, 0.4, 0.8, 1.5):
            name = scaled(case, lc)
            open(f'{W}/scan_{case}.inp', 'w').write(f'*INCLUDE,INPUT=solid.inc\n*STEP\n*BUCKLE\n8\n*INCLUDE,INPUT={name}\n*NODE FILE\nU\n*END STEP\n')
            ccx(f'scan_{case}'); C_, B_ = frd.read(f'{W}/scan_{case}.frd')
            for b in B_:
                if b['name'] != 'DISP' or b['value'] <= 0: continue
                ids = np.array(list(b['data'])); U_ = np.linalg.norm(np.array([b['data'][i] for i in ids]), axis=1)
                found.append(dict(lam=b['value']*lc, **where(int(ids[np.argmax(U_)]))))
            print(case, lc, sorted(round(f['lam'], 3) for f in found)[-8:], flush=True)
        uniq = {}
        for f in sorted(found, key=lambda f: f['lam']): uniq.setdefault(round(f['lam'], 3), f)
        res.setdefault(case, {})['scan'] = list(uniq.values())
        json.dump(res, open(f'{W}/results.json', 'w'), indent=1)
    sys.exit(0)
for case in cases:
    if case == 'grav':                                   # 1 g along the flapwise axis: mass and tip sag
        open(f'{W}/grav.inp', 'w').write('*INCLUDE,INPUT=solid.inc\n*STEP\n*STATIC\n*DLOAD\nEALL,GRAV,9.81,1.,0.,0.\n'
                                         '*NODE FILE\nU\n*EL PRINT,ELSET=EALL,TOTALS=ONLY\nEMAS\n*END STEP\n')
        ccx('grav'); t = open(f'{W}/grav.dat').read()
        mass = float(re.search(r'total mass for set EALL[^\n]*\n\s*\n\s*(\S+)', t).group(1))
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import frd
        C_, B_ = frd.read(f'{W}/grav.frd'); U_ = B_[0]['data']
        tipz = max(p[2] for p in C_.values()); tipn = [i for i, p in C_.items() if p[2] > tipz - 1e-6]
        res['grav'] = dict(mass=mass, tip_ux=sum(U_[i][0] for i in tipn)/len(tipn))
        continue
    if case == 'freq':
        open(f'{W}/freq.inp', 'w').write('*INCLUDE,INPUT=solid.inc\n*STEP\n*FREQUENCY\n6\n*NODE FILE\nU\n*END STEP\n')
        ccx('freq'); t = open(f'{W}/freq.dat').read().split('E I G E N V A L U E   O U T P U T')[1]
        res['freq'] = [float(m) for m in re.findall(r'^\s+\d+\s+\S+\s+\S+\s+(\S+)\s+\S+\s*$', t, flags=re.M)][:6]
        continue
    open(f'{W}/static_{case}.inp', 'w').write(f'*INCLUDE,INPUT=solid.inc\n*STEP\n*STATIC\n*INCLUDE,INPUT=load_{case}.inc\n'
                                             f'*NODE FILE\nU\n*EL FILE\nE,S\n*NODE PRINT,NSET=ROOT,TOTALS=ONLY\nRF\n*END STEP\n')
    ccx(f'static_{case}')
    lam = None; passes = []
    for s in (0.1, None):
        if s is None: s = lam/1.5
        name = scaled(case, s)
        open(f'{W}/buckle_{case}.inp', 'w').write(f'*INCLUDE,INPUT=solid.inc\n*STEP\n*BUCKLE\n6\n*INCLUDE,INPUT={name}\n'
                                                 f'*NODE FILE\nU\n*END STEP\n')
        ccx(f'buckle_{case}'); f = factors(f'buckle_{case}')
        pos = sorted(v*s for v in f if v > 0); lam = pos[0]; passes.append(dict(s=s, reported=f, lambdas=pos))
        print(case, 'scale', round(s, 4), 'factors', [round(v*s, 3) for v in f], flush=True)
    res[case] = dict(buckling=passes, lam=lam, mode_scale=passes[-1]['s'])
    json.dump(res, open(f'{W}/results.json', 'w'), indent=1)
json.dump(res, open(f'{W}/results.json', 'w'), indent=1)
