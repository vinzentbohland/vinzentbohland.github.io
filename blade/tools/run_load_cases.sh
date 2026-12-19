#!/usr/bin/env bash
# Re-run the three OpenFAST cases whose peak blade loads drive the blade FEM, with ElastoDyn nodal section loads.
# Same decks, wind seeds and settings as turbine-simulation.html (turbine/tools), only shorter and with extra outputs.
# Usage: run_load_cases.sh <IEA-15-240-RWT checkout> <work dir>   (needs openfast 4.2.1, turbsim, rosco 2.10)
set -euo pipefail
RWT=$(realpath "$1"); WORK=$(realpath -m "$2"); T=$(dirname "$(realpath "$0")")/../../turbine/tools; B=$(dirname "$(realpath "$0")")
export DISCON="${DISCON:-$CONDA_PREFIX/lib/libdiscon.so}"
mkdir -p "$WORK/wind"
sed -e "s/@U@/12/g" -e "s/@SEED@/1012/" "$T/turbsim_template.inp" > "$WORK/wind/U12.inp"
cp "$T/turbsim_ewm50.inp" "$WORK/wind/EWM50.inp"
turbsim "$WORK/wind/U12.inp" > "$WORK/wind/U12.log" &
turbsim "$WORK/wind/EWM50.inp" > "$WORK/wind/EWM50.log" &
wait
# peak instants found in the replay data (turbine/sim): U12 148.3 s, PARK 220.0 s, ECD 45.5 s
python "$T/of_setup_case.py" "$RWT/OpenFAST" "$WORK/U12" U12 152 3 "$WORK/wind/U12.bts" 1.836 7.441 6.13 7.518
python "$T/of_setup_event.py" "$RWT/OpenFAST" "$WORK/PARK" PARK park "$WORK/wind/EWM50.bts"
python "$T/of_setup_event.py" "$RWT/OpenFAST" "$WORK/ECD" ECD ecd
for c in U12:152 PARK:224 ECD:50; do IFS=: read ID TM <<<"$c"
  python "$B/add_section_loads.py" "$WORK/$ID/IEA-15-240-RWT-Monopile" "$ID" "$TM"
  (cd "$WORK/$ID/IEA-15-240-RWT-Monopile" && openfast "$ID.fst" > "$ID.log") &
done; wait
