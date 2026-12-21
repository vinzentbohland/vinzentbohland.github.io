"""Installed wind capacity in Denmark over time, from the Danish Energy Agency's two register files.

raw/vinddata.xlsx                 current register: operating turbines + those de-registered since 2023
raw/vinddata_historisk_2022.xlsx  "Historiske vinddata (ultimo 2022)": turbines de-registered before 2023
The two files do not overlap (checked here), so together they hold every grid-connected turbine since 1977.

Writes denmark/data/history.json: per year, the capacity in operation at year end (onshore / offshore), and the
capacity connected and removed during the year. Run from tools/denmark: python -m pipeline.history
"""
from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

from pipeline.paths import BUILD, OUT as WEB, RAW
CUR = RAW / "vinddata.xlsx"
HIST = RAW / "vinddata_historisk_2022.xlsx"
OUT = WEB / "history.json"
COLS = {"Møllenummer (GSRN)": "gsrn", "Dato for oprindelig nettilslutning": "on", "Dato for afmeldning": "off",
        "Kapacitet (kW)": "kw", "Type af placering": "placement"}


def _num(s: pd.Series) -> pd.Series:
    return pd.to_numeric(s.astype(str).str.replace(",", ".").str.strip(), errors="coerce")


def _read(path: Path) -> pd.DataFrame:
    d = pd.read_excel(path, header=2, usecols=list(COLS)).rename(columns=COLS)
    d = d[d.gsrn.notna()].copy()
    d["gsrn"] = d.gsrn.astype(str).str.replace(r"\.0$", "", regex=True)
    d["on"], d["off"] = pd.to_datetime(d.on, errors="coerce"), pd.to_datetime(d.off, errors="coerce")
    d["kw"] = _num(d.kw)
    return d.drop_duplicates()   # the current file lists a few turbines twice, identically


def all_turbines() -> pd.DataFrame:
    cur, hist = _read(CUR), _read(HIST)
    both = set(cur.gsrn) & set(hist.gsrn)
    assert not both, f"{len(both)} turbines in both register files"
    assert hist.off.notna().mean() > 0.99, "historical file should hold de-registered turbines"
    t = pd.concat([cur, hist], ignore_index=True)
    # a turbine re-registered after de-registration appears once per period (two 10 kW turbines in 2026)
    assert not t.duplicated(["gsrn", "on"]).any()
    t["offshore"] = t.placement.eq("HAV")   # missing placement: small household turbines on land
    # Test-centre prototypes have confidential (blank) capacity: use the estimate the map uses (pipeline.register)
    est = pd.read_csv(BUILD / "turbines_history.csv", dtype={"gsrn": str},
                      usecols=["gsrn", "kw", "capacity_estimated"])
    est = est[est.capacity_estimated].set_index("gsrn").kw
    blank = t.kw.isna() | (t.kw <= 0)
    t.loc[blank, "kw"] = t.loc[blank, "gsrn"].map(est)
    t["estimated"] = blank & t.kw.notna()
    return t


def yearly(t: pd.DataFrame, register_date: str) -> dict:
    t = t[t.on.notna() & t.kw.notna() & (t.kw > 0)]
    y0, y1 = int(t.on.dt.year.min()), int(register_date[:4])
    rows = []
    for y in range(y0, y1 + 1):
        end = pd.Timestamp(f"{y}-12-31")   # current year: everything the register file knows so far
        op = (t.on <= end) & (t.off.isna() | (t.off > end))
        new = t.on.dt.year.eq(y) & (t.on <= end)
        gone = t.off.dt.year.eq(y) & (t.off <= end)
        mw = lambda m: round(float(t.kw[m].sum()) / 1000, 1)
        rows.append({"year": y, "on": mw(op & ~t.offshore), "off": mw(op & t.offshore), "n": int(op.sum()),
                     "est": mw(op & t.estimated),
                     "added": mw(new), "n_added": int(new.sum()), "removed": mw(gone), "n_removed": int(gone.sum())})
    return {"register_date": register_date, "partial_last": register_date[5:] != "12-31", "years": rows}


def register_date() -> str:
    """'Vinddata (ultimo 11 2026)': end of the month of the latest monthly production column."""
    head = pd.read_excel(CUR, header=2, nrows=0).columns
    last = max(str(c)[:7] for c in head if str(c)[:4].isdigit() and str(c)[4] == "-")
    return (pd.Timestamp(f"{last}-01") + pd.offsets.MonthEnd(0)).strftime("%Y-%m-%d")


def main():
    t = all_turbines()
    data = yearly(t, register_date())
    data["no_capacity"] = int((t.kw.isna() | (t.kw <= 0)).sum())   # blank capacity, not counted
    OUT.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
    last = data["years"][-1]
    print(f"history.json: {data['years'][0]['year']}-{last['year']} (to {data['register_date']}); "
          f"now {last['on'] + last['off']:,.0f} MW ({last['on']:,.0f} onshore, {last['off']:,.0f} offshore), {last['n']:,} turbines")


if __name__ == "__main__":
    main()
