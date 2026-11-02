"""Crop a 2x5 sheet of generated bird headshots into birds/<slug>.jpg and refresh manifest.js.

Usage (names in reading order, left-to-right then top-to-bottom, as printed under each drawing):
    python3 crop_sheet.py [--rows 35:300,414:662] "Generated Image ....jpg" "Ovenbird" "Wood Thrush" ... (10 names)

Uses macOS `sips`, so no Python packages are needed. Each tile is cropped to the largest square centred
inside it (tiles are not always square). Column positions have been the same on every 1408x768 sheet so far;
row positions vary, so pass --rows (top:bottom of each row's tile border, in pixels) when they differ from
the default. Check a contact sheet if the layout changes.
"""
import argparse
import json
import re
import subprocess
from pathlib import Path

COLUMNS = [(36, 284), (308, 556), (580, 828), (852, 1100), (1124, 1372)]   # left:right of each tile border
DEFAULT_ROWS = [(51, 300), (414, 662)]                                     # top:bottom of each tile border
INSET = 4                                                                  # stay inside the tile's thin border

HERE = Path(__file__).parent
BIRDS = HERE / "birds"


def slug(name: str) -> str:
    """Same rule as headshotSlug() in the mockups: lower-case, drop apostrophes, other runs -> '-'."""
    name = re.sub(r"\(.*?\)|\[.*?\]", "", name)          # drop qualifiers like "(MALE)" or "[CORRECTED]"
    name = re.sub(r"['’]", "", name.lower())
    return re.sub(r"[^a-z0-9]+", "-", name).strip("-")


def parse_rows(text: str) -> list[tuple[int, int]]:
    return [tuple(int(v) for v in part.split(":")) for part in text.split(",")]


def crop(sheet: Path, names: list[str], rows: list[tuple[int, int]]) -> None:
    expected = len(COLUMNS) * len(rows)
    if len(names) != expected:
        raise SystemExit(f"expected {expected} names, got {len(names)}")
    BIRDS.mkdir(exist_ok=True)
    for i, name in enumerate(names):
        (left, right), (top, bottom) = COLUMNS[i % len(COLUMNS)], rows[i // len(COLUMNS)]
        left, right, top, bottom = left + INSET, right - INSET, top + INSET, bottom - INSET
        size = min(right - left, bottom - top)
        x = left + (right - left - size) // 2
        y = top + (bottom - top - size) // 2
        out = BIRDS / f"{slug(name)}.jpg"
        subprocess.run(["sips", "-c", str(size), str(size), "--cropOffset", str(y), str(x), str(sheet), "--out", str(out)],
                       check=True, capture_output=True)
        print(f"{name!r:45} -> {out.relative_to(HERE)}")


def write_manifest() -> None:
    slugs = sorted(p.stem for p in BIRDS.glob("*.jpg") if not p.stem.endswith("-original"))
    (HERE / "manifest.js").write_text(
        "// Headshots available in birds/<slug>.jpg (slug = lower-case common name, apostrophes removed, other non-alphanumerics -> '-').\n"
        "// Regenerate with crop_sheet.py after adding images.\n"
        f"window.HEADSHOTS = new Set({json.dumps(slugs, indent=0)});\n")
    print(f"manifest.js: {len(slugs)} headshots")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--rows", type=parse_rows, default=DEFAULT_ROWS, help="top:bottom of each tile row, comma-separated")
    ap.add_argument("sheet", type=Path)
    ap.add_argument("names", nargs="+")
    args = ap.parse_args()
    crop(args.sheet, args.names, args.rows)
    write_manifest()
