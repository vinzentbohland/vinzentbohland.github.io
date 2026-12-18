"""Create an OpenFAST linearisation case (for the Campbell diagram) from the official IEA-15-240-RWT-Monopile deck.
usage: of_setup_lin.py <base_dir> <case_dir> <name> <U> <pitch_deg> <rpm>
Steady uniform wind U without shear, fixed rotor speed (GenDOF off, no controller: CompServo 0), pitch from the
turbine's Rotor Performance table, quasi-steady airfoil aerodynamics (UA_Mod 0), no waves or hydrodynamics
(CompHydro 0, CompSeaSt 0), SubDyn monopile kept, yaw locked. CalcSteady finds the periodic operating point, then
the system is linearised at 12 rotor azimuths for multi-blade coordinate (MBC3) post-processing."""
import sys, re, shutil, os
base, case, name, U, pitch, rpm = sys.argv[1:7]
for d in ('IEA-15-240-RWT', 'IEA-15-240-RWT-Monopile'):
    shutil.copytree(f'{base}/{d}', f'{case}/{d}', dirs_exist_ok=True)
M = f'{case}/IEA-15-240-RWT-Monopile'; C = f'{case}/IEA-15-240-RWT'
def edit(path, **kv):
    s = open(path).read()
    for key, val in kv.items():
        s, n = re.subn(rf'^(\s*)(\S+)(\s+{re.escape(key)}\s)', lambda m: f'{m.group(1)}{val}{m.group(3)}', s, count=1, flags=re.M)
        assert n == 1, key
    open(path, 'w').write(s)
edit(f'{M}/IEA-15-240-RWT-Monopile_ElastoDyn.dat', GenDOF='False', YawDOF='False', RotSpeed=rpm,
     **{f'BlPitch({k})': pitch for k in (1, 2, 3)})
edit(f'{M}/IEA-15-240-RWT-Monopile_AeroDyn15.dat', UA_Mod='0', DBEMT_Mod='0')
edit(f'{C}/IEA-15-240-RWT_InflowFile.dat', WindType='1', HWindSpeed=U, PLexp='0.0')
edit(f'{M}/IEA-15-240-RWT-Monopile.fst', TMax='2000.0', CompServo='0', CompHydro='0', CompSeaSt='0',
     Linearize='True', CalcSteady='True', TrimCase='3', TrimTol='0.0001', TrimGain='0.001', Twr_Kdmp='20000.0',
     Bld_Kdmp='10000.0', NLinTimes='12', LinInputs='0', LinOutputs='0', OutFileFmt='1', DT_Out='1.0', SttsTime='100.0')
os.rename(f'{M}/IEA-15-240-RWT-Monopile.fst', f'{M}/{name}.fst')
