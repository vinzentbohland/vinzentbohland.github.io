"""Download the Danish Energy Agency's turbine register files into tools/denmark/raw/.

The agency publishes them on its data overview page, with links that change at every release (about every two
months). This reads the page, finds the three files by their link text and downloads them:

  vinddata.xlsx                 "Vinddata (ultimo MM YYYY)": every turbine, operating or de-registered since 2023
  parkproduktion.xlsx           "Parkproduktion (ultimo MM YYYY)": monthly production of parks metered as a whole
  vinddata_historisk_2022.xlsx  "Historiske vinddata (ultimo 2022)": turbines de-registered before 2023

Writes raw/release.json with the link texts and URLs used. Run from tools/denmark:  python -m pipeline.download
"""
from __future__ import annotations

import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request

from pipeline.paths import RAW

PAGE = "https://ens.dk/analyser-og-statistik/data-oversigt-over-energisektoren"
UA = "Mozilla/5.0 (compatible; denmark-wind-map; +https://vinzentbohland.github.io/denmark/)"
FILES = {
    "vinddata.xlsx": r"^Vinddata \(ultimo \d{1,2} \d{4}\)",
    "parkproduktion.xlsx": r"^Parkproduktion \(ultimo \d{1,2} \d{4}\)",
    "vinddata_historisk_2022.xlsx": r"^Historiske vinddata \(ultimo 2022\)",
}
XLSX_MAGIC = b"PK\x03\x04"


def get(url: str, tries: int = 4) -> bytes:
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except OSError as e:
            if k == tries - 1:
                raise
            print(f"  {url}: {e}; retrying", file=sys.stderr)
            time.sleep(5 * 2 ** k)
    raise AssertionError


def links(page: str) -> list[tuple[str, str]]:
    """(text, absolute URL) of every link on the page."""
    out = []
    for href, inner in re.findall(r'<a\b[^>]*?href="([^"]+)"[^>]*>(.*?)</a>', page, flags=re.S | re.I):
        text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", inner))).strip()
        out.append((text, urllib.parse.urljoin(PAGE, html.unescape(href))))
    return out


def find(found: list[tuple[str, str]]) -> dict[str, tuple[str, str]]:
    pick = {}
    for name, pat in FILES.items():
        hits = {(t, u) for t, u in found if re.match(pat, t)}
        if len(hits) != 1:
            raise SystemExit(f"expected one link matching {pat!r} on {PAGE}, found {sorted(hits) or 'none'}")
        pick[name] = hits.pop()
    return pick


def main():
    pick = find(links(get(PAGE).decode("utf-8", errors="replace")))
    RAW.mkdir(parents=True, exist_ok=True)
    for name, (text, url) in pick.items():
        data = get(url)
        if not data.startswith(XLSX_MAGIC):
            raise SystemExit(f"{url} ({text}) is not an xlsx file")
        (RAW / name).write_bytes(data)
        print(f"{name}: {text} ({len(data) / 1e6:.1f} MB) from {url}")
    (RAW / "release.json").write_text(json.dumps({n: {"text": t, "url": u} for n, (t, u) in pick.items()},
                                                 ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
