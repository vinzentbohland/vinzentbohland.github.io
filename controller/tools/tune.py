"""Tune ROSCO for the IEA-15-240-RWT-Monopile from the official tuning yaml, with overrides.
usage: tune.py <monopile_dir> <out_DISCON.IN> [key=value ...]   (keys: controller_params, e.g. ps_percent=0.8 omega_pc=0.4)
Also writes <out>.json with the steady operating schedule the tuning predicts."""
import sys, os, json, numpy as np
from rosco.toolbox import controller as RC, turbine as RT
from rosco.toolbox.utilities import write_DISCON
from rosco.toolbox.inputs.validation import load_rosco_yaml
mono, out = sys.argv[1], os.path.abspath(sys.argv[2])
inps = load_rosco_yaml(os.path.join(mono, 'IEA-15-240-RWT-Monopile_ROSCO.yaml'))
pp, tp, cp = inps['path_params'], inps['turbine_params'], inps['controller_params']
for kv in sys.argv[3:]:
    k, v = kv.split('='); cp[k] = float(v)
cwd = os.getcwd(); os.chdir(mono)
txt = os.path.abspath(pp['rotor_performance_filename'])
t = RT.Turbine(tp); t.load_from_fast(pp['FAST_InputFile'], '.', rot_source='txt', txt_filename=txt)
c = RC.Controller(cp); c.tune_controller(t)
os.chdir(cwd)
write_DISCON(t, c, param_file=out, txt_filename=txt)
json.dump({'v': c.v.tolist(), 'pitch_op': np.degrees(c.pitch_op).tolist(), 'ps_min_bld_pitch': np.degrees(c.ps_min_bld_pitch).tolist(),
           'omega_op': (np.array(c.omega_op)*30/np.pi).tolist(), 'tsr_op': list(map(float, c.TSR_op)),
           'Ct_op': list(map(float, getattr(c, 'Ct_op', []))) }, open(out + '.json', 'w'))
print('ok', out)
