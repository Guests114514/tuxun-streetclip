#!/usr/bin/env python3
"""Build server/data/countries.json from GeoNames.

The output is committed to the repository so the server does not need network
access. Re-run this script only when you want to refresh the data.

    python scripts/build_countries.py

Chinese names come from Babel when it is installed (pip install babel);
otherwise the script falls back to English names.
"""

from __future__ import annotations

import csv
import io
import json
import urllib.request
import zipfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "server" / "data" / "countries.json"
CACHE = ROOT / ".cache" / "geonames"

URLS = {
    "cities15000.zip": "https://download.geonames.org/export/dump/cities15000.zip",
    "countryInfo.txt": "https://download.geonames.org/export/dump/countryInfo.txt",
}

# GeoNames uses a few obsolete codes; they have no usable city entry.
SKIP = {"AN", "CS"}

# Babel's official names are a bit long for a game overlay.
NAME_ZH_OVERRIDES = {
    "HK": "香港",
    "MO": "澳门",
    "TW": "台湾",
}


def download(name: str) -> Path:
    path = CACHE / name
    if path.exists() and path.stat().st_size > 0:
        return path
    CACHE.mkdir(parents=True, exist_ok=True)
    print(f"downloading {name} ...")
    urllib.request.urlretrieve(URLS[name], path)
    return path


def load_countries(path: Path) -> dict[str, dict]:
    countries: dict[str, dict] = {}
    with path.open(encoding="utf-8") as fh:
        for line in fh:
            if line.startswith("#"):
                continue
            fields = line.rstrip("\n").split("\t")
            if len(fields) < 5:
                continue
            iso2, iso3, name = fields[0], fields[1], fields[4]
            if len(iso2) != 2 or iso2 in SKIP:
                continue
            countries[iso2] = {"iso3": iso3, "name_en": name}
    return countries


def load_largest_cities(zip_path: Path) -> dict[str, dict]:
    best: dict[str, dict] = {}
    with zipfile.ZipFile(zip_path) as archive:
        member = archive.namelist()[0]
        with archive.open(member) as raw:
            reader = csv.reader(io.TextIOWrapper(raw, encoding="utf-8"), delimiter="\t")
            for row in reader:
                if len(row) < 15:
                    continue
                iso2 = row[8]
                if not iso2:
                    continue
                population = int(row[14] or 0)
                if iso2 in best and population <= best[iso2]["population"]:
                    continue
                best[iso2] = {
                    "city_en": row[1],
                    "lat": float(row[4]),
                    "lng": float(row[5]),
                    "population": population,
                }
    return best


def chinese_names() -> dict[str, str]:
    try:
        from babel import Locale
    except ImportError:
        print("babel not installed; Chinese names will be English")
        return {}
    territories = Locale.parse("zh").territories
    return {code: str(name) for code, name in territories.items()}


def main() -> None:
    countries = load_countries(download("countryInfo.txt"))
    cities = load_largest_cities(download("cities15000.zip"))
    zh = chinese_names()

    rows = []
    for iso2, country in sorted(countries.items(), key=lambda item: item[1]["name_en"]):
        city = cities.get(iso2)
        if not city:
            continue
        rows.append(
            {
                **country,
                "iso2": iso2,
                "name_zh": NAME_ZH_OVERRIDES.get(iso2) or zh.get(iso2) or country["name_en"],
                **city,
            }
        )

    payload = {
        "source": "GeoNames cities15000 + countryInfo; Chinese names from Babel",
        "generated": date.today().isoformat(),
        "coordinate": "largest city by population",
        "countries": rows,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {len(rows)} countries to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
