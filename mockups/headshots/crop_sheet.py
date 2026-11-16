"""Crop a sheet of generated bird headshots into birds/<slug>.jpg and refresh manifest.js.

Usage (names in reading order, left-to-right then top-to-bottom, as printed under each drawing):
    python3 crop_sheet.py [--overlay-rows 0] "Generated Image ....jpg" "Ovenbird" "Wood Thrush" ...

The tile frames are found automatically (large connected outlines on the off-white page), so sheets with
square or portrait tiles, thick or thin borders, and rows at any height all work. Give as many names as the
sheet has filled tiles (fewer names than tiles is fine for a partly empty sheet: the first N tiles are used).
Each tile is cropped to the largest square centred inside its frame. Some sheets print the caption over the
bottom of the first row's tiles: pass --overlay-rows 0 (row indices, comma-separated) to crop above that
caption instead. Needs Pillow, numpy and scipy.
"""
import argparse
import json
import re
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

INSET = 2            # extra margin inside the tile's border
MAX_BORDER = 8       # thickest frame line that is stripped, in pixels
CAPTION_BAND = 40    # height of a caption printed over the bottom of a tile (--overlay-rows)
MIN_TILE = 150       # smallest tile side, in pixels
LINE = 100           # shortest straight run that counts as part of a frame, in pixels
TINT_MARGIN = 5      # tiles without a frame are a slightly darker patch than the page
INK_MARGIN = 40      # how much darker than the page a pixel must be to count as drawn

HERE = Path(__file__).parent
BIRDS = HERE / "birds"


def slug(name: str) -> str:
    """Same rule as headshotSlug() in the mockups: lower-case, drop apostrophes, other runs -> '-'."""
    name = re.sub(r"\(.*?\)|\[.*?\]", "", name)          # drop qualifiers like "(MALE)" or "[CORRECTED]"
    name = re.sub(r"['’]", "", name.lower())
    return re.sub(r"[^a-z0-9]+", "-", name).strip("-")


def find_tiles(sheet: Image.Image) -> list[tuple[int, int, int, int]]:
    """Tile boxes (left, top, right, bottom) in reading order, from frame lines or, for frameless sheets, tinted patches."""
    grey = np.asarray(sheet.convert("L")).astype(int)
    page = np.percentile(grey, 90)
    ink = grey < page - INK_MARGIN
    # only long straight lines (the frames), so captions printed right under a tile are not merged into it
    lines = ndimage.binary_opening(ink, np.ones((1, LINE))) | ndimage.binary_opening(ink, np.ones((LINE, 1)))
    framed = tile_boxes(ndimage.binary_closing(lines, iterations=2))
    tinted = tile_boxes(ndimage.binary_closing(grey < page - TINT_MARGIN, iterations=2))
    return order_in_rows(max(framed, tinted, key=len))


def tile_boxes(mask: np.ndarray) -> list[tuple[int, int, int, int]]:
    """Bounding boxes of the large components of `mask`, without those inside another."""
    labels, _ = ndimage.label(mask)
    boxes = []
    for rows, cols in ndimage.find_objects(labels):
        if rows.stop - rows.start > MIN_TILE and cols.stop - cols.start > MIN_TILE:
            boxes.append((cols.start, rows.start, cols.stop, rows.stop))
    return [b for b in boxes if not any(o != b and o[0] <= b[0] and o[1] <= b[1] and o[2] >= b[2] and o[3] >= b[3] for o in boxes)]


def order_in_rows(boxes: list[tuple[int, int, int, int]]) -> list[tuple[int, int, int, int]]:
    boxes = sorted(boxes, key=lambda b: b[1])
    rows: list[list[tuple[int, int, int, int]]] = []
    for box in boxes:
        if rows and abs(rows[-1][0][1] - box[1]) < MIN_TILE // 2:
            rows[-1].append(box)
        else:
            rows.append([box])
    return [box for row in rows for box in sorted(row)]


def inside_frame(grey: np.ndarray, box: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    """Shrink a frame box past its border lines (a line that is dark along (nearly) its whole length)."""
    page = np.percentile(grey, 90)
    left, top, right, bottom = box

    def is_border(line: np.ndarray) -> bool:
        return (line < page - INK_MARGIN).mean() > 0.9

    for _ in range(MAX_BORDER):
        left += is_border(grey[top:bottom, left])
    for _ in range(MAX_BORDER):
        right -= is_border(grey[top:bottom, right - 1])
    for _ in range(MAX_BORDER):
        top += is_border(grey[top, left:right])
    for _ in range(MAX_BORDER):
        bottom -= is_border(grey[bottom - 1, left:right])
    return left + INSET, top + INSET, right - INSET, bottom - INSET


def row_index(tiles: list[tuple[int, int, int, int]]) -> list[int]:
    """Row number of each tile (tiles of one row start at about the same height)."""
    index, previous = [], None
    for tile in tiles:
        if previous is None or abs(tile[1] - previous) >= MIN_TILE // 2:
            index.append(index[-1] + 1 if index else 0)
        else:
            index.append(index[-1])
        previous = tile[1]
    return index


def crop(sheet_path: Path, names: list[str], overlay_rows: set[int]) -> None:
    sheet = Image.open(sheet_path).convert("RGB")
    grey = np.asarray(sheet.convert("L")).astype(int)
    tiles = find_tiles(sheet)
    frames = [inside_frame(grey, tile) for tile in tiles]
    if len(names) > len(tiles):
        raise SystemExit(f"{len(names)} names but only {len(tiles)} tiles found in {sheet_path.name}")
    BIRDS.mkdir(exist_ok=True)
    for name, (left, top, right, bottom), row in zip(names, frames, row_index(tiles)):
        if row in overlay_rows:
            bottom -= CAPTION_BAND
        size = min(right - left, bottom - top)
        x = left + (right - left - size) // 2
        y = top + (bottom - top - size) // 2
        out = BIRDS / f"{slug(name)}.jpg"
        sheet.crop((x, y, x + size, y + size)).save(out, quality=95)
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
    ap.add_argument("--overlay-rows", type=lambda v: {int(i) for i in v.split(",")}, default=set(),
                    help="rows whose caption is printed over the bottom of the tiles (0 = first row), comma-separated")
    ap.add_argument("sheet", type=Path)
    ap.add_argument("names", nargs="+")
    args = ap.parse_args()
    crop(args.sheet, args.names, args.overlay_rows)
    write_manifest()
