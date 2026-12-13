"""Import classifier scores and annotations into a project, from another Dipper project or from a table.

Like label_import.py this is pure reading / matching / validating with no access to the target
database: `Project` (project_db.py) supplies what it holds and writes the resulting plan.

Sources (`ScoreImportSpec.source_kind`):
  project   another Dipper project folder, opened read-only. Its recordings keep their deployment
            names (and coordinates, for deployments that are new here); scores, or annotations
            and comments, are copied. Paths are taken as stored, optionally with a prefix
            replaced (`path_replace`) when the audio moved; tables take the same swap for their
            absolute paths.
  table     a CSV or pickle table in the opensoundscape / Dipper v0.3.2 layout: columns `file`,
            `start_time`, `end_time`, then one column per class. Scores only.

Recordings are matched to the target project by full path, as in label_import.py: never by base
name. Annotations come from a project source only (annotation tables go through label_import.py):
each keeps its reviewer and time stamp, but not its task, and replaces that reviewer's annotation
of the same clip, class and frequency bounds. Windows of a recording that already has scores are
left alone (as inference does). Scores need every project class and every cell: a source that
lacks a class, or a sparse table that keeps only some scores, is refused rather than filled in
(a missing score would read as larger than any real one in the project's queries).

There is no import of detections: a classifier project keeps scores only, and detections are
scores above a threshold, chosen when an annotation task selects them. See "Scores and
detections" in CLAUDE.md.
"""

import json
import os
from contextlib import contextmanager
from dataclasses import dataclass, fields
from pathlib import Path

import duckdb
import numpy as np
import pandas as pd

from label_import import EXAMPLES, ImportRequestError, check_path_replace, locate_file, replace_prefix
from scripts import filepath_grouping
from scripts.filepath_grouping import parse_recording_datetime

SOURCE_KINDS = ("project", "table")
DATA_KINDS = ("scores", "annotations")
WINDOW_COLUMNS = ("file", "start_time", "end_time")
SOURCE_DB_PATH = ("db", "hoplite.duckdb")
SOURCE_SCORES_DIR = ("db", "scores")
SOURCE_TASKS_DIR = "annotation_tasks"
SOURCE_ANNOTATION_COLUMNS = {"recording_id", "start_time", "end_time", "label", "label_type", "provenance", "timestamp", "low_freq", "high_freq"}
PROJECT_FILENAME = "project.dipper"


@dataclass(frozen=True)
class ScoreImportSpec:
    """What to import. Every field is required; None means "not used".

    source_kind: "project" | "table"; source_path: the project folder, or the CSV / pickle file
    data: "scores" | "annotations" (annotations: project sources only)
    class_map: {class of the source: project class, or None to leave it out}; source classes
        that are project classes need no entry
    audio_root: table sources: folder that relative `file` values are relative to
    path_replace: [old folder, new folder] swapped into the source's absolute file paths (project
        sources: their stored paths) that start with the old one, for audio that moved
    create_missing: add recordings that are not in the project (table sources need deployment /
        grouping for them; a project source brings its deployment names)
    deployment / grouping: table sources: deployment of created recordings, as one name or a
        filepath_grouping option
    tasks: annotations from a project: also copy its annotation tasks (their clips follow the
        recordings and classes that are imported; a task already in the project is kept)
    """

    source_kind: str
    source_path: str
    data: str
    class_map: dict
    audio_root: str | None
    path_replace: list | None
    create_missing: bool
    deployment: str | None
    grouping: str | None
    tasks: bool

    @classmethod
    def from_dict(cls, data):
        names = {f.name for f in fields(cls)}
        missing, unknown = sorted(names - set(data)), sorted(set(data) - names)
        if missing or unknown:
            raise ImportRequestError(f"Score import request: missing {missing}, unknown {unknown}")
        return cls(**data)

    def validate(self):
        if self.source_kind not in SOURCE_KINDS:
            raise ImportRequestError(f"source_kind must be one of {SOURCE_KINDS}")
        if self.data not in DATA_KINDS:
            raise ImportRequestError(f"data must be one of {DATA_KINDS}")
        if self.deployment is not None and self.grouping is not None:
            raise ImportRequestError("Give either deployment or grouping for created recordings, not both")
        if self.data == "annotations" and self.source_kind != "project":
            raise ImportRequestError("Annotations are imported from a project here; use the annotation table import for a CSV")
        if self.tasks and not (self.data == "annotations" and self.source_kind == "project"):
            raise ImportRequestError("Annotation tasks are imported together with the annotations of a project")
        table_only = {"audio_root": self.audio_root, "deployment": self.deployment, "grouping": self.grouping}
        check_path_replace(self.path_replace)
        if self.source_kind == "project":
            used = [name for name, value in table_only.items() if value is not None]
            if used:
                raise ImportRequestError(f"{used} apply to table sources only")


# ------------------------------------------------------------------ sources
# A source has: `classes` (the source's class names), `recordings` (list of dicts: path or None if
# it cannot be located, deployment or None, datetime, latitude, longitude, for the recordings the
# import is about), `n_rows` (windows or annotations), `problems` (reasons it cannot be imported),
# and the iterators `iter_scores` (DataFrames with path, start_time, end_time and one column per
# class) and, for project sources, `iter_annotations` and `iter_comments`.


def read_score_table(path):
    """A score table (CSV, or a pickle whose index becomes columns) as a DataFrame with `file`,
    `start_time`, `end_time` and one column per class."""
    path = Path(path)
    if path.suffix.lower() == ".pkl":
        frame = pd.read_pickle(path).reset_index()  # a legacy Dipper output chosen by the user
    elif path.suffix.lower() == ".csv":
        frame = pd.read_csv(path)
    else:
        raise ImportRequestError(f"{path} is not a .csv or .pkl table")
    absent = [c for c in WINDOW_COLUMNS if c not in frame.columns]
    if absent:
        raise ImportRequestError(f"{path} has no column(s) {absent}; its columns are {list(frame.columns)}")
    frame["file"] = frame["file"].astype(str)
    return frame


class TableSource:
    def __init__(self, spec):
        self.spec = spec
        self.frame = read_score_table(spec.source_path)
        self.problems = []
        self.classes = [c for c in self.frame.columns if c not in WINDOW_COLUMNS]
        if not self.classes:
            raise ImportRequestError(f"{spec.source_path} has no class columns")
        try:
            values = self.frame[self.classes].astype(np.float32)
        except (ValueError, TypeError) as e:
            raise ImportRequestError(f"The class columns of {spec.source_path} must be numeric: {e}") from e
        self.frame[self.classes] = values
        n_missing = int(values.isna().to_numpy().sum())
        if n_missing:
            self.problems.append(
                f"{n_missing} score cell(s) are empty (a sparse table that keeps only some scores): "
                "scores need every cell, so this table cannot be imported"
            )
        duplicated = self.frame.duplicated(subset=list(WINDOW_COLUMNS))
        if duplicated.any():
            self.problems.append(f"{int(duplicated.sum())} window(s) appear more than once")

    @property
    def n_rows(self):
        return len(self.frame)

    @property
    def recordings(self):
        out = []
        for file in self.frame["file"].unique():
            path = locate_file(file, self.spec.audio_root, self.spec.path_replace)
            out.append({"path": path, "label": file, "deployment": None, "datetime": None if path is None else parse_recording_datetime(path),
                        "latitude": None, "longitude": None})
        return out

    def iter_scores(self):
        frame = self.frame.copy()
        located = {f: locate_file(f, self.spec.audio_root, self.spec.path_replace) for f in frame["file"].unique()}
        frame["path"] = frame["file"].map(located)
        yield frame[frame["path"].notna()].drop(columns="file")

    def close(self):
        pass


def open_project_db(folder):
    """(class labels, scores folder, read-only DuckDB connection) of the Dipper project in `folder`."""
    folder = Path(folder)
    config_path = folder / PROJECT_FILENAME
    if not config_path.exists():
        raise ImportRequestError(f"{folder} is not a Dipper project (no {PROJECT_FILENAME})")
    with open(config_path, encoding="utf-8") as f:
        classes = list(json.load(f)["class_labels"])
    try:
        con = duckdb.connect(str(folder.joinpath(*SOURCE_DB_PATH)), read_only=True)
    except duckdb.IOException as e:
        raise ImportRequestError(
            f"Cannot read the database of {folder}: {e}. If the project is open in Dipper, import into it "
            "from another project's folder only while that one is closed."
        ) from e
    have = {row[0] for row in con.execute("SELECT column_name FROM information_schema.columns WHERE table_name = 'annotations'").fetchall()}
    lacking = sorted(SOURCE_ANNOTATION_COLUMNS - have)
    if lacking:
        con.close()
        raise ImportRequestError(
            f"{folder} was made by an older version of Dipper: its annotations table has no {', '.join(lacking)} column(s). "
            "Projects from older versions cannot be imported."
        )
    return classes, folder.joinpath(*SOURCE_SCORES_DIR), con


def read_source_tasks(folder, task_version):
    """(task dicts, problems) of the annotation tasks in a project folder."""
    tasks, problems = [], []
    for path in sorted((Path(folder) / SOURCE_TASKS_DIR).glob("*.json")):
        with open(path, encoding="utf-8") as f:
            task = json.load(f)
        if task["version"] != task_version:
            problems.append(f"The annotation task {path.name} has version {task['version']} (expected {task_version})")
        else:
            tasks.append(task)
    return tasks, problems


def translate_task(task, path_of, recording_ids, class_mapping, project_name):
    """A source project's annotation task for this project, and how many of its clips were left out.

    path_of: {source recording id: path}; recording_ids: {path: recording id here} of the recordings
    that are imported; class_mapping: {source class: project class} of the classes that are imported.
    Clips of other recordings or classes are left out; a task with no clips left is None.
    """
    clips, left_out = [], 0
    for clip in task["clips"]:
        path = path_of[clip["recording_id"]]
        target = class_mapping.get(clip["class_name"])
        if path not in recording_ids or target is None:
            left_out += 1
        else:
            clips.append({**clip, "recording_id": recording_ids[path], "class_name": target})
    if not clips:
        return None, left_out
    classes = list(dict.fromkeys(class_mapping[c] for c in task["selection"]["classes"] if c in class_mapping))
    return {**task, "project": project_name, "selection": {**task["selection"], "classes": classes}, "clips": clips}, left_out


class ProjectSource:
    def __init__(self, spec, task_version):
        self.spec = spec
        self.problems = []
        self.classes, self.scores_dir, self.con = open_project_db(spec.source_path)
        self.tasks = []
        if spec.tasks:
            self.tasks, self.problems = read_source_tasks(spec.source_path, task_version)
        task_recordings = sorted({c["recording_id"] for t in self.tasks for c in t["clips"]})
        condition = {
            "scores": "r.score_chunk_path IS NOT NULL",
            "annotations": "EXISTS (SELECT 1 FROM annotations x WHERE x.recording_id = r.id) "
                           "OR EXISTS (SELECT 1 FROM clip_comments x WHERE x.recording_id = r.id) "
                           "OR r.id IN (SELECT UNNEST(?))",
        }[spec.data]
        if spec.data == "annotations":
            # the labels of annotations are the classes of the source (any project's, not only this one's)
            labels = {row[0] for row in self.con.execute(
                "SELECT label FROM annotations UNION SELECT label FROM clip_comments").fetchall()}
            self.classes = sorted(labels | {c["class_name"] for t in self.tasks for c in t["clips"]})
        rows = self.con.execute(
            f"""
            SELECT r.id, r.filename, r.datetime, r.score_chunk_path, d.name, d.latitude, d.longitude
            FROM recordings r JOIN deployments d ON d.id = r.deployment_id WHERE {condition}
            """,
            [task_recordings] if spec.data == "annotations" else [],
        ).fetchall()
        self._path_of = {}
        self._recordings = []
        self._chunks = set()
        for rid, filename, when, chunk, deployment, latitude, longitude in rows:
            path = replace_prefix(filename, spec.path_replace)
            self._path_of[rid] = path
            self._recordings.append({"path": path, "label": filename, "deployment": deployment, "datetime": when,
                                     "latitude": latitude, "longitude": longitude})
            if chunk is not None and spec.data == "scores":
                self._chunks.add(Path(chunk).name)  # the chunk's folder is wherever the project was moved to
        if spec.data == "scores":
            absent = sorted(c for c in self._chunks if not (self.scores_dir / c).exists())
            if absent:
                self.problems.append(f"{len(absent)} score file(s) of the source are missing from {self.scores_dir}, e.g. {absent[0]}")

    @property
    def recordings(self):
        return self._recordings

    @property
    def path_of(self):
        """{source recording id: path} of the recordings the import is about."""
        return self._path_of

    @property
    def n_rows(self):
        if self.spec.data == "annotations":
            return self.con.execute("SELECT COUNT(*) FROM annotations").fetchone()[0]
        return sum(
            self.con.execute("SELECT COUNT(*) FROM read_parquet(?)", [str(self.scores_dir / c)]).fetchone()[0]
            for c in sorted(self._chunks) if (self.scores_dir / c).exists()
        )

    def iter_scores(self):
        for chunk in sorted(self._chunks):
            frame = self.con.execute("SELECT * FROM read_parquet(?)", [str(self.scores_dir / chunk)]).fetchdf()
            frame["path"] = frame.pop("recording_id").map(self._path_of)
            yield frame.astype({c: np.float32 for c in self.classes})

    def iter_annotations(self):
        """Annotations: path, start_time, end_time, class_name (the label), label_type, user, timestamp, low_freq, high_freq."""
        frame = self.con.execute(
            """
            SELECT recording_id, start_time, end_time, label AS class_name, label_type, provenance AS user,
                   timestamp, low_freq, high_freq FROM annotations
            """
        ).fetchdf()
        frame["path"] = frame.pop("recording_id").map(self._path_of)
        yield frame

    def iter_comments(self):
        """Comments: path, start_time, end_time, class_name, user, comment."""
        frame = self.con.execute(
            "SELECT recording_id, start_time, end_time, label AS class_name, provenance AS user, comment FROM clip_comments"
        ).fetchdf()
        frame["path"] = frame.pop("recording_id").map(self._path_of)
        yield frame

    def close(self):
        self.con.close()


# ------------------------------------------------------------------ describing a source
def describe_source(request, own_folder):
    """What a source holds, shown when the user has chosen it. `request`: source_kind, source_path."""
    kind, path = request["source_kind"], request["source_path"]
    if kind == "project":
        if Path(path).resolve() == Path(own_folder).resolve():
            raise ImportRequestError("The source is this project itself")
        return _describe_project(path)
    if kind != "table":
        raise ImportRequestError(f"source_kind must be one of {SOURCE_KINDS}")
    raw = read_score_table(path)
    classes = [c for c in raw.columns if c not in WINDOW_COLUMNS]
    values = raw[classes].apply(pd.to_numeric, errors="coerce")
    return {
        "kind": "table", "n_rows": len(raw), "n_files": int(raw["file"].nunique()),
        "first_file": str(raw["file"].iloc[0]) if len(raw) else None, "columns": list(raw.columns),
        "classes": len(classes), "class_names": classes[:EXAMPLES],
        "cells": int(values.size), "empty_cells": int(values.isna().to_numpy().sum()),
    }


def _describe_project(folder):
    classes, scores_dir, con = open_project_db(folder)
    try:
        one = lambda sql, *params: con.execute(sql, list(params)).fetchone()[0]
        chunks = [r[0] for r in con.execute("SELECT DISTINCT score_chunk_path FROM recordings WHERE score_chunk_path IS NOT NULL").fetchall()]
        windows = sum(
            one("SELECT COUNT(*) FROM read_parquet(?)", str(scores_dir / Path(c).name))
            for c in chunks if (scores_dir / Path(c).name).exists()
        )
        first = con.execute("SELECT filename FROM recordings ORDER BY id LIMIT 1").fetchone()
        return {
            "kind": "project",
            "first_file": None if first is None else first[0],
            "recordings": one("SELECT COUNT(*) FROM recordings"),
            "deployments": one("SELECT COUNT(*) FROM deployments"),
            "scores": {"windows": windows, "recordings": one("SELECT COUNT(*) FROM recordings WHERE score_chunk_path IS NOT NULL"), "classes": len(classes)},
            "tasks": len(list((Path(folder) / SOURCE_TASKS_DIR).glob("*.json"))),
            "annotations": {
                "count": one("SELECT COUNT(*) FROM annotations"), "classes": one("SELECT COUNT(DISTINCT label) FROM annotations"),
                "reviewers": one("SELECT COUNT(DISTINCT provenance) FROM annotations"), "comments": one("SELECT COUNT(*) FROM clip_comments"),
            },
        }
    except duckdb.Error as e:
        raise ImportRequestError(f"{folder} does not hold a readable Dipper project database: {e}") from e
    finally:
        con.close()


@contextmanager
def open_source(spec, own_folder, task_version):
    """The source of an import, closed afterwards. `own_folder` is the target project's folder:
    a project cannot be imported into itself."""
    spec.validate()
    if spec.source_kind == "project" and Path(spec.source_path).resolve() == Path(own_folder).resolve():
        raise ImportRequestError("The source is this project itself")
    source = ProjectSource(spec, task_version) if spec.source_kind == "project" else TableSource(spec)
    try:
        yield source
    finally:
        source.close()


# ------------------------------------------------------------------ plan
@dataclass
class ScoreImportPlan:
    errors: list
    problems: dict
    skipped: dict
    n_rows: int = 0
    class_mapping: dict = None  # source class -> project class (only those that are imported)
    tasks: dict = None  # annotation tasks of a project source: {"to_import", "already_in_project"}
    existing: dict = None  # path -> (recording id, deployment id) of the target recordings to write to
    new_recordings: list = None  # dicts: path, deployment, datetime, latitude, longitude
    already_scored: set = None  # paths whose recordings already have scores (left alone)
    example: list = None  # [first file as written in the source, the path it is located at (None: cannot be)]

    def summary(self):
        deployments = sorted({r["deployment"] for r in self.new_recordings or []})
        return {
            "ok": not self.errors,
            "errors": self.errors,
            "n_rows": self.n_rows,
            "skipped": self.skipped,
            "problems": self.problems,
            "classes": {"imported": len(self.class_mapping or {})},
            "tasks": self.tasks,
            "recordings": {
                "matched": len(self.existing or {}),
                "to_create": len(self.new_recordings or []),
                "new_deployments": deployments,
                "already_scored": len(self.already_scored or ()),
            },
            "example": self.example,
        }


def plan_score_import(spec, source, recordings, classes, task_ids, project_name):
    """Decide what importing `source` would do.

    recordings: the target project's recordings as (filename, id, deployment id, has scores)
    classes: the target project's class names
    task_ids: the ids of the target project's annotation tasks
    """
    errors, problems, skipped = list(source.problems), {}, {}
    plan = ScoreImportPlan(errors=errors, problems=problems, skipped=skipped, n_rows=source.n_rows)

    # Classes
    mapping, unknown, dropped = {}, [], []
    for name in source.classes:
        target = spec.class_map[name] if name in spec.class_map else (name if name in classes else False)
        if target is False:
            unknown.append(name)
        elif target is None:
            dropped.append(name)
        elif target not in classes:
            errors.append(f"class_map sends '{name}' to '{target}', which is not a class of the project")
        else:
            mapping[name] = target
    if unknown:
        errors.append(
            f"{len(unknown)} class(es) of the source are not in the project: {unknown[:EXAMPLES]}; "
            "map each to a project class, or to null to leave it out"
        )
        problems["unknown_classes"] = unknown
    if dropped:
        skipped["classes left out by class_map"] = len(dropped)
    if spec.data == "scores":
        taken = list(mapping.values())
        if len(set(taken)) != len(taken):
            errors.append("Two classes of the source are mapped to the same project class")
        lacking = [c for c in classes if c not in taken]
        if lacking:
            errors.append(
                f"The source has no scores for {len(lacking)} class(es) of the project, e.g. {lacking[:EXAMPLES]}; "
                "scores need every project class"
            )
            problems["classes_without_scores"] = lacking
    plan.class_mapping = mapping

    # Recordings
    stored = {}
    for filename, recording_id, deployment_id, scored in recordings:
        stored.setdefault(os.path.normpath(filename), []).append((recording_id, deployment_id, scored))
    existing, new, already_scored, unlocated, left_out = {}, [], set(), [], 0
    for rec in source.recordings:
        path = rec["path"]
        if plan.example is None:
            plan.example = [rec["label"], path]
        if path is None:
            unlocated.append(rec["label"])
            continue
        found = stored.get(path, [])
        if len(found) > 1:
            errors.append(f"{path} matches more than one recording of the project")
        elif found:
            recording_id, deployment_id, scored = found[0]
            if spec.data == "scores" and scored:
                already_scored.add(path)
            else:
                existing[path] = (recording_id, deployment_id)
        elif spec.create_missing:
            new.append(rec)
        else:
            left_out += 1
    if unlocated:
        problems["relative_files_without_audio_root"] = unlocated[:EXAMPLES]
        if spec.create_missing:
            errors.append(
                f"{len(unlocated)} file(s) are relative paths (e.g. {unlocated[0]}) and there is no audio_root, "
                "so their recordings cannot be located; give the folder the files are relative to"
            )
        else:
            skipped["files that cannot be located (relative path, no audio_root)"] = len(unlocated)
    if left_out:
        skipped["recordings not in the project"] = left_out
    if new and spec.source_kind == "table":
        if spec.deployment is None and spec.grouping is None:
            errors.append(f"{len(new)} recording(s) are not in the project: name a deployment or a grouping for them")
        else:
            try:
                for rec in new:
                    rec["deployment"] = (
                        spec.deployment if spec.deployment is not None else filepath_grouping.group_name(rec["path"], spec.grouping)
                    )
            except ValueError as e:
                errors.append(str(e))
        not_on_disk = [r["path"] for r in new if not Path(r["path"]).exists()]
        if not_on_disk:
            problems["new_recordings_not_on_disk"] = [len(not_on_disk), *not_on_disk[:EXAMPLES]]
    plan.existing, plan.new_recordings, plan.already_scored = existing, new, already_scored
    if spec.tasks:
        path_of = source.path_of
        importable = {**{path: rid for path, (rid, _) in existing.items()}, **{rec["path"]: None for rec in new}}
        counts = {"to_import": 0, "already_in_project": 0}
        no_clips = clips_left_out = 0
        for task in source.tasks:
            if task["task_id"] in task_ids:
                counts["already_in_project"] += 1
                continue
            translated, left_out = translate_task(task, path_of, importable, plan.class_mapping, project_name)
            clips_left_out += left_out
            if translated is None:
                no_clips += 1
            else:
                counts["to_import"] += 1
        plan.tasks = counts
        if clips_left_out:
            skipped["task clips of recordings or classes that are not imported"] = clips_left_out
        if no_clips:
            skipped["tasks with no clip left"] = no_clips
    return plan
