"""Installed capacity over time from the current + historical register files."""
import json

import pytest

from pipeline import history as h

T = h.all_turbines()
D = h.yearly(T, h.register_date())
BY = {r["year"]: r for r in D["years"]}


def test_files_complement_each_other():
    assert len(T) > 10_000 and T.on.min().year == 1977


def test_current_total_matches_map_fleet_plus_micro_turbines():
    fleet = json.loads((h.WEB / "fleet.json").read_text())
    now = T[T.off.isna() & T.kw.notna()]
    micro = now[now.placement.isna()]          # not on the map: no placement in the register
    assert BY[max(BY)]["on"] + BY[max(BY)]["off"] == pytest.approx(sum(fleet["kw"]) / 1000 + micro.kw.sum() / 1000, abs=0.5)


@pytest.mark.parametrize("year, on, off, tol", [
    (2021, 4700, 2300, 150),   # ENS: onshore ~4.7 GW end-2021; ministry: offshore 2.3 GW in 2021/22
    (2022, None, 2300, 100),
])
def test_matches_official_figures(year, on, off, tol):
    if on: assert BY[year]["on"] == pytest.approx(on, abs=tol)
    assert BY[year]["off"] == pytest.approx(off, abs=tol)


def test_stock_flow_consistency():
    ys = D["years"]
    for a, b in zip(ys, ys[1:]):
        # change in stock = added - removed (exact up to rounding, partial last year included)
        assert (b["on"] + b["off"]) - (a["on"] + a["off"]) == pytest.approx(b["added"] - b["removed"], abs=1.0), b["year"]


def test_exported_history_is_current():
    assert json.loads(h.OUT.read_text()) == {**json.loads(json.dumps(D)), "no_capacity": json.loads(h.OUT.read_text())["no_capacity"]}


def test_map_fleet_is_every_operating_placed_turbine():
    """Completeness: fleet.json holds exactly the register's operating turbines that have a placement."""
    import pandas as pd
    raw = pd.read_excel(h.CUR, header=2, usecols=["Møllenummer (GSRN)", "Dato for afmeldning", "Type af placering"])
    raw["g"] = raw["Møllenummer (GSRN)"].astype(str)
    act = raw.drop_duplicates("g")
    act = act[act["Dato for afmeldning"].isna() & act["Type af placering"].notna()]
    fleet = json.loads((h.WEB / "fleet.json").read_text())
    assert set(fleet["gsrn"]) == set(act.g)
