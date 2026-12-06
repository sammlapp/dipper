"""Import annotations from tables (CSV) into a project: reading, matching and validating.

Pure pandas / path logic with no database access, so it can be tested on its own. `Project`
(project_db.py) supplies what the project already holds (its recordings, deployments and
classes), asks for an `AnnotationImportPlan`, shows its `summary()` as the preview and, once
the plan has no errors, writes it to the database.

Matching a table's files to the project's recordings never uses the base name alone: many
recorders name files by timestamp only, so the same name occurs in every deployment folder. A
file is located as a full path, either as given (absolute) or relative to the `audio_root` the
user names, and must then equal the path stored for exactly one recording. A file that matches
no recording is created as a new recording when `create_missing` is set (it needs a deployment
then); a relative file without an `audio_root` cannot be located, so it is never stored.
"""

import os
from dataclasses import dataclass, fields
from pathlib import Path

import numpy as np
import pandas as pd

from scripts import filepath_grouping

LABEL_VALUES = ("yes", "no", "uncertain")
REQUIRED_COLUMNS = ("file", "start_time", "end_time")
EXAMPLES = 5  # examples of a problem listed in a summary


class ImportRequestError(Exception):
    """The import request is malformed (as opposed to the data having problems, which the plan reports)."""


@dataclass(frozen=True)
class AnnotationImportSpec:
    """What to import and how to read it. Every field is required; None means "not used".

    labels_path: CSV with columns `file`, `start_time`, `end_time` plus the ones named below
    label_column: column holding yes / no / uncertain (empty = unlabeled)
    class_column / class_name: the class of each row from a column, or one class for the whole table
    class_map: {class in the table: project class, or None to drop its rows}; classes that are
        in the project need no entry
    label_map: {value in label_column: yes | no | uncertain | ""}; values that are already
        yes / no / uncertain (any case) need no entry
    user_id / user_column: the reviewer of every row, or a column holding each row's reviewer
    comment_column, low_freq_column, high_freq_column: optional columns
    audio_root: folder that relative `file` values are relative to
    path_replace: [old folder, new folder]: swapped into absolute `file` paths that start with the old one
    create_missing: add files that are not in the project as recordings (needs deployment / grouping)
    deployment / grouping: deployment of created recordings: one name, or a filepath_grouping option
    """

    labels_path: str
    label_column: str
    class_column: str | None
    class_name: str | None
    class_map: dict
    label_map: dict
    user_id: str | None
    user_column: str | None
    comment_column: str | None
    low_freq_column: str | None
    high_freq_column: str | None
    audio_root: str | None
    path_replace: list | None
    create_missing: bool
    deployment: str | None
    grouping: str | None

    @classmethod
    def from_dict(cls, data):
        names = {f.name for f in fields(cls)}
        missing, unknown = sorted(names - set(data)), sorted(set(data) - names)
        if missing or unknown:
            raise ImportRequestError(f"Annotation import request: missing {missing}, unknown {unknown}")
        return cls(**data)

    def validate(self):
        if (self.class_column is None) == (self.class_name is None):
            raise ImportRequestError("Give either class_column or class_name, not both and not neither")
        if (self.user_id is None) == (self.user_column is None):
            raise ImportRequestError("Give either user_id or user_column, not both and not neither")
        if self.deployment is not None and self.grouping is not None:
            raise ImportRequestError("Give either deployment or grouping for created recordings, not both")
        check_path_replace(self.path_replace)


def read_table(csv_path):
    """A CSV as strings (empty cells are ''), so nothing is guessed about types."""
    try:
        return pd.read_csv(csv_path, dtype=str, keep_default_na=False)
    except (OSError, pd.errors.ParserError, UnicodeDecodeError) as e:
        raise ImportRequestError(f"Cannot read {csv_path} as a CSV table: {e}") from e


def describe_table(csv_path):
    """What the form shows once an annotation table is chosen: its columns and size, and its
    first file path (to help match its audio folder to this computer's)."""
    table = read_table(csv_path)
    files = table["file"] if "file" in table.columns else None
    return {
        "columns": list(table.columns),
        "n_rows": len(table),
        "n_files": None if files is None else int(files.nunique()),
        "first_file": None if files is None or files.empty else files.iloc[0],
    }


def replace_prefix(path, path_replace):
    """`path` normalized, with the folder prefix `path_replace[0]` replaced by `path_replace[1]`
    (unchanged if it does not start with it; `path_replace` None changes nothing)."""
    path = os.path.normpath(path)
    if path_replace is None:
        return path
    old, new = (os.path.normpath(p) for p in path_replace)
    if path == old or path.startswith(old + os.sep):
        return os.path.normpath(new + path[len(old):])
    return path


def check_path_replace(path_replace):
    if path_replace is not None and (len(path_replace) != 2 or not all(path_replace)):
        raise ImportRequestError("path_replace is [old folder, new folder], both non-empty")


def locate_file(file, audio_root, path_replace):
    """Normalized absolute path of a table's `file`, or None if it cannot be located.

    An absolute path is used as it is, with the old folder prefix of `path_replace` swapped for
    the new one (for tables written where the audio lived elsewhere); a relative path is joined
    to `audio_root`, and is unlocatable without one."""
    if os.path.isabs(file):
        return replace_prefix(file, path_replace)
    if audio_root is None:
        return None
    return os.path.normpath(os.path.join(audio_root, file))


@dataclass
class AnnotationImportPlan:
    """The outcome of reading a table against a project; `errors` must be empty to commit."""

    errors: list
    n_rows: int = 0
    annotations: pd.DataFrame | None = None  # rows to write: path, start_time, end_time, class_name, label, comment, user, low_freq, high_freq
    new_recordings: list = None  # paths to create: [(path, deployment name)]
    existing: dict = None  # path -> recording id of matched recordings
    skipped: dict = None  # reason -> number of rows left out
    problems: dict = None  # kind -> examples, for the preview
    example: list = None  # [first file as written in the table, the path it is located at (None: cannot be located)]

    def summary(self):
        a = self.annotations
        labeled = 0 if a is None else int((a["label"] != "").sum())
        commented = 0 if a is None else int((a["comment"] != "").sum())
        new_deployments = sorted({d for _, d in self.new_recordings or []})
        return {
            "ok": not self.errors,
            "errors": self.errors,
            "n_rows": self.n_rows,
            "annotations": labeled,
            "comments": commented,
            "skipped": self.skipped,
            "problems": self.problems,
            "recordings": {
                "matched": len(self.existing or {}),
                "to_create": len(self.new_recordings or []),
                "new_deployments": new_deployments,
            },
            "users": [] if a is None else sorted(a["user"].unique()),
            "classes": 0 if a is None else int(a["class_name"].nunique()),
            "example": self.example,
        }


def plan_annotation_import(spec, recordings, deployments, classes):
    """Read `spec.labels_path` and decide what importing it would do.

    recordings: {stored filename: recording id} of the project (filenames are full paths)
    deployments: names of the project's deployments
    classes: the project's class names
    """
    spec.validate()
    table = read_table(spec.labels_path)
    errors, problems, skipped = [], {}, {}
    plan = AnnotationImportPlan(errors=errors, n_rows=len(table), skipped=skipped, problems=problems)

    wanted = [*REQUIRED_COLUMNS, spec.label_column]
    for column in (spec.class_column, spec.user_column, spec.comment_column, spec.low_freq_column, spec.high_freq_column):
        if column is not None:
            wanted.append(column)
    absent = [c for c in wanted if c not in table.columns]
    if absent:
        errors.append(f"{spec.labels_path} has no column(s) {absent}; its columns are {list(table.columns)}")
        return plan

    rows = pd.DataFrame({
        "file": table["file"].str.strip(),
        "start_time": pd.to_numeric(table["start_time"], errors="coerce"),
        "end_time": pd.to_numeric(table["end_time"], errors="coerce"),
        "raw_label": table[spec.label_column].str.strip(),
        "raw_class": table[spec.class_column].str.strip() if spec.class_column else spec.class_name,
        "comment": table[spec.comment_column].str.strip() if spec.comment_column else "",
        "user": table[spec.user_column].str.strip() if spec.user_column else spec.user_id,
    })
    for name, column in (("low_freq", spec.low_freq_column), ("high_freq", spec.high_freq_column)):
        rows[name] = pd.to_numeric(table[column], errors="coerce") if column else np.nan
        if column:
            bad = (rows[name].isna() & (table[column].str.strip() != ""))
            if bad.any():
                errors.append(f"{int(bad.sum())} row(s) have a non-numeric {column} (first at row {int(bad.idxmax()) + 2})")

    # Rows with nothing to import (no label, no comment) are dropped before anything is validated
    empty = (rows["raw_label"] == "") & (rows["comment"] == "")
    if empty.any():
        skipped["no label and no comment"] = int(empty.sum())
    rows = rows[~empty].copy()

    bad_times = rows["start_time"].isna() | rows["end_time"].isna() | (rows["end_time"] <= rows["start_time"])
    if bad_times.any():
        errors.append(
            f"{int(bad_times.sum())} row(s) have a missing or non-increasing start_time / end_time "
            f"(first at row {int(bad_times.idxmax()) + 2})"
        )
    for column in ("file", "user"):
        blank = rows[column] == ""
        if blank.any():
            errors.append(f"{int(blank.sum())} row(s) have an empty {column} (first at row {int(blank.idxmax()) + 2})")
    blank_class = rows["raw_class"] == ""
    if blank_class.any():
        errors.append(f"{int(blank_class.sum())} row(s) have no class (first at row {int(blank_class.idxmax()) + 2})")

    # Labels
    def label_of(value):
        if value in spec.label_map:
            return spec.label_map[value]
        return value.lower()

    rows["label"] = rows["raw_label"].map(label_of)
    invalid = sorted(set(rows["label"]) - {"", *LABEL_VALUES})
    if invalid:
        errors.append(f"Unknown label value(s) {invalid}: map them to yes / no / uncertain or '' with label_map")
        problems["unknown_labels"] = invalid

    # Classes
    def class_of(value):
        if value in spec.class_map:
            return spec.class_map[value]
        return value if value in classes else False

    mapped = rows["raw_class"].map(class_of)
    unknown = sorted(set(rows.loc[mapped == False, "raw_class"]))  # noqa: E712 (False marks "unknown", None marks "dropped")
    if unknown:
        errors.append(
            f"{len(unknown)} class(es) of the table are not in the project: {unknown[:EXAMPLES]}; "
            "map each to a project class, or to null to leave its rows out"
        )
        problems["unknown_classes"] = unknown
    dropped = mapped.isna()
    if dropped.any():
        skipped["class dropped by class_map"] = int(dropped.sum())
    rows["class_name"] = mapped
    rows = rows[~dropped & (mapped != False)].copy()  # noqa: E712

    # Files
    rows["path"] = [locate_file(f, spec.audio_root, spec.path_replace) for f in rows["file"]]
    if len(rows):
        plan.example = [rows["file"].iloc[0], rows["path"].iloc[0]]
    stored = {}
    for filename, recording_id in recordings.items():
        stored.setdefault(os.path.normpath(filename), []).append(recording_id)
    ambiguous = sorted({p for p in rows["path"].dropna() if len(stored.get(p, ())) > 1})
    if ambiguous:
        errors.append(f"{len(ambiguous)} file(s) match more than one recording of the project: {ambiguous[:EXAMPLES]}")
    existing = {p: stored[p][0] for p in rows["path"].dropna().unique() if len(stored.get(p, ())) == 1}
    unlocated = rows["path"].isna()
    unmatched = ~unlocated & ~rows["path"].isin(stored)

    if unlocated.any():
        examples = sorted(set(rows.loc[unlocated, "file"]))[:EXAMPLES]
        problems["relative_files_without_audio_root"] = examples
        if spec.create_missing:
            errors.append(
                f"{int(unlocated.sum())} row(s) have relative file paths (e.g. {examples[0]}) and no audio_root, "
                "so their recordings cannot be located; give the folder the files are relative to"
            )
        else:
            skipped["file cannot be located (relative path, no audio_root)"] = int(unlocated.sum())
    new_paths = sorted(set(rows.loc[unmatched, "path"]))
    new_recordings = []
    if new_paths and spec.create_missing:
        if spec.deployment is None and spec.grouping is None:
            errors.append(f"{len(new_paths)} recording(s) are not in the project: name a deployment or a grouping for them")
        else:
            try:
                new_recordings = [
                    (p, spec.deployment if spec.deployment is not None else filepath_grouping.group_name(p, spec.grouping))
                    for p in new_paths
                ]
            except ValueError as e:
                errors.append(str(e))
        missing_on_disk = [p for p in new_paths if not Path(p).exists()]
        if missing_on_disk:
            problems["new_recordings_not_on_disk"] = [len(missing_on_disk), *missing_on_disk[:EXAMPLES]]
    elif new_paths:
        skipped["recording not in the project"] = int(unmatched.sum())
        problems["files_not_in_project"] = new_paths[:EXAMPLES]
    rows = rows[~unlocated & (rows["path"].isin(stored) | spec.create_missing)].copy()

    # One annotation per user, clip window, class and frequency bounds: the last row wins
    key = ["user", "path", "start_time", "end_time", "class_name", "low_freq", "high_freq"]
    duplicated = rows.duplicated(subset=key, keep="last")
    if duplicated.any():
        skipped["repeated rows (the last one is kept)"] = int(duplicated.sum())
    rows = rows[~duplicated].copy()

    plan.annotations = rows[
        ["path", "start_time", "end_time", "class_name", "label", "comment", "user", "low_freq", "high_freq"]
    ].reset_index(drop=True)
    plan.existing = existing
    plan.new_recordings = new_recordings
    return plan
