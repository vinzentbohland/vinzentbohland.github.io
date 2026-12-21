"""Removed turbines for the time slider: removed.json against the register files and history.json."""
import json

import pytest

from pipeline.history import all_turbines
from pipeline.paths import OUT

D = json.loads((OUT / "removed.json").read_text())
F = json.loads((OUT / "fleet.json").read_text())
TY = json.loads((OUT / "types.json").read_text())
H = json.loads((OUT / "history.json").read_text())


def test_columns_align_and_no_overlap_with_fleet():
    n = len(D["gsrn"])
    assert n > 3000
    for k in ("lat", "lon", "type", "kw", "rotor", "hub", "connected", "removed", "muni", "farm", "offshore", "flags", "parcel"):
        assert len(D[k]) == n, k
    assert not set(D["gsrn"]) & set(F["gsrn"])
    assert all(c <= r for c, r in zip(D["connected"], D["removed"]))
    assert all(0 <= t < len(TY["types"]) for t in D["type"])


def test_types_of_today_untouched_and_historic_types_flagged():
    for k in D["type"]:
        ty = TY["types"][k]
        assert ty["n_removed"] > 0
        if ty.get("historic"):
            assert ty["n"] == 0 and not ty["links"]


def test_vindeby_is_named():
    v = F["farms"].index("Vindeby")
    vin = [k for k, f in enumerate(D["farm"]) if f == v]
    assert len(vin) == 11 and all(D["removed"][k].startswith("2017") for k in vin)


def test_production_only_while_connected():
    idx = {g: k for k, g in enumerate(D["gsrn"])}
    for g, (y0, vals) in D["prod"].items():
        k = idx[g]
        assert int(D["connected"][k][:4]) <= y0 and y0 + len(vals) - 1 <= int(D["removed"][k][:4]), g


@pytest.mark.parametrize("year", [1990, 2000, 2010, 2020])
def test_map_counts_match_history_up_to_unmapped(year):
    """Turbines drawn at a year end = history minus turbines that cannot be drawn (no placement / coordinates)."""
    end = f"{year}-12-31"
    on = lambda c, r: c and c <= end and (r is None or r > end)
    drawn = sum(kw for kw, c in zip(F["kw"], F["connected"]) if on(c, None))   # today's fleet: no removal date
    drawn += sum(kw for kw, c, r in zip(D["kw"], D["connected"], D["removed"]) if on(c, r))
    hist = next(r for r in H["years"] if r["year"] == year)
    total = (hist["on"] + hist["off"]) * 1000
    t = all_turbines()
    e = __import__("pandas").Timestamp(end)
    unplaced = t[t.placement.isna() & (t.on <= e) & (t.off.isna() | (t.off > e))].kw.sum()
    # what is left: removed turbines without coordinates (33) and prototypes of unknown size
    assert -100 <= total - unplaced - drawn < 0.01 * total, (total, unplaced, drawn)   # history.json: MW to 0.1
