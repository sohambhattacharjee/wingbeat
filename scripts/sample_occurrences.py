"""Take a coarse, auditable sample of CC0 GBIF occurrences for selected taxa."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

API = "https://api.gbif.org/v1"
SPECIES = {
    "plants": (
        "Andropogon gerardi", "Quercus alba", "Fagus sylvatica",
        "Pinus sylvestris", "Eucalyptus camaldulensis", "Adansonia digitata",
        "Vachellia tortilis", "Shorea robusta", "Nothofagus antarctica",
    ),
    "animals": (
        "Bison bison", "Antilocapra americana", "Odocoileus virginianus",
        "Vulpes vulpes", "Osphranter rufus", "Rhea americana",
        "Phacochoerus africanus", "Rusa unicolor", "Taurotragus oryx",
    ),
}


def request(path, **parameters):
    url = f"{API}/{path}?{urlencode(parameters)}"
    headers = {"User-Agent": "Wingbeat-Earth/0.1 (github.com/sohambhattacharjee/wingbeat)"}
    with urlopen(Request(url, headers=headers), timeout=25) as response:
        return json.load(response)


def sample(scientific_name):
    taxon = request("species/match", name=scientific_name)
    if taxon.get("matchType") != "EXACT":
        raise ValueError(f"GBIF returned an ambiguous match for {scientific_name}.")
    key = taxon["usageKey"]
    cells = {}
    for interval in ("2000,2006", "2007,2013", "2014,2020"):
        records = request(
            "occurrence/search", taxonKey=key, year=interval, license="CC0_1_0",
            hasCoordinate="true", hasGeospatialIssue="false", occurrenceStatus="PRESENT",
            coordinateUncertaintyInMeters="0,25000", limit=150,
        )
        for record in records["results"]:
            x = int((record["decimalLongitude"] + 180) / 3.75)
            y = int((90 - record["decimalLatitude"]) / 2.8125)
            if 0 <= x < 96 and 0 <= y < 64:
                cell = y * 96 + x
                cells[cell] = min(cells.get(cell, record["key"]), record["key"])
    return {"species": scientific_name, "taxon_key": key, "cells": sorted(cells.items())}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    arguments = parser.parse_args()
    with ThreadPoolExecutor(max_workers=4) as pool:
        groups = {group: list(pool.map(sample, names)) for group, names in SPECIES.items()}
    arguments.destination.write_text(json.dumps(groups, separators=(",", ":")) + "\n", encoding="utf-8")
