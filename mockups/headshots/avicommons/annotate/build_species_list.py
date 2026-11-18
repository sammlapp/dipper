"""Build species.js for the annotation page: every bird class of a model's class list, with its Avicommons photo.

usage: python3 build_species_list.py [class_names.csv]   (default: backend/data/class_names/HawkEars.csv)

Photos with a no-derivatives (ND) license are left out and reported, as are classes without a photo.
"""
import csv
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
AVICOMMONS_JSON = "https://avicommons.org/2025.json"
NON_BIRD = {"Canine", "Mashup", "Noise", "Other", "Rooster", "Squirrel", "Spring Peeper"}
NON_BIRD_WORDS = re.compile(r"frog|toad|spadefoot")


def load_avicommons():
    out = subprocess.run(["curl", "-sfL", "-A", "Mozilla/5.0", AVICOMMONS_JSON], capture_output=True, check=True)
    return json.loads(out.stdout)


def find_photo(row, by_code, by_name, all_photos):
    """Match by eBird code, then exact common name, then a unique name that contains it (split species)."""
    photo = by_code.get(row["ebird_code"]) or by_name.get(row["common_name"].lower())
    if photo:
        return photo
    contains = [p for p in all_photos if row["common_name"].lower() in p["name"].lower()]
    return contains[0] if contains else None


def is_nd(photo):
    return "ND" in re.split(r"[\s-]+", photo["license"].upper())


def main():
    csv_path = Path(sys.argv[1]) if len(sys.argv) > 1 else REPO / "backend/data/class_names/HawkEars.csv"
    rows = list(csv.DictReader(open(csv_path, encoding="utf-8-sig")))
    photos = load_avicommons()
    by_code = {p["code"]: p for p in photos}
    by_name = {}
    for p in photos:
        by_name.setdefault(p["name"].lower(), p)

    species, no_photo, nd = [], [], []
    for row in rows:
        name = row["common_name"]
        if name in NON_BIRD or NON_BIRD_WORDS.search(name.lower()):
            continue
        photo = find_photo(row, by_code, by_name, photos)
        if photo is None:
            no_photo.append(name)
        elif is_nd(photo):
            nd.append(name)
        else:
            species.append({"name": name, "photo_name": photo["name"], "code": photo["code"], "key": photo["key"],
                            "by": photo["by"], "license": photo["license"]})
    species.sort(key=lambda s: s["name"])
    (HERE / "species.js").write_text("window.SPECIES = " + json.dumps(species, indent=0) + ";\n")
    print(f"{len(species)} species with photos; no photo: {no_photo}; ND license (skipped): {nd}")


if __name__ == "__main__":
    main()
