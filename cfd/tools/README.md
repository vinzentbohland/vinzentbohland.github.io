# IEA 15 MW actuator-line LES (Kynema-SGF, formerly AMR-Wind)

One turbine, uniform 8 m/s inflow without shear or turbulence, rigid rotor at the
official operating point (TSR 9.0, 5.698 rpm, pitch 0). The rotor is the official
`IEA-15-240-RWT-Monopile` OpenFAST deck; `make_case.py` lists every change
(external inflow, no controller/hydro/substructure, all DOFs off, no BEM
induction, de-duplicated AeroDyn tower nodes). Results are indicative.

| | production (`--res prod`) | test (`--res coarse`) |
|---|---|---|
| finest cell / ALM epsilon | 2.5 m (D/96) / 5 m | 10 m / 20 m |
| cells | 9.8 M (4 levels) | 2.0 M |
| time step | 0.02438 s (144 per blade passage) | 0.0975 s |
| simulated time | 600 s (24 614 steps) | 60 s |
| cost | about 270 core-h ideal, plan 300-400 | 1.2 core-h |

Domain -480..2880 m (x) by +-800 m (y, periodic) by 0..800 m (z, slip walls),
tower base at the origin. Refinement: 10 m to 11 D, 5 m to 7 D, 2.5 m to 3 D.

## On the cluster

```bash
# once: build (30-40 min, needs internet on the login node)
git clone -b claude/project-thread-nbwvwu https://github.com/vinzentbohland/vinzentbohland.github.io.git site
bash site/cfd/tools/build_hpc.sh                   # -> ~/cfd/bin/kynema_sgf

# case (put it on scratch/work storage, it writes about 20 GB)
export MAMBA_ROOT_PREFIX=~/cfd/mamba; eval "$(~/cfd/bin/micromamba shell hook -s bash)"; micromamba activate cfd
python site/cfd/tools/make_case.py --iea ~/cfd/IEA-15-240-RWT --out $WORK/iea15_alm --res prod
cd $WORK/iea15_alm
cp ~/site/cfd/tools/job_lsf.sh .     # or job_slurm.sh
bsub < job_lsf.sh                    # or: sbatch job_slurm.sh
```

If the job hits the wall-time limit, submit the same script again: it restarts
from the newest checkpoint (`chkNNNNN`, every 2000 steps, about 0.8 GB each;
older ones can be deleted).

Progress: `grep '^Step:' log_*.txt | tail -1` (24 614 steps in total).

## After the run

```bash
python ~/site/cfd/tools/postprocess.py      # -> cfd_results.tar.gz (about 30-60 MB)
```

Send `cfd_results.tar.gz` back. If it is too large to upload, rerun with
`N_ANIM=60 python postprocess.py`.
