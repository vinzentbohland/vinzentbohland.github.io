"""Campbell data for turbine-simulation.html from OpenFAST linearisations (of_setup_lin.py cases).
usage: of_campbell.py <out.json> <tower_SS_Hz> <tower_FA_Hz> <case.fst> ...
MBC3 transform, eigen analysis and per-mode state participation come from openfast_toolbox (postproCampbell).
Modes damped above 50 % of critical are dropped (no resonance possible). The rest are classified by the summed
participation of ElastoDyn degrees of freedom (1st flap, 1st edge, 2nd flap of the blades vs. tower/platform); of each blade whirl pair the lower fixed-frame
frequency is the backward (regressive) and the higher the forward (progressive) whirl. The first tower fore-aft and
side-to-side frequencies are passed in from free-decay time-domain runs of the same model (see the page for why)."""
import sys, os, glob, csv, json, numpy as np
import openfast_toolbox.linearization as lin
out, fSS, fFA = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]); fst = sys.argv[4:]
OP, *_ , modeID_file = lin.postproCampbell(fst, writeModes=False, verbose=False)
base = os.path.dirname(modeID_file)
fam = {'flap1': '1st flapwise', 'edge1': '1st edgewise', 'flap2': '2nd flapwise'}
res = {'wind': [], 'rpm': [], 'modes': {}}
for i in range(len(OP)):
    rows = list(csv.reader(open(f'{base}/Campbell_Point{i+1:02d}.csv')))
    nm = (len(rows[0]) + 4) // 5
    cand = {k: [] for k in fam}; coll = {}
    for m in range(nm):
        c = 5 * m
        try: f = float(rows[1][c + 1]); z = float(rows[3][c + 1])
        except (ValueError, IndexError): continue
        if z > 0.5: continue                                       # (near-)critically damped by aerodynamics: no resonance
        st = [(r[c], abs(float(r[c + 2]))) for r in rows[5:] if len(r) > c + 2 and r[c].startswith('ED') and r[c + 2].strip()]
        w = {k: sum(a for d, a in st if key in d and 'blade' in d) for k, key in fam.items()}
        w['support'] = sum(a for d, a in st if 'Platform' in d or 'tower' in d)
        k = max(w, key=w.get)
        if k == 'support': continue
        cl = sum(a for d, a in st if fam[k] in d and 'collective' in d)
        wh = max([a for d, a in st if fam[k] in d and ('cosine' in d or 'sine' in d)] or [0])
        (coll.setdefault(k, []) if cl > wh else cand[k]).append((f, z))
    res['wind'].append(float(OP['WS_[m/s]'][i])); res['rpm'].append(float(OP['RotSpeed_[rpm]'][i]))
    for k in fam:
        w = sorted(sorted(cand[k], key=lambda fz: fz[1])[:2]) if len(cand[k]) >= 2 else [(np.nan, np.nan)] * 2
        c = sorted(coll.get(k, [(np.nan, np.nan)]))[0]
        for tag, (f, z) in zip(('BW', 'coll', 'FW'), (w[0], c, w[1])):
            res['modes'].setdefault(f'{k}_{tag}', {'f': [], 'zeta': []})
            res['modes'][f'{k}_{tag}']['f'].append(None if np.isnan(f) else round(f, 4))
            res['modes'][f'{k}_{tag}']['zeta'].append(None if np.isnan(z) else round(z, 4))
res['tower'] = {'SS': fSS, 'FA': fFA}
json.dump(res, open(out, 'w'), separators=(',', ':'))
for k, v in res['modes'].items(): print(k, v['f'])
print(res['wind'], res['rpm'])
