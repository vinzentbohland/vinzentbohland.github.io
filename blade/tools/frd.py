"""Minimal reader for CalculiX .frd result files (ASCII): node coordinates and nodal result blocks."""
import numpy as np

def read(path):
    """Returns (coords dict id->xyz, list of blocks); block = dict(name, step, value, data: id -> np.array)."""
    coords, blocks = {}, []
    with open(path) as f:
        lines = f.readlines()
    i = 0; n = len(lines); cur_val = 0.0; cur_step = 0
    while i < n:
        ln = lines[i]
        if ln.startswith('    2C'):
            i += 1
            while not lines[i].startswith(' -3'):
                s = lines[i]; coords[int(s[3:13])] = np.array([float(s[13:25]), float(s[25:37]), float(s[37:49])]); i += 1
        elif ln.startswith('  100C'):
            cur_val = float(ln[12:24]); cur_step = int(ln[58:63]) if ln[58:63].strip() else 0
            i += 1; name = lines[i][5:13].strip(); ncomp = int(lines[i][13:18]); i += 1
            while lines[i].startswith(' -5'): i += 1
            data = {}
            while not lines[i].startswith(' -3'):
                s = lines[i]
                if s.startswith(' -1'):
                    nid = int(s[3:13]); vals = [float(s[13 + 12*k:25 + 12*k]) for k in range((len(s.rstrip()) - 13)//12)]
                    i += 1
                    while i < n and lines[i].startswith(' -2'):
                        s2 = lines[i]; vals += [float(s2[13 + 12*k:25 + 12*k]) for k in range((len(s2.rstrip()) - 13)//12)]; i += 1
                    data[nid] = np.array(vals[:ncomp]); continue
                i += 1
            blocks.append(dict(name=name, value=cur_val, step=cur_step, data=data))
        i += 1
    return coords, blocks
