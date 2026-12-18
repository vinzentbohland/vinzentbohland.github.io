"""IEC 61400-1/-3 event cases for turbine-simulation.html, built on the official IEA-15-240-RWT-Monopile deck.
usage: of_setup_event.py <base_dir> <case_dir> <name> <kind> [bts file]
kind:
  ecd  DLC 1.4: extreme coherent gust with direction change (ECD) at V_hub = V_r + 2 = 12.6 m/s. Uniform inflow,
       gust starts at t = 40 s: V = V_hub + 0.5 V_cg (1 - cos(pi t'/T)), V_cg = 15 m/s, T = 10 s; direction change
       theta = 0.5 theta_cg (1 - cos(pi t'/T)), theta_cg = 720 deg / V_hub; power-law shear 0.14; no yaw control.
  grid DLC 2.1: loss of the electrical network in normal turbulence (12 m/s seed of the operating cases). At t = 60 s
       the generator disconnects (TimGenOf) and all blades pitch to 90 deg at the 2 deg/s maximum pitch rate.
  park DLC 6.1: parked (idling) rotor in the 50-year extreme wind model (turbulent EWM, V_hub = 50 m/s), blades at
       90 deg pitch, generator off, yaw locked by the yaw drive, 50-year sea state from Gaertner et al. (2020) table 6-2."""
import sys, re, shutil, os, numpy as np
base, case, name, kind = sys.argv[1:5]; bts = sys.argv[5] if len(sys.argv) > 5 else None
for d in ('IEA-15-240-RWT', 'IEA-15-240-RWT-Monopile'):
    shutil.copytree(f'{base}/{d}', f'{case}/{d}', dirs_exist_ok=True)
M = f'{case}/IEA-15-240-RWT-Monopile'; C = f'{case}/IEA-15-240-RWT'
def edit(path, s_fn=None, **kv):
    s = open(path).read()
    for key, val in kv.items():
        s, n = re.subn(rf'^(\s*)(\S+)(\s+{re.escape(key)}\s)', lambda m: f'{m.group(1)}{val}{m.group(3)}', s, count=1, flags=re.M)
        assert n == 1, key
    if s_fn: s = s_fn(s)
    open(path, 'w').write(s)
def outlist(s, chans, which=0):
    parts = re.split(r'(^[ \t]*OutList\s[^\n]*\n)', s, flags=re.M); i = 2 + 2 * which
    j = parts[i].index('END'); parts[i] = ''.join(f'"{c}"\n' for c in chans) + parts[i][j:]
    return ''.join(parts)
ED = ['Azimuth','RotSpeed','GenSpeed','BldPitch1','BldPitch2','BldPitch3','NacYaw',
      'TipDxb1','TipDyb1','TipDxb2','TipDyb2','TipDxb3','TipDyb3','TipClrnc1','TipClrnc2','TipClrnc3',
      'YawBrTDxp','YawBrTDyp','YawBrTDzp','YawBrRDxt','YawBrRDyt','YawBrRDzt',
      'PtfmSurge','PtfmSway','PtfmHeave','PtfmRoll','PtfmPitch','PtfmYaw',
      'RotThrust','RotTorq','RootMxb1','RootMyb1','TwrBsMxt','TwrBsMyt']
pitch0, rpm0, tmax, Hs, Tp = {'ecd': (7.4, 7.5176, 100, 1.836, 7.441), 'grid': (6.135, 7.5176, 150, 1.836, 7.441),
                              'park': (90.0, 0.0, 660, 11.307, 18.505)}[kind]
edit(f'{M}/IEA-15-240-RWT-Monopile_ElastoDyn.dat', lambda s: outlist(outlist(s, ED, 0), ['TDx', 'TDy'], 1),
     RotSpeed=str(rpm0), BldNd_BladesOut='3', **{f'BlPitch({k})': str(pitch0) for k in (1, 2, 3)})
edit(f'{M}/IEA-15-240-RWT-Monopile_AeroDyn15.dat', lambda s: outlist(s, ['RtVAvgxh', 'RtFldCp', 'RtFldCt', 'RtTSR'], 0), BldNd_BladesOut='0')
edit(f'{M}/IEA-15-240-RWT-Monopile_SeaState.dat', WaveHs=str(Hs), WaveTp=str(Tp))
sd = dict(DLL_FileName='"' + os.environ['DISCON'] + '"')
if kind == 'grid':
    sd.update(TimGenOf='60.0', **{f'TPitManS({k})': '60.0' for k in (1, 2, 3)}, **{f'BlPitchF({k})': '90.0' for k in (1, 2, 3)})
if kind == 'park':
    sd.update(PCMode='0', VSContrl='0', TimGenOn='9999.9')
edit(f'{M}/IEA-15-240-RWT-Monopile_ServoDyn.dat', lambda s: outlist(s, ['GenPwr', 'GenTq']), **sd)
ifw = {}
if kind == 'ecd':
    Vh, Vcg, T, t0 = 12.6, 15.0, 10.0, 40.0; th = 720.0 / Vh
    t = np.r_[0.0, np.arange(t0, t0 + T + 1e-9, 0.25), tmax]; tp = np.clip(t - t0, 0, T)
    V = Vh + 0.5 * Vcg * (1 - np.cos(np.pi * tp / T)); D = 0.5 * th * (1 - np.cos(np.pi * tp / T))
    with open(f'{C}/ECD.hh', 'w') as f:
        f.write('! IEC 61400-1 ECD, V_hub 12.6 m/s, V_cg 15 m/s, theta_cg %.2f deg, T 10 s, start 40 s\n' % th)
        f.write('! Time  Wind  Wind  Vert.  Horiz.  Pwr.Law  Lin.Vert.  Gust  Upflow\n! (s) (m/s) (deg) (m/s) (-) (-) (-) (m/s) (deg)\n')
        for row in zip(t, V, D): f.write('%.3f %.4f %.4f 0 0 0.14 0 0 0\n' % row)
    ifw = dict(WindType='2', Filename_Uni='"ECD.hh"', RefHt_Uni='150.0', RefLength='240.0')
else:
    ifw = dict(WindType='3', FileName_BTS=f'"{os.path.abspath(bts)}"')
edit(f'{C}/IEA-15-240-RWT_InflowFile.dat', lambda s: outlist(s, ['Wind1VelX', 'Wind1VelY', 'Wind1VelZ']), **ifw)
edit(f'{M}/IEA-15-240-RWT-Monopile.fst', TMax=str(tmax), DT_Out='0.1', SttsTime='60.0')
os.rename(f'{M}/IEA-15-240-RWT-Monopile.fst', f'{M}/{name}.fst')
