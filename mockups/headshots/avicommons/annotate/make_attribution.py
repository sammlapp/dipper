"""Write attribution.json (served to the app for headshot tooltips) and ATTRIBUTION.md into the app's headshot folder.

usage: python make_attribution.py   (after copying the SVGs into backend/data/headshots)
"""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
HEADSHOTS = HERE.parents[3] / "backend" / "data" / "headshots"


def headshot_slug(common_name):
    """Same rule as headshot_slug() in backend/app.py."""
    return re.sub(r"[^a-z0-9]+", "-", re.sub(r"['’]", "", common_name.lower())).strip("-")


def license_name(raw):
    """'cc-by-nc' -> 'CC BY-NC', 'cc0' -> 'CC0'; Avicommons' own spellings ('CC BY-NC 2.0') are kept."""
    if raw.startswith("cc-"):
        return "CC " + raw[3:].upper()
    return "CC0" if raw == "cc0" else raw


species = json.loads(re.sub(r"^window.SPECIES = |;\s*$", "", (HERE / "species.js").read_text()))
credits = {}
for s in sorted(species, key=lambda s: s["name"]):
    slug = headshot_slug(s["name"])
    if (HEADSHOTS / f"{slug}.svg").exists():
        credits[slug] = {
            "name": s["name"],
            "photographer": s["by"],
            "license": license_name(s["license"]),
            "source": f"https://static.avicommons.org/{s['code']}-{s['key']}-900.jpg",
        }
(HEADSHOTS / "attribution.json").write_text(json.dumps(credits, indent=1, ensure_ascii=False) + "\n")

rows = ["# Species headshot attribution", "",
        "The headshots in this folder are stylized vector derivatives (cropped, recolored and traced) of photographs "
        "from [Avicommons](https://avicommons.org), used under the licenses below. The app shows this credit as a "
        "tooltip on each headshot (data: `attribution.json`). Regenerate with "
        "`mockups/headshots/avicommons/annotate/make_attribution.py`.", "",
        "| File | Species | Photographer | License | Photo |", "|---|---|---|---|---|"]
rows += [f"| {slug}.svg | {c['name']} | {c['photographer']} | {c['license']} | [source]({c['source']}) |"
         for slug, c in credits.items()]
(HEADSHOTS / "ATTRIBUTION.md").write_text("\n".join(rows) + "\n")
print(len(credits), "credits")
