"""Create an OpenFAST case directory from the official IEA-15-240-RWT-Monopile deck.
usage: of_setup_case.py <base_dir> <case_dir> <name> <tmax> <windtype> <U|bts> <Hs> <Tp> <pitch0_deg> <rpm0> [plexp]
pitch0/rpm0: initial blade pitch and rotor speed (steady-state values from the turbine's Rotor Performance table)."""
import sys, re, shutil, os
base, case, name, tmax, wtype, wind, Hs, Tp, pitch0, rpm0 = sys.argv[1:11]
plexp = sys.argv[11] if len(sys.argv) > 11 else '0.12'
shutil.copytree(f'{base}/IEA-15-240-RWT', f'{case}/IEA-15-240-RWT', dirs_exist_ok=True)
shutil.copytree(f'{base}/IEA-15-240-RWT-Monopile', f'{case}/IEA-15-240-RWT-Monopile', dirs_exist_ok=True)
M = f'{case}/IEA-15-240-RWT-Monopile'; C = f'{case}/IEA-15-240-RWT'
def edit(path, fn):
    s = open(path).read(); s = fn(s); open(path, 'w').write(s)
def setval(s, key, val):
    s2, n = re.subn(rf'^(\s*)(\S+)(\s+{re.escape(key)}\s)', lambda m: f'{m.group(1)}{val}{m.group(3)}', s, count=1, flags=re.M)
    assert n == 1, key
    return s2
def outlist(s, chans, which=0):
    parts = re.split(r'(^[ \t]*OutList\s[^\n]*\n)', s, flags=re.M)
    # parts: [pre, hdr, body, hdr, body...]; replace body up to END
    i = 2 + 2*which
    body = parts[i]; j = body.index('END')
    parts[i] = ''.join(f'"{c}"\n' for c in chans) + body[j:]
    return ''.join(parts)
ED = ['Azimuth','RotSpeed','GenSpeed','BldPitch1','BldPitch2','BldPitch3','NacYaw',
      'TipDxb1','TipDyb1','TipDxb2','TipDyb2','TipDxb3','TipDyb3','TipClrnc1','TipClrnc2','TipClrnc3',
      'YawBrTDxp','YawBrTDyp','YawBrTDzp','YawBrRDxt','YawBrRDyt','YawBrRDzt',
      'PtfmSurge','PtfmSway','PtfmHeave','PtfmRoll','PtfmPitch','PtfmYaw',
      'RotThrust','RotTorq','RootMxb1','RootMyb1','TwrBsMxt','TwrBsMyt']
def ed(s):
    s = outlist(s, ED, 0)
    for k in (1, 2, 3): s = setval(s, f'BlPitch({k})', pitch0)
    s = setval(s, 'RotSpeed', rpm0)
    s = setval(s, 'BldNd_BladesOut', '3')
    s = outlist(s, ['TDx','TDy'], 1)
    return s
edit(f'{M}/IEA-15-240-RWT-Monopile_ElastoDyn.dat', ed)
edit(f'{M}/IEA-15-240-RWT-Monopile_ServoDyn.dat', lambda s: outlist(setval(s, 'DLL_FileName', '"' + os.environ['DISCON'] + '"'), ['GenPwr','GenTq']))
edit(f'{M}/IEA-15-240-RWT-Monopile_AeroDyn15.dat', lambda s: setval(outlist(s, ['RtVAvgxh','RtFldCp','RtFldCt','RtTSR'], 0), 'BldNd_BladesOut', '0'))
edit(f'{M}/IEA-15-240-RWT-Monopile_SeaState.dat', lambda s: setval(setval(s, 'WaveHs', Hs), 'WaveTp', Tp))
def ifw(s):
    s = outlist(s, ['Wind1VelX','Wind1VelY','Wind1VelZ'])
    s = setval(s, 'WindType', wtype)
    if wtype == '1':
        s = setval(s, 'HWindSpeed', wind); s = setval(s, 'PLexp', plexp)
    else:
        s = setval(s, 'FileName_BTS', f'"{os.path.abspath(wind)}"')
    return s
edit(f'{C}/IEA-15-240-RWT_InflowFile.dat', ifw)
def fst(s):
    s = setval(s, 'TMax', tmax); s = setval(s, 'DT_Out', '0.1'); s = setval(s, 'SttsTime', '60.0')
    return s
edit(f'{M}/IEA-15-240-RWT-Monopile.fst', fst)
os.rename(f'{M}/IEA-15-240-RWT-Monopile.fst', f'{M}/{name}.fst')
