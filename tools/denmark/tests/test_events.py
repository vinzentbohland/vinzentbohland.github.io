"""Damage / repair / maintenance reports: schema, register consistency and the exported file."""
import copy
import json
import tomllib
from datetime import date

import pytest

from pipeline import events as ev
from pipeline.events import CatalogueError

DOC = tomllib.loads(ev.SRC.read_text(encoding="utf-8"))
REG = ev.load_register()


def one(**kw):
    """A valid minimal place-only event, with overrides."""
    e = {"id": "test-event", "date": "2020-05-01", "kind": "incident", "component": "blade", "title": "t",
         "summary": "s", "cause": "c", "cause_status": "unknown", "place": "p", "lat": 56.0, "lon": 9.0,
         "link": "area", "link_note": "n",
         "source": [{"url": "https://example.org/a", "publisher": "P", "title": "T", "lang": "da", "access": "free"}]}
    e.update(kw)
    return {"checked": "2026-01-01", "event": [{k: v for k, v in e.items() if v is not None}]}


def test_curated_file_valid_and_resolves():
    data = ev.build()
    assert len(data["events"]) >= 40
    ids = [e["id"] for e in data["events"]]
    assert len(ids) == len(set(ids))
    assert [e["date"] for e in data["events"]] == sorted((e["date"] for e in data["events"]), reverse=True)


def test_exported_json_is_current():
    """denmark/data/events.json must be regenerated after editing events.toml."""
    assert json.loads(ev.OUT.read_text(encoding="utf-8")) == json.loads(json.dumps(ev.build(), ensure_ascii=False))


def test_dates_not_in_future_and_sources_dated_after_event():
    checked = date.fromisoformat(DOC["checked"])
    for e in DOC["event"]:
        assert ev.period_start(e["date"]).date() <= checked, e["id"]
        for s in e["source"]:
            if "date" in s:
                # unplanned events cannot be reported before they began (planned works may be announced ahead)
                if e["kind"] in ("incident", "outage"):
                    assert date.fromisoformat(s["date"]) >= ev.period_start(e["date"]).date(), (e["id"], s["url"])
                assert date.fromisoformat(s["date"]) <= checked, (e["id"], s["url"])
            if e["kind"] in ("repair", "maintenance") and all("date" in s for s in e["source"]) \
                    and max(s["date"] for s in e["source"]) < e["date"]:
                # every source predates the work: the text must say it was planned, not that it happened
                assert "plan" in (e["summary"] + e.get("date_note", "")).lower(), e["id"]


def test_linked_turbines_connected_before_event():
    for e in ev.resolve(DOC["event"], REG):
        for g in e["gsrn"]:
            assert REG.loc[g, "connected"] <= ev.period_end(e["date"]), (e["id"], g)


def test_farm_events_only_take_turbines_present_then():
    out = {e["id"]: e for e in ev.resolve(DOC["event"], REG)}
    hr1 = out["horns-rev-1-2004-nacelles-ashore"]
    assert len(hr1["gsrn"]) == 80
    samso = out["samso-2015-top-fell"]
    # the 2018 replacement turbine is not part of a 2015 event
    assert "570715000001592651" not in samso["gsrn"] and len(samso["gsrn"]) == 9


@pytest.mark.parametrize("over, msg", [
    ({"kind": "explosion"}, "kind must be"),
    ({"component": "wing"}, "component must be"),
    ({"date": "2020-13"}, "bad date"),
    ({"date": "2020-05-01", "end": "2019-01"}, "end before date"),
    ({"id": "Bad ID"}, "id must be"),
    ({"link": "area", "lat": None, "lon": None}, "needs lat/lon"),
    ({"link": "inferred", "gsrn": ["1", "2"]}, "18-digit"),
    ({"link": "candidates", "gsrn": ["570715000000062575"]}, "needs 2-99 gsrn"),
    ({"link": "inferred", "gsrn": ["570715000000062575"], "link_note": None}, "link_note required"),
    ({"link": "farm", "farm": None, "lat": None, "lon": None}, "farm is required"),
    ({"source": []}, "at least one source"),
    ({"cause_status": "none"}, "incident needs a cause status"),
    ({"surprise": 1}, "unknown field"),
    ({"lat": 40.0}, "outside Denmark"),
])
def test_validate_rejects(over, msg):
    with pytest.raises(CatalogueError, match=msg):
        ev.validate(one(**over))


def test_resolve_rejects_inconsistent_links():
    def bad(**kw):
        return ev.resolve(ev.validate(one(**kw)), REG)
    # Rønland V80, connected 2002-12: not before a 1999 event
    with pytest.raises(CatalogueError, match="after the event"):
        bad(date="1999", link="inferred", gsrn=["570715000000062575"], lat=None, lon=None)
    # wrong place: Rønland turbine against a point in Zealand
    with pytest.raises(CatalogueError, match="km from the place"):
        bad(link="inferred", gsrn=["570715000000062575"], lat=55.5, lon=11.8)
    with pytest.raises(CatalogueError, match="not in the register"):
        bad(link="inferred", gsrn=["570715999999999999"], lat=None, lon=None)
    with pytest.raises(CatalogueError, match="unknown farm"):
        bad(link="farm", farm="Atlantis", lat=None, lon=None)
    # de-registered 2024-02-28: not part of a 2025 event
    with pytest.raises(CatalogueError, match="de-registered"):
        bad(date="2025-06", link="candidates", gsrn=["570715000000059537", "570715000000062575"], lat=None, lon=None)


def test_position_from_turbines_when_linked():
    e = ev.resolve(ev.validate(one(link="inferred", gsrn=["570715000000062575"], lat=None, lon=None)), REG)[0]
    r = REG.loc["570715000000062575"]
    assert e["pos_from"] == "turbines" and abs(e["lat"] - r.lat) < 1e-4 and abs(e["lon"] - r.lon) < 1e-4


def test_period_bounds():
    assert str(ev.period_start("2022-04").date()) == "2022-04-01"
    assert str(ev.period_end("2022-04").date()) == "2022-04-30"
    assert str(ev.period_end("2024-02").date()) == "2024-02-29"
    assert str(ev.period_end("2007").date()) == "2007-12-31"


def test_park_capacity_follows_register_history():
    """Rønland V80 park: 4 × 2 MW until one was de-registered on 2024-02-28, then 3."""
    from pipeline.export import park_capacity_mwh
    cap = park_capacity_mwh(["2023-06", "2024-02", "2024-03"]).loc["D649404A-465F-4325-AD07-02324A0AF0FE"]
    assert cap["2023-06"] == pytest.approx(4 * 2 * 720)
    assert cap["2024-02"] == pytest.approx(3 * 2 * 696 + 2 * 27 * 24)    # leap February, removed on the 28th
    assert cap["2024-03"] == pytest.approx(3 * 2 * 744)
