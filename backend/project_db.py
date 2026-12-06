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

import label_export
import label_import
import recording_view
import score_import
import site_metadata
import task_export
from scripts.filepath_grouping import parse_recording_datetime

logger = logging.getLogger(__name__)

PROJECT_FILENAME = "project.dipper"
DB_DIRNAME = "db"
TASKS_DIRNAME = "annotation_tasks"
JOBS_DIRNAME = "inference_jobs"
PROJECT_FORMAT_VERSION = 1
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


def _clip_key(clip):
    return (
        clip["recording_id"], clip["class_name"],
        round(clip["start_time"] / TIME_EPSILON), round(clip["end_time"] / TIME_EPSILON),
    )


def _clip_labels(task, annotation_rows):
    """The label of each clip of `task` that has an annotation, keyed like `_task_progress`'s labels.

    `annotation_rows`: (id, recording_id, label, start_time, end_time, label_type) of one reviewer.
    An annotation belongs to a clip like it belongs to a detection (recording_view.pair_events):
    the clip of the same class it overlaps most. So a clip stays labeled when the Soundscape view
    moves the annotation's bounds, and the clip window the grid writes matches its clip exactly.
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
    labels = {}
    for rid, clips in clips_of.items():
        for event in recording_view.pair_events(clips, annotations_of.get(rid, [])):
            if event["detection_id"] is not None and event["label"] != "":
                labels[_clip_key(task["clips"][event["detection_id"]])] = event["label"]
    return labels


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
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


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
        with open(path) as f:
            config = json.load(f)
        if config["version"] != PROJECT_FORMAT_VERSION:
            raise ProjectError(
                f"Unsupported project version {config['version']} (expected {PROJECT_FORMAT_VERSION})"
            )
        config.setdefault("description", "")  # projects created before the description existed
        for sub in (TASKS_DIRNAME, JOBS_DIRNAME):
            (folder / sub).mkdir(exist_ok=True)
        try:
            db = ParquetScoresDB.create(str(folder / DB_DIRNAME), class_labels=config["class_labels"])
        except duckdb.IOException as e:
            if "lock" not in str(e).lower():
                raise
            raise ProjectError(
                f"The project database in {folder} is in use by another Dipper process. "
                "Close the other Dipper window (or backend) that has this project open."
            ) from e
        project = cls(folder, config, db)
        project._relocate_score_chunks()
        return project

    def close(self):
        self._executor.submit(self.db.commit).result()
        self._executor.submit(self.db.db.close).result()
        self._executor.shutdown(wait=True)

    async def run(self, fn, *args, **kwargs):
        """Run a (synchronous) method on the project's database thread."""
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._executor, lambda: fn(*args, **kwargs))

    def _relocate_score_chunks(self):
        """Point `recordings.score_chunk_path` at this folder's scores/ directory.

        The database stores absolute chunk paths, which break when a project folder is moved
        or copied. Chunks always live in db/scores/, so rewrite any path that differs.
        """
        scores_dir = Path(self.db.scores_dir.as_posix())
        rows = self.db.db.execute(
            "SELECT DISTINCT score_chunk_path FROM recordings WHERE score_chunk_path IS NOT NULL"
        ).fetchall()
        for (old_path,) in rows:
            new_path = (scores_dir / Path(old_path).name).as_posix()
            if new_path != old_path:
                logger.info(f"Relocating score chunk {old_path} -> {new_path}")
                self.db.db.execute(
                    "UPDATE recordings SET score_chunk_path = ? WHERE score_chunk_path = ?",
                    [new_path, old_path],
                )
        self.db.commit()

    # ------------------------------------------------------------------ score ingest
    def begin_ingest(self, deployment_name, latitude=None, longitude=None):
        """Register a deployment; returns its id and the files that already have scores."""
        if not deployment_name:
            raise ProjectError("A deployment name is required")
        deployment_id = self.db.insert_deployment(
            name=deployment_name,
            project=DB_PROJECT_NAME,
            latitude=latitude,
            longitude=longitude,
        )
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
                "yes": by_type.get("yes", 0),
                "no": by_type.get("no", 0),
                "uncertain": by_type.get("uncertain", 0),
                "top_classes": [{"class_name": c, "count": n} for c, n in annotated_classes],
            },
            "tasks": self.list_tasks(user_id),
        }

    # ------------------------------------------------------------------ project page: species
    def set_description(self, text):
        """Store the project's free-text description (shown and edited on the Project page)."""
        self.config["description"] = text
        _write_json(self.config_path(self.folder), self.config)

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
        rows = self.db.db.execute(
            "SELECT DISTINCT score_chunk_path FROM recordings WHERE score_chunk_path IS NOT NULL ORDER BY 1"
        ).fetchall()
        return [row[0] for row in rows]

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

    def read_site_metadata(self, csv_path):
        """Columns (with inferred types) and row count of a site metadata CSV."""
        table = site_metadata.read_table(csv_path)
        return {"n_rows": len(table), "columns": site_metadata.column_summaries(table)}

    def preview_site_metadata(self, csv_path, name_column):
        """How the file's deployment names match the project's (see `site_metadata.match_deployments`)."""
        table = site_metadata.read_table(csv_path)
        names = [row[0] for row in self.db.db.execute("SELECT name FROM deployments").fetchall()]
        return site_metadata.match_deployments(table, name_column, names)

    def import_site_metadata(self, csv_path, name_column, latitude_column, longitude_column, columns):
        """Store a site metadata CSV in the deployments table, matching rows by deployment name.

        `latitude_column` / `longitude_column` (either may be None) fill the deployments'
        coordinates; `columns` are further columns to keep, each stored under a database
        column name from `site_metadata.database_column_name`. These columns can then be used
        to group deployments in annotation tasks. Rows of deployments that are not in the
        project are ignored. Empty cells clear the stored value.
        """
        table = site_metadata.read_table(csv_path)
        names = [row[0] for row in self.db.db.execute("SELECT name FROM deployments").fetchall()]
        matches = site_metadata.match_deployments(table, name_column, names)
        if not matches["matched"]:
            raise ProjectError("None of the file's deployment names match a deployment in the project")

        values = {}  # database column -> list of values in table row order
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

        for db_name, python_type in new_types.items():
            self.db.add_extra_table_column("deployments", db_name, python_type)
        name_values = site_metadata.cells(table, name_column)
        matched = set(matches["matched"])
        for i, deployment in enumerate(name_values):
            if deployment not in matched:
                continue
            assignments = ", ".join(f"{quote_sql_identifier(c)} = ?" for c in values)
            if assignments:
                self.db.db.execute(
                    f"UPDATE deployments SET {assignments} WHERE name = ?",
                    [values[c][i] for c in values] + [deployment],
                )
        self.db.commit()
        # see Project.create: DuckDB cannot replay ALTER TABLE ... ADD COLUMN from its write-ahead log
        self.db.db.execute("CHECKPOINT")
        return {"updated": len(matched), "ignored": len(matches["file_only"]), "columns": self.site_columns()}

    # ------------------------------------------------------------------ annotation tasks
    @property
    def tasks_dir(self):
        return self.folder / TASKS_DIRNAME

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
        if spec["selection"] not in SELECTION_MODES:
            raise ProjectError(f"selection must be one of {SELECTION_MODES}")
        date_bins = self._date_bins_argument(spec["date_bins"])
        if spec["selection"] == "all" and spec["min_score"] is None:
            raise ProjectError("Selecting all detections needs a minimum score")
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
        with open(task_path) as f:
            task = json.load(f)
        if task["version"] != TASK_FORMAT_VERSION:
            raise ProjectError(
                f"Unsupported annotation task version {task['version']} (expected {TASK_FORMAT_VERSION})"
            )
        return task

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
        if not user_id:
            raise ProjectError("A user id is required to show annotation progress")
        tasks = []
        for path in sorted(self.tasks_dir.glob("*.json")):
            task = self._read_task(path)
            rows = self.db.db.execute(
                "SELECT id, recording_id, label, start_time, end_time, label_type FROM annotations "
                "WHERE provenance = ? AND task_id = ?",
                [user_id, task["task_id"]],
            ).fetchall()
            labels = _clip_labels(task, rows)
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
        return tasks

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

    def export_annotation_task(self, task_path, output_dir, padding):
        """Write a task as a portable package (see task_export.py) that another reviewer can
        annotate without this project or its audio: the task's review settings, audio excerpts
        of `padding` seconds around each clip, and an annotations.csv to fill in."""
        task = self._read_task(task_path)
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
            return task_export.export_package(task, filenames, output_dir, padding)
        except task_export.PackageError as e:
            raise ProjectError(str(e)) from e

    def export_annotations(self, output_path, task_path):
        """Write annotations and comments as a CSV (see label_export.py) that the Import view reads back.

        `task_path` None: everything in the project, from every reviewer. A task path: the
        annotations and comments saved for that task (those carry its task id; annotations
        imported from a table or another project do not belong to any task). Returns the
        counts and the path.
        """
        scope, params = "", []
        if task_path is not None:
            scope, params = "WHERE x.task_id = ?", [self._read_task(task_path)["task_id"]]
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
            SELECT x.recording_id, r.filename AS file, x.start_time, x.end_time, x.label AS class,
                   x.provenance AS user_id, x.comment, x.timestamp, x.task_id
            FROM clip_comments x JOIN recordings r ON r.id = x.recording_id {scope}
            """,
            params,
        ).fetchdf()
        table = label_export.build_table(annotations, comments, TIME_EPSILON)
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        table.to_csv(output_path, index=False)
        return {
            "path": str(output_path), "rows": len(table),
            "annotations": int((table["annotation"] != "").sum()), "comments": int((table["comment"] != "").sum()),
            "users": sorted(table["user_id"].unique()),
        }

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
        deployment is left as it is: hoplite's insert_deployment would overwrite its coordinates."""
        row = self.db.db.execute("SELECT id FROM deployments WHERE name = ?", [name]).fetchone()
        if row is not None:
            return row[0]
        return self.db.insert_deployment(name=name, project=DB_PROJECT_NAME, latitude=latitude, longitude=longitude)

    # ------------------------------------------------------------------ importing scores and detections
    def describe_score_source(self, request):
        """What a score import source holds (see `score_import.describe_source`), before it is set up."""
        try:
            return score_import.describe_source(request, self.folder)
        except label_import.ImportRequestError as e:
            raise ProjectError(str(e)) from e

    def preview_score_import(self, spec):
        """What importing scores or detections would do (see `score_import.plan_score_import`)."""
        try:
            spec = score_import.ScoreImportSpec.from_dict(spec)
            with score_import.open_source(spec, self.folder) as source:
                return self._plan_score_import(spec, source).summary()
        except label_import.ImportRequestError as e:
            raise ProjectError(str(e)) from e

    def import_scores(self, spec):
        """Import scores or detections from another project or a table (see `score_import`).

        Recordings are matched to this project's by full path; those it lacks are created (when
        the spec allows) with the deployment the source gives. Recordings that already have
        scores keep them. Detections already in the project are updated with the imported score.
        """
        try:
            spec = score_import.ScoreImportSpec.from_dict(spec)
            with score_import.open_source(spec, self.folder) as source:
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

    def _plan_score_import(self, spec, source):
        recordings = self.db.db.execute(
            "SELECT filename, id, deployment_id, score_chunk_path IS NOT NULL FROM recordings"
        ).fetchall()
        return score_import.plan_score_import(spec, source, recordings, self.config["class_labels"])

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
        else:
            key = ["recording_id", "start_time", "end_time", "class_name"]
            for batch in source.iter_detections():
                batch = batch[batch["path"].isin(ids) & batch["class_name"].isin(plan.class_mapping)]
                table = pd.DataFrame({
                    "recording_id": [ids[p][0] for p in batch["path"]],
                    "start_time": batch["start_time"].to_numpy(dtype=float),
                    "end_time": batch["end_time"].to_numpy(dtype=float),
                    "class_name": batch["class_name"].map(plan.class_mapping).to_numpy(),
                    "score": batch["score"].to_numpy(dtype=float),
                }).drop_duplicates(subset=key, keep="last")
                self.db.db.register("import_detections", table)
                try:
                    self.db.db.execute(
                        f"""
                        INSERT INTO detections ({", ".join(key)}, score) SELECT {", ".join(key)}, score FROM import_detections
                        ON CONFLICT ({", ".join(key)}) DO UPDATE SET score = excluded.score
                        """
                    )
                finally:
                    self.db.db.unregister("import_detections")
                written += len(table)
        self.db.commit()
        return {
            "written": written, "recordings_created": len(plan.new_recordings),
            "deployments": sorted(deployments), "recordings_already_scored": len(plan.already_scored),
        }

    # ------------------------------------------------------------------ recordings (Soundscape view)
    def create_detections(self, threshold):
        """Add a detection for every score at or above `threshold` (any class) to the detections
        table; scores already turned into detections keep one row with the updated score. The
        Soundscape view shows every detection, so a low threshold keeps more to look at and
        lets the reviewer choose their own threshold per class."""
        added = self.db.add_detections_from_threshold(threshold)
        self.db.commit()
        return {"detections": len(added), "total": self.db.count_detections()}

    def list_recordings(self, user_id, deployment_id, offset, limit):
        """Recordings that have detections, with the number of detections and of `user_id`'s
        annotations: one page of `limit` from `offset`, in deployment / time order."""
        where = "WHERE EXISTS (SELECT 1 FROM detections x WHERE x.recording_id = r.id)"
        params = []
        if deployment_id is not None:
            where += " AND r.deployment_id = ?"
            params.append(deployment_id)
        (total,) = self.db.db.execute(f"SELECT COUNT(*) FROM recordings r {where}", params).fetchone()
        rows = self.db.db.execute(
            f"""
            SELECT r.id, r.filename, r.datetime, d.name,
                   (SELECT COUNT(*) FROM detections x WHERE x.recording_id = r.id),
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
                    "deployment": deployment, "detections": n_detections, "annotations": n_annotations,
                }
                for rid, filename, when, deployment, n_detections, n_annotations in rows
            ],
        }

    def recording_filename(self, recording_id):
        row = self.db.db.execute("SELECT filename FROM recordings WHERE id = ?", [recording_id]).fetchone()
        if row is None:
            raise ProjectError(f"Recording {recording_id} is not in the project database")
        return row[0]

    def recording_events(self, recording_id, user_id, task_path):
        """What the Soundscape view shows for one recording: its audio properties and its events
        (every detection, with `user_id`'s annotation of it, plus the annotations that belong to
        no detection; see recording_view.pair_events), each with the reviewer's comment.

        With `task_path` (the focus view of an annotation task), the task's clips of this
        recording are the candidates being reviewed, shown among the detections: an event has
        `clip_id` (the clip's index in the task, as `load_task` numbers them) if it is a
        candidate. A candidate that is not in the detections table (its score is below the
        detection threshold) is an event with `model_class` and `score` but no `detection_id`."""
        if not user_id:
            raise ProjectError("A user id is required to review a recording: annotations are recorded under it")
        filename = self.recording_filename(recording_id)
        try:
            info = recording_view.audio_info(filename)
        except recording_view.RecordingError as e:
            raise ProjectError(str(e)) from e
        detections = [
            {"id": i, "class_name": c, "start_time": s, "end_time": e, "score": score}
            for i, c, s, e, score in self.db.db.execute(
                "SELECT id, class_name, start_time, end_time, score FROM detections WHERE recording_id = ?",
                [recording_id],
            ).fetchall()
        ]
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
        clip_of, absent = {}, set()  # detection key -> clip id; keys of candidates that are not detections
        if task_path is not None:
            by_window = {(d["class_name"], round(d["start_time"] / TIME_EPSILON), round(d["end_time"] / TIME_EPSILON)): d
                         for d in detections}
            for i, clip in enumerate(self._read_task(task_path)["clips"]):
                if clip["recording_id"] != recording_id:
                    continue
                stored = by_window.get((clip["class_name"], round(clip["start_time"] / TIME_EPSILON),
                                        round(clip["end_time"] / TIME_EPSILON)))
                if stored is not None:
                    clip_of[stored["id"]] = i
                    continue
                key = f"clip{i}"
                absent.add(key)
                clip_of[key] = i
                detections.append({"id": key, "class_name": clip["class_name"], "start_time": clip["start_time"],
                                   "end_time": clip["end_time"], "score": clip["score"]})
        events = recording_view.pair_events(detections, annotations)
        for event in events:
            event["comment"] = comments.get(_comment_key(*event["comment_key"]), "")
            event["clip_id"] = clip_of.get(event["detection_id"])
            if event["detection_id"] in absent:
                event["detection_id"] = None
        scores = [d["score"] for d in detections]
        return {
            "recording": {"id": recording_id, "filename": filename, **info, "tile_seconds": recording_view.TILE_SECONDS},
            "events": events,
            "scores": {"min": min(scores, default=None), "max": max(scores, default=None)},
        }

    def save_annotation(self, user_id, recording_id, item):
        """Create or update one of `user_id`'s annotations from the Soundscape view; returns its id.

        `item`: annotation_id (None to create), drawn (True for an event the reviewer drew, which
        is no model prediction), task_id (the annotation task being reviewed, or None), class_name,
        start_time, end_time, low_freq, high_freq (both None or both set), label ('yes' | 'no' |
        'uncertain'). The comment of a drawn event is keyed by the annotation, so it moves along
        when the annotation's class or bounds change.
        """
        if not user_id:
            raise ProjectError("A user id is required to save annotations")
        if item["label"] not in LABEL_TO_TYPE:
            raise ProjectError(f"Unknown annotation '{item['label']}'")
        if item["class_name"] not in self.config["class_labels"]:
            raise ProjectError(f"'{item['class_name']}' is not a class of this project")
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
