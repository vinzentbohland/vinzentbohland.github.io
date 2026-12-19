#!/bin/bash
# SLURM clusters (e.g. DTU Wind's Sophia). Submit from the run directory: sbatch job_slurm.sh
# Adjust partition and tasks per node to the cluster's node type.
#SBATCH --job-name=iea15_alm
#SBATCH --partition=workq
#SBATCH --nodes=2
#SBATCH --ntasks-per-node=32
#SBATCH --time=24:00:00
#SBATCH --output=iea15_alm_%j.out
set -eo pipefail
CFD_ROOT=${CFD_ROOT:-$HOME/cfd}
export MAMBA_ROOT_PREFIX=$CFD_ROOT/mamba
eval "$($CFD_ROOT/bin/micromamba shell hook -s bash)"
micromamba activate cfd
export OMP_NUM_THREADS=1
# Restart from the newest complete checkpoint if one exists, so the same
# script can simply be resubmitted. OpenFAST runs 5 sub-steps per CFD step.
RST=$(ls -d chk[0-9]*/Header 2>/dev/null | sort | tail -1 | xargs -r dirname || true)
EXTRA=""
if [ -n "$RST" ] && [ "$RST" != "chk00000" ]; then
  T=$(awk '/^time.fixed_dt/{print $3}' iea15_alm.inp)
  STEP=${RST#chk}; STEP=$((10#$STEP))
  EXTRA="io.restart_file=$RST Actuator.T0.openfast_start_time=$(python -c "print($STEP*$T)") Actuator.T0.openfast_restart_file=openfast/IEA-15-240-RWT-Monopile/IEA-15-240-RWT-Monopile.$((STEP*5))"
  echo "Restarting from $RST"
fi
mpirun -np $SLURM_NTASKS $CFD_ROOT/bin/kynema_sgf iea15_alm.inp $EXTRA > log_$(date +%s).txt 2>&1
