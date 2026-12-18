#!/usr/bin/env bash
# Re-run the OpenFAST cases behind turbine-simulation.html.
# Needs: openfast 4.2.1, turbsim and rosco 2.10 (conda-forge), a checkout of IEAWindSystems/IEA-15-240-RWT,
# and python with openfast-io, numpy, pandas, openpyxl and rainflow. Usage: run_openfast_cases.sh <IEA-15-240-RWT checkout> <work dir>
set -euo pipefail
RWT=$(realpath "$1"); WORK=$(realpath -m "$2"); TOOLS=$(dirname "$(realpath "$0")"); OUT="$TOOLS/../sim"
export DISCON="${DISCON:-$CONDA_PREFIX/lib/libdiscon.so}"
# mean hub-height wind [m/s], significant wave height [m], peak period [s] (Gaertner et al. 2020, table 6-2),
# initial pitch [deg] and rotor speed [rpm] (Documentation/IEA-15-240-RWT_tabular.xlsx, Rotor Performance)
CASES="8:1.316:8.006:0.0:5.698 12:1.836:7.441:6.13:7.518 18:3.061:8.047:15.44:7.518 24:4.516:9.452:21.86:7.518"
mkdir -p "$WORK/wind"
for c in $CASES; do IFS=: read U HS TP P0 W0 <<<"$c"
  sed -e "s/@U@/$U/g" -e "s/@SEED@/$((1000+U))/" "$TOOLS/turbsim_template.inp" > "$WORK/wind/U$U.inp"
  turbsim "$WORK/wind/U$U.inp" > "$WORK/wind/U$U.log" &
done; wait
for c in $CASES; do IFS=: read U HS TP P0 W0 <<<"$c"; ID=$(printf 'U%02d' "$U")
  python "$TOOLS/of_setup_case.py" "$RWT/OpenFAST" "$WORK/$ID" "$ID" 660 3 "$WORK/wind/U$U.bts" "$HS" "$TP" "$P0" "$W0"
  (cd "$WORK/$ID/IEA-15-240-RWT-Monopile" && openfast "$ID.fst" > "$ID.log") &
done; wait
for c in $CASES; do IFS=: read U HS TP P0 W0 <<<"$c"; ID=$(printf 'U%02d' "$U"); D="$WORK/$ID/IEA-15-240-RWT-Monopile"
  python "$TOOLS/of_extract.py" "$D/$ID.outb" "$D/IEA-15-240-RWT-Monopile_ElastoDyn_tower.dat" "$OUT/$ID.bin" "$OUT/$ID.json" 60 660
done
python "$TOOLS/of_summary.py" "$RWT/Documentation/IEA-15-240-RWT_tabular.xlsx" "$OUT/summary.json" \
  $(for c in $CASES; do IFS=: read U HS TP P0 W0 <<<"$c"; ID=$(printf 'U%02d' "$U"); echo -n "$ID=$WORK/$ID/IEA-15-240-RWT-Monopile/$ID.outb "; done)
# Campbell diagram (blade modes; tower frequencies from free decay) and IEC events: see of_setup_lin.py, of_campbell.py
# and of_setup_event.py (ecd = DLC 1.4, grid = DLC 2.1, park = DLC 6.1 with turbsim_ewm50.inp). Extract windows:
# ECD 20-100 s, GRID 20-150 s, PARK 60-660 s; then of_summary.py ... campbell=<campbell.json> and sim_table.py.
