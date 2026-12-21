"""Where the Denmark map pipeline reads and writes.

tools/denmark/data/   committed inputs: curated type facts, spec-page links, reports, frozen weather sites
tools/denmark/raw/    register files downloaded from the Danish Energy Agency (not committed; pipeline.download)
tools/denmark/build/  intermediate files (not committed)
denmark/data/         what the website loads (committed, so every change to the published data is reviewable)
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
RAW = ROOT / "raw"
BUILD = ROOT / "build"
OUT = ROOT.parents[1] / "denmark" / "data"
