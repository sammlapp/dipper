"""Painterly headshot: strong smoothing, few colours, palette pulled toward gouache-like tones, coarse vector tracing.

usage: stylize_art.py OUT_SUFFIX K SMOOTH CHROMA SPECKLE EYE_SIGMA [mask | mixbg=ALPHA]
"""
import sys
import numpy as np
import cv2
import vtracer
from PIL import Image

CODES = ["amered", "bkbwar", "btbwar", "cerwar", "comyel", "magwar", "prowar"]
PAPER = "#f6f1e7"
# eye centre in the 600px crops (hand-set; a batch run needs automatic detection)
EYE = {"amered": (285, 180), "bkbwar": (345, 219), "btbwar": (261, 201), "cerwar": (174, 306),
       "comyel": (279, 231), "magwar": (291, 255), "prowar": (195, 246)}


def lab2rgb(lab):
    return cv2.cvtColor(np.clip(lab, 0, 255).astype(np.uint8).reshape(-1, 1, 3), cv2.COLOR_LAB2RGB).reshape(-1, 3)


def painterly_palette(centers_lab):
    """Lift blacks to an ink tone, soften whites, push chroma, add a slight warm bias."""
    L = centers_lab[:, 0] / 255 * 100
    a = centers_lab[:, 1] - 128
    b = centers_lab[:, 2] - 128
    L = 16 + L * 0.78
    a = a * CHROMA
    b = b * CHROMA + 3
    return np.stack([L / 100 * 255, a + 128, b + 128], 1)


def stylize(code, keep_bg):
    rgb = np.array(Image.open(f"av/crop/{code}.png").convert("RGB"))
    mask = None
    if not keep_bg:
        mask = cv2.erode((np.array(Image.open(f"av/crop/{code}_mask.png")) > 127).astype(np.uint8),
                         np.ones((5, 5), np.uint8)).astype(bool)
    heavy = rgb
    for _ in range(SMOOTH):
        heavy = cv2.bilateralFilter(heavy, 9, 40, 9)
    heavy = cv2.pyrMeanShiftFiltering(heavy, 14, 30)
    light = cv2.pyrMeanShiftFiltering(rgb, 6, 14)
    # keep detail (eye, bill, face pattern) near the eye; flatten everything else
    yy, xx = np.mgrid[0:600, 0:600]
    ex, ey = EYE[code]
    w = np.exp(-((xx - ex) ** 2 + (yy - ey) ** 2) / (2 * SIGMA ** 2))[..., None]
    x = (light * w + heavy * (1 - w)).astype(np.uint8)
    lab = cv2.cvtColor(x, cv2.COLOR_RGB2LAB).reshape(-1, 3).astype(np.float32)
    samples = lab if mask is None else lab[mask.reshape(-1)]
    _, _, centers = cv2.kmeans(samples, K, None,
                               (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 40, 0.3), 4,
                               cv2.KMEANS_PP_CENTERS)
    idx = np.argmin(((lab[:, None, :] - centers[None]) ** 2).sum(-1), 1)
    palette = lab2rgb(painterly_palette(centers))
    q = palette[idx].reshape(600, 600, 3)
    q = cv2.medianBlur(q, 5)
    if BG_ALPHA is not None:
        # bird at full strength; background kept but faded toward the paper colour
        bird = cv2.erode((np.array(Image.open(f"av/crop/{code}_mask.png")) > 127).astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
        paper = np.array([int(PAPER[i:i + 2], 16) for i in (1, 3, 5)], np.float32)
        faded = (q * BG_ALPHA + paper * (1 - BG_ALPHA)).astype(np.uint8)
        q = np.where(bird[..., None], q, faded)
    elif mask is not None:
        paper = np.array([int(PAPER[i:i + 2], 16) for i in (1, 3, 5)], np.uint8)
        q = np.where(mask[..., None], q, paper)
    Image.fromarray(q).save(f"av/crop/{code}_art.png")
    svg_path = f"av/crop/{code}_art_{SUFFIX}.svg"
    vtracer.convert_image_to_svg_py(f"av/crop/{code}_art.png", svg_path, colormode="color", hierarchical="stacked",
                                    mode="spline", filter_speckle=SPECKLE, color_precision=6, layer_difference=16,
                                    corner_threshold=60, length_threshold=8.0, splice_threshold=45, path_precision=1)
    if BG_ALPHA is not None:
        return
    if keep_bg:
        fade = ('<defs><radialGradient id="v" cx="0.5" cy="0.45" r="0.62"><stop offset="0.55" stop-color="%s" stop-opacity="0"/>'
                '<stop offset="1" stop-color="%s" stop-opacity="1"/></radialGradient></defs><rect width="600" height="600" fill="url(#v)"/>')
    else:
        fade = ('<defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0.7" stop-color="%s" stop-opacity="0"/>'
                '<stop offset="1" stop-color="%s" stop-opacity="1"/></linearGradient></defs><rect width="600" height="600" fill="url(#f)"/>')
    svg = open(svg_path).read()
    open(svg_path, "w").write(svg.replace("</svg>", (fade % (PAPER, PAPER)) + "</svg>"))


if __name__ == "__main__":
    SUFFIX, K, SMOOTH, CHROMA, SPECKLE, SIGMA = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), float(sys.argv[4]), int(sys.argv[5]), float(sys.argv[6])
    keep_bg = "mask" not in sys.argv[7:]
    BG_ALPHA = next((float(a.split("=")[1]) for a in sys.argv[7:] if a.startswith("mixbg=")), None)
    for c in CODES:
        stylize(c, keep_bg)
