"""Type catalogue and platform export: grouping, consistency and curated data."""
import json
import math
import re
from pathlib import Path

import pandas as pd
import pytest

from pipeline import catalog as CT
from pipeline.paths import BUILD, OUT as WEB


@pytest.fixture(scope="module")
def reg():
    t = pd.read_csv(BUILD / "turbines_history.csv")
    return CT.assign_types(t[t.decommissioned.isna()].reset_index(drop=True))


@pytest.fixture(scope="module")
def exported():
    return json.loads((WEB / "fleet.json").read_text()), json.loads((WEB / "types.json").read_text())


def test_brand_and_lineage():
    assert CT.brand("Vestas Wind Systems A/S") == "Vestas"
    assert CT.brand("MHI Vestas Offshore Wind A/S") == "MHI Vestas"
    assert CT.brand("Siemens Gamesa Renewable Energy A/S") == "Siemens Gamesa"
    assert CT.brand("BONUS") == "Bonus"
    assert CT.brand("NKT") == "Nordtank"
    assert CT.brand("Ukendt") == "Unknown"
    assert CT.brand("ENERCON GmbH") == "Enercon"
    assert CT.LINEAGE["Bonus"] == "Siemens Gamesa" and CT.LINEAGE["Nordtank"] == "NEG Micon"


def test_kw_class():
    assert CT.kw_class(3639.64) == CT.kw_class(3650) == 3650
    assert CT.kw_class(600) == 600 and CT.kw_class(602) == 600 and CT.kw_class(0) == 0


def test_every_turbine_typed(reg):
    assert reg.type_id.notna().all()
    known = reg[reg.type_known]
    # within a known type, rotor and rating agree (that is the grouping key)
    g = known.groupby("type_id")
    assert (g.rotor_m.max() - g.rotor_m.median()).max() <= 1.5 and (g.rotor_m.median() - g.rotor_m.min()).max() <= 1.5
    rel = (g.kw.max() - g.kw.min()) / g.kw.median()
    assert rel.max() < 0.02


def test_known_spellings_grouped(reg):
    """Different register spellings of the NEG Micon 750/48 end up in one type."""
    t = reg[reg.model.isin(["NM 48/750", "NM 750-200/48", "M 750-200/48"]) & (reg.rotor_m.round() == 48) & (reg.kw == 750)]
    assert t.type_id.nunique() == 1


def test_exports_consistent(exported, reg):
    F, TY = exported
    n = len(F["gsrn"])
    assert n == len(reg)
    for k in ["lat", "lon", "type", "kw", "rotor", "hub", "connected", "muni", "farm", "offshore", "flags", "site", "model", "maker"]:
        assert len(F[k]) == n, k
    types = TY["types"]
    assert len({t["id"] for t in types}) == len(types)
    assert all(0 <= k < len(types) for k in F["type"])
    assert sum(t["n"] for t in types) == n
    assert all(0 <= t["curve"] < len(TY["curves"]) for t in types)
    assert all(len(c) == len(TY["wind_speed"]) for c in TY["curves"])
    for t in types:
        assert t["hub"][0] <= t["hub"][1] <= t["hub"][2]
        assert t["style"] in {"vestas-early", "vestas-classic", "vestas-modern", "bonus", "siemens", "micon", "nordtank",
                              "direct-drive", "egg", "tvind", "generic"}
        for l in t["links"]:
            assert l["url"].startswith("https://"), l


def test_strict_json():
    for f in ["fleet.json", "types.json"]:
        json.loads((WEB / f).read_text(), parse_constant=lambda c: (_ for _ in ()).throw(ValueError(c)))


def test_curated_rows_valid(exported):
    cur = pd.read_csv(CT.CURATED, dtype=str, keep_default_na=False)
    assert cur.type_id.is_unique
    _, TY = exported
    by = {t["id"]: t for t in TY["types"]}
    for r in cur.itertuples():
        t = by[r.type_id]
        assert t["name"] == r.name
        if r.drivetrain or r.control or r.rpm_max:
            assert r.facts_source.startswith("https://"), f"{r.type_id}: facts need a source"
        # curated name must agree with the registered rotor diameter where it states one (e.g. 'SG 14-236 DD')
        m = re.search(r"-(\d{3})\b", r.name)
        if m and int(m.group(1)) > 60:
            assert abs(int(m.group(1)) - t["rotor"]) <= 1, (r.name, t["rotor"])


def test_direct_drive_style(exported):
    _, TY = exported
    by = {t["id"]: t for t in TY["types"]}
    assert by["siemens-gamesa-236-14700"]["style"] == "direct-drive"
    assert by["vestas-47-660"]["style"] == "vestas-classic"
    assert by["neg-micon-48-750"]["style"] == "micon"
    assert by["tvind-54-900"]["style"] == "tvind"
    assert by["vestas-17-75"]["style"] == "vestas-early"
    assert by["neg-micon-37-500"]["style"] == "nordtank"       # NTK 500/37


def test_no_values_from_thewindpower(exported):
    """thewindpower.net's contents are copyrighted: only links to its pages may be published, no values."""
    types = exported[1]["types"]
    for t in types:
        for k in ("facts_source", "oper_source"):
            assert "thewindpower" not in (t[k] or ""), (t["id"], k)
        if t["generator"] or t["rpm_max"] or t["cut_in"] or t["rated_wind"] or t["cut_out"]:
            assert (t["oper_source"] or t["facts_source"] or "").startswith("https://"), t["id"]
        for l in t["links"]:
            if "thewindpower" in l["url"]:
                assert l["kind"] == "spec" and l["label"].startswith("thewindpower.net: "), t["id"]
    assert sum(1 for t in types for l in t["links"] if "thewindpower" in l["url"]) >= 90


def test_curated_operating_specs_plausible(exported):
    types = exported[1]["types"]
    for t in types:
        if t["rpm_max"]:
            tip = t["rpm_max"] * math.pi * t["rotor"] / 60
            assert 35 <= tip <= 110, (t["id"], tip)
        if (t["control"] or "").lower() == "stall":
            assert t["rotor"] < 90, t["id"]
    by = {t["id"]: t for t in types}
    assert by["tvind-54-900"]["rpm_max"] == 21             # curated: limited to 21 rpm (Wikipedia)
