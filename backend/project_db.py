"""Dipper projects: a folder holding project metadata and the project database.

A project folder contains
    project.dipper        project metadata (JSON): name, model config, class list
    db/                   a perch-hoplite ParquetScoresDB (DuckDB tables + Parquet score chunks)
    annotation_tasks/     annotation task definitions (JSON), created from the database
    inference_jobs/       one folder per inference job (config, logs, status)

This module is the only place that talks to the database, so that moving to a different
hoplite database implementation later means changing this file only. See
PROJECT_DB_PROGRESS.md and DEVELOPMENT.md ("Project database") for the design.

Threading: DuckDB allows one read-write connection, owned by the backend process. Every
method here is synchronous; `Project.run` executes them on one dedicated worker thread so
they never block the HTTP event loop and never run concurrently.

Provenance of annotations: `provenance` is the reviewer's user id; the extra columns
`timestamp` (UTC), `task_id`, `low_freq` and `high_freq` are written alongside. An annotation's
bounds are its `start_time`, `end_time`, `low_freq` and `high_freq`: the time window of a model
prediction (e.g. 0-3 s) with no frequency bounds, or precise bounds when they were drawn or
imported. Annotations made from a task's clips have the clip window as bounds. A user has at
most one such annotation per (recording, start, end, class): setting it again replaces it.

Comments live in their own table, `clip_comments`, keyed like annotations. A comment can be
written for a clip that has no label (the annotations table requires one), and it is not
counted as an annotation by hoplite's label queries.
"""

import asyncio
from collections import Counter
import datetime as dt
import json
import logging
import os
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import duckdb
import numpy as np
import pandas as pd
from ml_collections import config_dict
from perch_hoplite.db import datatypes
from perch_hoplite.db.parquet_scores_impl import ParquetScoresDB, quote_sql_identifier

import detection_history
import label_export
import label_import
import recording_view
import score_import
import site_metadata
import task_export
from scripts.filepath_grouping import parse_recording_datetime
from scripts.supported_models import all_class_names, class_names

logger = logging.getLogger(__name__)

PROJECT_FILENAME = "project.dipper"
DB_DIRNAME = "db"
TASKS_DIRNAME = "annotation_tasks"
JOBS_DIRNAME = "inference_jobs"
# Bump together with a new step in project_migrations.py (see there)
PROJECT_FORMAT_VERSION = 2
TASK_FORMAT_VERSION = 2

# The hoplite `deployments.project` column; each Dipper project has its own database, so the
# value is constant.
DB_PROJECT_NAME = "dipper"

# Annotation labels used by the Review tab <-> database label types
LABEL_TO_TYPE = {
    "yes": datatypes.LabelType.POSITIVE,
    "no": datatypes.LabelType.NEGATIVE,
    "uncertain": datatypes.LabelType.UNCERTAIN,
}
TYPE_TO_LABEL = {v.value: k for k, v in LABEL_TO_TYPE.items()}

# Extra columns of the annotations table, created when the database is created
ANNOTATION_EXTRA_COLUMNS = {
    "timestamp": dt.datetime,
    "task_id": str,
    "low_freq": float,
    "high_freq": float,
}

CLIP_COMMENTS_TABLE = """
    CREATE TABLE IF NOT EXISTS clip_comments (
        recording_id INTEGER NOT NULL,
        start_time DOUBLE NOT NULL,
        end_time DOUBLE NOT NULL,
        label VARCHAR NOT NULL,
        provenance VARCHAR NOT NULL,
        comment VARCHAR NOT NULL,
        timestamp TIMESTAMPTZ NOT NULL,
        task_id VARCHAR
    )
"""

# Tolerance when matching clip start/end times between a task and the annotations table
TIME_EPSILON = 1e-3

SELECTION_MODES = ("top", "random", "binned", "all")
DATE_UNITS = ("day", "3days", "week", "month", "year", "custom")
OUTSIDE_RANGES_LABEL = ""  # label of the filler bins that catch recordings outside custom date ranges


TASK_AXES = ("species", "site", "date")

# Species summary: classes are aggregated in groups so one SQL statement stays a reasonable size
SUMMARY_CLASS_GROUP = 200
SCORE_HISTOGRAM_BINS = 10
BEST_CLIPS = 5  # best clips offered per species (at most one per deployment)

# Site metadata column types (as site_metadata infers them) <-> database types and Python types
SQL_TO_METADATA_TYPE = {"INTEGER": "integer", "BIGINT": "integer", "DOUBLE": "number", "VARCHAR": "text"}
METADATA_TYPE_OF_PYTHON = {int: "integer", float: "number", str: "text"}
# what a site metadata import does with values the project already holds
SITE_METADATA_OVERLAP_CHOICES = ("overwrite", "skip")


def _clip_window(clip):
    """Identity of a clip across tasks: its class and window."""
    return (clip["class_name"], round(clip["start_time"] / TIME_EPSILON), round(clip["end_time"] / TIME_EPSILON))


def _clip_key(clip):
    return (
        clip["recording_id"], clip["class_name"],
        round(clip["start_time"] / TIME_EPSILON), round(clip["end_time"] / TIME_EPSILON),
    )


def _pair_task_annotations(task, annotation_rows):
    """The annotations of one reviewer that belong to clips of `task`: [(clip index, annotation id, label)].

    `annotation_rows`: (id, recording_id, label, start_time, end_time, label_type) of one reviewer,
    whatever task (or import) they were saved under. An annotation belongs to a clip as in
    recording_view.pair_events: the clip of the same class it overlaps most. So a clip stays labeled
    when the focus view moves the annotation's bounds, and the clip window the grid writes matches
    its clip exactly.
    """
    clips_of = {}
    for i, clip in enumerate(task["clips"]):
        clips_of.setdefault(clip["recording_id"], []).append({
            "id": i, "class_name": clip["class_name"], "start_time": clip["start_time"],
            "end_time": clip["end_time"], "score": clip["score"],
        })
    annotations_of = {}
    for aid, rid, label, start, end, label_type in annotation_rows:
        annotations_of.setdefault(rid, []).append({
            "id": aid, "class_name": label, "start_time": start, "end_time": end,
            "low_freq": None, "high_freq": None, "label": TYPE_TO_LABEL[label_type],
        })
    paired = []
    for rid, clips in clips_of.items():
        for event in recording_view.pair_events(clips, annotations_of.get(rid, [])):
            if event["prediction_id"] is not None and event["annotation_id"] is not None:
                paired.append((event["prediction_id"], event["annotation_id"], event["label"]))
    return paired


def _clip_labels(task, annotation_rows):
    """The label of each clip of `task` that has an annotation, keyed like `_task_progress`'s labels."""
    return {
        _clip_key(task["clips"][clip_index]): label
        for clip_index, _, label in _pair_task_annotations(task, annotation_rows)
    }


def _task_progress(task, labels):
    """Progress of one user on a task, counted like the Review tab (`utils/reviewTask.js`).

    `labels` maps (recording_id, class_name, start index, end index) to 'yes' | 'no' | 'uncertain'.
    Returns {"clips": {...}, "species": [...], "bins": None | {...}}; `species` counts the clips
    of each class by label. `bins` is None when the task has no
    stratification (no bins); otherwise it counts bins by state (present / absent / unresolved
    when finished, open while in review) overall and per species. A bin is finished when every
    clip in it is labeled or the task's stopping rule is met. A task that samples a limited
    number of clips per bin at random chooses them anew every time it is opened, so for those
    the first clips of each bin are counted.
    """

    def label_of(clip):
        return labels.get((
            clip["recording_id"], clip["class_name"],
            round(clip["start_time"] / TIME_EPSILON), round(clip["end_time"] / TIME_EPSILON),
        ))

    clip_labels = [label_of(c) for c in task["clips"]]
    clip_counts = {k: clip_labels.count(k) for k in ("yes", "no", "uncertain")}
    clip_counts["total"] = len(clip_labels)
    clip_counts["annotated"] = sum(clip_counts[k] for k in ("yes", "no", "uncertain"))
    by_class = {}
    for clip, label in zip(task["clips"], clip_labels):
        counts = by_class.setdefault(clip["class_name"], {"total": 0, "yes": 0, "no": 0, "uncertain": 0})
        counts["total"] += 1
        if label is not None:
            counts[label] += 1
    progress = {
        "clips": clip_counts,
        "species": [{"name": name, **counts} for name, counts in sorted(by_class.items())],
        "bins": None,
    }

    columns = {axis: spec["column"] for axis, spec in task["stratification"].items() if spec}
    if not columns:
        return progress

    groups = {}
    for clip, label in zip(task["clips"], clip_labels):
        values = tuple(
            "" if axis not in columns or clip[columns[axis]] is None else str(clip[columns[axis]])
            for axis in TASK_AXES
        )
        groups.setdefault(values, []).append((clip, label))

    stopping = task["stopping"]

    def bin_state(bin_labels):
        counts = {k: bin_labels.count(k) for k in ("yes", "no", "uncertain")}
        unlabeled = len(bin_labels) - sum(counts.values())
        complete = (
            unlabeled == 0
            or (stopping["positives"] is not None and counts["yes"] >= stopping["positives"])
            or (stopping["negatives"] is not None and counts["no"] >= stopping["negatives"])
        )
        if not complete:
            return "open"
        return "present" if counts["yes"] else "unresolved" if counts["uncertain"] else "absent"

    def empty_summary():
        return {"total": 0, "complete": 0, "present": 0, "absent": 0, "unresolved": 0, "open": 0}

    overall = empty_summary()
    by_species = {}
    for values, members in groups.items():
        if task["sort"] == "score_desc":
            members = sorted(members, key=lambda m: -m[0]["score"])
        state = bin_state([label for _, label in members[: task["max_clips_per_bin"]]])
        summaries = [overall]
        if "species" in columns:
            summaries.append(by_species.setdefault(values[0], empty_summary()))
        for summary in summaries:
            summary["total"] += 1
            summary[state] += 1
            summary["complete"] += state != "open"
    progress["bins"] = {
        **overall,
        "by_species": (
            [{"name": name, **summary} for name, summary in sorted(by_species.items())]
            if "species" in columns else None
        ),
    }
    return progress



class ProjectError(Exception):
    """A problem with the project that the user can act on (message is shown to them)."""


class ProjectNeedsMigration(ProjectError):
    """The project was written by an older Dipper: `project_migrations.migrate` brings it up to date."""

    def __init__(self, folder, version):
        self.folder = str(folder)
        self.version = version
        super().__init__(
            f"The project in {folder} uses format version {version}, but this Dipper needs "
            f"{PROJECT_FORMAT_VERSION}: it must be migrated first"
        )


def open_database(folder, class_labels):
    """The project's ParquetScoresDB (read-write; DuckDB allows one such connection per database)."""
    try:
        return ParquetScoresDB.create(str(Path(folder) / DB_DIRNAME), class_labels=list(class_labels))
    except duckdb.IOException as e:
        if "lock" not in str(e).lower():
            raise
        raise ProjectError(
            f"The project database in {folder} is in use by another Dipper process. "
            "Close the other Dipper window (or backend) that has this project open."
        ) from e


def _plain(value):
    """A database value as JSON data (missing values become None)."""
    if value is None or (isinstance(value, float) and np.isnan(value)):
        return None
    return value.item() if hasattr(value, "item") else value


def _utcnow():
    return dt.datetime.now(dt.timezone.utc)


def _safe_filename(name):
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._")
    if not cleaned:
        raise ProjectError(f"'{name}' cannot be used as a file name")
    return cleaned


def _write_json(path, data):
    """Write JSON atomically (temp file + rename)."""
    tmp = Path(str(path) + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


def _checked_deployment_value(column, kind, value):
    """`value` of a deployment table cell as the python value to store (None = empty), or a ProjectError."""
    if value is None:
        return None
    if kind == "text":
        if not isinstance(value, str):
            raise ProjectError(f"'{column}' holds text")
        return value
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ProjectError(f"'{column}' holds numbers, not {value!r}")
    if kind == "integer":
        if value != int(value):
            raise ProjectError(f"'{column}' holds whole numbers, not {value!r}")
        return int(value)
    limit = {"latitude": 90, "longitude": 180}.get(column)
    if limit is not None and abs(value) > limit:
        raise ProjectError(f"'{column}' must be between -{limit} and {limit}")
    return float(value)


class Project:
    """An open project. Create with `Project.create` or `Project.open`."""

    def __init__(self, folder, config, db):
        self.folder = Path(folder)
        self.config = config
        self.db = db
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="project-db")
        # deployment id -> {"files": [...], "starts": [...], "ends": [...], "scores": [...], "ids": {...}}
        self._pending_scores = {}
        # (chunk path, threshold) -> ((mtime, size), per-class max score, per-class clip count); see species_summary
        self._chunk_stats = {}
        # task file -> ((mtime, size), {recording id: [clip with its task and index]}); see _task_clips_by_recording
        self._task_clips = {}

    # ------------------------------------------------------------------ lifecycle
    @staticmethod
    def config_path(folder):
        return Path(folder) / PROJECT_FILENAME

    @classmethod
    def create(cls, folder, name, model_config, class_labels):
        """Create a new project in `folder` (created if needed; must not already be a project)."""
        folder = Path(folder)
        if cls.config_path(folder).exists():
            raise ProjectError(f"{folder} already contains a Dipper project")
        if not name:
            raise ProjectError("A project name is required")
        if not class_labels:
            raise ProjectError("The class list is empty: select at least one class")
        if len(set(class_labels)) != len(class_labels):
            raise ProjectError("The class list contains duplicate class names")
        folder.mkdir(parents=True, exist_ok=True)
        for sub in (TASKS_DIRNAME, JOBS_DIRNAME):
            (folder / sub).mkdir(exist_ok=True)

        db = ParquetScoresDB.create(str(folder / DB_DIRNAME), class_labels=list(class_labels))
        for column, column_type in ANNOTATION_EXTRA_COLUMNS.items():
            db.add_extra_table_column("annotations", column, column_type)
        db.db.execute(CLIP_COMMENTS_TABLE)
        db.commit()
        # Write the schema changes to the database file now. DuckDB (1.5) cannot replay
        # ALTER TABLE ... ADD COLUMN from its write-ahead log, so a crash before the next
        # automatic checkpoint would leave a project that cannot be opened.
        db.db.execute("CHECKPOINT")

        config = {
            "version": PROJECT_FORMAT_VERSION,
            "name": name,
            "created": _utcnow().isoformat(),
            "model_config": model_config,
            "class_labels": list(class_labels),
            "description": "",
        }
        _write_json(cls.config_path(folder), config)
        return cls(folder, config, db)

    @classmethod
    def open(cls, folder):
        """Open the existing project in `folder`."""
        folder = Path(folder)
        path = cls.config_path(folder)
        if not path.exists():
            raise ProjectError(f"{folder} is not a Dipper project (no {PROJECT_FILENAME})")
        with open(path, encoding="utf-8") as f:
            config = json.load(f)
        if config["version"] < PROJECT_FORMAT_VERSION:
            raise ProjectNeedsMigration(folder, config["version"])
        if config["version"] > PROJECT_FORMAT_VERSION:
            raise ProjectError(
                f"The project in {folder} was made by a newer Dipper (format version "
                f"{config['version']}, this Dipper reads {PROJECT_FORMAT_VERSION}). Update Dipper to open it."
            )
        config.setdefault("description", "")  # projects created before the description existed
        for sub in (TASKS_DIRNAME, JOBS_DIRNAME):
            (folder / sub).mkdir(exist_ok=True)
        db = open_database(folder, config["class_labels"])
        return cls(folder, config, db)

    def close(self):
        self._executor.submit(self.db.commit).result()
        self._executor.submit(self.db.db.close).result()
        self._executor.shutdown(wait=True)

    async def run(self, fn, *args, **kwargs):
        """Run a (synchronous) method on the project's database thread."""
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._executor, lambda: fn(*args, **kwargs))

    # ------------------------------------------------------------------ score ingest
    def begin_ingest(self, deployment_name, latitude=None, longitude=None):
        """Register a deployment; returns its id and the files that already have scores."""
        if not deployment_name:
            raise ProjectError("A deployment name is required")
        deployment_id = self._deployment_id(deployment_name, latitude, longitude)
        self.db.commit()
        scored = self.db.db.execute(
            "SELECT filename FROM recordings WHERE deployment_id = ? AND score_chunk_path IS NOT NULL",
            [deployment_id],
        ).fetchall()
        self._pending_scores.pop(deployment_id, None)
        return {"deployment_id": deployment_id, "scored_files": [row[0] for row in scored]}

    def ingest_batch(self, deployment_id, files, start_times, end_times, scores):
        """Buffer one batch of scores (one row per clip). Written to disk by `commit_ingest`.

        `scores` has shape (n_clips, n_classes) with columns in the project's class order.
        Memory use is bounded by how many batches the caller buffers between commits.
        """
        scores = np.asarray(scores)
        n = len(files)
        if not (len(start_times) == len(end_times) == n == scores.shape[0]):
            raise ProjectError("files, start_times, end_times and scores must have the same length")
        if scores.ndim != 2 or scores.shape[1] != len(self.config["class_labels"]):
            raise ProjectError(
                f"scores have shape {scores.shape}, expected (n_clips, {len(self.config['class_labels'])})"
            )
        if np.isnan(scores).any():
            # NaN is not a score: DuckDB sorts it above every real value, so it would be selected first
            raise ProjectError("scores contain NaN (clips the model could not score must not be sent)")
        pending = self._pending_scores.setdefault(
            deployment_id, {"recording_ids": [], "starts": [], "ends": [], "scores": [], "ids": {}}
        )
        for filename in dict.fromkeys(files):
            if filename not in pending["ids"]:
                pending["ids"][filename] = self.db.insert_recording(
                    filename=filename,
                    datetime=parse_recording_datetime(filename),
                    deployment_id=deployment_id,
                )
        pending["recording_ids"].extend(pending["ids"][f] for f in files)
        pending["starts"].extend(start_times)
        pending["ends"].extend(end_times)
        pending["scores"].append(scores.astype(np.float16, copy=False))

    def commit_ingest(self, deployment_id):
        """Write the buffered batches as one Parquet chunk and commit. Returns the rows written."""
        pending = self._pending_scores.pop(deployment_id, None)
        if pending is None or not pending["recording_ids"]:
            self.db.commit()
            return 0
        self.db.insert_deployment_scores(
            deployment_id,
            pending["recording_ids"],
            pending["starts"],
            pending["ends"],
            np.concatenate(pending["scores"], axis=0),
            handle_existing_recordings="skip",
        )
        self.db.commit()
        return len(pending["recording_ids"])

    # ------------------------------------------------------------------ dashboard
    def deployments(self):
        """The project's deployments with their recording and window counts."""
        deployments = []
        rows = self.db.db.execute(
            """
            SELECT d.id, d.name, COUNT(r.id), COUNT(r.score_chunk_path),
                   MIN(r.datetime), MAX(r.datetime), d.latitude, d.longitude
            FROM deployments d LEFT JOIN recordings r ON r.deployment_id = d.id
            GROUP BY d.id, d.name, d.latitude, d.longitude ORDER BY d.name
            """
        ).fetchall()
        for dep_id, name, n_rec, n_scored, first, last, latitude, longitude in rows:
            deployments.append(
                {
                    "id": dep_id,
                    "name": name,
                    "latitude": latitude,
                    "longitude": longitude,
                    "recordings": n_rec,
                    "scored_recordings": n_scored,
                    "windows": self.db.count_windows(dep_id),
                    "first_recording": first.isoformat() if first else None,
                    "last_recording": last.isoformat() if last else None,
                }
            )
        return deployments

    def dashboard(self, user_id):
        """Summary of the database and of the project's annotation tasks (progress of `user_id`)."""
        deployments = self.deployments()
        tasks, task_clips, task_clips_annotated = self._tasks_progress(user_id)
        counts = self.db.db.execute(
            "SELECT label_type, COUNT(*) FROM annotations GROUP BY label_type"
        ).fetchall()
        by_type = {TYPE_TO_LABEL[t]: c for t, c in counts}
        annotated_classes = self.db.db.execute(
            "SELECT label, COUNT(*) FROM annotations GROUP BY label ORDER BY COUNT(*) DESC LIMIT 25"
        ).fetchall()
        return {
            "project": {
                "name": self.config["name"],
                "folder": str(self.folder),
                "created": self.config["created"],
                "description": self.config["description"],
                "model_config": self.config["model_config"],
                "n_classes": len(self.config["class_labels"]),
            },
            "totals": {
                "deployments": len(deployments),
                "recordings": sum(d["recordings"] for d in deployments),
                "windows": sum(d["windows"] for d in deployments),
            },
            "deployments": deployments,
            "annotations": {
                "total": sum(by_type.values()),
                "task_clips": task_clips,
                "task_clips_annotated": task_clips_annotated,
                "yes": by_type.get("yes", 0),
                "no": by_type.get("no", 0),
                "uncertain": by_type.get("uncertain", 0),
                "top_classes": [{"class_name": c, "count": n} for c, n in annotated_classes],
            },
            "tasks": tasks,
        }

    # ------------------------------------------------------------------ project page: species
    def set_description(self, text):
        """Store the project's free-text description (shown and edited on the Project page)."""
        self.config["description"] = text
        _write_json(self.config_path(self.folder), self.config)

    def class_names(self, name_type):
        """{class label: name of the class in the model's own `name_type` names} (see `scripts.supported_models.class_names`)."""
        model_config = self.config["model_config"]
        if model_config["model_source"] != "bmz":
            raise ValueError("Only a model zoo model provides class names besides its class labels")
        return class_names(model_config["model"], name_type, self.config["class_labels"])

    def _chunk_class_stats(self, path, threshold):
        """(max score, number of clips scoring >= `threshold`) per project class in one score chunk.

        Chunks are written once and never changed, so the result is cached until the file changes:
        scoring more audio only reads the new chunks.
        """
        info = os.stat(path)
        stamp = (info.st_mtime_ns, info.st_size)
        cached = self._chunk_stats.get((str(path), threshold))
        if cached is not None and cached[0] == stamp:
            return cached[1], cached[2]
        classes = self.config["class_labels"]
        maxima = np.full(len(classes), -np.inf)
        counts = np.zeros(len(classes), dtype=np.int64)
        for first in range(0, len(classes), SUMMARY_CLASS_GROUP):
            columns = [quote_sql_identifier(c) for c in classes[first : first + SUMMARY_CLASS_GROUP]]
            expressions = ", ".join(
                f"max({c}), count(*) FILTER (WHERE {c} >= {float(threshold)!r})" for c in columns
            )
            row = self.db.db.execute(f"SELECT {expressions} FROM read_parquet(?)", [str(path)]).fetchone()
            for k in range(len(columns)):
                top, n = row[2 * k], row[2 * k + 1]
                maxima[first + k] = -np.inf if top is None else top
                counts[first + k] = n
        self._chunk_stats[(str(path), threshold)] = (stamp, maxima, counts)
        return maxima, counts

    def species_summary(self, threshold):
        """Which classes were detected where, for the Project page's species list and map.

        A class is *detected* at a deployment when a clip scores >= `threshold` and *confirmed*
        there when any reviewer labeled a clip of it "yes" in that deployment. Per class:
        `clips_above`, `top_score`, `annotated` (labels of any kind), `sites_detected`,
        `sites_confirmed`, `state` ('confirmed' when confirmed anywhere, else 'candidate'), and
        `sites`: for each deployment where it was detected or confirmed, its clip count, top
        score and status ('confirmed', 'absent' = detected and reviewed without a yes, or
        'unreviewed'). Classes that were never detected or labeled are left out.
        """
        classes = self.config["class_labels"]
        index_of = {c: i for i, c in enumerate(classes)}
        deployments = self.deployments()
        column_of = {d["id"]: j for j, d in enumerate(deployments)}
        clips = np.zeros((len(classes), len(deployments)), dtype=np.int64)
        tops = np.full((len(classes), len(deployments)), -np.inf)
        for d in deployments:
            for path in self.db.deployment_chunk_paths(d["id"]):
                maxima, counts = self._chunk_class_stats(path, threshold)
                j = column_of[d["id"]]
                clips[:, j] += counts
                tops[:, j] = np.maximum(tops[:, j], maxima)

        labeled = np.zeros((len(classes), len(deployments), 3), dtype=np.int64)  # yes / no / uncertain
        label_slot = {name: k for k, name in enumerate(("yes", "no", "uncertain"))}
        rows = self.db.db.execute(
            """
            SELECT a.label, r.deployment_id, a.label_type, COUNT(*)
            FROM annotations a JOIN recordings r ON r.id = a.recording_id
            GROUP BY a.label, r.deployment_id, a.label_type
            """
        ).fetchall()
        for label, deployment_id, label_type, n in rows:
            if label in index_of and deployment_id in column_of:
                labeled[index_of[label], column_of[deployment_id], label_slot[TYPE_TO_LABEL[label_type]]] += n

        species = []
        for i, name in enumerate(classes):
            sites = []
            for j, d in enumerate(deployments):
                yes, no, uncertain = labeled[i, j]
                if clips[i, j] == 0 and yes == 0:
                    continue
                status = "confirmed" if yes else "absent" if yes + no + uncertain else "unreviewed"
                sites.append({
                    "deployment_id": d["id"], "clips": int(clips[i, j]),
                    "top_score": float(tops[i, j]) if clips[i, j] else None, "status": status,
                })
            if not sites:
                continue
            confirmed = sum(s["status"] == "confirmed" for s in sites)
            species.append({
                "name": name,
                "clips_above": int(clips[i].sum()),
                "top_score": float(tops[i].max()) if clips[i].sum() else None,
                "annotated": int(labeled[i].sum()),
                "sites_detected": len(sites),
                "sites_confirmed": confirmed,
                "state": "confirmed" if confirmed else "candidate",
                "sites": sites,
            })
        return {"threshold": threshold, "species": species}

    def _score_chunk_paths(self):
        return [path.as_posix() for path in self.db.all_chunk_paths()]

    def score_summary(self, classes, deployments, start_date, end_date):
        """Score distribution of each class in `classes`, to choose a minimum score for selecting
        all clips above it: per class `clips`, `min`, `median`, `p99` and `max`.

        Only clips of the `deployments` (names; None = all) recorded between `start_date` and
        `end_date` (ISO strings or None) count, as in `create_annotation_task`. The median and
        99th percentile are approximate (DuckDB's t-digest), so that no class's scores need to
        be held in memory.
        """
        unknown = [c for c in classes if c not in self.config["class_labels"]]
        if not classes or unknown:
            raise ProjectError(f"Select classes from the project class list (unknown: {unknown})")
        paths = self._score_chunk_paths()
        if not paths:
            return {"summaries": [{"name": c, "clips": 0, "min": None, "median": None, "p99": None, "max": None} for c in classes]}
        conditions, params = [], [paths]
        if deployments is not None:
            conditions.append(f"d.name IN ({', '.join('?' * len(deployments))})")
            params += list(deployments)
        for column_condition, value in (("r.datetime >= ?", start_date), ("r.datetime <= ?", end_date)):
            if value is not None:
                conditions.append(column_condition)
                params.append(_parse_aware_datetime(value))
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        expressions = ", ".join(
            f"count({c}), min({c}), approx_quantile({c}, 0.5), approx_quantile({c}, 0.99), max({c})"
            for c in map(quote_sql_identifier, classes)
        )
        row = self.db.db.execute(
            f"""
            SELECT {expressions}
            FROM read_parquet(?) s
            JOIN recordings r ON r.id = s.recording_id JOIN deployments d ON d.id = r.deployment_id
            {where}
            """,
            params,
        ).fetchone()
        summaries = []
        for k, name in enumerate(classes):
            n, low, median, p99, high = row[5 * k : 5 * k + 5]
            summaries.append({"name": name, "clips": n, "min": low, "median": median, "p99": p99, "max": high})
        return {"summaries": summaries}

    def species_detail(self, class_name, threshold):
        """What the Project page shows for one class: `histogram` (score bins with the label counts
        of the clips in each), `weekly` (clips >= `threshold` per week) and `best_clips` (the
        best-scoring clip of up to BEST_CLIPS deployments, labeled-yes clips first).

        A clip's label is the latest annotation of this class with the clip's exact bounds,
        whoever made it.
        """
        if class_name not in self.config["class_labels"]:
            raise ProjectError(f"'{class_name}' is not a class of this project")
        paths = self._score_chunk_paths()
        if not paths:
            return {"class_name": class_name, "histogram": [], "weekly": [], "best_clips": []}
        eps = TIME_EPSILON
        clips = f"""
            WITH scores AS (
                SELECT recording_id, start_time, end_time, {quote_sql_identifier(class_name)} AS score
                FROM read_parquet(?)
            ), labels AS (
                SELECT recording_id, start_time, end_time, label_type FROM annotations WHERE label = ?
                QUALIFY row_number() OVER (
                    PARTITION BY recording_id, round(start_time / {eps}), round(end_time / {eps})
                    ORDER BY timestamp DESC NULLS LAST, id DESC
                ) = 1
            ), clips AS (
                SELECT s.recording_id, s.start_time, s.end_time, s.score, l.label_type
                FROM scores s LEFT JOIN labels l ON l.recording_id = s.recording_id
                 AND round(l.start_time / {eps}) = round(s.start_time / {eps})
                 AND round(l.end_time / {eps}) = round(s.end_time / {eps})
            )
            """
        params = [paths, class_name]

        bins = [{"lo": b / SCORE_HISTOGRAM_BINS, "yes": 0, "no": 0, "uncertain": 0, "unannotated": 0}
                for b in range(SCORE_HISTOGRAM_BINS)]
        last_bin = SCORE_HISTOGRAM_BINS - 1
        for b, label_type, n in self.db.db.execute(
            clips + f"""
            SELECT least(greatest(floor(score * {SCORE_HISTOGRAM_BINS})::INTEGER, 0), {last_bin}), label_type, COUNT(*)
            FROM clips GROUP BY ALL
            """, params,
        ).fetchall():
            bins[b]["unannotated" if label_type is None else TYPE_TO_LABEL[label_type]] += n

        weeks = {
            week: n for week, n in self.db.db.execute(
                clips + f"""
                SELECT date_trunc('week', r.datetime)::DATE, COUNT(*)
                FROM clips c JOIN recordings r ON r.id = c.recording_id
                WHERE c.score >= {float(threshold)!r} AND r.datetime IS NOT NULL GROUP BY 1
                """, params,
            ).fetchall()
        }
        weekly = []
        if weeks:
            week = min(weeks)
            while week <= max(weeks):
                weekly.append({"week": week.isoformat(), "clips": weeks.get(week, 0)})
                week += dt.timedelta(days=7)

        best = self.db.db.execute(
            clips + f"""
            SELECT r.deployment_id, d.name, r.id, r.filename, r.datetime, c.start_time, c.end_time, c.score, c.label_type
            FROM clips c JOIN recordings r ON r.id = c.recording_id JOIN deployments d ON d.id = r.deployment_id
            WHERE c.score >= {float(threshold)!r} OR c.label_type = {LABEL_TO_TYPE["yes"].value}
            QUALIFY row_number() OVER (
                PARTITION BY r.deployment_id ORDER BY (c.label_type = {LABEL_TO_TYPE["yes"].value}) DESC NULLS LAST, c.score DESC
            ) = 1
            ORDER BY (c.label_type = {LABEL_TO_TYPE["yes"].value}) DESC NULLS LAST, c.score DESC LIMIT {BEST_CLIPS}
            """, params,
        ).fetchall()
        return {
            "class_name": class_name,
            "histogram": bins,
            "weekly": weekly,
            "best_clips": [
                {
                    "deployment_id": dep_id, "deployment": dep, "recording_id": rid, "filename": filename,
                    "datetime": when.isoformat() if when else None, "start_time": start, "end_time": end,
                    "score": float(score), "label": "" if label_type is None else TYPE_TO_LABEL[label_type],
                }
                for dep_id, dep, rid, filename, when, start, end, score, label_type in best
            ],
        }

    # ------------------------------------------------------------------ site metadata
    def site_columns(self):
        """Imported site metadata columns of the deployments table: [{name, type}]."""
        rows = self.db.db.execute("PRAGMA table_info(deployments)").fetchall()
        return [
            {"name": name, "type": SQL_TO_METADATA_TYPE[sql_type]}
            for _, name, sql_type, *_ in rows
            if name not in site_metadata.BUILTIN_COLUMNS
        ]

    def deployment_names(self):
        """Names of all deployments in the project."""
        return [row[0] for row in self.db.db.execute("SELECT name FROM deployments").fetchall()]

    def read_site_metadata(self, csv_path):
        """Columns (with inferred types) and row count of a site metadata CSV."""
        table = site_metadata.read_table(csv_path)
        return {"n_rows": len(table), "columns": site_metadata.column_summaries(table)}

    def preview_site_metadata(self, csv_path, name_column):
        """How the file's deployment names match the project's (see `site_metadata.match_deployments`)."""
        table = site_metadata.read_table(csv_path)
        names = [row[0] for row in self.db.db.execute("SELECT name FROM deployments").fetchall()]
        return site_metadata.match_deployments(table, name_column, names)

    def _site_metadata_values(self, table, name_column, latitude_column, longitude_column, columns):
        """Validate the import choices and read the values to store.

        Returns ({database column: values in table row order}, {new database column: python
        type}); coordinates are stored as `latitude` / `longitude`, the other `columns` under
        their `site_metadata.database_column_name`.
        """
        values = {}
        for label, column in (("latitude", latitude_column), ("longitude", longitude_column)):
            if column is None:
                continue
            python_type, column_values = site_metadata.typed_values(table, column)
            if python_type is str:
                raise ProjectError(f"Column '{column}' is not numeric, so it cannot hold {label}")
            limit = 90 if label == "latitude" else 180
            if any(v is not None and abs(v) > limit for v in column_values):
                raise ProjectError(f"Column '{column}' has {label} values outside -{limit}..{limit}")
            values[label] = [None if v is None else float(v) for v in column_values]
        existing = {c["name"]: c["type"] for c in self.site_columns()}
        new_types = {}
        for column in columns:
            if column in (name_column, latitude_column, longitude_column):
                raise ProjectError(f"Column '{column}' is already used as the name or a coordinate column")
            db_name = site_metadata.database_column_name(column)
            if db_name in values:
                raise ProjectError(f"Columns '{column}' and another column are both stored as '{db_name}'")
            python_type, values[db_name] = site_metadata.typed_values(table, column)
            kind = METADATA_TYPE_OF_PYTHON[python_type]
            if db_name in existing and existing[db_name] != kind:
                raise ProjectError(
                    f"Column '{column}' holds {kind} values but the project's '{db_name}' holds {existing[db_name]} values"
                )
            new_types[db_name] = python_type
        return values, new_types

    def site_metadata_overlap(self, csv_path, name_column, latitude_column, longitude_column, columns):
        """How much of what the import would store is already stored for the matched deployments.

        Returns {existing, changed, columns}: `existing` counts the values (deployment x column)
        the project already holds in the imported columns, `changed` those the file gives
        differently (or leaves empty), and `columns` lists the same per column as
        [{name, existing, changed}] (columns without stored values are left out).
        """
        table = site_metadata.read_table(csv_path)
        values, _ = self._site_metadata_values(table, name_column, latitude_column, longitude_column, columns)
        label_of = {site_metadata.database_column_name(c): c for c in columns}
        label_of.update({"latitude": "latitude", "longitude": "longitude"})
        stored = {"latitude", "longitude"} | {c["name"] for c in self.site_columns()}
        compared = [c for c in values if c in stored]
        row_of = {name: i for i, name in enumerate(site_metadata.cells(table, name_column))}
        per_column = {c: {"name": label_of[c], "existing": 0, "changed": 0} for c in compared}
        if compared:
            selected = ", ".join(quote_sql_identifier(c) for c in compared)
            for name, *current in self.db.db.execute(f"SELECT name, {selected} FROM deployments").fetchall():
                if name not in row_of:
                    continue
                for column, old in zip(compared, current):
                    if old is None:
                        continue
                    per_column[column]["existing"] += 1
                    if values[column][row_of[name]] != old:
                        per_column[column]["changed"] += 1
        counted = [c for c in per_column.values() if c["existing"] > 0]
        return {
            "existing": sum(c["existing"] for c in counted),
            "changed": sum(c["changed"] for c in counted),
            "columns": counted,
        }

    def import_site_metadata(
        self, csv_path, name_column, latitude_column, longitude_column, columns, create_missing, on_overlap
    ):
        """Store a site metadata CSV in the deployments table, matching rows by deployment name.

        `latitude_column` / `longitude_column` (either may be None) fill the deployments'
        coordinates; `columns` are further columns to keep, each stored under a database
        column name from `site_metadata.database_column_name`. These columns can then be used
        to group deployments in annotation tasks. Rows of deployments that are not in the
        project are added as new deployments (without recordings) if `create_missing`, else
        ignored. `on_overlap` says what happens to values the project already holds (see
        `site_metadata_overlap`): "overwrite" replaces them with the file's values (an empty
        cell clears the stored value), "skip" keeps them and only fills the empty ones.
        """
        if on_overlap not in SITE_METADATA_OVERLAP_CHOICES:
            raise ProjectError(f"on_overlap must be one of {SITE_METADATA_OVERLAP_CHOICES}")
        table = site_metadata.read_table(csv_path)
        names = [row[0] for row in self.db.db.execute("SELECT name FROM deployments").fetchall()]
        matches = site_metadata.match_deployments(table, name_column, names)
        if not matches["matched"] and not (create_missing and matches["file_only"]):
            raise ProjectError("None of the file's deployment names match a deployment in the project")
        values, new_types = self._site_metadata_values(table, name_column, latitude_column, longitude_column, columns)

        for db_name, python_type in new_types.items():
            self.db.add_extra_table_column("deployments", db_name, python_type)
        name_values = site_metadata.cells(table, name_column)
        matched = set(matches["matched"])
        if create_missing:
            for deployment in matches["file_only"]:
                self._deployment_id(deployment)
            matched |= set(matches["file_only"])
        if on_overlap == "overwrite":
            assignments = ", ".join(f"{quote_sql_identifier(c)} = ?" for c in values)
        else:
            assignments = ", ".join(f"{quote_sql_identifier(c)} = COALESCE({quote_sql_identifier(c)}, ?)" for c in values)
        for i, deployment in enumerate(name_values):
            if deployment not in matched:
                continue
            if assignments:
                self.db.db.execute(
                    f"UPDATE deployments SET {assignments} WHERE name = ?",
                    [values[c][i] for c in values] + [deployment],
                )
        self.db.commit()
        # see Project.create: DuckDB cannot replay ALTER TABLE ... ADD COLUMN from its write-ahead log
        self.db.db.execute("CHECKPOINT")
        created = len(matches["file_only"]) if create_missing else 0
        return {
            "updated": len(matched) - created,
            "created": created,
            "ignored": len(matches["file_only"]) - created,
            "columns": self.site_columns(),
        }

    # ------------------------------------------------------------------ deployment table
    def deployment_table(self):
        """The deployments as a table to view and edit: {columns, rows}.

        `columns` are [{name, type, editable}] (type: integer / number / text) in display order:
        the name (not editable: tasks and recordings refer to it), the coordinates and the other
        columns of the deployments table (editable), then what is counted from the recordings.
        Each row has the deployment's `id` and one value per column.
        """
        stored = [{"name": "latitude", "type": "number"}, {"name": "longitude", "type": "number"}, *self.site_columns()]
        columns = [
            {"name": "name", "type": "text", "editable": False},
            *({**c, "editable": True} for c in stored),
            {"name": "recordings", "type": "integer", "editable": False},
            {"name": "scored_recordings", "type": "integer", "editable": False},
            {"name": "first_recording", "type": "text", "editable": False},
            {"name": "last_recording", "type": "text", "editable": False},
        ]
        selected = ", ".join(f"d.{quote_sql_identifier(c['name'])}" for c in columns[:-4])
        rows = []
        for id_, *values, n_rec, n_scored, first, last in self.db.db.execute(
            f"""
            SELECT d.id, {selected}, COUNT(r.id), COUNT(r.score_chunk_path), MIN(r.datetime), MAX(r.datetime)
            FROM deployments d LEFT JOIN recordings r ON r.deployment_id = d.id
            GROUP BY d.id, {selected} ORDER BY d.name
            """
        ).fetchall():
            counted = [n_rec, n_scored, first.isoformat() if first else None, last.isoformat() if last else None]
            rows.append({"id": id_, "values": dict(zip((c["name"] for c in columns), [*values, *counted]))})
        return {"columns": columns, "rows": rows}

    def export_deployment_table(self, output_path):
        """Write the deployments as a CSV that Import -> Site metadata reads back: the name, the
        coordinates and the other editable columns, one row per deployment, empty cells blank.
        (The recording counts are left out: they are not metadata and would not import.)"""
        table = self.deployment_table()
        columns = ["name", *(c["name"] for c in table["columns"] if c["editable"])]
        # object dtype keeps whole numbers whole: a column with empty cells would otherwise become floats
        frame = pd.DataFrame([[row["values"][c] for c in columns] for row in table["rows"]], columns=columns, dtype=object)
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        frame.to_csv(output_path, index=False)
        return {"path": str(output_path), "rows": len(frame), "columns": columns}

    def update_deployments(self, changes):
        """Save edited cells of the deployment table: `changes` is [{id, values: {column: value}}]
        with None for an empty cell. Nothing is written unless every value is valid."""
        editable = {c["name"]: c["type"] for c in self.deployment_table()["columns"] if c["editable"]}
        ids = {row[0] for row in self.db.db.execute("SELECT id FROM deployments").fetchall()}
        checked = []
        for change in changes:
            if change["id"] not in ids:
                raise ProjectError(f"No deployment with id {change['id']}")
            values = {}
            for column, value in change["values"].items():
                if column not in editable:
                    raise ProjectError(f"'{column}' is not an editable deployment column")
                values[column] = _checked_deployment_value(column, editable[column], value)
            if values:
                checked.append((change["id"], values))
        for id_, values in checked:
            assignments = ", ".join(f"{quote_sql_identifier(c)} = ?" for c in values)
            self.db.db.execute(f"UPDATE deployments SET {assignments} WHERE id = ?", [*values.values(), id_])
        self.db.commit()
        return {"updated": len(checked)}

    # ------------------------------------------------------------------ annotation tasks
    @property
    def tasks_dir(self):
        return self.folder / TASKS_DIRNAME

    def _select_task_clips(self, spec):
        """Validate `spec` (see `create_annotation_task`) and select the task's clips from the scores."""
        if spec["selection"] not in SELECTION_MODES:
            raise ProjectError(f"selection must be one of {SELECTION_MODES}")
        date_bins = self._date_bins_argument(spec["date_bins"])
        if spec["selection"] == "all" and spec["min_score"] is None:
            raise ProjectError("Selecting all clips needs a minimum score")
        if sum(bool(spec[k]) for k in ("by_deployment", "by_file", "site_field")) > 1:
            raise ProjectError("Choose one of deployments, recording files or a site metadata column to stratify sites")
        if spec["site_field"] and spec["site_field"] not in [c["name"] for c in self.site_columns()]:
            raise ProjectError(f"'{spec['site_field']}' is not an imported site metadata column")
        if spec["include_top"] and spec["selection"] != "binned":
            raise ProjectError("include_top applies to score-binned selection only")
        if spec["include_top"] and not spec["n_top"]:
            raise ProjectError("n_top is required when include_top is set")
        unknown = [c for c in spec["classes"] if c not in self.config["class_labels"]]
        if not spec["classes"] or unknown:
            raise ProjectError(f"Select classes from the project class list (unknown: {unknown})")

        deployments_filter = None
        if spec["deployments"]:
            deployments_filter = config_dict.create(isin=dict(name=list(spec["deployments"])))
        # 'all' is the top-n selection with n above the number of clips in the database
        n_all = sum(d["windows"] for d in self.deployments()) if spec["selection"] == "all" else None
        frames = []
        for class_name in spec["classes"]:

            def select(selection, n, bin_edges=None):
                return self.db.select_scores(
                    class_name=class_name,
                    selection=selection,
                    n=n,
                    bin_edges=bin_edges,
                    by_deployment=spec["by_deployment"],
                    by_deployment_fields=[spec["site_field"]] if spec["site_field"] else None,
                    date_bins=date_bins,
                    deployments_filter=deployments_filter,
                    min_score=spec["min_score"],
                    max_score=spec["max_score"],
                    start_date=_parse_aware_datetime(spec["start_date"]),
                    end_date=_parse_aware_datetime(spec["end_date"]),
                    random_seed=spec["random_seed"],
                ).copy()

            n_extra = spec["n_top"] if spec["include_top"] else 0
            if spec["selection"] == "all":
                frame = select("top", n_all)
            else:
                frame = select(
                    spec["selection"],
                    # when top-scoring clips are also included they are taken first, so each bin is
                    # over-selected by that many clips and the overlap is dropped below
                    spec["n_per_stratum"] + n_extra if spec["selection"] == "binned" else spec["n_per_stratum"],
                    spec["bin_edges"] if spec["selection"] == "binned" else None,
                )
            # Where each clip came from, for analysing the review afterwards
            frame["selection_group"] = (
                "bin " + (frame["bin_idx"] + 1).astype(str) if "bin_idx" in frame.columns else spec["selection"]
            )
            if spec["include_top"]:
                top = select("top", spec["n_top"])
                top["selection_group"] = "top"
                top_keys = set(zip(top["recording_id"], top["start_time"], top["end_time"]))
                in_top = [(r, s, e) in top_keys for r, s, e in zip(frame["recording_id"], frame["start_time"], frame["end_time"])]
                frame = frame[[not t for t in in_top]]
                # The bins hold random draws, but the rows come back sorted by score, so
                # keeping the first n of each bin would favor high scores: sample instead
                group_columns = [c for c in ("stratum", "bin_idx") if c in frame.columns]
                seed = None if spec["random_seed"] is None else int(spec["random_seed"])
                frame = frame.groupby(group_columns, sort=False, group_keys=False).apply(
                    lambda g: g.sample(min(len(g), spec["n_per_stratum"]), random_state=seed)
                )
                frame = pd.concat([frame, top], ignore_index=True)
            frame["class_name"] = class_name
            frames.append(frame)
        selected = pd.concat(frames, ignore_index=True)
        if spec["date_bins"] is not None and spec["date_bins"]["unit"] == "custom":
            selected = selected[selected["date_bin_label"] != OUTSIDE_RANGES_LABEL].reset_index(drop=True)
        elif "date_bin_label" in selected.columns:
            # recordings without a datetime fall in no calendar bin (NaT)
            selected = selected[selected["date_bin_label"].notna()].reset_index(drop=True)
        if len(selected) == 0:
            raise ProjectError("No clips match the selection criteria")

        if "date_bin_label" in selected.columns:
            # calendar buckets from the database are timestamps: label them with the date only
            date_group = selected["date_bin_label"].map(
                lambda v: v.strftime("%Y-%m-%d") if hasattr(v, "strftime") else str(v)
            )
        else:
            date_group = pd.Series([""] * len(selected))
        clips = [
            {
                "recording_id": int(row.recording_id),
                "start_time": float(row.start_time),
                "end_time": float(row.end_time),
                "class_name": row.class_name,
                "score": float(row.score),
                "deployment": row.deployment_name,
                **({spec["site_field"]: _plain(getattr(row, spec["site_field"]))} if spec["site_field"] else {}),
                "date_group": date_group.iloc[i],
                "selection_group": row.selection_group,
            }
            for i, row in enumerate(selected.itertuples(index=False))
        ]
        return clips

    def preview_annotation_task(self, spec):
        """What `create_annotation_task(spec)` would create, without writing it: the number of
        `clips`, `sites` (deployments, values of the site column or recording files, 0 when the
        task is not stratified by site), `dates` (date bins that have clips), `bins` (class x
        site x date combinations that have clips: the review's bins) and the `clips_per_bin`
        `min` / `median` / `max`. Random selections are drawn again when the task is created,
        so a task made without a random seed holds different clips of the same counts per bin.
        """
        clips = self._select_task_clips(spec)
        site_of = (
            (lambda c: c["recording_id"]) if spec["by_file"]
            else (lambda c: c[spec["site_field"]]) if spec["site_field"]
            else (lambda c: c["deployment"]) if spec["by_deployment"] else (lambda c: None)
        )
        per_bin = Counter((c["class_name"], site_of(c), c["date_group"]) for c in clips)
        counts = sorted(per_bin.values())
        return {
            "clips": len(clips),
            "sites": len({site_of(c) for c in clips}) if (spec["by_file"] or spec["site_field"] or spec["by_deployment"]) else 0,
            "dates": len({c["date_group"] for c in clips}) if spec["date_bins"] else 0,
            "bins": len(per_bin),
            "clips_per_bin": {"min": counts[0], "median": counts[len(counts) // 2], "max": counts[-1]},
        }

    def create_annotation_task(self, spec):
        """Select clips from the database and write a task definition (JSON).

        spec keys (all required unless marked optional):
            name, classes (list), selection ('top' | 'random' | 'binned' | 'all'; 'all' selects
            every clip scoring at least min_score, which is then required, and ignores
            n_per_stratum), n_per_stratum, bin_edges (required for 'binned'),
            by_deployment (bool), by_file (bool; review bins are recording files, not deployments),
            site_field (None | an imported site metadata column: select and review per value
            of it, pooling the deployments that share a value; at most one of by_deployment /
            by_file / site_field),
            date_bins (None | {"unit": one of DATE_UNITS, "ranges": [{start, end, label}] for
            "custom" (dates inclusive, label optional)}), include_top (bool; with 'binned':
            also select the n_top highest-scoring clips of each stratum), n_top (int | None),
            min_score / max_score / deployments (list of names) / start_date / end_date /
            random_seed (all may be None),
            sort ('score_desc' | 'original' | 'random'), max_clips_per_bin (None: no limit),
            stopping ({positives, negatives}).
        """
        clips = self._select_task_clips(spec)

        task_id = f"{_safe_filename(spec['name'])}_{_utcnow().strftime('%Y%m%dT%H%M%S')}"
        task = {
            "version": TASK_FORMAT_VERSION,
            "task_id": task_id,
            "name": spec["name"],
            "created": _utcnow().isoformat(),
            "project": self.config["name"],
            "selection": {k: spec[k] for k in (
                "classes", "selection", "n_per_stratum", "bin_edges", "include_top", "n_top",
                "by_deployment", "by_file", "site_field", "date_bins", "min_score", "max_score", "deployments", "start_date",
                "end_date", "random_seed",
            )},
            "sort": spec["sort"],
            # None: no limit, every clip selected for a bin is shown
            "max_clips_per_bin": len(clips) if spec["max_clips_per_bin"] is None else spec["max_clips_per_bin"],
            "stratification": {
                "species": {"column": "class_name"},
                "site": (
                    {"column": "file"} if spec["by_file"]
                    else {"column": spec["site_field"]} if spec["site_field"]
                    else {"column": "deployment"} if spec["by_deployment"] else None
                ),
                "date": {"column": "date_group"} if spec["date_bins"] else None,
            },
            "stopping": spec["stopping"],
            "clips": clips,
        }
        path = self.tasks_dir / f"{task_id}.json"
        _write_json(path, task)
        return {"task_path": str(path), "task_id": task_id, "n_clips": len(clips)}

    def _date_bins_argument(self, date_bins):
        """`select_scores(date_bins=...)` for a task spec's date binning.

        'day' and 'week' are calendar buckets computed by the database. The other units have
        no database shortcut, so explicit (start, label) bins are built that cover the
        recordings' date range. Bins are in UTC, like the recording datetimes.
        """
        if date_bins is None:
            return None
        unit = date_bins["unit"]
        if unit not in DATE_UNITS:
            raise ProjectError(f"date binning unit must be one of {DATE_UNITS}")
        if unit in ("day", "week"):
            return unit
        if unit == "custom":
            return _custom_date_bins(date_bins["ranges"])
        first, last = self.db.db.execute(
            "SELECT MIN(datetime), MAX(datetime) FROM recordings WHERE score_chunk_path IS NOT NULL"
        ).fetchone()
        if first is None:
            raise ProjectError("No scored recordings have a date (dates are read from file names)")
        return _regular_date_bins(unit, first, last)

    def _read_task(self, task_path):
        with open(task_path, encoding="utf-8") as f:
            task = json.load(f)
        if task["version"] != TASK_FORMAT_VERSION:
            raise ProjectError(
                f"Unsupported annotation task version {task['version']} (expected {TASK_FORMAT_VERSION})"
            )
        return task

    def _task_file(self, task_path):
        """The task file `task_path`, which must be one of this project's annotation tasks."""
        path = Path(task_path)
        if path.parent != self.tasks_dir or path.suffix != ".json" or not path.is_file():
            raise ProjectError(f"{task_path} is not an annotation task of this project")
        return path

    def rename_annotation_task(self, task_path, name):
        """Change the name shown for a task. Its `task_id` (what annotations and exports refer to) and file name stay."""
        name = name.strip()
        if not name:
            raise ProjectError("A task needs a name")
        path = self._task_file(task_path)
        task = self._read_task(path)
        task["name"] = name
        _write_json(path, task)
        return {"task_id": task["task_id"], "name": name}

    def task_settings(self, task_path):
        """The rules a task was created with (the `create_annotation_task` spec keys, as stored in
        the task file) and its clip count, to start a new task from them."""
        task = self._read_task(self._task_file(task_path))
        return {
            "name": task["name"],
            "n_clips": len(task["clips"]),
            "settings": {**task["selection"], "sort": task["sort"], "max_clips_per_bin": task["max_clips_per_bin"], "stopping": task["stopping"]},
        }

    def remove_annotation_task(self, task_path):
        """Delete a task's file. Annotations and comments stay in the database (they belong to clips by overlap, not to the task)."""
        path = self._task_file(task_path)
        task_id = self._read_task(path)["task_id"]
        path.unlink()
        return {"task_id": task_id}

    def _task_filenames(self, task):
        """{recording id: audio file name} for the recordings of a task's clips."""
        recording_ids = sorted({c["recording_id"] for c in task["clips"]})
        filenames = dict(
            self.db.db.execute(
                "SELECT id, filename FROM recordings WHERE id IN (SELECT UNNEST(?))",
                [recording_ids],
            ).fetchall()
        )
        missing = [r for r in recording_ids if r not in filenames]
        if missing:
            raise ProjectError(
                f"{len(missing)} recording(s) of this task are not in the project database (e.g. id {missing[0]})"
            )
        return filenames

    def list_tasks(self, user_id):
        """Annotation tasks in the project with `user_id`'s progress (see `_task_progress`).

        status: 'unstarted' (nothing annotated), 'complete' (every bin finished, or every clip
        annotated in a task without bins) or 'in_progress'.
        """
        return self._tasks_progress(user_id)[0]

    def _tasks_progress(self, user_id):
        """(`list_tasks`, number of unique clips in all tasks, how many of them `user_id` annotated).

        A clip that is in several tasks counts once (same recording, class and window).
        """
        if not user_id:
            raise ProjectError("A user id is required to show annotation progress")
        tasks = []
        unique_clips = set()
        annotated_clips = set()
        for path in sorted(self.tasks_dir.glob("*.json")):
            task = self._read_task(path)
            # annotations of the task's clips, whatever they were saved under (another task, an import)
            rows = self.db.db.execute(
                "SELECT id, recording_id, label, start_time, end_time, label_type FROM annotations "
                "WHERE provenance = ? AND recording_id IN (SELECT UNNEST(?))",
                [user_id, sorted({c["recording_id"] for c in task["clips"]})],
            ).fetchall()
            labels = _clip_labels(task, rows)
            for clip in task["clips"]:
                unique_clips.add(_clip_key(clip))
            annotated_clips.update(labels)
            filenames = self._task_filenames(task)
            for clip in task["clips"]:  # a task may be stratified by file, which its clip list does not store
                clip["file"] = filenames[clip["recording_id"]]
            progress = _task_progress(task, labels)
            clips, bins = progress["clips"], progress["bins"]
            finished = bins["complete"] == bins["total"] if bins else clips["annotated"] == clips["total"]
            tasks.append(
                {
                    "task_id": task["task_id"],
                    "name": task["name"],
                    "path": str(path),
                    "created": task["created"],
                    **progress,
                    "status": "unstarted" if clips["annotated"] == 0 else "complete" if finished else "in_progress",
                }
            )
        return tasks, len(unique_clips), len(annotated_clips)

    def load_task(self, task_path, user_id):
        """Resolve a task's clips against the database for the Review tab.

        Returns the task definition without its clip list, plus `clips`: each clip with its
        audio file name (from the recordings table) and `user_id`'s current annotation (the
        annotation that belongs to the clip, see `_clip_labels`).
        """
        task = self._read_task(task_path)
        recording_ids = sorted({c["recording_id"] for c in task["clips"]})
        filenames = self._task_filenames(task)
        rows = self.db.db.execute(
            """
            SELECT id, recording_id, label, start_time, end_time, label_type
            FROM annotations
            WHERE provenance = ? AND recording_id IN (SELECT UNNEST(?))
            """,
            [user_id, recording_ids],
        ).fetchall()
        labels = _clip_labels(task, rows)
        comments = {}
        rows = self.db.db.execute(
            """
            SELECT recording_id, start_time, end_time, label, comment
            FROM clip_comments
            WHERE provenance = ? AND recording_id IN (SELECT UNNEST(?))
            """,
            [user_id, recording_ids],
        ).fetchall()
        for rid, start, end, label, comment in rows:
            comments[(rid, label, round(start / TIME_EPSILON), round(end / TIME_EPSILON))] = comment

        clips = []
        for i, clip in enumerate(task["clips"]):
            key = _clip_key(clip)
            loaded = {
                "id": i,
                "file": filenames[clip["recording_id"]],
                "annotation": labels.get(key, ""),
                "comments": comments.get(key, ""),
                **clip,
            }
            clips.append(loaded)
        duration = task["clips"][0]["end_time"] - task["clips"][0]["start_time"]
        definition = {k: v for k, v in task.items() if k != "clips"}
        return {
            "task": {**definition, "annotation_column": "annotation", "score_column": "score"},
            "clips": clips,
            "duration": duration,
        }

    def export_annotation_task(self, task_path, output_dir, padding, name_type):
        """Write a task as a portable package (see task_export.py) that another reviewer can
        annotate without this project or its audio: the task's review settings, audio excerpts
        of `padding` seconds around each clip, and an annotations.csv to fill in. The package
        carries the model's own names for the task's classes (every name type it provides), and
        `name_type` (None: the class labels) is the type the reviewer sees first."""
        task = self._read_task(task_path)
        model_config = self.config["model_config"]
        task_classes = sorted({c["class_name"] for c in task["clips"]})
        names = all_class_names(model_config["model"], task_classes) if model_config["model_source"] == "bmz" else {}
        if name_type is not None and name_type not in names:
            raise ProjectError(f"The project's model provides no class names of type {name_type!r}")
        recording_ids = sorted({c["recording_id"] for c in task["clips"]})
        filenames = dict(
            self.db.db.execute(
                "SELECT id, filename FROM recordings WHERE id IN (SELECT UNNEST(?))", [recording_ids]
            ).fetchall()
        )
        absent = [r for r in recording_ids if r not in filenames]
        if absent:
            raise ProjectError(f"{len(absent)} recording(s) of this task are not in the project database")
        try:
            return task_export.export_package(task, filenames, output_dir, padding, names, name_type)
        except task_export.PackageError as e:
            raise ProjectError(str(e)) from e

    def _task_annotation_scope(self, task):
        """What belongs to `task` when exporting its labels: (ids of the annotations of any reviewer
        that belong to its clips, whatever task or import they were saved under, and the
        (recording, class, window) keys of its clips, for the comments)."""
        recording_ids = sorted({c["recording_id"] for c in task["clips"]})
        rows = self.db.db.execute(
            """
            SELECT id, recording_id, label, start_time, end_time, label_type, provenance
            FROM annotations WHERE recording_id IN (SELECT UNNEST(?))
            """,
            [recording_ids],
        ).fetchall()
        by_user = {}
        for row in rows:
            by_user.setdefault(row[6], []).append(row[:6])
        annotation_ids = {
            annotation_id
            for user_rows in by_user.values()
            for _, annotation_id, _ in _pair_task_annotations(task, user_rows)
        }
        clip_keys = {(c["recording_id"], *_comment_key(c["class_name"], c["start_time"], c["end_time"])) for c in task["clips"]}
        return recording_ids, annotation_ids, clip_keys

    def export_annotations(self, output_path, task_path):
        """Write annotations and comments as a CSV (see label_export.py) that the Import view reads back.

        `task_path` None: everything in the project, from every reviewer. A task path: the
        annotations and comments of that task: those saved under its task id plus those that
        belong to its clips (the same class and an overlapping window, see `_pair_task_annotations`),
        whichever task or import they were saved under. Returns the counts and the path.
        """
        scope, params = "", []
        comment_scope, comment_params = "", []
        clip_keys = None
        if task_path is not None:
            task = self._read_task(task_path)
            recording_ids, annotation_ids, clip_keys = self._task_annotation_scope(task)
            scope, params = "WHERE x.task_id = ? OR x.id IN (SELECT UNNEST(?))", [task["task_id"], sorted(annotation_ids)]
            comment_scope = "WHERE x.task_id = ? OR x.recording_id IN (SELECT UNNEST(?))"
            comment_params = [task["task_id"], recording_ids]
        annotations = self.db.db.execute(
            f"""
            SELECT x.recording_id, r.filename AS file, x.start_time, x.end_time, x.label AS class,
                   x.label_type, x.provenance AS user_id, x.low_freq, x.high_freq, x.timestamp, x.task_id
            FROM annotations x JOIN recordings r ON r.id = x.recording_id {scope}
            """,
            params,
        ).fetchdf()
        unknown = set(annotations["label_type"]) - set(TYPE_TO_LABEL)
        if unknown:
            raise ProjectError(f"The database has annotations of unknown label type {sorted(unknown)}")
        annotations["annotation"] = annotations.pop("label_type").map(TYPE_TO_LABEL)
        comments = self.db.db.execute(
            f"""
            SELECT x.recording_id, x.recording_id AS rid, r.filename AS file, x.start_time, x.end_time, x.label AS class,
                   x.provenance AS user_id, x.comment, x.timestamp, x.task_id
            FROM clip_comments x JOIN recordings r ON r.id = x.recording_id {comment_scope}
            """,
            comment_params,
        ).fetchdf()
        if clip_keys is not None:  # of the task's recordings, only comments on its clips (or saved under it)
            on_clip = [
                (rid, *_comment_key(c, s, e)) in clip_keys
                for rid, c, s, e in zip(comments["rid"], comments["class"], comments["start_time"], comments["end_time"])
            ]
            comments = comments[(comments["task_id"] == task["task_id"]) | pd.Series(on_clip, index=comments.index)]
        comments = comments.drop(columns="rid")
        table = label_export.build_table(annotations, comments, TIME_EPSILON)
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        table.to_csv(output_path, index=False)
        return {
            "path": str(output_path), "rows": len(table), "annotations": int((table["annotation"] != "").sum()),
            "comments": int((table["comment"] != "").sum()), "users": sorted(table["user_id"].unique()),
        }

    # ------------------------------------------------------------------ detection histories
    def _task_clip_labels(self, task):
        """{clip key: 'yes' | 'uncertain' | 'no'} over every reviewer of the task's clips.

        Reviewers are pooled: a clip is 'yes' when any reviewer said yes, else 'uncertain' when
        any did, else 'no'. Annotations belong to clips by overlap (`_pair_task_annotations`).
        """
        rows = self.db.db.execute(
            """
            SELECT id, recording_id, label, start_time, end_time, label_type, provenance
            FROM annotations WHERE recording_id IN (SELECT UNNEST(?))
            """,
            [sorted({c["recording_id"] for c in task["clips"]})],
        ).fetchall()
        by_user = {}
        for row in rows:
            by_user.setdefault(row[6], []).append(row[:6])
        rank = {"yes": 2, "uncertain": 1, "no": 0}
        pooled = {}
        for user_rows in by_user.values():
            for clip_index, _, label in _pair_task_annotations(task, user_rows):
                if clip_index not in pooled or rank[label] > rank[pooled[clip_index]]:
                    pooled[clip_index] = label
        return {_clip_key(task["clips"][i]): label for i, label in pooled.items()}

    def _task_effort_minutes(self, task, site_column):
        """Audio minutes of every site x period of a task, from hoplite's `sampling_effort`.

        Sites and periods are the task's own: deployments (or the values of a site metadata column,
        pooling the deployments that share one), and its date strata, recomputed from the
        recordings with the task's selection settings. A recording's windows count in the period
        of its start. Returns (DataFrame sites x periods, [period labels in order]).
        """
        selection = task["selection"]
        date_bins = self._date_bins_argument(selection["date_bins"])
        deployments_filter = (
            config_dict.create(isin=dict(name=list(selection["deployments"]))) if selection["deployments"] else None
        )
        effort = self.db.sampling_effort(
            by_deployment=True,
            date_bins=date_bins,
            deployments_filter=deployments_filter,
            start_date=_parse_aware_datetime(selection["start_date"]),
            end_date=_parse_aware_datetime(selection["end_date"]),
        )
        clip_seconds = task["clips"][0]["end_time"] - task["clips"][0]["start_time"]
        effort["minutes"] = effort["n_windows"] * clip_seconds / 60
        if date_bins is None:
            effort["period"] = detection_history.NO_DATES_PERIOD
            periods = [detection_history.NO_DATES_PERIOD]
        else:
            # calendar bins come back as timestamps (text), labelled by their date like a task's date groups
            effort["period"] = (
                pd.to_datetime(effort["date_bin_label"]).dt.strftime("%Y-%m-%d")
                if isinstance(date_bins, str) else effort["date_bin_label"]
            )
            effort = effort[effort["period"].notna() & (effort["period"] != OUTSIDE_RANGES_LABEL)]
            periods = sorted(effort["period"].unique()) if isinstance(date_bins, str) else [label for _, label in date_bins if label != OUTSIDE_RANGES_LABEL]
        if site_column != "deployment":
            values = dict(self.db.db.execute(f"SELECT id, {quote_sql_identifier(site_column)} FROM deployments").fetchall())
            effort["site"] = effort["deployment_id"].map(values)
            effort = effort[effort["site"].notna()]
        else:
            effort["site"] = effort["deployment_name"]
        table = effort.pivot_table(index="site", columns="period", values="minutes", aggfunc="sum", fill_value=0.0)
        return table.reindex(columns=periods, fill_value=0.0), periods

    def _detection_history_tables(self, task_path):
        """Everything a task's detection histories are made of (see detection_history.py)."""
        task = self._read_task(task_path)
        site = task["stratification"]["site"]
        if site is None:
            raise ProjectError("This task has no site axis (by deployment or by a site metadata column): detection histories need sites")
        if site["column"] == "file":
            raise ProjectError("This task's sites are audio files: detection histories need deployments or a site metadata column")
        has_dates = task["stratification"]["date"] is not None
        effort, periods = self._task_effort_minutes(task, site["column"])
        if effort.empty:
            raise ProjectError("The project has no scored recordings in this task's sites and dates")
        labels = self._task_clip_labels(task)
        detected = {}
        for clip in task["clips"]:
            if labels.get(_clip_key(clip)) == "yes":
                period = clip["date_group"] if has_dates else detection_history.NO_DATES_PERIOD
                detected.setdefault(clip["class_name"], set()).add((clip[site["column"]], period))
        species = sorted({c["class_name"] for c in task["clips"]})
        outside = {
            (s, p) for found in detected.values() for s, p in found
            if s not in effort.index or p not in effort.columns
        }
        if outside:
            raise ProjectError(
                f"{len(outside)} confirmed detection(s) are at a site or date with no audio in the database "
                f"(e.g. {sorted(outside)[0]}): the recordings were removed or re-dated since the task was made"
            )
        progress = _task_progress(task, labels)
        return {
            "site_label": "deployment" if site["column"] == "deployment" else site["column"],
            "has_dates": has_dates,
            "effort": effort,
            "histories": {s: detection_history.history_table(effort, detected.get(s, set())) for s in species},
            "bins": progress["bins"],
        }

    def detection_history_summary(self, task_path):
        """What `export_detection_history` would write, for the export dialog: per species the
        counts of its history (sites, visits, naive occupancy) and the task's bins by state."""
        tables = self._detection_history_tables(task_path)
        by_species = {b["name"]: b for b in tables["bins"]["by_species"]}
        return {
            "site_label": tables["site_label"],
            "has_dates": tables["has_dates"],
            "site_metadata": self._site_metadata_table(tables) is not None,
            "bins": {k: tables["bins"][k] for k in ("total", "complete", "present", "absent", "unresolved", "open")},
            "species": [
                {"name": name, **detection_history.summarize(history),
                 "bins": {k: by_species[name][k] for k in ("total", "present", "absent", "unresolved", "open")}}
                for name, history in tables["histories"].items()
            ],
        }

    def _site_metadata_table(self, tables):
        """The deployments table (without database ids) of the exported sites, or None when the
        sites are not deployments or no site metadata has been imported."""
        if tables["site_label"] != "deployment":
            return None
        metadata = self.db.db.execute("SELECT * FROM deployments").fetchdf().drop(columns=["id", "project"])
        if not metadata.drop(columns="name").notna().any(axis=None):
            return None
        metadata = metadata.rename(columns={"name": "deployment"}).set_index("deployment")
        return metadata.reindex(tables["effort"].index)

    def export_detection_history(self, task_path, output_dir, species):
        """Write a task's detection histories to `output_dir`: `detection_history_<species>.csv`
        for each name in `species`, `effort.csv` (audio minutes, same layout) and, when the
        sites are deployments with imported site metadata, `site_metadata.csv`."""
        tables = self._detection_history_tables(task_path)
        unknown = [s for s in species if s not in tables["histories"]]
        if unknown or not species:
            raise ProjectError(f"Choose species of the task to export (not in it: {unknown})")
        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)
        label = tables["site_label"]
        files = []

        def write(name, table):
            path = output_dir / name
            detection_history.to_csv_table(table, label).to_csv(path, index=False)
            files.append(str(path))

        for name in species:
            write(f"detection_history_{_safe_filename(name)}.csv", tables["histories"][name])
        write("effort.csv", tables["effort"].round(4))
        metadata = self._site_metadata_table(tables)
        if metadata is not None:
            write("site_metadata.csv", metadata)
        return {"folder": str(output_dir), "files": files}

    def import_annotations(self, labels_path, user_id):
        """Add the labels of a reviewed package's annotations.csv as `user_id`'s annotations.

        Clips are matched through the recording id and original times the package carries;
        the recording's file name must agree, which catches a package from another project.
        Only labeled rows (and rows with a comment) are imported: nothing is cleared, but a
        label replaces `user_id`'s existing annotation of the same clip and class.
        """
        if not user_id:
            raise ProjectError("A user id is required to import annotations: it is recorded with each annotation")
        try:
            task_ids, rows = task_export.read_labels(labels_path)
        except task_export.PackageError as e:
            raise ProjectError(str(e)) from e
        filenames = dict(
            self.db.db.execute(
                "SELECT id, filename FROM recordings WHERE id IN (SELECT UNNEST(?))",
                [sorted({r["recording_id"] for r in rows})],
            ).fetchall()
        )
        wrong = [r for r in rows if filenames.get(r["recording_id"]) != r["original_file"]]
        if wrong:
            raise ProjectError(
                f"{len(wrong)} row(s) refer to recordings that are not in this project (e.g. recording "
                f"{wrong[0]['recording_id']}, {wrong[0]['original_file']}): is this package from another project?"
            )
        (task_id,) = task_ids  # one task per package
        labeled = [r for r in rows if r["annotation"] != ""]
        self.set_annotations(user_id, task_id, [{k: r[k] for k in (
            "recording_id", "start_time", "end_time", "class_name", "annotation")} for r in labeled])
        commented = [r for r in rows if r["comment"] != ""]
        self.set_comments(user_id, task_id, [{k: r[k] for k in (
            "recording_id", "start_time", "end_time", "class_name", "comment")} for r in commented])
        return {"task_id": task_id, "annotations": len(labeled), "comments": len(commented)}

    # ------------------------------------------------------------------ importing annotation tables
    def preview_annotation_import(self, spec):
        """What importing an annotation table would do (see `label_import.plan_annotation_import`)."""
        return self._plan_annotation_import(spec).summary()

    def import_annotation_table(self, spec):
        """Import an annotation CSV: each row becomes an annotation of its own reviewer.

        Files are matched to the project's recordings by full path (never by base name); files
        that are not in the project become new recordings when `create_missing` is set, in the
        deployment the spec names. A reviewer's existing annotation of the same clip, class and
        frequency bounds is replaced; nothing else is removed.
        """
        plan = self._plan_annotation_import(spec)
        if plan.errors:
            raise ProjectError("The annotation table cannot be imported: " + "; ".join(plan.errors))
        recording_ids = dict(plan.existing)
        deployment_ids = {}
        for path, deployment in plan.new_recordings:
            if deployment not in deployment_ids:
                deployment_ids[deployment] = self._deployment_id(deployment)
            recording_ids[path] = self.db.insert_recording(
                filename=path, datetime=parse_recording_datetime(path), deployment_id=deployment_ids[deployment]
            )
        now = _utcnow()
        table = plan.annotations
        n_annotations = n_comments = 0
        for row in table.itertuples(index=False):
            recording_id = recording_ids[row.path]
            window = dict(recording_id=recording_id, start_time=row.start_time, end_time=row.end_time, class_name=row.class_name)
            if row.label != "":
                low = None if pd.isna(row.low_freq) else float(row.low_freq)
                high = None if pd.isna(row.high_freq) else float(row.high_freq)
                self._remove_user_annotation(row.user, window, low, high)
                self.db.insert_annotation(
                    recording_id=recording_id,
                    offsets=[row.start_time, row.end_time],
                    label=row.class_name,
                    label_type=LABEL_TO_TYPE[row.label],
                    provenance=row.user,
                    handle_duplicates="allow",
                    timestamp=now,
                    task_id=None,
                    low_freq=low,
                    high_freq=high,
                )
                n_annotations += 1
        self.db.commit()
        for user, comments in table[table["comment"] != ""].groupby("user"):
            self.set_comments(user, None, [
                dict(recording_id=recording_ids[r.path], start_time=r.start_time, end_time=r.end_time,
                     class_name=r.class_name, comment=r.comment)
                for r in comments.itertuples(index=False)
            ])
            n_comments += len(comments)
        return {
            "annotations": n_annotations, "comments": n_comments,
            "recordings_created": len(plan.new_recordings), "deployments": sorted(deployment_ids),
        }

    def _plan_annotation_import(self, spec):
        try:
            spec = label_import.AnnotationImportSpec.from_dict(spec)
            recordings = dict(self.db.db.execute("SELECT filename, id FROM recordings").fetchall())
            deployments = [row[0] for row in self.db.db.execute("SELECT name FROM deployments").fetchall()]
            return label_import.plan_annotation_import(spec, recordings, deployments, self.config["class_labels"])
        except label_import.ImportRequestError as e:
            raise ProjectError(str(e)) from e

    def _deployment_id(self, name, latitude=None, longitude=None):
        """Id of the deployment `name`, added (with these coordinates) if it is new. An existing
        deployment is left as it is."""
        return self.db.insert_deployment(
            name=name, project=DB_PROJECT_NAME, latitude=latitude, longitude=longitude, handle_duplicates="skip"
        )

    # ------------------------------------------------------------------ importing scores and annotations
    def describe_score_source(self, request):
        """What a score import source holds (see `score_import.describe_source`), before it is set up."""
        try:
            return score_import.describe_source(request, self.folder)
        except label_import.ImportRequestError as e:
            raise ProjectError(str(e)) from e

    def preview_score_import(self, spec):
        """What importing scores or annotations would do (see `score_import.plan_score_import`)."""
        try:
            spec = score_import.ScoreImportSpec.from_dict(spec)
            with score_import.open_source(spec, self.folder, TASK_FORMAT_VERSION) as source:
                return self._plan_score_import(spec, source).summary()
        except label_import.ImportRequestError as e:
            raise ProjectError(str(e)) from e

    def import_scores(self, spec):
        """Import scores (from another project or a table) or annotations (from another project); see `score_import`.

        Recordings are matched to this project's by full path; those it lacks are created (when
        the spec allows) with the deployment the source gives. Recordings that already have
        scores keep them.
        """
        try:
            spec = score_import.ScoreImportSpec.from_dict(spec)
            with score_import.open_source(spec, self.folder, TASK_FORMAT_VERSION) as source:
                plan = self._plan_score_import(spec, source)
                if plan.errors:
                    raise ProjectError("The import cannot be done: " + "; ".join(plan.errors))
                return self._write_score_import(spec, source, plan)
        except label_import.ImportRequestError as e:
            raise ProjectError(str(e)) from e

    def _write_imported_annotations(self, source, plan, ids):
        """Copy a source project's annotations and comments. Each keeps its reviewer and time stamp
        (not its task, which does not exist here) and replaces that reviewer's annotation of the
        same clip, class and frequency bounds. Returns the number of annotations written."""
        written = 0
        for batch in source.iter_annotations():
            batch = batch[batch["path"].isin(ids) & batch["class_name"].isin(plan.class_mapping)]
            for row in batch.itertuples(index=False):
                if row.label_type not in TYPE_TO_LABEL:
                    raise ProjectError(f"The source has an annotation of unknown label type {row.label_type}")
                recording_id = ids[row.path][0]
                label = plan.class_mapping[row.class_name]
                low = None if pd.isna(row.low_freq) else float(row.low_freq)
                high = None if pd.isna(row.high_freq) else float(row.high_freq)
                self._remove_user_annotation(
                    row.user, dict(recording_id=recording_id, start_time=row.start_time, end_time=row.end_time, class_name=label), low, high
                )
                self.db.insert_annotation(
                    recording_id=recording_id,
                    offsets=[row.start_time, row.end_time],
                    label=label,
                    label_type=datatypes.LabelType(row.label_type),
                    provenance=row.user,
                    handle_duplicates="allow",
                    timestamp=None if pd.isna(row.timestamp) else row.timestamp.to_pydatetime(),
                    task_id=None,
                    low_freq=low,
                    high_freq=high,
                )
                written += 1
        self.db.commit()
        for batch in source.iter_comments():
            batch = batch[batch["path"].isin(ids) & batch["class_name"].isin(plan.class_mapping)]
            for user, comments in batch.groupby("user"):
                self.set_comments(user, None, [
                    dict(recording_id=ids[r.path][0], start_time=r.start_time, end_time=r.end_time,
                         class_name=plan.class_mapping[r.class_name], comment=r.comment)
                    for r in comments.itertuples(index=False)
                ])
        return written

    def _write_imported_tasks(self, source, plan, ids):
        """Copy the source project's annotation tasks (see `score_import.translate_task`), keeping
        their ids; a task already in this project is left as it is. Returns the number written."""
        recording_ids = {path: rid for path, (rid, _) in ids.items()}
        written = 0
        for task in source.tasks:
            path = self.tasks_dir / f"{task['task_id']}.json"
            if path.exists():
                continue
            translated, _ = score_import.translate_task(task, source.path_of, recording_ids, plan.class_mapping, self.config["name"])
            if translated is not None:
                _write_json(path, translated)
                written += 1
        return written

    def _plan_score_import(self, spec, source):
        recordings = self.db.db.execute(
            "SELECT filename, id, deployment_id, score_chunk_path IS NOT NULL FROM recordings"
        ).fetchall()
        task_ids = {path.stem for path in self.tasks_dir.glob("*.json")}
        return score_import.plan_score_import(spec, source, recordings, self.config["class_labels"], task_ids, self.config["name"])

    def _write_score_import(self, spec, source, plan):
        ids = dict(plan.existing)  # path -> (recording id, deployment id)
        deployments = {}
        for rec in plan.new_recordings:
            if rec["deployment"] not in deployments:
                deployments[rec["deployment"]] = self._deployment_id(rec["deployment"], rec["latitude"], rec["longitude"])
            deployment_id = deployments[rec["deployment"]]
            recording_id = self.db.insert_recording(
                filename=rec["path"], datetime=rec["datetime"], deployment_id=deployment_id
            )
            ids[rec["path"]] = (recording_id, deployment_id)
        written = 0
        if spec.data == "scores":
            source_class = {target: name for name, target in plan.class_mapping.items()}
            order = [source_class[c] for c in self.config["class_labels"]]
            for batch in source.iter_scores():
                batch = batch[batch["path"].isin(ids)]
                batch = batch.assign(recording_id=[ids[p][0] for p in batch["path"]],
                                     deployment_id=[ids[p][1] for p in batch["path"]])
                for deployment_id, part in batch.groupby("deployment_id"):
                    self.db.insert_deployment_scores(
                        int(deployment_id), part["recording_id"].tolist(), part["start_time"].tolist(),
                        part["end_time"].tolist(), part[order].to_numpy(dtype=np.float32),
                        handle_existing_recordings="skip",
                    )
                    written += len(part)
        elif spec.data == "annotations":
            written = self._write_imported_annotations(source, plan, ids)
        tasks_imported = self._write_imported_tasks(source, plan, ids) if spec.tasks else 0
        self.db.commit()
        return {
            "written": written, "tasks_imported": tasks_imported, "recordings_created": len(plan.new_recordings),
            "deployments": sorted(deployments), "recordings_already_scored": len(plan.already_scored),
        }

    # ------------------------------------------------------------------ recordings (review workspace)
    def recording_filename(self, recording_id):
        row = self.db.db.execute("SELECT filename FROM recordings WHERE id = ?", [recording_id]).fetchone()
        if row is None:
            raise ProjectError(f"Recording {recording_id} is not in the project database")
        return row[0]

    def _task_clips_by_recording(self):
        """The clips of every annotation task, by recording: {recording id: [clip]}, each clip a dict
        with task_id, task_path, index (its index in the task, as `load_task` numbers them),
        class_name, start_time, end_time and score. Tasks are read once and again only when
        their file changes."""
        result = {}
        tasks = {}
        for path in sorted(self.tasks_dir.glob("*.json")):
            stat = path.stat()
            signature = (stat.st_mtime_ns, stat.st_size)
            cached = self._task_clips.get(path)
            if cached is None or cached[0] != signature:
                task = self._read_task(path)
                by_recording = {}
                for index, clip in enumerate(task["clips"]):
                    by_recording.setdefault(clip["recording_id"], []).append({
                        "task_id": task["task_id"], "task_path": str(path), "index": index,
                        "class_name": clip["class_name"], "start_time": clip["start_time"],
                        "end_time": clip["end_time"], "score": clip["score"],
                    })
                cached = (signature, by_recording)
            tasks[path] = cached
            for recording_id, clips in cached[1].items():
                result.setdefault(recording_id, []).extend(clips)
        self._task_clips = tasks
        return result

    def list_recordings(self, user_id, deployment_id, offset, limit):
        """Recordings that have putative detections, the clips of any annotation task, with their
        number of clips and of `user_id`'s annotations: one page of `limit` from `offset`, in
        deployment / time order. A clip of the same class and window in several tasks counts once."""
        counts = {
            recording_id: len({_clip_window(c) for c in clips})
            for recording_id, clips in self._task_clips_by_recording().items()
        }
        where = "WHERE r.id IN (SELECT UNNEST(?))"
        params = [sorted(counts)]
        if deployment_id is not None:
            where += " AND r.deployment_id = ?"
            params.append(deployment_id)
        (total,) = self.db.db.execute(f"SELECT COUNT(*) FROM recordings r {where}", params).fetchone()
        rows = self.db.db.execute(
            f"""
            SELECT r.id, r.filename, r.datetime, d.name,
                   (SELECT COUNT(*) FROM annotations a WHERE a.recording_id = r.id AND a.provenance = ?)
            FROM recordings r JOIN deployments d ON d.id = r.deployment_id
            {where} ORDER BY d.name, r.datetime, r.filename LIMIT ? OFFSET ?
            """,
            [user_id, *params, limit, offset],
        ).fetchall()
        return {
            "total": total,
            "recordings": [
                {
                    "id": rid, "filename": filename, "datetime": when.isoformat() if when else None,
                    "deployment": deployment, "detections": counts[rid], "annotations": n_annotations,
                }
                for rid, filename, when, deployment, n_annotations in rows
            ],
        }

    def recording_events(self, recording_id, user_id, task_path):
        """What the review workspace shows for one recording: its audio properties and its events.

        An event is a *putative detection*, a clip of any annotation task of the project (a
        class, a window and a score; one clip when several tasks hold the same class and window),
        with `user_id`'s annotation of it, plus the annotations that belong to no clip (see
        recording_view.pair_events), each with the reviewer's comment.

        `task_path` is the annotation task being reviewed (the focus view of the Review tab), or
        None (the Soundscape tab, which has no task). The clips of that task have `clip_id` (the
        clip's index in the task, as `load_task` numbers them): they are the candidates being
        reviewed, and the other events are the backdrop. Each event from a clip has `task_id`,
        the task its annotation is saved under (the reviewed task if the clip is in it, else the
        first task that holds it); drawn events have none.
        """
        if not user_id:
            raise ProjectError("A user id is required to review a recording: annotations are recorded under it")
        filename = self.recording_filename(recording_id)
        try:
            info = recording_view.audio_info(filename)
        except recording_view.RecordingError as e:
            raise ProjectError(str(e)) from e
        reviewed = None if task_path is None else str(Path(task_path).resolve())
        clips = self._task_clips_by_recording().get(recording_id, [])
        # the reviewed task's clips first, so they are the ones that stand for a clip held by several tasks
        clips = sorted(clips, key=lambda c: str(Path(c["task_path"]).resolve()) != reviewed)
        predictions, source = [], {}
        for clip in clips:
            window = _clip_window(clip)
            if window in source:
                continue
            source[window] = len(predictions)
            predictions.append({"id": len(predictions), "class_name": clip["class_name"], "start_time": clip["start_time"],
                                "end_time": clip["end_time"], "score": clip["score"], "clip": clip})
        annotations = [
            {"id": i, "class_name": c, "start_time": s, "end_time": e, "low_freq": lo, "high_freq": hi,
             "label": TYPE_TO_LABEL[label_type]}
            for i, c, s, e, lo, hi, label_type in self.db.db.execute(
                """
                SELECT id, label, start_time, end_time, low_freq, high_freq, label_type
                FROM annotations WHERE recording_id = ? AND provenance = ?
                """,
                [recording_id, user_id],
            ).fetchall()
        ]
        comments = {
            _comment_key(c, s, e): text
            for c, s, e, text in self.db.db.execute(
                "SELECT label, start_time, end_time, comment FROM clip_comments WHERE recording_id = ? AND provenance = ?",
                [recording_id, user_id],
            ).fetchall()
        }
        events = recording_view.pair_events(predictions, annotations)
        for event in events:
            event["comment"] = comments.get(_comment_key(*event["comment_key"]), "")
            clip = None if event["prediction_id"] is None else predictions[event["prediction_id"]]["clip"]
            del event["prediction_id"]
            event["task_id"] = None if clip is None else clip["task_id"]
            in_reviewed_task = clip is not None and str(Path(clip["task_path"]).resolve()) == reviewed
            event["clip_id"] = clip["index"] if in_reviewed_task else None
        scores = [p["score"] for p in predictions]
        return {
            "recording": {"id": recording_id, "filename": filename, **info, "tile_seconds": recording_view.TILE_SECONDS},
            "events": events,
            "scores": {"min": min(scores, default=None), "max": max(scores, default=None)},
            "extra_classes": self.extra_classes(),
        }

    def extra_classes(self):
        """Classes of the project's annotations that are not model classes (created in the review
        workspace), sorted. They have no score column, so only annotations carry them."""
        rows = self.db.db.execute("SELECT DISTINCT label FROM annotations ORDER BY label").fetchall()
        return [label for (label,) in rows if label not in self.config["class_labels"]]

    def save_annotation(self, user_id, recording_id, item):
        """Create or update one of `user_id`'s annotations from the focus view; returns its id.

        `item`: annotation_id (None to create), drawn (True for an event the reviewer drew, which
        is no model prediction), task_id (the annotation task being reviewed, or None), class_name
        (any name: one that is not a project class labels sound the model has no score column for),
        start_time, end_time, low_freq, high_freq (both None or both set), label ('yes' | 'no' |
        'uncertain'). The comment of a drawn event is keyed by the annotation, so it moves along
        when the annotation's class or bounds change.
        """
        if not user_id:
            raise ProjectError("A user id is required to save annotations")
        if item["label"] not in LABEL_TO_TYPE:
            raise ProjectError(f"Unknown annotation '{item['label']}'")
        if not item["class_name"] or item["class_name"] != item["class_name"].strip():
            raise ProjectError("A class name must not be empty or start or end with spaces")
        if not item["start_time"] < item["end_time"]:
            raise ProjectError("An annotation must end after it starts")
        low, high = item["low_freq"], item["high_freq"]
        if (low is None) != (high is None) or (low is not None and not low < high):
            raise ProjectError("Frequency bounds need both a low and a higher high frequency, or neither")
        now = _utcnow()
        annotation_id = item["annotation_id"]
        if annotation_id is None:
            new_id = self.db.insert_annotation(
                recording_id=recording_id,
                offsets=[item["start_time"], item["end_time"]],
                label=item["class_name"],
                label_type=LABEL_TO_TYPE[item["label"]],
                provenance=user_id,
                handle_duplicates="allow",
                timestamp=now,
                task_id=item["task_id"],
                low_freq=low,
                high_freq=high,
            )
            self.db.commit()
            return new_id
        old = self._own_annotation(user_id, recording_id, annotation_id)
        self.db.db.execute(
            """
            UPDATE annotations
            SET label = ?, label_type = ?, start_time = ?, end_time = ?, low_freq = ?, high_freq = ?, timestamp = ?
            WHERE id = ?
            """,
            [item["class_name"], LABEL_TO_TYPE[item["label"]].value, item["start_time"], item["end_time"],
             low, high, now, annotation_id],
        )
        if item["drawn"]:
            self.db.db.execute(
                """
                UPDATE clip_comments SET label = ?, start_time = ?, end_time = ?
                WHERE recording_id = ? AND provenance = ? AND label = ?
                  AND abs(start_time - ?) < ? AND abs(end_time - ?) < ?
                """,
                [item["class_name"], item["start_time"], item["end_time"], recording_id, user_id, old["class_name"],
                 old["start_time"], TIME_EPSILON, old["end_time"], TIME_EPSILON],
            )
        self.db.commit()
        return annotation_id

    def delete_annotation(self, user_id, recording_id, annotation_id, drawn):
        """Remove one of `user_id`'s annotations (the event goes back to unreviewed if it is a
        model prediction). The comment of a drawn event goes with it."""
        old = self._own_annotation(user_id, recording_id, annotation_id)
        if drawn:
            self.set_comments(user_id, None, [{**{k: old[k] for k in ("class_name", "start_time", "end_time")},
                                               "recording_id": recording_id, "comment": ""}])
        self.db.remove_annotation(annotation_id)
        self.db.commit()

    def _own_annotation(self, user_id, recording_id, annotation_id):
        row = self.db.db.execute(
            "SELECT label, start_time, end_time FROM annotations WHERE id = ? AND recording_id = ? AND provenance = ?",
            [annotation_id, recording_id, user_id],
        ).fetchone()
        if row is None:
            raise ProjectError(f"Annotation {annotation_id} of recording {recording_id} is not one of {user_id}'s")
        return {"class_name": row[0], "start_time": row[1], "end_time": row[2]}

    # ------------------------------------------------------------------ annotations
    def set_annotations(self, user_id, task_id, items):
        """Write annotations as `user_id`. Each item: recording_id, start_time, end_time,
        class_name, annotation ('yes' | 'no' | 'uncertain' | '' to clear). The annotation's
        bounds are the item's start and end time, without frequency bounds.
        """
        if not user_id:
            raise ProjectError("A user id is required to save annotations")
        now = _utcnow()
        for item in items:
            self._remove_user_annotation(user_id, item)
            if item["annotation"] == "":
                continue
            if item["annotation"] not in LABEL_TO_TYPE:
                raise ProjectError(f"Unknown annotation '{item['annotation']}'")
            self.db.insert_annotation(
                recording_id=item["recording_id"],
                offsets=[item["start_time"], item["end_time"]],
                label=item["class_name"],
                label_type=LABEL_TO_TYPE[item["annotation"]],
                provenance=user_id,
                handle_duplicates="allow",
                timestamp=now,
                task_id=task_id,
                low_freq=None,
                high_freq=None,
            )
        self.db.commit()

    def set_comments(self, user_id, task_id, items):
        """Write comments as `user_id`. Each item: recording_id, start_time, end_time,
        class_name, comment ('' removes the comment). Works for clips without a label.
        """
        if not user_id:
            raise ProjectError("A user id is required to save comments")
        now = _utcnow()
        for item in items:
            self.db.db.execute(
                """
                DELETE FROM clip_comments
                WHERE recording_id = ? AND label = ? AND provenance = ?
                  AND abs(start_time - ?) < ? AND abs(end_time - ?) < ?
                """,
                [item["recording_id"], item["class_name"], user_id,
                 item["start_time"], TIME_EPSILON, item["end_time"], TIME_EPSILON],
            )
            if item["comment"] != "":
                self.db.db.execute(
                    "INSERT INTO clip_comments VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    [item["recording_id"], item["start_time"], item["end_time"],
                     item["class_name"], user_id, item["comment"], now, task_id],
                )
        self.db.commit()

    def _remove_user_annotation(self, user_id, item, *bounds):
        """Remove `user_id`'s annotation of the item's clip window and class. With `bounds`
        (low_freq, high_freq), only the annotation with those frequency bounds (None = none)."""
        frequency = ""
        if bounds:
            frequency = "AND low_freq IS NOT DISTINCT FROM ? AND high_freq IS NOT DISTINCT FROM ?"
        matches = self.db.db.execute(
            f"""
            SELECT id FROM annotations
            WHERE recording_id = ? AND label = ? AND provenance = ?
              AND abs(start_time - ?) < ? AND abs(end_time - ?) < ? {frequency}
            """,
            [item["recording_id"], item["class_name"], user_id,
             item["start_time"], TIME_EPSILON, item["end_time"], TIME_EPSILON, *bounds],
        ).fetchall()
        for (annotation_id,) in matches:
            self.db.remove_annotation(annotation_id)


def _comment_key(class_name, start, end):
    return (class_name, round(start / TIME_EPSILON), round(end / TIME_EPSILON))


def _parse_aware_datetime(value):
    """ISO date/datetime string (or None) -> timezone-aware datetime, UTC if no offset given."""
    if value is None:
        return None
    parsed = dt.datetime.fromisoformat(value)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)


def _regular_date_bins(unit, first, last):
    """(start, label) bins of '3days', 'month' or 'year' covering first..last (datetimes)."""
    first = first.astimezone(dt.timezone.utc)
    last = last.astimezone(dt.timezone.utc)
    bins = []
    if unit == "3days":
        start = first.replace(hour=0, minute=0, second=0, microsecond=0)
        while start <= last:
            bins.append((start, start.strftime("%Y-%m-%d")))
            start += dt.timedelta(days=3)
    elif unit == "month":
        year, month = first.year, first.month
        while (year, month) <= (last.year, last.month):
            bins.append((dt.datetime(year, month, 1, tzinfo=dt.timezone.utc), f"{year}-{month:02d}"))
            year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    elif unit == "year":
        for year in range(first.year, last.year + 1):
            bins.append((dt.datetime(year, 1, 1, tzinfo=dt.timezone.utc), str(year)))
    else:
        raise ProjectError(f"Unknown date binning unit '{unit}'")
    return bins


def _custom_date_bins(ranges):
    """(start, label) bins for user-defined inclusive date ranges.

    Recordings are assigned to the latest bin that starts before them, so each range is
    followed by a filler bin (OUTSIDE_RANGES_LABEL) that catches everything after its end;
    `create_annotation_task` drops those. Ranges must not overlap.
    """
    if not ranges:
        raise ProjectError("Add at least one date range")
    parsed = []
    for r in ranges:
        start = _parse_aware_datetime(r["start"])
        end = _parse_aware_datetime(r["end"]) + dt.timedelta(days=1)  # end date is inclusive
        if end <= start:
            raise ProjectError(f"Date range {r['start']} to {r['end']} ends before it starts")
        parsed.append((start, end, r.get("label") or f"{r['start']}_{r['end']}"))
    parsed.sort()
    bins = []
    for i, (start, end, label) in enumerate(parsed):
        if i > 0 and start < parsed[i - 1][1]:
            raise ProjectError("Date ranges must not overlap")
        bins.append((start, label))
        if i + 1 == len(parsed) or parsed[i + 1][0] > end:  # no filler between touching ranges
            bins.append((end, OUTSIDE_RANGES_LABEL))
    return bins
