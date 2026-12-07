"""Recording-level review (the Soundscape tab and the focus view of the Review tab): events, spectrogram tiles and audio segments.

A recording can be hours long, so nothing here handles a whole recording at once:
  - `spectrogram_tile` computes one fixed-length slice of the spectrogram, which the browser
    requests as the view moves and caches;
  - `audio_segment` returns a short WAV excerpt, which the browser plays in consecutive chunks;
  - `pair_events` combines the recording's predictions (an annotation task's clips) with one reviewer's annotations.

Events. A *prediction* is a model's output for a window, as an annotation task selected it: a class,
a time window and a score, immutable. An *annotation* is a reviewer's label with its own bounds
(time and, optionally, frequency). The review UI shows one *event* per prediction, with the
annotation that belongs to it, plus one event per annotation that belongs to no prediction (drawn
by the reviewer). An annotation belongs to a prediction when both have the same class and overlap
in time; each prediction takes at most one annotation and each annotation at most one prediction,
best overlap (intersection over union) first. So the reviewer can refine the bounds of an
accepted prediction, and the event stays attached to it.
"""

import io
import json
import math
import struct
from bisect import bisect_left
from collections import defaultdict

import numpy as np
import scipy.signal
import soundfile as sf

# A tile covers about this many seconds (a whole number of spectrogram columns)
TILE_SECONDS = 30
# Tiles are 8-bit: dB values between these limits are mapped linearly to 0..255, so the browser
# can recolour a tile for any display dB range without asking for it again
DB_FLOOR = -150.0
DB_CEILING = 0.0
WINDOW_SIZES = (256, 512, 1024, 2048)
# The longest audio segment served in one request
MAX_SEGMENT_SECONDS = 60


class RecordingError(Exception):
    pass


def audio_info(path):
    """Duration (s) and sample rate (Hz) of an audio file."""
    try:
        info = sf.info(path)
    except (RuntimeError, sf.LibsndfileError) as e:
        raise RecordingError(f"Cannot read audio file {path}: {e}") from e
    return {"duration": info.frames / info.samplerate, "sample_rate": info.samplerate}


def tile_geometry(sample_rate, window_size):
    """Columns per tile and seconds per column for a window size (50% overlap)."""
    hop = window_size // 2
    return math.ceil(TILE_SECONDS * sample_rate / hop), hop / sample_rate


def spectrogram_tile(path, tile_index, window_size):
    """One tile of a recording's spectrogram, as bytes: a uint32 header length, a JSON header and
    the tile's 8-bit dB values.

    The spectrogram is computed like the grid view's (scipy.signal.spectrogram defaults: Tukey
    window, per-frame mean removal, power spectral density; 50% window overlap), without the DC
    bin. Rows run from the highest frequency (row 0) down; columns are consecutive time steps of
    `window_size / 2` samples. Tile k starts at column k * columns-per-tile, so tiles join
    without gaps; the last tile of a file is shorter. Header: tile, t0 (seconds), cols, rows,
    column_seconds, sample_rate, fmax, db_floor, db_ceiling.
    """
    if window_size not in WINDOW_SIZES:
        raise RecordingError(f"Window size must be one of {WINDOW_SIZES}, got {window_size}")
    if tile_index < 0:
        raise RecordingError("Tile index cannot be negative")
    with sf.SoundFile(path) as audio:
        sample_rate = audio.samplerate
        hop = window_size // 2
        cols_per_tile, column_seconds = tile_geometry(sample_rate, window_size)
        first_sample = tile_index * cols_per_tile * hop
        if first_sample >= audio.frames:
            raise RecordingError(f"Tile {tile_index} is past the end of the recording")
        audio.seek(first_sample)
        samples = audio.read((cols_per_tile + 1) * hop, dtype="float32", always_2d=True).mean(axis=1)
    cols = (len(samples) - hop) // hop
    if cols < 1:  # fewer samples than one window left: nothing to show
        header = {"tile": tile_index, "cols": 0, "rows": hop}
        return _pack(header, b"")
    _, _, power = scipy.signal.spectrogram(
        samples, fs=sample_rate, nperseg=window_size, noverlap=hop, nfft=window_size
    )
    power = power[1:, :cols]  # drop the DC bin
    db = 10 * np.log10(power + 1e-30)
    scaled = np.clip((db - DB_FLOOR) / (DB_CEILING - DB_FLOOR), 0, 1)
    pixels = np.round(scaled[::-1] * 255).astype(np.uint8)
    header = {
        "tile": tile_index,
        "t0": first_sample / sample_rate,
        "cols": int(pixels.shape[1]),
        "rows": int(pixels.shape[0]),
        "column_seconds": column_seconds,
        "sample_rate": sample_rate,
        "fmax": sample_rate / 2,
        "db_floor": DB_FLOOR,
        "db_ceiling": DB_CEILING,
    }
    return _pack(header, np.ascontiguousarray(pixels).tobytes())


def _pack(header, data):
    encoded = json.dumps(header).encode()
    return struct.pack("<I", len(encoded)) + encoded + data


def audio_segment(path, start, end):
    """Seconds [start, end] of a recording as a 16-bit mono WAV."""
    if not 0 <= start < end:
        raise RecordingError(f"Invalid audio segment {start}-{end} s")
    if end - start > MAX_SEGMENT_SECONDS:
        raise RecordingError(f"Audio segments are limited to {MAX_SEGMENT_SECONDS} s, requested {end - start:.1f} s")
    with sf.SoundFile(path) as audio:
        first = int(start * audio.samplerate)
        if first >= audio.frames:
            raise RecordingError(f"Segment starts at {start} s, past the end of the recording")
        audio.seek(first)
        samples = audio.read(int((end - start) * audio.samplerate), dtype="float32", always_2d=True).mean(axis=1)
        out = io.BytesIO()
        sf.write(out, samples, audio.samplerate, format="WAV", subtype="PCM_16")
    return out.getvalue()


def pair_events(predictions, annotations):
    """Events of one recording and one reviewer (see the module docstring).

    `predictions`: dicts with id, class_name, start_time, end_time, score.
    `annotations`: dicts with id, class_name, start_time, end_time, low_freq, high_freq, label.
    Each event: prediction_id, annotation_id (None if absent), model_class (the prediction's
    class, None for a drawn event), score, class_name, start_time, end_time, low_freq, high_freq
    (the annotation's where there is one) and label ('' when not annotated). Sorted by start.
    """
    by_class = defaultdict(list)
    for d in sorted(predictions, key=lambda d: d["start_time"]):
        by_class[d["class_name"]].append(d)
    starts = {c: [d["start_time"] for d in ds] for c, ds in by_class.items()}
    longest = {c: max(d["end_time"] - d["start_time"] for d in ds) for c, ds in by_class.items()}

    candidates = []  # (-IoU, annotation index, prediction index in by_class[class])
    for i, a in enumerate(annotations):
        ds = by_class.get(a["class_name"])
        if not ds:
            continue
        j = bisect_left(starts[a["class_name"]], a["start_time"] - longest[a["class_name"]])
        while j < len(ds) and ds[j]["start_time"] < a["end_time"]:
            d = ds[j]
            inter = min(a["end_time"], d["end_time"]) - max(a["start_time"], d["start_time"])
            if inter > 0:
                union = max(a["end_time"], d["end_time"]) - min(a["start_time"], d["start_time"])
                candidates.append((-inter / union, i, a["class_name"], j))
            j += 1
    candidates.sort()
    annotation_of = {}  # prediction id -> annotation
    paired = set()
    for _, i, class_name, j in candidates:
        d = by_class[class_name][j]
        if i not in paired and d["id"] not in annotation_of:
            annotation_of[d["id"]] = annotations[i]
            paired.add(i)

    events = []
    for d in predictions:
        a = annotation_of.get(d["id"])
        events.append(_event(d, a))
    for i, a in enumerate(annotations):
        if i not in paired:
            events.append(_event(None, a))
    events.sort(key=lambda e: (e["start_time"], e["end_time"], e["class_name"]))
    return events


def _event(prediction, annotation):
    source = annotation or prediction
    return {
        "prediction_id": prediction["id"] if prediction else None,
        "annotation_id": annotation["id"] if annotation else None,
        "model_class": prediction["class_name"] if prediction else None,
        "score": prediction["score"] if prediction else None,
        "class_name": source["class_name"],
        "start_time": source["start_time"],
        "end_time": source["end_time"],
        "low_freq": annotation["low_freq"] if annotation else None,
        "high_freq": annotation["high_freq"] if annotation else None,
        "label": annotation["label"] if annotation else "",
        # a comment belongs to the prediction if there is one (its window never changes), else to the annotation
        "comment_key": [prediction["class_name"], prediction["start_time"], prediction["end_time"]] if prediction
        else [annotation["class_name"], annotation["start_time"], annotation["end_time"]],
    }
