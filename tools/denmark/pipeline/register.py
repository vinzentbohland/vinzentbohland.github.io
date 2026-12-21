"""Load and clean the Danish Energy Agency (ENS) wind turbine register (Vinddata xlsx)."""
from __future__ import annotations

import re

import numpy as np
import pandas as pd
from pyproj import Transformer

COLS = {
    "Møllenummer (GSRN)": "gsrn",
    "Parknummer (relation)": "park_id",
    "Dato for oprindelig nettilslutning": "connected",
    "Dato for afmeldning": "decommissioned",
    "Kapacitet (kW)": "kw",
    "Rotor-diameter (m)": "rotor_m",
    "Navhøjde (m)": "hub_m",
    "Fabrikat": "manufacturer_raw",
    "Typebetegnelse": "model",
    "Type af placering": "placement",
    "Kommune": "municipality",
    "UTM x-koordinat": "utm_x",
    "UTM y-koordinat": "utm_y",
    "Koordinatoprindelse": "coord_source",
}

# Manufacturer name variants -> family. Bonus became Siemens, Micon/Nordtank -> NEG Micon -> Vestas.
FAMILY = [
    (r"siemens|^sg\b|gamesa|bonus", "Siemens"),
    (r"mhi vestas|vestas", "Vestas"),
    (r"neg micon|^micon|nordtank", "NEG Micon"),
    (r"nordex", "Nordex"),
    (r"enercon", "Enercon"),
]

BEST_MONTH_CF = 0.65
HISTORY_START = pd.Timestamp("2024-01-01")
_utm32 = Transformer.from_crs("EPSG:25832", "EPSG:4326", always_xy=True)


def _num(s: pd.Series) -> pd.Series:
    return pd.to_numeric(s.astype(str).str.replace(",", ".").str.strip(), errors="coerce")


def family(name: str) -> str:
    n = str(name).lower().strip()
    for pat, fam in FAMILY:
        if re.search(pat, n):
            return fam
    return "Other"


def price_area(row) -> str:
    """DK1 = Jutland + Funen, DK2 = Zealand, Lolland-Falster, Bornholm.

    Onshore: by municipality code (Region Hovedstaden + Sjælland are codes <= 400, plus 411 Christiansø).
    Offshore: by longitude; everything east of the Great Belt except Anholt (grid-connected to Jutland).
    """
    if row.offshore:
        return "DK2" if row.lon > 11.4 else "DK1"
    return "DK2" if (row.muni_code <= 400 or row.muni_code == 411) else "DK1"


def load_register(path: str) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    """Return (turbines, monthly_production_kwh, report).

    Turbines include those decommissioned since 2024 (needed for historical modelling); filter on
    `decommissioned.isna()` for the current fleet.
    """
    raw = pd.read_excel(path, header=2)
    raw.columns = [str(c).strip() for c in raw.columns]
    month_cols = [c for c in raw.columns if re.fullmatch(r"\d{4}-\d{2}", c)]
    rep: dict = {"rows_total": len(raw), "months": f"{month_cols[0]} to {month_cols[-1]}"}

    df = raw[list(COLS) + month_cols].rename(columns=COLS)
    df["gsrn"] = df["gsrn"].astype(str)
    rep["duplicates_dropped"] = int(df.gsrn.duplicated().sum())  # identical rows listed twice
    df = df.drop_duplicates("gsrn")

    df["decommissioned"] = pd.to_datetime(df["decommissioned"], errors="coerce")
    active = df["decommissioned"].isna()
    recent = df["decommissioned"] >= HISTORY_START
    placed = df["placement"].notna()
    rep["decommissioned"] = int((~active).sum())
    rep["decommissioned_kept"] = int((recent & placed).sum())
    rep["micro_no_placement"] = int((active & ~placed).sum())
    rep["micro_no_placement_mw"] = round(_num(df.loc[active & ~placed, "kw"]).sum() / 1000, 1)
    df = df[(active | recent) & placed].copy()
    df = clean(df, month_cols, rep)
    prod = df.set_index("gsrn")[month_cols].apply(_num)
    turbines = df.drop(columns=month_cols).reset_index(drop=True)
    return turbines, prod, rep


def clean(df: pd.DataFrame, month_cols: list[str], rep: dict) -> pd.DataFrame:
    """Numbers, prototype capacities, implausible rotor/hub values, coordinates, price area.

    Shared by the current fleet and the removed turbines (pipeline.removed), so both are treated alike."""
    df = df.copy()
    for c in ["kw", "rotor_m", "hub_m", "utm_x", "utm_y"]:
        df[c] = _num(df[c])

    # Test-centre prototypes (Østerild, Høvsøre, Hjardemål) have confidential specs (blank).
    # Estimate capacity from the best month, assuming that month ran at ~65% capacity factor.
    proto = df.kw.isna() | (df.kw <= 0)
    best_month_kwh = df.loc[proto, month_cols].apply(_num).max(axis=1)
    df.loc[proto, "kw"] = (best_month_kwh / (730 * BEST_MONTH_CF) / 100).round() * 100
    df["capacity_estimated"] = proto
    rep["prototypes_estimated"] = int(proto.sum())
    rep["prototypes_estimated_mw"] = round(df.loc[proto, "kw"].sum() / 1000, 1)
    df = df[df.kw > 0]
    df["offshore"] = df["placement"].eq("HAV")
    df["family"] = df["manufacturer_raw"].map(family)
    df["model"] = df["model"].astype(str).str.strip()
    df["connected"] = pd.to_datetime(df["connected"], errors="coerce")
    df["muni_code"] = df["municipality"].astype(str).str.extract(r"^(\d+)")[0].astype(float)

    # --- Fix implausible rotor diameters and hub heights ---------------------------------
    # Rotor: specific power outside 150-700 W/m² is physically implausible for grid turbines.
    sp = df.kw * 1000 / (np.pi * (df.rotor_m / 2) ** 2)
    bad_rotor = df.rotor_m.isna() | (sp < 150) | (sp > 700)
    bad_hub = df.hub_m.isna() | (df.hub_m < 10) | (df.hub_m > 250) | (df.hub_m < df.rotor_m / 2)
    rep["fixed_rotor"] = int(bad_rotor.sum())
    rep["fixed_hub"] = int(bad_hub.sum())
    df.loc[bad_rotor, "rotor_m"] = np.nan
    df.loc[bad_hub, "hub_m"] = np.nan
    df["imputed"] = bad_rotor | bad_hub | df.capacity_estimated
    _impute(df, "rotor_m", valid=lambda d: _sp(d).between(150, 700))
    _impute(df, "hub_m", valid=lambda d: d.hub_m.between(10, 250))
    hub_before = df.hub_m.copy()
    df["hub_m"] = np.maximum(df.hub_m, df.rotor_m / 2 + 5)  # blade tip must clear the ground
    # Per-field flags (shown in the map popups): which values are not the register's own
    df["rotor_imputed"] = bad_rotor
    df["hub_imputed"] = bad_hub | (df.hub_m > hub_before)

    # --- Coordinates ------------------------------------------------------------------------
    df["lon"], df["lat"] = _utm32.transform(df.utm_x.values, df.utm_y.values)
    rep["missing_coords"] = int(df.lat.isna().sum())
    df = df[df.lat.notna()].copy()
    # Coordinates that land outside Denmark: use the median position of the municipality.
    outside = ~(df.lat.between(54.5, 57.8) & df.lon.between(8.0, 15.2)) & ~df.offshore
    for i in df.index[outside]:
        same = df[(df.muni_code == df.at[i, "muni_code"]) & ~outside]
        df.loc[i, ["lat", "lon"]] = same[["lat", "lon"]].median().values
    df["coords_fixed"] = outside
    rep["fixed_coords"] = int(outside.sum())
    df["area"] = df.apply(price_area, axis=1)
    return df


def _sp(d: pd.DataFrame) -> pd.Series:
    return d.kw * 1000 / (np.pi * (d.rotor_m / 2) ** 2)


def _impute(df: pd.DataFrame, col: str, valid) -> None:
    """Fill NaN from the median of the same named model and rating; if that is missing or still
    implausible, from a log-log fit of the column on capacity (fitted on valid rows)."""
    missing = df[col].isna()
    known_model = ~df.model.str.lower().isin(["nan", "ukendt", "", "none"])
    med = df[known_model].groupby(["model", "kw"])[col].median()
    key = pd.MultiIndex.from_arrays([df.model, df.kw])
    df.loc[missing & known_model, col] = med.reindex(key).values[(missing & known_model).values]
    ok = ~missing
    k, c = np.polyfit(np.log(df.kw[ok]), np.log(df[col][ok]), 1)
    still = missing & (df[col].isna() | ~valid(df))
    df.loc[still, col] = np.exp(c + k * np.log(df.kw[still]))
