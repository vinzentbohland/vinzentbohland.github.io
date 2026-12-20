"""Copy the data of the local Denmark wind map project into denmark/data/ for the public site.

Usage:  python3 tools/denmark_sync.py ~/Claude/denmark-wind-map

Copies fleet, removed, types, production, events, history and sites JSON from <project>/web/data/ and removes
what may not be republished:
  * values taken from thewindpower.net (their terms: "The full contents of this website are under copyright and
    cannot be used otherwise without prior written authorization"). Links to their pages stay.
The page code in denmark/ (HTML, JS, CSS) is the site's own version and is not overwritten.
"""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

FILES = ["fleet.json", "removed.json", "types.json", "production.json", "events.json", "history.json", "sites.json"]
FACTS = ["drivetrain", "control", "speed", "generator"]
OPER = ["rpm_max", "cut_in", "rated_wind", "cut_out"]
TWP = "thewindpower.net"


def clean_types(t: dict) -> dict:
    for ty in t["types"]:
        if TWP in (ty.get("facts_source") or ""):
            for k in FACTS:
                ty[k] = None
            ty["facts_source"] = None
        if TWP in (ty.get("oper_source") or ""):
            for k in OPER:
                ty[k] = None
            ty["oper_source"] = None
    return t


def main(project: Path, out: Path) -> None:
    src = project / "web" / "data"
    out.mkdir(parents=True, exist_ok=True)
    for f in FILES:
        if f == "types.json":
            t = clean_types(json.loads((src / f).read_text()))
            (out / f).write_text(json.dumps(t, separators=(",", ":"), ensure_ascii=False))
        else:
            shutil.copyfile(src / f, out / f)
    left = [ty["id"] for ty in json.loads((out / "types.json").read_text())["types"]
            if TWP in (ty.get("facts_source") or "") + (ty.get("oper_source") or "")]
    assert not left, left
    print(f"copied {len(FILES)} files to {out}")


if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    main(Path(sys.argv[1]).expanduser(), root / "denmark" / "data")
