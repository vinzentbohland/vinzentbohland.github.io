"""Turbine type catalogue: group the register's 350+ free-text model names into physical types.

The register's `Typebetegnelse` is free text (the same NEG Micon 750/48 appears as "NM 48/750",
"NM 750-200/48", "M 750-200/48", "NM 1800-750/175", ...), but rated power and rotor diameter are
filled in consistently. A *type* is therefore (manufacturer lineage, rotor diameter, rated power);
a *platform* is (lineage, rotor diameter) and shares one 3D model across power ratings.

Curated facts (proper model name, drivetrain, power control, links) live in
data/catalog/types_curated.csv keyed by type_id, each with a source URL.
"""
from __future__ import annotations

import re
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline.paths import BUILD, DATA
CURATED = DATA / "catalog" / "types_curated.csv"
# Links to thewindpower.net's free model pages (type_id, page title, url), matched once by manufacturer, rotor and
# rating. Only the links are kept: the site's terms say its contents "are under copyright and cannot be used
# otherwise without prior written authorization", so no values are taken from those pages and they are not fetched.
TWP = DATA / "catalog" / "twp_links.csv"

# Register manufacturer string -> brand as written on the nameplate (display).
BRAND = [
    (r"mhi vestas", "MHI Vestas"),
    (r"vestas", "Vestas"),
    (r"gamesa", "Siemens Gamesa"),
    (r"siemens", "Siemens"),
    (r"bonus", "Bonus"),
    (r"neg micon", "NEG Micon"),
    (r"^micon", "Micon"),
    (r"nordtank|^nkt$", "Nordtank"),
    (r"nordex", "Nordex"),
    (r"enercon", "Enercon"),
    (r"wind world", "Wind World"),
    (r"wincon", "Wincon"),
    (r"danwin", "Danwin"),
    (r"wind-?matic", "Windmatic"),
    (r"^ewt", "EWT"),
    (r"^ukendt$|^eget fabrikat$|^nan$", "Unknown"),
]

# Brand -> lineage (company history): types are grouped across renames of the same product.
# Bonus was bought by Siemens (2004, later Siemens Gamesa); Micon + Nordtank merged into NEG Micon
# (1997), which merged into Vestas (2004). MHI Vestas was Vestas' offshore joint venture.
LINEAGE = {
    "MHI Vestas": "Vestas", "Vestas": "Vestas",
    "Siemens Gamesa": "Siemens Gamesa", "Siemens": "Siemens Gamesa", "Bonus": "Siemens Gamesa",
    "NEG Micon": "NEG Micon", "Micon": "NEG Micon", "Nordtank": "NEG Micon",
}

_SUFFIX = re.compile(r"\b(a/s|aps|gmbh|b\.v\.|limited|ltd)\b\.?", re.I)


def brand(raw) -> str:
    n = str(raw).strip().lower()
    for pat, b in BRAND:
        if re.search(pat, n):
            return b
    return _SUFFIX.sub("", str(raw)).strip() or "Unknown"


def kw_class(kw: float) -> int:
    """Nameplate rating bucket: the register mixes 3600 and 3639.64 for the same machine."""
    if not np.isfinite(kw) or kw <= 0:
        return 0
    step = 5 if kw < 1000 else 25
    return int(round(kw / step) * step)


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def clean_model(m) -> str | None:
    if m is None or (isinstance(m, float) and np.isnan(m)):
        return None
    s = re.sub(r"\s+", " ", str(m)).strip()
    return None if s.lower() in ("ukendt", "nan", "") else s


def assign_types(df: pd.DataFrame) -> pd.DataFrame:
    """Add brand, lineage, platform_id, type_id to a register frame (needs manufacturer_raw,
    model, kw, rotor_m, rotor_imputed)."""
    out = df.copy()
    out["brand"] = out.manufacturer_raw.map(brand)
    out["lineage"] = out.brand.map(lambda b: LINEAGE.get(b, b))
    rot = out.rotor_m.round().astype("Int64")
    kwc = out.kw.map(kw_class)
    # Turbines whose rotor had to be estimated cannot be typed physically.
    unknown = out.rotor_imputed.fillna(False).astype(bool) | (out.brand == "Unknown")
    base = out.lineage.map(slug) + "-" + rot.astype(str)
    out["platform_id"] = np.where(unknown, out.lineage.map(slug) + "-unknown", base)
    out["type_id"] = np.where(unknown, out.platform_id, base + "-" + kwc.astype(str))
    out["type_known"] = ~unknown
    # Register noise (a V47 entered with a 46 or 48 m rotor) would create one-turbine types: fold small groups
    # into a much larger type of the same lineage and rating whose rotor is within 1.5 m.
    known = out[out.type_known]
    stats = known.groupby("type_id").agg(n=("gsrn", "size"), lineage=("lineage", "first"),
                                         rotor=("rotor_m", "median"), kwc=("kw", lambda k: kw_class(k.median())))
    remap = {}
    for tid, r in stats[stats.n < 5].iterrows():
        cand = stats[(stats.lineage == r.lineage) & (stats.kwc == r.kwc) & ((stats.rotor - r.rotor).abs() <= 1.5)
                     & (stats.n >= 5 * r.n)]
        if len(cand):
            remap[tid] = cand.n.idxmax()
    if remap:
        out["type_id"] = out.type_id.replace(remap)
        out["platform_id"] = out.type_id.map(out.groupby("type_id").platform_id.agg(lambda p: p.mode().iloc[0]))
    return out


def _auto_name(g: pd.DataFrame) -> str:
    """Most common cleaned model string, falling back to '<lineage> <kW> kW / <rotor> m'."""
    names = g.model.map(clean_model).dropna()
    if len(names):
        n = names.value_counts().index[0]
        # names that are only a rating or a mark ("2,3 MW", "600 - MK lV") get the brand in front
        return n if re.match(r"^[A-Za-z]", n) and not re.match(r"^(MK|MW)\b", n) else f"{g.brand.value_counts().index[0]} {n}"
    return f"{g.lineage.iloc[0]} {int(g.kw.median())} kW"


def build_catalog(df: pd.DataFrame) -> pd.DataFrame:
    """One row per type_id with fleet statistics and (if present) curated facts."""
    t = assign_types(df)
    rows = []
    for tid, g in t.groupby("type_id", sort=False):
        brands = g.brand.value_counts()
        names = g.model.map(clean_model).dropna().value_counts()
        rows.append(dict(
            type_id=tid, platform_id=g.platform_id.iloc[0], lineage=g.lineage.iloc[0],
            brand=brands.index[0], brands="; ".join(brands.index),
            auto_name=_auto_name(g), register_names="; ".join(names.index[:12]),
            n_names=len(names), known=bool(g.type_known.iloc[0]),
            kw=float(g.kw.median()), rotor_m=float(g.rotor_m.median()),
            hub_min=float(g.hub_m.min()), hub_max=float(g.hub_m.max()),
            hub_median=float(g.hub_m.median()),
            n=len(g), n_offshore=int(g.offshore.sum()), mw=float(g.kw.sum() / 1000),
            first=str(pd.to_datetime(g.connected).min().date()),
            last=str(pd.to_datetime(g.connected).max().date()),
        ))
    cat = pd.DataFrame(rows).sort_values("mw", ascending=False, kind="stable").reset_index(drop=True)
    if CURATED.exists():
        cur = pd.read_csv(CURATED, dtype=str, keep_default_na=False)
        unknown_ids = set(cur.type_id) - set(cat.type_id)
        if unknown_ids:
            raise ValueError(f"curated rows for type_ids not in register: {sorted(unknown_ids)}")
        cat = cat.merge(cur, on="type_id", how="left")
    for c in ["name", "drivetrain", "control", "speed", "notes", "facts_source", "datasheet_url", "datasheet_label",
              "product_url", "spec_url", "rpm_max"]:
        if c not in cat:
            cat[c] = ""
    cat = cat.fillna("")
    # a curated rotor speed is cited with the curated facts source
    cat["oper_source"] = [r.facts_source if r.rpm_max else "" for r in cat.itertuples()]
    for c in OPER:                                          # numbers and blanks in one column
        cat[c] = (cat[c] if c in cat else pd.Series("", index=cat.index)).astype(object)
    cat["spec_label"] = ""
    if TWP.exists():
        twp = pd.read_csv(TWP, dtype=str, keep_default_na=False).set_index("type_id")
        for i, r in cat.iterrows():
            if r.type_id in twp.index:
                w = twp.loc[r.type_id]
                cat.at[i, "spec_url"] = r.spec_url or w.url
                cat.at[i, "spec_label"] = f"thewindpower.net: {w.twp_title}"
    for c in ["spec_label", "generator", "oper_source", *OPER]:
        if c not in cat:
            cat[c] = ""
    return cat


OPER = ["rpm_max", "cut_in", "rated_wind", "cut_out"]
