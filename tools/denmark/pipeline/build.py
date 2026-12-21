"""Clean the register into the intermediate files the exports read (tools/denmark/build/).

  turbines_history.csv           operating turbines + those de-registered since 2024, cleaned, with farm and curve
  power_curves_history.json      the power curves those turbines use (windpowerlib library or generic)
  monthly_production_kwh.csv.gz  monthly production per turbine from the register

Run from tools/denmark:  python -m pipeline.build   (after pipeline.download)
"""
from __future__ import annotations

import json

from pipeline import curves as C
from pipeline.farms import assign_farms
from pipeline.paths import BUILD, RAW
from pipeline.register import load_register


def main():
    BUILD.mkdir(parents=True, exist_ok=True)
    t, prod, rep = load_register(str(RAW / "vinddata.xlsx"))
    t["farm"], _ = assign_farms(t)
    lib = C.load_library()
    t["curve"], curves = C.assign_curves(t, lib)
    t["curve_source"] = [curves[i]["source"] for i in t.curve]
    t.to_csv(BUILD / "turbines_history.csv", index=False)
    (BUILD / "power_curves_history.json").write_text(json.dumps(
        {"wind_speed": C.V.tolist(), "air_density": 1.225, "curves": curves}, separators=(",", ":")))
    prod.to_csv(BUILD / "monthly_production_kwh.csv.gz")
    print(f"register {rep['months']}: {int(t.decommissioned.isna().sum())} operating turbines, "
          f"{len(curves)} power curves")


if __name__ == "__main__":
    main()
