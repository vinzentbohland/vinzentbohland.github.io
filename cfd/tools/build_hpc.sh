#!/bin/bash
# Build Kynema-SGF (formerly AMR-Wind) with OpenFAST 4.2 coupling and parallel
# NetCDF in a user-space micromamba environment. No root and no cluster
# modules needed. Run once on a login node (about 30-40 min on 4 cores):
#   bash build_hpc.sh            # installs to $CFD_ROOT (default ~/cfd)
set -euo pipefail
CFD_ROOT=${CFD_ROOT:-$HOME/cfd}
SGF_COMMIT=${SGF_COMMIT:-14b94f9}       # tested 2026-12-19
IEA_COMMIT=${IEA_COMMIT:-28ae083}
JOBS=${JOBS:-4}
mkdir -p "$CFD_ROOT" && cd "$CFD_ROOT"

# 1) micromamba + environment (conda-forge)
if [ ! -x bin/micromamba ]; then
  mkdir -p bin
  curl -sL https://github.com/mamba-org/micromamba-releases/releases/latest/download/micromamba-linux-64 -o bin/micromamba
  chmod +x bin/micromamba
fi
export MAMBA_ROOT_PREFIX=$CFD_ROOT/mamba
eval "$(bin/micromamba shell hook -s bash)"
if [ ! -d "$MAMBA_ROOT_PREFIX/envs/cfd" ]; then
  micromamba create -y -n cfd -c conda-forge \
    "openfast=4.2" openmpi openmpi-mpicxx openmpi-mpifort ucx \
    cxx-compiler fortran-compiler cmake make \
    "libnetcdf=*=mpi_openmpi*" "hdf5=*=mpi_openmpi*" "netcdf4=*=mpi_openmpi*" \
    numpy scipy matplotlib scikit-image pip
fi
micromamba activate cfd
micromamba install -y -q -n cfd -c conda-forge pip >/dev/null
python -m pip install -q "openfast_io<5"

# 2) sources
[ -d kynema-sgf ] || git clone --recursive https://github.com/Exawind/amr-wind.git kynema-sgf
( cd kynema-sgf && git fetch -q origin && git checkout -q "$SGF_COMMIT" && git submodule update --init --recursive -q )
[ -d IEA-15-240-RWT ] || git clone -q https://github.com/IEAWindSystems/IEA-15-240-RWT.git
( cd IEA-15-240-RWT && git checkout -q "$IEA_COMMIT" )

# 3) the conda-forge OpenFAST CMake config names a static OpenBLAS and a
#    build-machine libpthread that do not exist; point it at the shared libs
F="$CONDA_PREFIX/lib/cmake/OpenFAST/OpenFASTLibraries.cmake"
[ -f "$F.orig" ] || cp "$F" "$F.orig"
sed -i -E "s#INTERFACE_LINK_LIBRARIES \"[^\"]*libopenblas\.a[^\"]*\"#INTERFACE_LINK_LIBRARIES \"$CONDA_PREFIX/lib/libopenblas.so.0;$CONDA_PREFIX/lib/libgomp.so;-lpthread;dl\"#" "$F"

# 4) build (solver only; the unit tests are not needed)
mkdir -p kynema-sgf/build && cd kynema-sgf/build
cmake .. -DCMAKE_BUILD_TYPE=Release \
  -DKYNEMA_SGF_ENABLE_MPI=ON -DKYNEMA_SGF_ENABLE_OPENFAST=ON \
  -DOPENFAST_DIR="$CONDA_PREFIX" -DKYNEMA_SGF_OPENFAST_VERSION=4.2 \
  -DKYNEMA_SGF_ENABLE_NETCDF=ON -DNETCDF_DIR="$CONDA_PREFIX" \
  -DKYNEMA_SGF_ENABLE_TESTS=OFF \
  -DCMAKE_C_COMPILER=mpicc -DCMAKE_CXX_COMPILER=mpicxx -DCMAKE_Fortran_COMPILER=mpifort \
  -DCMAKE_INSTALL_PREFIX="$CFD_ROOT/sgf"
make -j"$JOBS" kynema_sgf
mkdir -p "$CFD_ROOT/bin" && cp kynema_sgf "$CFD_ROOT/bin/"
echo "Built: $CFD_ROOT/bin/kynema_sgf"
