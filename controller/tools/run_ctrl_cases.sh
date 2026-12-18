#!/usr/bin/env bash
# Run the OpenFAST + ROSCO cases behind controller.html.
# Needs openfast 4.2.1 and rosco 2.10 (conda-forge, plus pip openfast_io<5 for the tuning), a checkout of
# IEAWindSystems/IEA-15-240-RWT and the site repo's turbine/tools. Usage: run_ctrl_cases.sh <RWT checkout> <work dir>
set -euo pipefail
RWT=$(realpath "$1"); WORK=$(realpath -m "$2"); T=$(dirname "$(realpath "$0")"); ST="$T/../../turbine/tools"
M="$RWT/OpenFAST/IEA-15-240-RWT-Monopile"
export DISCON="${DISCON:-$CONDA_PREFIX/lib/libdiscon.so}"
mkdir -p "$WORK/disc" "$WORK/wind"
# ROSCO tunings: official deck (ps_percent 1.0, omega_pc 0.2 rad/s), 80 % peak shaving, slower/faster pitch loops
# (STEP_BW015 is only quoted in the text: 12.8 % overspeed)
python "$T/tune.py" "$M" "$WORK/disc/base.IN" ss_pcgain=0.001
python "$T/tune.py" "$M" "$WORK/disc/ps80.IN" ss_pcgain=0.001 ps_percent=0.8
python "$T/tune.py" "$M" "$WORK/disc/bw01.IN" ss_pcgain=0.001 omega_pc=0.1
python "$T/tune.py" "$M" "$WORK/disc/bw015.IN" ss_pcgain=0.001 omega_pc=0.15
python "$T/tune.py" "$M" "$WORK/disc/bw03.IN" ss_pcgain=0.001 omega_pc=0.3
python "$T/tune.py" "$M" "$WORK/disc/bw04.IN" ss_pcgain=0.001 omega_pc=0.4
python "$T/make_wind.py" "$WORK/wind"
# hub-point standard deviation scaled to the IEC class B target (ScaleIEC 1): an unscaled 11-min seed came out at 22 % TI
sed -e "s/@U@/11/g" -e "s/@SEED@/2011/" -e "s/^0\( *ScaleIEC\)/1\1/" "$ST/turbsim_template.inp" > "$WORK/wind/U11.inp"
turbsim "$WORK/wind/U11.inp" > "$WORK/wind/U11.log"
# name : tmax : wind type : wind file : DISCON : pitch0 : rpm0
CASES="STAIR_BASE:1570:2:stair.uni:base:3.44:5.0 STAIR_PS80:1570:2:stair.uni:ps80:3.44:5.0
TURB_BASE:660:3:U11.bts:base:2.5:7.56 TURB_PS80:660:3:U11.bts:ps80:3.6:7.56
STEP_BW01:240:2:step.uni:bw01:8.33:7.56 STEP_BW02:240:2:step.uni:base:8.33:7.56
STEP_BW03:240:2:step.uni:bw03:8.33:7.56 STEP_BW04:240:2:step.uni:bw04:8.33:7.56 STEP_BW015:240:2:step.uni:bw015:8.33:7.56"
for c in $CASES; do IFS=: read N TM WT WF DI P0 W0 <<<"$c"
  python "$ST/of_setup_case.py" "$RWT/OpenFAST" "$WORK/$N" "$N" "$TM" "$WT" "$WORK/wind/$WF" 1 8 "$P0" "$W0" 0.14
  python "$T/setup_ctrl_case.py" "$WORK/$N" "$N" "$WORK/disc/$DI.IN" $([ "$WT" = 2 ] && echo "$WORK/wind/$WF")
done
run() { (cd "$WORK/$1/IEA-15-240-RWT-Monopile" && openfast "$1.fst" > "$1.log" 2>&1); }
run STAIR_BASE & run STAIR_PS80 & (run TURB_BASE; run STEP_BW01; run STEP_BW04) & (run TURB_PS80; run STEP_BW02; run STEP_BW03; run STEP_BW015) & wait
python "$T/ctrl_extract.py" "$WORK" "$T/../data/ctrl.json"
