"""Portable annotation task packages: review a task without the project it came from.

`export_package` turns an annotation task (see project_db.Project.create_annotation_task) into
a folder that can be sent to another reviewer, who needs neither the project database nor the
original audio:

    <package>/
    ├── task.json         the review configuration (what the Review tab needs to stratify and
    │                     order the clips), plus an "export" section describing each audio file
    ├── annotations.csv   one row per clip: where it is in the package, where it came from in the
    │                     sender's project, and the reviewer's labels (empty until reviewed)
    └── clips/            audio excerpts of the recordings

Only the parts of each recording around the clips are exported. The excerpt window of a clip is
the clip plus `padding` seconds either side (clamped to the recording); windows of clips of the
same recording that overlap or touch are merged, so two detections a few seconds apart share
one audio file rather than two overlapping ones.

Times. In annotations.csv, `file`, `start_time` and `end_time` locate the clip in the *excerpt*
(what the receiver's Review tab plays). `recording_id`, `original_file`, `original_start_time`
and `original_end_time` identify the clip in the *sender's project*, and `file_offset` is the
excerpt's start within the original recording, so
    start_time + file_offset == original_start_time.
`import_rows` (used by Project.import_annotations) maps labels back through these columns.
"""

import json
import math
import re
from pathlib import Path

import pandas as pd
import soundfile as sf

PACKAGE_VERSION = 1
TASK_FILENAME = "task.json"
LABELS_FILENAME = "annotations.csv"
CLIPS_DIRNAME = "clips"

# Columns of annotations.csv that a package always has; clips carry further task columns
# (class_name, score, deployment, ...) that the task's stratification refers to.
IDENTITY_COLUMNS = (
    "task_id", "recording_id", "original_file", "original_start_time", "original_end_time", "file_offset",
)
VALID_LABELS = ("yes", "no", "uncertain")

# Tolerance when checking that start_time + file_offset matches original_start_time
OFFSET_TOLERANCE = 1e-3


class PackageError(Exception):
    pass


def merge_windows(intervals, padding, recording_duration):
    """Excerpt windows covering `intervals` (start, end) padded by `padding` seconds.

    Each window is clamped to [0, recording_duration]. Windows that overlap or touch are
    merged. Returns a sorted list of (start, end).
    """
    windows = sorted(
        (max(0.0, start - padding), min(recording_duration, end + padding)) for start, end in intervals
    )
    merged = []
    for start, end in windows:
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _excerpt_name(recording_id, index, original_file):
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(original_file).stem)
    return f"{recording_id}_{index}_{stem}.wav"


def _write_excerpt(source, start, end, destination):
    """Write seconds [start, end] of `source` to a WAV file; returns the excerpt's actual start
    and duration (they are rounded to whole samples of the source)."""
    with sf.SoundFile(source) as audio:
        first = math.floor(start * audio.samplerate)
        last = min(audio.frames, math.ceil(end * audio.samplerate))
        audio.seek(first)
        samples = audio.read(last - first, dtype="float32")
        sf.write(destination, samples, audio.samplerate, subtype="PCM_16")
        return first / audio.samplerate, (last - first) / audio.samplerate


def export_package(task, filenames, output_dir, padding, class_names, default_name_type):
    """Write the package of `task` to `output_dir` (which must not exist yet, or be empty).

    `task` is a project task definition including its `clips`; `filenames` maps each clip's
    recording id to its audio file path. `class_names` is {name type: {class label: name}} for the
    task's classes (the names the model provides; {} when it provides none) and `default_name_type`
    the type the reviewer sees first (None: the class labels). Returns a summary.
    """
    if padding < 0:
        raise PackageError("Context padding cannot be negative")
    output_dir = Path(output_dir)
    if output_dir.exists() and any(output_dir.iterdir()):
        raise PackageError(f"Export folder is not empty: {output_dir}")

    by_recording = {}
    for clip in task["clips"]:
        by_recording.setdefault(clip["recording_id"], []).append(clip)
    missing = [filenames[r] for r in by_recording if not Path(filenames[r]).is_file()]
    if missing:
        raise PackageError(f"{len(missing)} audio file(s) not found, e.g. {missing[0]}")

    clips_dir = output_dir / CLIPS_DIRNAME
    clips_dir.mkdir(parents=True, exist_ok=True)

    excerpts = []  # one per audio file written
    rows = {}  # clip index in the task -> row of annotations.csv
    for recording_id, clips in by_recording.items():
        source = filenames[recording_id]
        duration = sf.info(source).duration
        windows = merge_windows([(c["start_time"], c["end_time"]) for c in clips], padding, duration)
        for index, (window_start, window_end) in enumerate(windows):
            relative_path = f"{CLIPS_DIRNAME}/{_excerpt_name(recording_id, index, source)}"
            offset, excerpt_duration = _write_excerpt(source, window_start, window_end, output_dir / relative_path)
            excerpts.append(
                {
                    "path": relative_path,
                    "recording_id": recording_id,
                    "original_file": source,
                    "offset": offset,
                    "duration": excerpt_duration,
                }
            )
            for clip in clips:
                if clip["start_time"] >= window_start - OFFSET_TOLERANCE and clip["end_time"] <= window_end + OFFSET_TOLERANCE:
                    rows[id(clip)] = {
                        "file": relative_path,
                        "start_time": clip["start_time"] - offset,
                        "end_time": clip["end_time"] - offset,
                        "annotation": "",
                        "comments": "",
                        "task_id": task["task_id"],
                        "recording_id": recording_id,
                        "original_file": source,
                        "original_start_time": clip["start_time"],
                        "original_end_time": clip["end_time"],
                        "file_offset": offset,
                        **{k: v for k, v in clip.items() if k not in ("recording_id", "start_time", "end_time")},
                    }
    # A clip lies entirely in exactly one window, unless it extends past the recording's end
    uncovered = [c for c in task["clips"] if id(c) not in rows]
    if uncovered:
        raise PackageError(
            f"{len(uncovered)} clip(s) extend beyond their recording (e.g. recording {uncovered[0]['recording_id']}, "
            f"{uncovered[0]['start_time']}-{uncovered[0]['end_time']} s)"
        )

    pd.DataFrame([rows[id(c)] for c in task["clips"]]).to_csv(output_dir / LABELS_FILENAME, index=False)
    definition = {k: v for k, v in task.items() if k != "clips"}
    package_task = {
        **definition,
        "annotation_column": "annotation",
        "score_column": "score",
        "export": {
            "package_version": PACKAGE_VERSION,
            "padding": padding,
            "clip_duration": task["clips"][0]["end_time"] - task["clips"][0]["start_time"],
            "audio_files": excerpts,
            "class_names": class_names,
            "default_name_type": default_name_type,
        },
    }
    with open(output_dir / TASK_FILENAME, "w", encoding="utf-8") as f:
        json.dump(package_task, f, indent=2)
    return {
        "output_dir": str(output_dir),
        "n_clips": len(task["clips"]),
        "n_audio_files": len(excerpts),
        "audio_seconds": sum(e["duration"] for e in excerpts),
    }


def load_package(task_path):
    """Read a package for the Review tab: same shape as Project.load_task's result.

    `task_path` is the package's task.json. Clip `file`s stay relative to the package folder.
    """
    task_path = Path(task_path)
    with open(task_path, encoding="utf-8") as f:
        task = json.load(f)
    if "export" not in task:
        raise PackageError(f"{task_path} is not an exported task package (no 'export' section)")
    if task["export"]["package_version"] != PACKAGE_VERSION:
        raise PackageError(
            f"Unsupported package version {task['export']['package_version']} (expected {PACKAGE_VERSION})"
        )
    labels_path = task_path.parent / LABELS_FILENAME
    if not labels_path.is_file():
        raise PackageError(f"Missing {LABELS_FILENAME} next to {task_path.name}")
    table = pd.read_csv(labels_path, dtype={"annotation": str, "comments": str})
    for column in ("annotation", "comments"):
        table[column] = table[column].fillna("")
    table["id"] = range(len(table))
    clips = table.astype(object).where(table.notna(), None).to_dict(orient="records")
    return {"task": task, "clips": clips, "duration": task["export"]["clip_duration"]}


def read_labels(csv_path):
    """Labeled rows of an annotations.csv as import items for Project.set_annotations /
    set_comments, in the sender's recording times. Validates the file; raises PackageError.

    Returns (task_ids, rows): rows are dicts with recording_id, original_file, start_time,
    end_time (the clip window in the sender's recording time), class_name, annotation and comment.
    """
    table = pd.read_csv(csv_path, dtype={"annotation": str, "comments": str})
    required = (*IDENTITY_COLUMNS, "start_time", "end_time", "class_name", "annotation")
    missing = [c for c in required if c not in table.columns]
    if missing:
        raise PackageError(f"{csv_path} is not an annotations.csv from an exported task (missing columns: {missing})")
    table["annotation"] = table["annotation"].fillna("").str.strip().str.lower()
    comments = table["comments"].fillna("") if "comments" in table.columns else pd.Series([""] * len(table))

    invalid = sorted(set(table["annotation"]) - {"", *VALID_LABELS})
    if invalid:
        raise PackageError(f"Unknown annotation value(s) {invalid}; expected one of {list(VALID_LABELS)} or empty")
    inconsistent = (table["start_time"] + table["file_offset"] - table["original_start_time"]).abs() > OFFSET_TOLERANCE
    if inconsistent.any():
        raise PackageError(
            f"{int(inconsistent.sum())} row(s) have start_time + file_offset different from original_start_time "
            f"(first at row {int(inconsistent.idxmax()) + 2}); the file was edited inconsistently"
        )

    rows = []
    for i, row in table.iterrows():
        if row["annotation"] == "" and comments[i] == "":
            continue
        rows.append(
            {
                "recording_id": int(row["recording_id"]),
                "original_file": row["original_file"],
                "start_time": float(row["original_start_time"]),
                "end_time": float(row["original_end_time"]),
                "class_name": row["class_name"],
                "annotation": row["annotation"],
                "comment": comments[i],
            }
        )
    return set(table["task_id"]), rows
