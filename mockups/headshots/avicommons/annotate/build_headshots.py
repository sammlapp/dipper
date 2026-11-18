"""Turn the click annotations into stylized vector headshots.

For each annotated species: download the Avicommons photo, crop a square around the head (flipped to face right),
cut the bird out with SAM (unioned with rembg's mask), stylize it (flat painterly colours, detail kept around the
eye), fade the original background toward the paper colour, and trace it to SVG.

Needs a Python with: pillow numpy opencv-python-headless scipy vtracer rembg onnxruntime
usage: python build_headshots.py [--only NAME ...] [--limit N] [--force]
"""
import argparse
import json
import math
import re
import subprocess
from pathlib import Path

import cv2
import numpy as np
import vtracer
from PIL import Image
from rembg import new_session, remove
from scipy import ndimage as ndi

HERE = Path(__file__).resolve().parent

# Crop geometry: must match index.html (SIDE_PER_BILL, EYE_X, EYE_Y).
SIDE_PER_BILL, EYE_X, EYE_Y = 2.4, 0.46, 0.38
# The crop may slide to stay inside the photo while the eye stays within these fractions of the square.
EYE_X_RANGE, EYE_Y_RANGE = (0.25, 0.75), (0.2, 0.7)
SIZE = 600

# SAM point prompts in crop coordinates: head/body (positive), background corners (negative).
SAM_POINTS = [([200, 330], 1), ([320, 360], 1), ([150, 520], 1), ([560, 570], 0), ([580, 420], 0), ([570, 90], 0)]

# Style (see stylize_art.py experiments): colours, smoothing passes, chroma boost, tracing speckle filter,
# radius of the full-detail zone around the eye, and how much of the original background stays.
K, SMOOTH, CHROMA, SPECKLE, EYE_SIGMA, BG_ALPHA = 10, 3, 1.25, 24, 90, 0.0
PAPER = (0xF6, 0xF1, 0xE7)


def headshot_slug(common_name):
    """Same rule as headshot_slug() in backend/app.py."""
    name = re.sub(r"['’]", "", common_name.lower())
    return re.sub(r"[^a-z0-9]+", "-", name).strip("-")


def download(species, cache_dir):
    path = cache_dir / f"{species['code']}-{species['key']}.jpg"
    if not path.exists():
        url = f"https://static.avicommons.org/{species['code']}-{species['key']}-900.jpg"
        subprocess.run(["curl", "-sfL", "-A", "Mozilla/5.0", url, "-o", str(path)], check=True)
    return path


def crop_head(image, eye, tip):
    """Square crop (flipped to face right) resized to SIZE; returns the crop, the eye and bill-tip positions in it,
    and the fraction of the square that had to be padded."""
    flip = tip[0] < eye[0]
    if flip:
        image = image[:, ::-1]
        eye = [image.shape[1] - eye[0], eye[1]]
        tip = [image.shape[1] - tip[0], tip[1]]
    h, w = image.shape[:2]
    side = SIDE_PER_BILL * math.hypot(tip[0] - eye[0], tip[1] - eye[1])
    # place the square with the eye at (EYE_X, EYE_Y), then slide it inside the photo as far as the eye ranges allow
    x0, y0 = eye[0] - EYE_X * side, eye[1] - EYE_Y * side
    x0 = min(max(x0, min(0, w - side)), max(0, w - side)) if side <= w else x0
    y0 = min(max(y0, min(0, h - side)), max(0, h - side)) if side <= h else y0
    x0 = float(np.clip(x0, eye[0] - EYE_X_RANGE[1] * side, eye[0] - EYE_X_RANGE[0] * side))
    y0 = float(np.clip(y0, eye[1] - EYE_Y_RANGE[1] * side, eye[1] - EYE_Y_RANGE[0] * side))
    x0, y0, side = int(round(x0)), int(round(y0)), int(round(side))
    pad = max(0, -x0, -y0, x0 + side - w, y0 + side - h)
    if pad:
        image = cv2.copyMakeBorder(image, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    crop = image[y0 + pad:y0 + pad + side, x0 + pad:x0 + pad + side]
    scale = SIZE / side
    crop = cv2.resize(crop, (SIZE, SIZE), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
    return crop, ((eye[0] - x0) * scale, (eye[1] - y0) * scale), ((tip[0] - x0) * scale, (tip[1] - y0) * scale), pad / side


def bird_mask(crop, eye, tip, sam, rembg_session):
    """SAM with point prompts, unioned with rembg (which keeps dark bills that SAM can drop).

    The fixed prompt (head/body inside, background corners outside) fails for long bills and necks that cross the
    corner points; then the annotated eye and bill are used as the only positive prompts."""
    image = Image.fromarray(crop)
    rembg_mask = np.array(remove(image, session=rembg_session))[..., 3] > 127
    middle = [(eye[0] + tip[0]) / 2, (eye[1] + tip[1]) / 2]
    prompts = [SAM_POINTS, [(list(eye), 1), (middle, 1), (list(tip), 1)]]
    for points in prompts:
        prompt = [{"type": "point", "label": label, "data": [float(c) for c in point]} for point, label in points]
        sam_mask = np.array(remove(image, session=sam, sam_prompt=prompt, only_mask=True).convert("L")) > 127
        mask = sam_mask | rembg_mask
        labels, count = ndi.label(mask)
        if count:
            mask = labels == 1 + np.argmax(ndi.sum(mask, labels, range(1, count + 1)))
        mask = ndi.binary_fill_holes(mask)
        if mask[int(eye[1]), int(eye[0])]:
            break
    return mask


def painterly_palette(centers_lab):
    """Lift blacks to an ink tone, soften whites, push chroma, add a slight warm bias."""
    lightness = centers_lab[:, 0] / 255 * 100
    a = (centers_lab[:, 1] - 128) * CHROMA
    b = (centers_lab[:, 2] - 128) * CHROMA + 3
    return np.stack([(16 + lightness * 0.78) / 100 * 255, a + 128, b + 128], 1)


def stylize(crop, eye, mask):
    heavy = crop
    for _ in range(SMOOTH):
        heavy = cv2.bilateralFilter(heavy, 9, 40, 9)
    heavy = cv2.pyrMeanShiftFiltering(heavy, 14, 30)
    light = cv2.pyrMeanShiftFiltering(crop, 6, 14)
    yy, xx = np.mgrid[0:SIZE, 0:SIZE]
    weight = np.exp(-((xx - eye[0]) ** 2 + (yy - eye[1]) ** 2) / (2 * EYE_SIGMA ** 2))[..., None]
    smoothed = (light * weight + heavy * (1 - weight)).astype(np.uint8)
    lab = cv2.cvtColor(smoothed, cv2.COLOR_RGB2LAB).reshape(-1, 3).astype(np.float32)
    _, _, centers = cv2.kmeans(lab, K, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 40, 0.3), 4,
                               cv2.KMEANS_PP_CENTERS)
    labels = np.argmin(((lab[:, None, :] - centers[None]) ** 2).sum(-1), 1)
    palette_lab = np.clip(painterly_palette(centers), 0, 255).astype(np.uint8).reshape(-1, 1, 3)
    palette = cv2.cvtColor(palette_lab, cv2.COLOR_LAB2RGB).reshape(-1, 3)
    quantized = cv2.medianBlur(palette[labels].reshape(SIZE, SIZE, 3), 5)
    if mask is None:  # full background: no cut-out, nothing faded
        return quantized
    bird = cv2.erode(mask.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    faded = (quantized * BG_ALPHA + np.array(PAPER, np.float32) * (1 - BG_ALPHA)).astype(np.uint8)
    return np.where(bird[..., None], quantized, faded)


def trace(raster_path, svg_path):
    vtracer.convert_image_to_svg_py(str(raster_path), str(svg_path), colormode="color", hierarchical="stacked",
                                    mode="spline", filter_speckle=SPECKLE, color_precision=6, layer_difference=16,
                                    corner_threshold=60, length_threshold=8.0, splice_threshold=45, path_precision=1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--annotations", type=Path, default=HERE / "annotations.json")
    parser.add_argument("--work-dir", type=Path, default=HERE / "work", help="photo cache and check images")
    parser.add_argument("--out-dir", type=Path, default=HERE / "headshots_svg")
    parser.add_argument("--only", nargs="*", help="species names to (re)build")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--force", action="store_true", help="rebuild existing SVGs")
    parser.add_argument("--full-background", action="store_true",
                        help="keep the whole photo at full strength: no segmentation, no report (use a separate --out-dir)")
    args = parser.parse_args()

    species = {s["name"]: s for s in json.loads(re.sub(r"^window.SPECIES = |;\s*$", "", (HERE / "species.js").read_text()))}
    annotations = json.loads(args.annotations.read_text())
    names = [n for n in sorted(annotations) if annotations[n]["status"] == "ok" and (not args.only or n in args.only)]
    photos = args.work_dir / "photos"
    checks = args.work_dir / ("checks_full_background" if args.full_background else "checks")
    for d in (photos, checks, args.out_dir):
        d.mkdir(parents=True, exist_ok=True)
    report_path = args.work_dir / "report.json"
    report = json.loads(report_path.read_text()) if report_path.exists() else {}

    sam, rembg_session = (None, None) if args.full_background else (new_session("sam"), new_session("isnet-general-use"))
    built = 0
    for name in names:
        svg_path = args.out_dir / f"{headshot_slug(name)}.svg"
        if svg_path.exists() and not args.force:
            continue
        if args.limit is not None and built >= args.limit:
            break
        a = annotations[name]
        photo = np.array(Image.open(download(species[name], photos)).convert("RGB"))
        crop, eye, tip, padded = crop_head(photo, a["eye"], a["tip"])
        mask = None if args.full_background else bird_mask(crop, eye, tip, sam, rembg_session)
        art = stylize(crop, eye, mask)
        raster = checks / f"{headshot_slug(name)}.png"
        Image.fromarray(art).save(raster)
        trace(raster, svg_path)
        built += 1
        if args.full_background:
            print(f"{built:4d} {name}", flush=True)
            continue
        coverage = float(mask.mean())
        eye_in_mask = bool(mask[int(eye[1]), int(eye[0])])
        flags = [f for f, bad in (("mask_small", coverage < 0.15), ("mask_large", coverage > 0.85),
                                  ("eye_outside_mask", not eye_in_mask), ("padded", padded > 0.08)) if bad]
        report[name] = {"coverage": round(coverage, 3), "padded": round(padded, 3), "flags": flags}
        report_path.write_text(json.dumps(report, indent=1))
        print(f"{built:4d} {name}{'  FLAGS: ' + ','.join(flags) if flags else ''}", flush=True)


if __name__ == "__main__":
    main()
