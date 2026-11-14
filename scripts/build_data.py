#!/usr/bin/env python3
"""Build data/names.js for the name picker.

Output shape (per-country ordered lists, merged in the browser):

    window.NAME_DATA = {
      generated: "YYYY-MM-DD",
      surnameDefault: "Hunt",
      countries: [
        {k:"ie", label:"Ireland", kind:"births", years:"2016-2025",
         source:"CSO", names:["Emily","Grace",...]},   // most popular first
        ...
      ]
    }

One ordered list per country instead of a rank object per name keeps the
payload small; the browser builds the name -> ranks index at load.

Run:  python3 scripts/build_data.py
"""
import csv
import json
import os
import re
import subprocess
import unicodedata
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CACHE = os.path.join(HERE, "cache")
OUT = os.path.join(ROOT, "data", "names.js")

TOP_N = 1000

CSO = ("https://ws.cso.ie/public/api.restful/PxStat.Data.Cube_API.ReadDataset/"
       "{}/JSON-stat/2.0/en")
DE_CSV = ("https://raw.githubusercontent.com/DerTee/prenames-germany/master/"
          "Vornamen_Deutschland_Gesamt.csv")
US_CSV = ("https://raw.githubusercontent.com/aruljohn/popular-baby-names/"
          "master/{y}/girl_names_{y}.csv")
AU_CSV = ("https://data.nsw.gov.au/data/dataset/a677cbe2-91e1-4e45-b771-08830d3d9e41/"
          "resource/2adcb228-9101-4c95-a786-b3216539b4a2/download/"
          "popular_baby_names_1952_to_2025.csv")
WORLD_CSV = ("https://raw.githubusercontent.com/KarlAmort/firstname-database/"
             "master/firstnames.csv")

IE_YEARS = list(range(2016, 2026))
US_YEARS = [2020, 2021, 2022, 2023, 2024, 2025]
AU_YEARS = list(range(2015, 2026))

# country key -> (label, column in firstnames.csv)
WORLD = [
    ("gb", "United Kingdom", "Great Britain"),
    ("ch", "Switzerland", "Swiss"),
    ("no", "Norway", "Norway"),
    ("dk", "Denmark", "Denmark"),
    ("nl", "Netherlands", "the Netherlands"),
    ("se", "Sweden", "Sweden"),
    ("at", "Austria", "Austria"),
    ("be", "Belgium", "Belgium"),
    ("fi", "Finland", "Finland"),
    ("fr", "France", "France"),
    ("it", "Italy", "Italy"),
    ("es", "Spain", "Spain"),
    ("si", "Slovenia", "Slovenia"),
    ("cz", "Czech Republic", "Czech Republic"),
    ("lt", "Lithuania", "Lithuania"),
    ("il", "Israel", "Israel"),
    ("jp", "Japan", "Japan"),
    ("kr", "South Korea", "Korea"),
]


def fetch(url, path):
    if os.path.exists(path) and os.path.getsize(path) > 1000:
        return path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    print(f"  downloading {os.path.basename(path)}")
    subprocess.run(["curl", "-sSL", "--max-time", "300", "-o", path, url], check=True)
    return path


def tidy(name):
    """Trim, collapse spaces, NFC, and give SHOUTED names a sensible case."""
    n = unicodedata.normalize("NFC", str(name)).strip()
    n = " ".join(n.split())
    if n.isupper() and len(n) > 2:
        parts = []
        for word in n.split(" "):
            bits = []
            for piece in re.split(r"([\-'])", word):
                if piece in ("-", "'"):
                    bits.append(piece)
                else:
                    bits.append(piece.capitalize())
            parts.append("".join(bits))
        n = " ".join(parts)
    return n


def key(name):
    return tidy(name).casefold()


# ---------------------------------------------------------------- Ireland ---
def load_ireland(sex="f"):
    table = "VSA60" if sex == "f" else "VSA50"
    cache = f"cso_{table.lower()}.json"
    path = fetch(CSO.format(table), os.path.join(CACHE, cache))
    d = json.load(open(path))
    dims, size = d["id"], d["size"]
    stat_dim = d["dimension"][dims[0]]
    year_dim = d["dimension"][dims[1]]
    name_dim = d["dimension"][dims[2]]
    count_s = next(i for i, code in enumerate(stat_dim["category"]["index"])
                   if "Rank" not in stat_dim["category"]["label"][code])
    years = list(year_dim["category"]["index"])
    codes = list(name_dim["category"]["index"])
    labels = name_dim["category"]["label"]

    totals = Counter()
    for yi, y in enumerate(years):
        if int(y) not in IE_YEARS:
            continue
        base = (count_s * size[1] + yi) * size[2]
        for ni, code in enumerate(codes):
            v = d["value"][base + ni]
            if isinstance(v, (int, float)) and v > 0:
                totals[tidy(labels[code])] += float(v)
    ranked = [n for n, _ in totals.most_common(TOP_N)]
    print(f"Ireland ({sex}): {len(totals)} names, top {len(ranked)} kept")
    return ranked


# ---------------------------------------------------------------- Germany ---
def load_germany(sex="f"):
    path = fetch(DE_CSV, os.path.join(CACHE, "de_names.csv"))
    want = "w" if sex == "f" else "m"
    totals = Counter()
    with open(path, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            if row.get("gender") != want:
                continue
            try:
                totals[tidy(row["name"])] += float(row["count"])
            except (TypeError, ValueError):
                pass
    ranked = [n for n, _ in totals.most_common(TOP_N)]
    print(f"Germany ({sex}): {len(totals)} names, top {len(ranked)} kept")
    return ranked


# -------------------------------------------------------------------- USA ---
def load_usa(sex="f"):
    ranks = defaultdict(list)
    which = "girl" if sex == "f" else "boy"
    for y in US_YEARS:
        url = US_CSV.format(y=y).replace("girl_names", f"{which}_names")
        path = fetch(url, os.path.join(CACHE, f"us_{which}_{y}.csv"))
        with open(path, newline="", encoding="utf-8") as fh:
            for row in csv.DictReader(fh):
                try:
                    ranks[tidy(row["Name"])].append(int(row["Rank"]))
                except (TypeError, ValueError):
                    continue
    scored = []
    for n, rs in ranks.items():
        missing = len(US_YEARS) - len(rs)
        scored.append((n, (sum(rs) + missing * (TOP_N + 1)) / len(US_YEARS)))
    scored.sort(key=lambda x: x[1])
    ranked = [n for n, _ in scored[:TOP_N]]
    print(f"USA ({sex}): {len(scored)} names, top {len(ranked)} kept")
    return ranked


# -------------------------------------------------------------- Australia ---
def load_australia(sex="f"):
    path = fetch(AU_CSV, os.path.join(CACHE, "au_nsw.csv"))
    want = "female" if sex == "f" else "male"
    totals = Counter()
    with open(path, newline="", encoding="utf-8-sig") as fh:
        for row in csv.DictReader(fh):
            if (row.get("Gender") or "").lower() != want:
                continue
            try:
                if int(row["Year"]) not in AU_YEARS:
                    continue
                totals[tidy(row["Name"])] += float(row["Number"])
            except (TypeError, ValueError, KeyError):
                continue
    ranked = [n for n, _ in totals.most_common(TOP_N)]
    print(f"Australia NSW ({sex}): {len(totals)} names, top {len(ranked)} kept")
    return ranked


# ------------------------------------------------------- rest of the world ---
def load_world(sex="f"):
    """Population-frequency lists: bucket -3 is the most common, -8 the rarest."""
    path = fetch(WORLD_CSV, os.path.join(CACHE, "firstnames.csv"))
    rows = list(csv.reader(open(path, encoding="utf-8", errors="replace"), delimiter=";"))
    hdr = rows[0]
    codes = {"F", "?F", "1F", "?"} if sex == "f" else {"M", "?M", "1M", "?"}
    out = []
    for ckey, label, column in WORLD:
        idx = hdr.index(column)
        picks = []
        for r in rows[1:]:
            if not r or len(r) <= idx or r[1] not in codes:
                continue
            cell = r[idx].strip()
            if not cell:
                continue
            try:
                bucket = int(cell)
            except ValueError:
                continue
            picks.append((bucket, r[0]))
        picks.sort(key=lambda x: (-x[0], x[1]))  # -3 is the most common bucket
        names = [tidy(n) for _, n in picks[:TOP_N]]
        print(f"{label} ({sex}): {len(picks)} names, top {len(names)} kept")
        out.append((ckey, label, names))
    return out


META = {
    "ie": ("Ireland", "births", "2016-2025", "CSO birth registrations"),
    "de": ("Germany", "births", "2012-2021", "Berlin, Cologne, Leipzig and Munich registries"),
    "us": ("United States", "births", "2020-2025", "Social Security Administration"),
    "au": ("Australia", "births", "2015-2025", "NSW birth registrations"),
}
ORDER = ["ie", "de", "us", "au"] + [k for k, _, _ in WORLD]


def dedupe(names):
    seen, clean = set(), []
    for n in names:
        k = key(n)
        if not n or k in seen:
            continue
        seen.add(k)
        clean.append(n)
    return clean[:TOP_N]


def main():
    print("collecting names...")
    girls, boys = {}, {}

    for sex, store in (("f", girls), ("m", boys)):
        store["ie"] = load_ireland(sex)
        store["de"] = load_germany(sex)
        store["us"] = load_usa(sex)
        store["au"] = load_australia(sex)
        for k, label, names in load_world(sex):
            store[k] = names

    countries = []
    for k in ORDER:
        if k in META:
            label, kind, years, source = META[k]
        else:
            label = dict((c[0], c[1]) for c in WORLD)[k]
            kind, years, source = "population", "", "firstname database (population frequency)"
        countries.append({
            "k": k, "label": label, "kind": kind, "years": years, "source": source,
            "girls": dedupe(girls.get(k, [])),
            "boys": dedupe(boys.get(k, [])),
        })

    payload = {"generated": "2026-11-10", "surnameDefault": "Hunt",
               "countries": countries}

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        fh.write("/* generated by scripts/build_data.py - do not edit */\n")
        fh.write("window.NAME_DATA = ")
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write(";\n")

    total = sum(len(c["girls"]) + len(c["boys"]) for c in countries)
    print(f"\n{len(countries)} countries, {total} name entries (both sexes)")
    print(f"wrote {OUT} ({os.path.getsize(OUT)/1024:.0f} KB)")


if __name__ == "__main__":
    main()
