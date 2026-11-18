"""Contact sheet: one row per variant, each species at 240px with a 96px thumbnail below."""
import io
import sys
import resvg_py
from PIL import Image

CODES = ["amered", "bkbwar", "btbwar", "cerwar", "comyel", "magwar", "prowar"]
out, suffixes = sys.argv[1], sys.argv[2:]
ROW = 346
sheet = Image.new("RGB", (240 * len(CODES), ROW * len(suffixes)), "white")


def render(path, size):
    im = Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_path=path, width=size, height=size)))).convert("RGBA")
    bg = Image.new("RGBA", im.size, (250, 250, 250, 255))
    bg.alpha_composite(im)
    return bg.convert("RGB")


for r, suffix in enumerate(suffixes):
    for i, c in enumerate(CODES):
        path = f"av/crop/{c}_art_{suffix}.svg"
        sheet.paste(render(path, 240), (240 * i, r * ROW))
        sheet.paste(render(path, 96), (240 * i + 72, r * ROW + 244))
sheet.save(out)
