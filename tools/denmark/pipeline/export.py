"""Export the Denmark map's data to denmark/data/.

  fleet.json       one column per field, one entry per active turbine (compact, loaded at start)
  types.json       the type catalogue: fleet statistics, curated facts and links, power curve + provenance
  production.json  measured monthly production from the register: per turbine, or per park where the
                   register reports production for a park as a whole (loaded when a turbine is opened)
  removed.json     turbines no longer operating (current + historical register), same columns as fleet.json
                   plus the removal date and yearly production, for the map's time slider
  sites.json       the frozen weather sites (data/sites/) the live wind is fetched for (tools/denmark_wind.py)

Run from tools/denmark:  python -m pipeline.export   (after pipeline.build)
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline import catalog as CT
from pipeline import curves as C
from pipeline.fleet import load_fleet

from pipeline.paths import BUILD, OUT, RAW

REGISTER_URL = "https://ens.dk/analyser-og-statistik/data-oversigt-over-energisektoren"
OEP_URL = "https://openenergyplatform.org/dataedit/view/supply/wind_turbine_library"


def _urls(src) -> list[str]:
    return re.findall(r"https?://[^\s;,]+", src) if isinstance(src, str) else []


def curve_info(curves: np.ndarray, pc: list[dict]) -> list[dict]:
    """Where every power curve comes from: a windpowerlib/OEP library curve with its source links,
    or a generic curve with the library curves it was blended from (recomputed and checked)."""
    import windpowerlib
    meta = pd.read_csv(Path(windpowerlib.__file__).parent / "oedb" / "turbine_data.csv").drop_duplicates("turbine_type")
    meta = meta.set_index("turbine_type")
    lib = C.load_library()
    assert len(pc) == len(curves)

    def lib_entry(name):
        m = meta.loc[name]
        return {"type": name, "manufacturer": m.manufacturer, "name": None if pd.isna(m["name"]) else m["name"],
                "kw": round(float(m.nominal_power) / 1000), "rotor": float(m.rotor_diameter), "urls": _urls(m.source)}

    out = []
    for c in pc:
        if c["source"] == "windpowerlib":
            out.append({"kind": "library", **lib_entry(c["name"])})
        else:
            idx, w = C.generic_neighbours(c["sp"], lib)
            check = C.generic_curve(c["sp"], lib)
            if np.abs(check - np.array(c["p"])).max() > 5.01e-5:   # stored curves are rounded to 4 decimals
                raise AssertionError(f"generic curve {c['name']} does not reproduce")
            parts = [{**lib_entry(lib.name.iloc[k]), "sp": round(float(lib.sp.iloc[k])), "weight": round(float(wk / w.sum()), 3)}
                     for k, wk in zip(idx, w)]
            out.append({"kind": "generic", "sp": c["sp"], "parts": parts})
    return out


def _num(s: pd.Series) -> pd.Series:
    return pd.to_numeric(s.astype(str).str.replace(",", ".").str.strip(), errors="coerce")


def park_production() -> pd.DataFrame:
    """Monthly MWh per park from parkproduktion.xlsx (the register meters parks as a whole)."""
    raw = pd.read_excel(RAW / "parkproduktion.xlsx", header=1)
    raw.columns = [str(c).strip() for c in raw.columns]
    months = [c for c in raw.columns if re.fullmatch(r"\d{4}-\d{2}", c)]
    p = raw.set_index("Parknummer (relation)")[months].apply(_num)
    p = p.groupby(level=0).sum(min_count=1)  # a park can be listed twice (one empty row)
    return p / 1000


def nacelle_style(row) -> str:
    """Which stylised 3D nacelle a type gets (shape family, not a replica of a specific product)."""
    lin, name, d = row["lineage"], f"{row.get('name') or ''} {row['register_names']}", row["rotor_m"]
    drive = str(row.get("drivetrain") or "").lower()
    if lin == "Tvind":
        return "tvind"            # the 1978 Tvind turbine: own model (downwind rotor, concrete tower)
    if lin == "Enercon":
        return "egg"
    # Known direct-drive families the register names without "DD": Siemens' SWT-3.0/3.2 (D3), SWT-6.0 (D6) and
    # SWT-7.0 (D7) platforms, and every EWT (DIRECTWIND) turbine
    known_dd = (lin == "Siemens Gamesa" and re.search(r"SWT[- ]?(3\.0|3\.2|6\.0|7\.0)-", name)) or lin == "EWT"
    if "direct" in drive or re.search(r"\bDD\b|SG DD|DD-", name) or known_dd:
        return "direct-drive"
    if lin == "Vestas":
        return "vestas-modern" if d >= 75 else "vestas-classic" if d >= 22 else "vestas-early"
    if lin == "Siemens Gamesa":
        return "siemens" if d >= 75 else "bonus"
    if lin == "NEG Micon":
        brands = set(str(row.get("brands") or "").split("; "))
        nordtank = re.match(r"\s*NTK", str(row.get("name") or row.get("auto_name") or "")) or brands == {"Nordtank"}
        return "nordtank" if nordtank and d < 60 else "micon"
    return "generic"


def _f(x):
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return None if v != v else round(v, 2)


def parcels() -> dict:
    """Cadastral name (MatrikelLav) per GSRN, as written in the register (e.g. 'Sidinge By, Vig')."""
    cols = ["Møllenummer (GSRN)", "MatrikelLav"]
    raw = pd.concat([pd.read_excel(RAW / f, header=2, usecols=cols)
                     for f in ("vinddata.xlsx", "vinddata_historisk_2022.xlsx")])
    raw = raw.dropna().astype(str)
    raw["Møllenummer (GSRN)"] = raw["Møllenummer (GSRN)"].str.replace(r"\.0$", "", regex=True)
    clean = raw.MatrikelLav.str.strip().str.replace(r"\s+", " ", regex=True)
    ok = ~clean.str.fullmatch(r"(?i)ukendt|u?oplyst|uplyst|9+x?|0|-|nan")   # placeholders ("not stated")
    return dict(zip(raw["Møllenummer (GSRN)"][ok], clean[ok]))


def production(t: pd.DataFrame) -> dict:
    """Monthly MWh from the register. Turbines in a park ('Parknummer') are metered as one park."""
    turb = pd.read_csv(BUILD / "monthly_production_kwh.csv.gz", dtype={"gsrn": str}).set_index("gsrn")
    months = [c for c in turb.columns if re.fullmatch(r"\d{4}-\d{2}", c)]
    turb = turb[months] / 1000
    parks = park_production()
    assert list(parks.columns) == months, "park and turbine production cover different months"
    rnd = lambda row: [None if pd.isna(v) else round(float(v), 1) for v in row]
    solo = t[t.park_id.isna()].gsrn
    per_t = {g: rnd(turb.loc[g]) for g in solo if g in turb.index and turb.loc[g].notna().any()}
    cap = park_capacity_mwh(months)
    in_park = t[t.park_id.notna()].groupby("park_id")
    per_p = {}
    for pid, g in in_park:
        if pid in parks.index and parks.loc[pid].notna().any():
            per_p[pid] = {"mwh": rnd(parks.loc[pid]), "cap": rnd(cap.loc[pid]), "n": int(len(g)), "kw": round(float(g.kw.sum()), 1)}
    return {"months": months, "unit": "MWh", "turbines": per_t, "parks": per_p}


def park_capacity_mwh(months: list[str]) -> pd.DataFrame:
    """Per park and month: MWh at full power of all its register turbines while connected (incl. since removed).

    The park's member list changes (turbines are removed or added), so the capacity factor of a park must use
    the capacity of that month, not today's."""
    cols = {"Møllenummer (GSRN)": "gsrn", "Parknummer (relation)": "park", "Dato for oprindelig nettilslutning": "on",
            "Dato for afmeldning": "off", "Kapacitet (kW)": "kw"}
    r = pd.read_excel(RAW / "vinddata.xlsx", header=2, usecols=list(cols)).rename(columns=cols)
    r = r[r.park.notna()]
    r["on"], r["off"] = pd.to_datetime(r.on, errors="coerce"), pd.to_datetime(r.off, errors="coerce")
    r["kw"] = pd.to_numeric(r.kw.astype(str).str.replace(",", ".").str.strip(), errors="coerce")   # "3639,64"
    out = {}
    for m in months:
        a = pd.Timestamp(f"{m}-01"); b = a + pd.offsets.MonthBegin(1)
        start = r.on.where(r.on > a, a).fillna(a)
        end = r.off.where(r.off.notna() & (r.off < b), b)
        hours = ((end - start).dt.total_seconds() / 3600).clip(lower=0)
        out[m] = (r.kw / 1000 * hours).groupby(r.park).sum()
    return pd.DataFrame(out)


def _s(x):
    return None if x is None or (isinstance(x, float) and np.isnan(x)) or x == "" else x


def removed_turbines(curves: np.ndarray):
    """Removed turbines with farm names and power curves; the curve list is extended where needed."""
    from pipeline.farms import assign_farms
    from pipeline.removed import load_removed
    r, prod, rep = load_removed()
    r["farm"], _ = assign_farms(r)
    r = CT.assign_types(r)
    pc = json.loads((BUILD / "power_curves_history.json").read_text())["curves"]
    idx, rc = C.assign_curves(r, C.load_library())
    pos = {c["name"]: k for k, c in enumerate(pc)}
    for c in rc:
        if c["name"] not in pos:
            pos[c["name"]] = len(pc); pc.append(c)
    r["curve"] = [pos[rc[k]["name"]] for k in idx]
    return r, prod, rep, np.array([c["p"] for c in pc]), pc


def fold_types(r: pd.DataFrame, t: pd.DataFrame) -> pd.Series:
    """Type of each removed turbine: a type of today's fleet where it is the same machine (same lineage and
    rating, rotor within 1.5 m: the rule assign_types uses for register noise), else its own type."""
    act = t[t.type_known].groupby("type_id").agg(n=("gsrn", "size"), lineage=("lineage", "first"),
                                                 rotor=("rotor_m", "median"), kwc=("kw", lambda k: CT.kw_class(k.median())))
    out = r.type_id.copy()
    for tid, g in r[r.type_known & ~r.type_id.isin(act.index)].groupby("type_id"):
        cand = act[(act.lineage == g.lineage.iloc[0]) & (act.kwc == CT.kw_class(g.kw.median()))
                   & ((act.rotor - g.rotor_m.median()).abs() <= 1.5)]
        if len(cand):
            out[g.index] = cand.n.idxmax()
    unk = ~r.type_known & ~r.type_id.isin(t.type_id)          # '<lineage>-unknown' of a lineage not in today's fleet
    out[unk] = "other-unknown" if "other-unknown" in set(t.type_id) else out[unk]
    return out


def historic_type(tid: str, g: pd.DataFrame, info: list) -> dict:
    """A type that only removed turbines have: register-derived fields, no curated facts or links."""
    c = int(g.curve.mode().iloc[0])
    names = g.model.map(CT.clean_model).dropna().value_counts()
    row = {"lineage": g.lineage.iloc[0], "name": None, "auto_name": CT._auto_name(g), "rotor_m": float(g.rotor_m.median()),
           "register_names": "; ".join(names.index[:12]), "brands": "; ".join(g.brand.value_counts().index), "drivetrain": ""}
    return {
        "id": tid, "platform": g.platform_id.iloc[0], "known": bool(g.type_known.iloc[0]), "historic": True,
        "name": row["auto_name"], "brand": g.brand.value_counts().index[0], "brands": row["brands"].split("; "),
        "lineage": row["lineage"], "kw": round(float(g.kw.median()), 1), "rotor": round(row["rotor_m"], 1),
        "hub": [round(float(g.hub_m.min()), 1), round(float(g.hub_m.median()), 1), round(float(g.hub_m.max()), 1)],
        "n": 0, "n_offshore": 0, "mw": 0.0,
        "first": str(g.connected.min().date()), "last": str(g.connected.max().date()),
        "register_names": [x for x in row["register_names"].split("; ") if x],
        "drivetrain": None, "control": None, "speed": None, "generator": None,
        "rpm_max": None, "cut_in": None, "rated_wind": None, "cut_out": None, "oper_source": None,
        "notes": None, "facts_source": None, "links": [], "style": nacelle_style(row), "curve": c, "curve_info": info[c],
    }


def main():
    t_all, sites, V, curves = load_fleet()
    t = t_all[t_all.decommissioned.isna()].reset_index(drop=True)
    t = CT.assign_types(t)
    cat = CT.build_catalog(t)
    rem, rprod, rrep, curves, pc = removed_turbines(curves)
    rem["type_id"] = fold_types(rem, t)
    info = curve_info(curves, pc)

    # Type-level power curve: a manufacturer curve if any member has one, else the majority curve.
    def type_curve(g):
        lib = g[g.curve_source == "windpowerlib"]
        return int((lib if len(lib) else g).curve.mode().iloc[0])
    tcurve = t.groupby("type_id").apply(type_curve, include_groups=False)

    types = []
    for r in cat.to_dict("records"):
        c = int(tcurve[r["type_id"]])
        links = []
        for k, label in (("datasheet_url", "datasheet_label"), ("product_url", None), ("spec_url", "spec_label")):
            if _s(r.get(k)):
                links.append({"kind": k.replace("_url", ""), "url": r[k],
                              "label": _s(r.get(label)) if label else None})
        types.append({
            "id": r["type_id"], "platform": r["platform_id"], "known": bool(r["known"]),
            "name": _s(r.get("name")) or r["auto_name"], "brand": r["brand"], "brands": r["brands"].split("; "),
            "lineage": r["lineage"], "kw": round(r["kw"], 1), "rotor": round(r["rotor_m"], 1),
            "hub": [round(r["hub_min"], 1), round(r["hub_median"], 1), round(r["hub_max"], 1)],
            "n": int(r["n"]), "n_offshore": int(r["n_offshore"]), "mw": round(r["mw"], 2),
            "first": r["first"], "last": r["last"],
            "register_names": [x for x in r["register_names"].split("; ") if x],
            "drivetrain": _s(r.get("drivetrain")), "control": _s(r.get("control")), "speed": _s(r.get("speed")),
            "generator": _s(r.get("generator")),
            # operating data from the spec page (None where unknown or implausible)
            "rpm_max": _f(r.get("rpm_max")), "cut_in": _f(r.get("cut_in")), "rated_wind": _f(r.get("rated_wind")),
            "cut_out": _f(r.get("cut_out")), "oper_source": _s(r.get("oper_source")),
            "notes": _s(r.get("notes")), "facts_source": _s(r.get("facts_source")),
            "links": links, "style": nacelle_style(r), "curve": c, "curve_info": info[c],
        })
    known_ids = {ty["id"] for ty in types}
    for tid, g in rem[~rem.type_id.isin(known_ids)].groupby("type_id"):
        types.append(historic_type(tid, g, info))
    nrem = rem.type_id.value_counts()
    for ty in types:
        ty["n_removed"] = int(nrem.get(ty["id"], 0))
    # the register sometimes uses one spelling for two ratings (V112-3.3MW at 3.3 and 3.45 MW): disambiguate
    # (types are sorted by MW, so the first of a name is the main one and keeps it)
    seen = set()
    for ty in types:
        if ty["name"] in seen and ty["known"]:
            kw = ty["kw"]
            p = f"{round(kw / 1000, 2):g} MW" if kw >= 1000 else f"{kw:g} kW"
            ty["name"] = f"{ty['name']} (Ø {ty['rotor']:g} m, {p})"
        seen.add(ty["name"])
    tindex = {ty["id"]: k for k, ty in enumerate(types)}

    munis = sorted({re.sub(r"^\d+\s*-\s*", "", str(m)) for m in pd.concat([t.municipality, rem.municipality]).dropna()})
    farms = sorted(f for f in pd.concat([t.farm, rem.farm]).dropna().unique() if f)
    flags = lambda r: "".join(f for f, on in (("r", r.rotor_imputed), ("h", r.hub_imputed),
                                              ("k", r.capacity_estimated), ("c", r.coords_fixed)) if on)
    fleet = {
        "gsrn": t.gsrn.astype(str).tolist(),
        "lat": t.lat.round(5).tolist(), "lon": t.lon.round(5).tolist(),
        "type": [tindex[x] for x in t.type_id],
        "kw": t.kw.round(1).tolist(), "rotor": t.rotor_m.round(1).tolist(), "hub": t.hub_m.round(1).tolist(),
        "connected": [d.strftime("%Y-%m-%d") if pd.notna(d) else None for d in t.connected],
        "muni": [munis.index(re.sub(r"^\d+\s*-\s*", "", str(m))) if pd.notna(m) else -1 for m in t.municipality],
        "park": [None if pd.isna(p) else str(p) for p in t.park_id],
        "farm": [farms.index(f) if isinstance(f, str) and f else -1 for f in t.farm],
        "offshore": t.offshore.astype(int).tolist(), "area": t.area.tolist(),
        "model": [CT.clean_model(m) for m in t.model], "maker": [CT.brand(m) for m in t.manufacturer_raw],
        "flags": [flags(r) for r in t.itertuples()], "site": t.site.astype(int).tolist(),
        "munis": munis, "farms": farms,
    }
    par = parcels()
    fleet["parcel"] = [par.get(g) for g in t.gsrn.astype(str)]
    removed = {
        "gsrn": rem.gsrn.astype(str).tolist(), "lat": rem.lat.round(5).tolist(), "lon": rem.lon.round(5).tolist(),
        "type": [tindex[x] for x in rem.type_id],
        "kw": rem.kw.round(1).tolist(), "rotor": rem.rotor_m.round(1).tolist(), "hub": rem.hub_m.round(1).tolist(),
        "connected": [d.strftime("%Y-%m-%d") for d in rem.connected],
        "removed": [d.strftime("%Y-%m-%d") for d in rem.decommissioned],
        "muni": [munis.index(re.sub(r"^\d+\s*-\s*", "", str(m))) if pd.notna(m) else -1 for m in rem.municipality],
        "park": [None if pd.isna(p) else str(p) for p in rem.park_id],
        "farm": [farms.index(f) if isinstance(f, str) and f else -1 for f in rem.farm],
        "offshore": rem.offshore.astype(int).tolist(), "area": rem.area.tolist(),
        "model": [CT.clean_model(m) for m in rem.model], "maker": [CT.brand(m) for m in rem.manufacturer_raw],
        "flags": [flags(x) for x in rem.itertuples()], "parcel": [par.get(g) for g in rem.gsrn.astype(str)],
        # yearly MWh while connected: {gsrn: [first year, [MWh per year]]}
        "prod": {g: [min(p), [p.get(y) for y in range(min(p), max(p) + 1)]] for g, p in rprod.items()
                 if g in set(rem.gsrn)},
        "report": {k: (int(v) if isinstance(v, (int, np.integer)) else round(float(v), 1)) for k, v in rrep.items()},
    }
    out_types = {"wind_speed": V.tolist(), "curves": np.round(curves, 4).tolist(), "types": types,
                 "sources": {"register": REGISTER_URL, "library": OEP_URL,
                             "windpowerlib": "https://github.com/wind-python/windpowerlib"}}
    OUT.mkdir(parents=True, exist_ok=True)
    dump = lambda name, obj: (OUT / name).write_text(
        json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False))
    dump("fleet.json", fleet)
    dump("removed.json", removed)
    dump("types.json", out_types)
    prod = production(t)
    dump("production.json", prod)
    dump("sites.json", {"lat": sites.lat.round(4).tolist(), "lon": sites.lon.round(4).tolist(),
                        "offshore": sites.offshore.astype(int).tolist()})
    cur = sum(1 for ty in types if ty["drivetrain"] or ty["links"])
    print(f"fleet.json {len(t)} turbines ({(OUT / 'fleet.json').stat().st_size / 1e6:.2f} MB); "
          f"types.json {len(types)} types, {cur} curated ({(OUT / 'types.json').stat().st_size / 1e6:.2f} MB)")
    print(pd.Series([ty["style"] for ty in types]).value_counts().to_dict())
    print(f"production.json: {len(prod['turbines'])} turbines, {len(prod['parks'])} parks, {prod['months'][0]} to "
          f"{prod['months'][-1]} ({(OUT / 'production.json').stat().st_size / 1e6:.2f} MB); "
          f"parcel names for {sum(1 for x in fleet['parcel'] if x)} turbines")
    print(f"removed.json: {len(rem)} turbines ({(OUT / 'removed.json').stat().st_size / 1e6:.2f} MB), "
          f"{sum(1 for ty in types if ty.get('historic'))} types only among removed turbines; {rrep}")


if __name__ == "__main__":
    main()
