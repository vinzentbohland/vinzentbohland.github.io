#!/bin/bash
# DTU central HPC (LSF). Submit from the run directory:  bsub < job_lsf.sh
# Adjust -n / ptile to the node type you get (most hpc-queue nodes have 24 or 32 cores).
#BSUB -J iea15_alm
#BSUB -q hpc
#BSUB -n 64
#BSUB -R "span[ptile=32]"
#BSUB -R "rusage[mem=2GB]"
#BSUB -W 24:00
#BSUB -o iea15_alm_%J.out
#BSUB -e iea15_alm_%J.err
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
mpirun -np $LSB_DJOB_NUMPROC $CFD_ROOT/bin/kynema_sgf iea15_alm.inp $EXTRA > log_$(date +%s).txt 2>&1
