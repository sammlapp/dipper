"""Import classifier scores, detections and annotations into a project, from another Dipper project or from a table.

Like label_import.py this is pure reading / matching / validating with no access to the target
database: `Project` (project_db.py) supplies what it holds and writes the resulting plan.

Sources (`ScoreImportSpec.source_kind`):
  project   another Dipper project folder, opened read-only. Its recordings keep their deployment
            names (and coordinates, for deployments that are new here); scores or the detections
            table are copied. Paths are taken as stored, optionally with a prefix replaced
            (`path_replace`) when the audio moved; tables take the same swap for their absolute paths.
  table     a CSV or pickle table: the opensoundscape / Dipper v0.3.2 "wide" layout (columns
            `file`, `start_time`, `end_time`, then one column per class; a sparse table holds NaN
            where a score was not kept), or a "long" table of detections (one row per
            file / window / class / score).

Recordings are matched to the target project by full path, as in label_import.py: never by base
name. Annotations (and comments) come from a project source only (annotation tables go through
label_import.py): each keeps its reviewer and time stamp, but not its task, and replaces that
reviewer's annotation of the same clip, class and frequency bounds. Windows of a recording that already has scores are left alone (as inference does). Scores
need every project class: a source that lacks one is refused rather than filled in.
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
DATA_KINDS = ("scores", "detections", "annotations")
LAYOUTS = ("wide", "long")
WINDOW_COLUMNS = ("file", "start_time", "end_time")
SOURCE_DB_PATH = ("db", "hoplite.duckdb")
SOURCE_SCORES_DIR = ("db", "scores")
PROJECT_FILENAME = "project.dipper"


@dataclass(frozen=True)
class ScoreImportSpec:
    """What to import. Every field is required; None means "not used".

    source_kind: "project" | "table"; source_path: the project folder, or the CSV / pickle file
    data: "scores" | "detections" | "annotations" (annotations: project sources only)
    layout: table sources only: "wide" or "long" (long holds detections only)
    class_column, score_column: long tables only: the columns holding the class and the score
    min_score: wide table imported as detections only: cells >= min_score become detections
    class_map: {class of the source: project class, or None to leave it out}; source classes
        that are project classes need no entry
    audio_root: table sources: folder that relative `file` values are relative to
    path_replace: [old folder, new folder] swapped into the source's absolute file paths (project
        sources: their stored paths) that start with the old one, for audio that moved
    create_missing: add recordings that are not in the project (table sources need deployment /
        grouping for them; a project source brings its deployment names)
    deployment / grouping: table sources: deployment of created recordings, as one name or a
        filepath_grouping option
    """

    source_kind: str
    source_path: str
    data: str
    layout: str | None
    class_column: str | None
    score_column: str | None
    min_score: float | None
    class_map: dict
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
        table_only = {"layout": self.layout, "class_column": self.class_column, "score_column": self.score_column,
                      "audio_root": self.audio_root, "deployment": self.deployment, "grouping": self.grouping}
        if self.source_kind == "project":
            used = [name for name, value in table_only.items() if value is not None]
            if used or self.min_score is not None:
                raise ImportRequestError(f"{used + ['min_score'] * (self.min_score is not None)} apply to table sources only")
            check_path_replace(self.path_replace)
            return
        check_path_replace(self.path_replace)
        if self.layout not in LAYOUTS:
            raise ImportRequestError(f"layout must be one of {LAYOUTS} for a table")
        if self.layout == "long":
            if self.data != "detections":
                raise ImportRequestError("A long table holds detections, not scores")
            if self.class_column is None or self.score_column is None:
                raise ImportRequestError("A long table needs class_column and score_column")
            if self.min_score is not None:
                raise ImportRequestError("min_score applies to wide tables only")
        else:
            if self.class_column is not None or self.score_column is not None:
                raise ImportRequestError("class_column and score_column apply to long tables only")
            if (self.data == "detections") == (self.min_score is None):
                raise ImportRequestError("A wide table needs min_score exactly when it is imported as detections")


# ------------------------------------------------------------------ sources
# A source has: `classes` (the source's class names), `recordings` (list of dicts: path or None if
# it cannot be located, deployment or None, datetime, latitude, longitude, for the recordings the
# import is about), `n_rows` (windows or detections), and the iterators `iter_scores` (DataFrames
# with path, start_time, end_time and one column per class) and `iter_detections` (path,
# start_time, end_time, class_name, score).


def read_score_table_raw(path):
    """The CSV or pickle file as a DataFrame (a pickle's index becomes columns)."""
    path = Path(path)
    if path.suffix.lower() == ".pkl":
        return pd.read_pickle(path).reset_index()  # a legacy Dipper output chosen by the user
    if path.suffix.lower() == ".csv":
        return pd.read_csv(path)
    raise ImportRequestError(f"{path} is not a .csv or .pkl table")


def read_score_table(path, layout, class_column, score_column):
    """A score table (CSV or pickle) as a DataFrame with `file`, `start_time`, `end_time` and, for
    a wide layout, one column per class; for a long layout `class_name` and `score` columns."""
    frame = read_score_table_raw(path)
    required = [*WINDOW_COLUMNS, *([class_column, score_column] if layout == "long" else [])]
    absent = [c for c in required if c not in frame.columns]
    if absent:
        raise ImportRequestError(f"{path} has no column(s) {absent}; its columns are {list(frame.columns)}")
    frame["file"] = frame["file"].astype(str)
    if layout == "long":
        frame = frame[[*WINDOW_COLUMNS, class_column, score_column]].rename(
            columns={class_column: "class_name", score_column: "score"}
        )
        frame["class_name"] = frame["class_name"].astype(str)
    return frame


class TableSource:
    def __init__(self, spec):
        self.spec = spec
        self.frame = self._read(spec)
        self.problems = []
        if spec.layout == "wide":
            self.classes = [c for c in self.frame.columns if c not in WINDOW_COLUMNS]
            if not self.classes:
                raise ImportRequestError(f"{spec.source_path} has no class columns")
            try:
                values = self.frame[self.classes].astype(np.float32)
            except (ValueError, TypeError) as e:
                raise ImportRequestError(f"The class columns of {spec.source_path} must be numeric: {e}") from e
            self.frame[self.classes] = values
            self.n_missing = int(values.isna().to_numpy().sum())
            self.n_windows = len(self.frame)
            if spec.data == "scores" and self.n_missing:
                self.problems.append(
                    f"{self.n_missing} score cell(s) are empty (a sparse table that keeps only some scores): "
                    "import it as detections with a min_score instead"
                )
            duplicated = self.frame.duplicated(subset=list(WINDOW_COLUMNS))
            if duplicated.any():
                self.problems.append(f"{int(duplicated.sum())} window(s) appear more than once")
        else:
            self.classes = sorted(self.frame["class_name"].unique())

    @staticmethod
    def _read(spec):
        return read_score_table(spec.source_path, spec.layout, spec.class_column, spec.score_column)

    @property
    def n_rows(self):
        if self.spec.layout == "long":
            return len(self.frame)
        if self.spec.data == "scores":
            return self.n_windows
        return int((self.frame[self.classes].to_numpy() >= self.spec.min_score).sum())

    @property
    def recordings(self):
        out = []
        for file in self.frame["file"].unique():
            path = locate_file(file, self.spec.audio_root, self.spec.path_replace)
            out.append({"path": path, "label": file, "deployment": None, "datetime": None if path is None else parse_recording_datetime(path),
                        "latitude": None, "longitude": None})
        return out

    def deployment_of(self, path):
        spec = self.spec
        if spec.deployment is not None:
            return spec.deployment
        return filepath_grouping.group_name(path, spec.grouping)

    def _with_paths(self, frame):
        frame = frame.copy()
        located = {f: locate_file(f, self.spec.audio_root, self.spec.path_replace) for f in frame["file"].unique()}
        frame["path"] = frame["file"].map(located)
        return frame[frame["path"].notna()]

    def iter_scores(self):
        yield self._with_paths(self.frame).drop(columns="file")

    def iter_detections(self):
        spec = self.spec
        frame = self._with_paths(self.frame)
        if spec.layout == "long":
            yield frame[["path", "start_time", "end_time", "class_name", "score"]]
            return
        rows, columns = np.nonzero(frame[self.classes].to_numpy() >= spec.min_score)
        yield pd.DataFrame({
            "path": frame["path"].to_numpy()[rows],
            "start_time": frame["start_time"].to_numpy()[rows],
            "end_time": frame["end_time"].to_numpy()[rows],
            "class_name": np.asarray(self.classes, dtype=object)[columns],
            "score": frame[self.classes].to_numpy()[rows, columns],
        })

    def close(self):
        pass


def open_project_db(folder):
    """(class labels, scores folder, read-only DuckDB connection) of the Dipper project in `folder`."""
    folder = Path(folder)
    config_path = folder / PROJECT_FILENAME
    if not config_path.exists():
        raise ImportRequestError(f"{folder} is not a Dipper project (no {PROJECT_FILENAME})")
    with open(config_path) as f:
        classes = list(json.load(f)["class_labels"])
    try:
        con = duckdb.connect(str(folder.joinpath(*SOURCE_DB_PATH)), read_only=True)
    except duckdb.IOException as e:
        raise ImportRequestError(
            f"Cannot read the database of {folder}: {e}. If the project is open in Dipper, import into it "
            "from another project's folder only while that one is closed."
        ) from e
    return classes, folder.joinpath(*SOURCE_SCORES_DIR), con


class ProjectSource:
    def __init__(self, spec):
        self.spec = spec
        self.problems = []
        self.classes, self.scores_dir, self.con = open_project_db(spec.source_path)
        condition = {
            "scores": "r.score_chunk_path IS NOT NULL",
            "detections": "EXISTS (SELECT 1 FROM detections x WHERE x.recording_id = r.id)",
            "annotations": "EXISTS (SELECT 1 FROM annotations x WHERE x.recording_id = r.id) "
                           "OR EXISTS (SELECT 1 FROM clip_comments x WHERE x.recording_id = r.id)",
        }[spec.data]
        if spec.data == "annotations":
            # the labels of annotations are the classes of the source (any project's, not only this one's)
            self.classes = sorted(row[0] for row in self.con.execute(
                "SELECT label FROM annotations UNION SELECT label FROM clip_comments").fetchall())
        rows = self.con.execute(
            f"""
            SELECT r.id, r.filename, r.datetime, r.score_chunk_path, d.name, d.latitude, d.longitude
            FROM recordings r JOIN deployments d ON d.id = r.deployment_id WHERE {condition}
            """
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
    def n_rows(self):
        if self.spec.data in ("detections", "annotations"):
            return self.con.execute(f"SELECT COUNT(*) FROM {self.spec.data}").fetchone()[0]
        return sum(
            self.con.execute("SELECT COUNT(*) FROM read_parquet(?)", [str(self.scores_dir / c)]).fetchone()[0]
            for c in sorted(self._chunks) if (self.scores_dir / c).exists()
        )

    def iter_scores(self):
        for chunk in sorted(self._chunks):
            frame = self.con.execute("SELECT * FROM read_parquet(?)", [str(self.scores_dir / chunk)]).fetchdf()
            frame["path"] = frame.pop("recording_id").map(self._path_of)
            yield frame.astype({c: np.float32 for c in self.classes})

    def iter_detections(self):
        frame = self.con.execute(
            "SELECT recording_id, start_time, end_time, class_name, score FROM detections"
        ).fetchdf()
        frame["path"] = frame.pop("recording_id").map(self._path_of)
        yield frame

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
    """What a source holds, shown when the user has chosen it. `request`: source_kind, source_path,
    and for tables layout (wide | long) and class_column (long, once chosen)."""
    kind, path = request["source_kind"], request["source_path"]
    if kind == "project":
        if Path(path).resolve() == Path(own_folder).resolve():
            raise ImportRequestError("The source is this project itself")
        return _describe_project(path)
    if kind != "table":
        raise ImportRequestError(f"source_kind must be one of {SOURCE_KINDS}")
    layout = request["layout"]
    if layout not in LAYOUTS:
        raise ImportRequestError(f"layout must be one of {LAYOUTS} for a table")
    class_column = request["class_column"]
    return _describe_table(path, layout, class_column)


def _describe_table(path, layout, class_column):
    raw = read_score_table_raw(path)
    absent = [c for c in WINDOW_COLUMNS if c not in raw.columns]
    if absent:
        raise ImportRequestError(f"{path} has no column(s) {absent}; its columns are {list(raw.columns)}")
    info = {
        "kind": "table", "layout": layout, "n_rows": len(raw), "n_files": int(raw["file"].nunique()),
        "first_file": str(raw["file"].iloc[0]) if len(raw) else None, "columns": list(raw.columns),
    }
    if layout == "wide":
        classes = [c for c in raw.columns if c not in WINDOW_COLUMNS]
        values = raw[classes].apply(pd.to_numeric, errors="coerce")
        info.update(classes=len(classes), class_names=classes[:EXAMPLES], cells=int(values.size), empty_cells=int(values.isna().to_numpy().sum()))
    else:
        info["classes"] = int(raw[class_column].nunique()) if class_column in raw.columns else None
    return info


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
            "detections": {"count": one("SELECT COUNT(*) FROM detections"), "classes": one("SELECT COUNT(DISTINCT class_name) FROM detections")},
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
def open_source(spec, own_folder):
    """The source of an import, closed afterwards. `own_folder` is the target project's folder:
    a project cannot be imported into itself."""
    spec.validate()
    if spec.source_kind == "project" and Path(spec.source_path).resolve() == Path(own_folder).resolve():
        raise ImportRequestError("The source is this project itself")
    source = ProjectSource(spec) if spec.source_kind == "project" else TableSource(spec)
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
            "recordings": {
                "matched": len(self.existing or {}),
                "to_create": len(self.new_recordings or []),
                "new_deployments": deployments,
                "already_scored": len(self.already_scored or ()),
            },
            "example": self.example,
        }


def plan_score_import(spec, source, recordings, classes):
    """Decide what importing `source` would do.

    recordings: the target project's recordings as (filename, id, deployment id, has scores)
    classes: the target project's class names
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
    return plan
