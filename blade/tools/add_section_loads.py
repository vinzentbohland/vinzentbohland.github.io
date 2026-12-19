"""Add ElastoDyn section-load outputs (all blade-1 nodes) and root loads to a case made by turbine/tools/of_setup_*.py.
usage: add_section_loads.py <case/IEA-15-240-RWT-Monopile> <name> <tmax>
FLxNT/FLyNT/MLxNT/MLyNT are in the blade frame without structural twist (xb flapwise downwind, yb toward the trailing edge)."""
import sys, re
d, name, tmax = sys.argv[1:4]
p = f'{d}/IEA-15-240-RWT-Monopile_ElastoDyn.dat'; s = open(p).read()
parts = re.split(r'(^[ \t]*OutList\s[^\n]*\n)', s, flags=re.M)
j = parts[2].index('END')
parts[2] = parts[2][:j] + ''.join(f'"{c}"\n' for c in ['RootFxb1', 'RootFyb1', 'RootFzb1', 'RootMzb1', 'BldPitch1']) + parts[2][j:]
j = parts[4].index('END')
parts[4] = ''.join(f'"{c}"\n' for c in ['FLxNT', 'FLyNT', 'FLz', 'MLxNT', 'MLyNT', 'MLz', 'ALx', 'ALy', 'ALz']) + parts[4][j:]
s = ''.join(parts)
s, n = re.subn(r'^(\s*)\S+(\s+BldNd_BladesOut\s)', r'\g<1>1\2', s, flags=re.M); assert n == 1
open(p, 'w').write(s)
f = f'{d}/{name}.fst'; s = open(f).read()
s, n = re.subn(r'^(\s*)\S+(\s+TMax\s)', rf'\g<1>{tmax}\2', s, flags=re.M); assert n == 1
open(f, 'w').write(s)
