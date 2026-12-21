# Denmark map data pipeline

Builds everything in `denmark/data/` except `wind.json` (that one is `tools/denmark_wind.py`, hourly in
`pages.yml`). It runs in `.github/workflows/denmark-data.yml`: every Monday, whenever this folder changes on `main`,
and by hand (Actions > Denmark map data > Run workflow). The workflow commits the new data to `main` only if every
check passed and something changed, then starts a deploy. A failed run changes nothing on the site, and GitHub
emails the repository owner.

## Run it yourself

```bash
cd tools/denmark
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m pipeline                 # download the register, build, export, check reports, history
.venv/bin/python -m pipeline --no-download   # same, with the files already in raw/
.venv/bin/python -m pytest -q
for t in ../../denmark/test/*.test.mjs; do node "$t"; done
```

Steps (each a module in `pipeline/`): `download` (register files into `raw/`), `build` (clean the register into
`build/`), `export` (fleet, removed, types, production, sites), `events` (reports checked against the register),
`history` (installed capacity per year). `raw/` and `build/` are not committed.

## Inputs

| What | Where | Updated |
|---|---|---|
| Turbine register: *Vinddata*, *Parkproduktion*, *Historiske vinddata (ultimo 2022)* | [Danish Energy Agency data overview](https://ens.dk/analyser-og-statistik/data-oversigt-over-energisektoren), found by link text (`pipeline/download.py`) | by the agency, about every two months |
| Power curves | [windpowerlib](https://github.com/wind-python/windpowerlib) / OpenEnergy Platform library, shipped with the package (version pinned in `requirements.txt`) | with the pin |
| Curated type facts and links, one checked source per fact | `data/catalog/types_curated.csv` | by hand |
| Links to thewindpower.net model pages | `data/catalog/twp_links.csv` | by hand |
| Damage, repair and maintenance reports | `data/events/events.toml` (format at the top of the file) | by hand |
| Weather sites (frozen: new turbines go to the nearest existing site) | `data/sites/` | never |

**thewindpower.net.** Its terms say: "The full contents of this website are under copyright and cannot be used
otherwise without prior written authorization". So the site publishes only links to its free model pages, never
values from them, and the pipeline never fetches the site. `twp_links.csv` holds the links matched earlier (by
manufacturer, rotor and rating). A new type in a later register release gets no such link unless one is added by
hand. `tests/test_catalog.py` fails if a value with a thewindpower.net source reaches `types.json`.

## How the data is made

**Turbines.** Position, rated power, rotor, hub height, connection and de-registration dates, municipality, land
parcel, register model name and monthly production, from *Vinddata*. Values the register lacks or gets implausibly
wrong are estimated and flagged: rotor or hub from turbines of the same model (specific power outside 150-700 W/m²
counts as implausible), the confidential capacity of test-centre prototypes from their best month of production.

**Removed turbines and history.** *Historiske vinddata (ultimo 2022)* holds every turbine de-registered before
2023, with yearly production; the current file holds those de-registered since. The two files do not overlap, so
together they hold every grid-connected turbine since 1977. Removed turbines are cleaned with the same rules as
today's fleet (`register.clean`).

**Types.** The register's model names are free text (350+ spellings), so a type is grouped by manufacturer lineage
(Bonus → Siemens → Siemens Gamesa; Micon + Nordtank → NEG Micon → Vestas), rotor diameter and rated power
(`pipeline/catalog.py`). Today's type ids must not change, because the curated facts key on them; `fold_types` maps
removed turbines onto existing types. Types only removed turbines have are `historic: true` with `n: 0`.

**Power curves.** A library curve where the same machine is in the library; otherwise a generic curve blended from
the five library curves nearest in specific power. Ties are broken the same way on every machine.

**Measured production.** Monthly MWh per turbine from January 2023, yearly MWh for removed turbines. Turbines in a
park are metered as one park; capacity factors use the park's capacity in each month (`park_capacity_mwh`).

**Reports.** Hand-curated from news media, the trade press and turbine owners; every entry was read in its sources
and written up with the facts attributed. The export stops on any mismatch with the register (unknown GSRN,
connected after the event, removed before it, more than 3 km from the place), so a new register release that
contradicts a report fails the run instead of publishing it.

## Things that are easy to get wrong

- Register numbers use decimal commas ("3639,64" kW): parse with `str.replace(",", ".")`.
- The current file lists some turbines twice; two 10 kW turbines were re-registered under the same GSRN.
- Placeholders in text fields ("Ukendt", "Uoplyst", "9999") are filtered, not shown as values.
- Before 1999 the register lacks most removals; before 2001 yearly production often repeats a fixed value. The page
  says so; keep it that way.
- Reports: only what the sources say, attributed. Dates from the article text (or its `datePublished` when it says
  "on Friday"). Tie to turbines only via the register and give `link_note` with the reasoning; never hand-type
  coordinates for linked events. ing.dk is paywalled; offshorewind.biz blocks fetches.
- Some tests pin facts of the current release (Vindeby's 11 turbines, official totals for 2021/22, the Rønland
  park's capacity in 2024). A later release should keep them true; if one fails, check the register before
  changing the test.

## Known limits (register release *ultimo 11 2026*)

- About 2,160 micro turbines (22 MW) have no placement or coordinates: counted in totals, not on the map. 33
  removed turbines have no coordinates.
- The register records almost no removals before 1999, so turbines taken down earlier are probably missing:
  totals before about 2000 are a few percent low.
- 1,442 standalone turbines (1.4 GW) publish no production.
- The report collection is far from complete: most repairs never make the news.
