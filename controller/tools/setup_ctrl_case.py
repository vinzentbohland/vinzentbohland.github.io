"""Turn an of_setup_case.py case into a controller case: uniform wind file (WindType 2) or TurbSim box,
still water (WaveMod 0), and a given ROSCO DISCON.IN.
usage: setup_ctrl_case.py <case_dir> <name> <DISCON.IN> [uni_file]"""
import sys, re, shutil, os
case, name, disc = sys.argv[1:4]; uni = sys.argv[4] if len(sys.argv) > 4 else None
M = f'{case}/IEA-15-240-RWT-Monopile'; C = f'{case}/IEA-15-240-RWT'
def setval(s, key, val):
    s2, n = re.subn(rf'^(\s*)(\S+)(\s+{re.escape(key)}\s)', lambda m: f'{m.group(1)}{val}{m.group(3)}', s, count=1, flags=re.M)
    assert n == 1, key
    return s2
def edit(path, fn):
    s = open(path).read(); open(path, 'w').write(fn(s))
edit(f'{M}/IEA-15-240-RWT-Monopile_SeaState.dat', lambda s: setval(s, 'WaveMod', '0'))
if uni: edit(f'{C}/IEA-15-240-RWT_InflowFile.dat', lambda s: setval(s, 'Filename_Uni', f'"{os.path.abspath(uni)}"'))
shutil.copy(disc, f'{M}/IEA-15-240-RWT-Monopile_DISCON.IN')
print('ok', name)
