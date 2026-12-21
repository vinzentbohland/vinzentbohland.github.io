"""Turbines that are no longer operating, for the map's time slider.

Sources (Danish Energy Agency):
  raw/vinddata_historisk_2022.xlsx       "Historiske vinddata (ultimo 2022)": every turbine de-registered before
                                         2023, with yearly production 1977-2022 (kWh)
  raw/vinddata.xlsx                      the current register: turbines de-registered since 2023, monthly
                                         production 2023 onwards (kWh)

Both are cleaned with the same rules as the current fleet (pipeline.register.clean). Micro turbines without a
placement are left out, as on the map today; so are turbines without coordinates (counted in the report).
"""
from __future__ import annotations

import re
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline.register import COLS, clean, family

from pipeline.paths import RAW
CUR = RAW / "vinddata.xlsx"
HIST = RAW / "vinddata_historisk_2022.xlsx"


def _frame(path: Path) -> tuple[pd.DataFrame, list]:
    raw = pd.read_excel(path, header=2)
    raw.columns = [c if isinstance(c, int) else str(c).strip() for c in raw.columns]
    prod_cols = [c for c in raw.columns if isinstance(c, int) or re.fullmatch(r"\d{4}-\d{2}", str(c))]
    df = raw[[c for c in COLS if c in raw.columns] + prod_cols].rename(columns=COLS)
    if "park_id" not in df:
        df["park_id"] = np.nan
    df["gsrn"] = df.gsrn.astype(str).str.replace(r"\.0$", "", regex=True)
    df["decommissioned"] = pd.to_datetime(df.decommissioned, errors="coerce")
    return df, prod_cols


def load_removed() -> tuple[pd.DataFrame, dict, dict]:
    """Return (removed turbines, cleaned like the fleet; production {gsrn: {year: MWh}}; report)."""
    hist, ycols = _frame(HIST)
    cur, mcols = _frame(CUR)
    cur = cur[cur.decommissioned.notna()]
    assert not set(hist.gsrn) & set(cur.gsrn), "register files overlap"
    rep = {"hist_rows": len(hist), "cur_removed_rows": len(cur)}

    # yearly production in MWh, only for years the turbine was connected (zeros elsewhere mean "no data")
    prod = {}
    for df, cols, monthly in ((hist, ycols, False), (cur, mcols, True)):
        num = df[cols].apply(lambda s: pd.to_numeric(s.astype(str).str.replace(",", "."), errors="coerce"))
        on = pd.to_datetime(df["connected"], errors="coerce").dt.year
        off = df.decommissioned.dt.year
        for k, g in enumerate(df.gsrn):
            row = num.iloc[k]
            yearly = row.groupby([int(str(c)[:4]) for c in cols]).sum(min_count=1) if monthly else row
            yearly.index = yearly.index.astype(int)
            keep = {int(y): round(float(v) / 1000, 1) for y, v in yearly.items()
                    if pd.notna(v) and pd.notna(on.iloc[k]) and on.iloc[k] <= y <= off.iloc[k]}
            if keep:
                prod[g] = keep

    both = pd.concat([hist.drop(columns=ycols), cur.drop(columns=mcols)], ignore_index=True)
    # one entry per turbine: two 10 kW turbines were de-registered and reconnected under the same GSRN;
    # the current fleet already holds their present period
    both = both.drop_duplicates("gsrn", keep="last")
    placed = both.placement.notna()
    rep["no_placement"] = int((~placed).sum())
    both = both[placed]
    n0 = len(both)
    t = clean(both, [], rep)
    t = t[t.kw.notna() & (t.kw > 0)]
    rep["no_capacity"] = int(n0 - len(t) - rep.get("missing_coords", 0))
    t["family"] = t.manufacturer_raw.map(family)
    t["model"] = t.model.astype(str).str.strip()
    t["connected"] = pd.to_datetime(t.connected, errors="coerce")
    t = t[t.connected.notna() & (t.connected <= t.decommissioned)]
    rep["removed_on_map"] = len(t)
    return t.reset_index(drop=True), prod, rep
