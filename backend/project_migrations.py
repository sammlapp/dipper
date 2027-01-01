"""Bringing projects written by an older Dipper up to the current project format.

`project.dipper` holds the project's format `version`. `Project.open` only opens projects at
`project_db.PROJECT_FORMAT_VERSION`; an older project raises `ProjectNeedsMigration`, the app
shows `describe` to the user and, once they confirm, `migrate` runs every step between the
project's version and the current one, then the project opens normally.

**Changing the project format** (tables, columns, Parquet layout, `project.dipper`, or the
invariants the code relies on): bump `PROJECT_FORMAT_VERSION` in `project_db.py` and append a
`Migration` to `MIGRATIONS` here. Steps must

  * be idempotent and write the new version last (`migrate` does that, after the step), so a
    run that is interrupted can simply be repeated;
  * never lose user data (annotations, comments, tasks' clips except the ones the step exists
    to remove);
  * work on the project folder directly: the project is not open while they run (DuckDB allows
    one read-write connection), so they get the database opened by `migrate`.

A step's `description` (words for the user) is shown by the app's confirmation dialog before the
step runs, so it must not need a scan of the data: the project can be huge and the dialog has
to appear at once. What a step did is reported in the result of `apply`. A step can take
minutes or hours on a large project, so it logs its progress. Tests: `tests/test_project_migrations.py`.
"""

import json
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np

from project_db import (
    PROJECT_FORMAT_VERSION,
    TASKS_DIRNAME,
    ProjectError,
    Project,
    _write_json,
    open_database,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Migration:
    from_version: int
    description: str  # what the step does, in words for the user (see above)
    apply: Callable  # (folder, config, db) -> dict: changes the project, returns what it changed

    @property
    def to_version(self):
        return self.from_version + 1


# ---------------------------------------------------------------------- 1 -> 2: no NaN scores
def _nan_clip_mask(chunk_path, class_labels):
    """(pyarrow table of the chunk's recording ids, boolean array: clips with a NaN score)."""
    import pyarrow.parquet as pq

    chunk = pq.ParquetFile(chunk_path)
    recording_ids = chunk.read(columns=["recording_id"]).column(0).to_numpy()
    nan_clips = np.zeros(len(recording_ids), dtype=bool)
    for label in class_labels:  # one class column at a time: a chunk can hold thousands of classes
        nan_clips |= np.isnan(chunk.read(columns=[label]).column(0).to_numpy(zero_copy_only=False))
    return recording_ids, nan_clips


def _task_files(folder):
    return sorted((Path(folder) / TASKS_DIRNAME).glob("*.json"))


def _is_nan(value):
    return isinstance(value, float) and np.isnan(value)


def _recordings_without_clips(recording_ids, nan_clips):
    """Ids of the recordings all of whose clips are NaN (they have nothing left to score)."""
    all_nan = {}
    for recording_id, is_nan in zip(recording_ids.tolist(), nan_clips.tolist()):
        all_nan[recording_id] = all_nan.get(recording_id, True) and is_nan
    return [recording_id for recording_id, gone in all_nan.items() if gone]


def _v1_task_clips(folder):
    """{task file: number of clips with a NaN score} for the tasks that have some."""
    affected = {}
    for path in _task_files(folder):
        with open(path, encoding="utf-8") as f:
            task = json.load(f)
        n = sum(_is_nan(clip["score"]) for clip in task["clips"])
        if n:
            affected[path] = n
    return affected


def _v1_apply(folder, config, db):
    import pyarrow.parquet as pq

    nan_clips_removed = 0
    recordings_to_rescore = 0
    chunk_paths = db.all_chunk_paths()
    for i, chunk_path in enumerate(chunk_paths):
        logger.info(f"Checking score chunk {i + 1} of {len(chunk_paths)}")
        recording_ids, nan_clips = _nan_clip_mask(chunk_path.as_posix(), config["class_labels"])
        if not nan_clips.any():
            continue
        # The database first: a recording without a valid clip no longer has scores, so
        # inference scores it again. A repeated run (after an interruption) finds the
        # chunk's NaN clips again and repeats this harmless update.
        unscored = _recordings_without_clips(recording_ids, nan_clips)
        if unscored:
            placeholders = ", ".join("?" * len(unscored))
            db.db.execute(
                f"UPDATE recordings SET score_chunk_path = NULL WHERE id IN ({placeholders})", unscored
            )
            db.commit()
        table = pq.read_table(chunk_path.as_posix())
        kept = table.filter(~nan_clips)
        if kept.num_rows:
            tmp_path = chunk_path.with_suffix(".parquet.tmp")
            pq.write_table(kept, tmp_path.as_posix())
            tmp_path.replace(chunk_path)
        else:
            chunk_path.unlink()
        nan_clips_removed += int(nan_clips.sum())
        recordings_to_rescore += len(unscored)

    tasks_changed = 0
    tasks_removed = []
    for path, _ in _v1_task_clips(folder).items():
        with open(path, encoding="utf-8") as f:
            task = json.load(f)
        task["clips"] = [clip for clip in task["clips"] if not _is_nan(clip["score"])]
        if task["clips"]:
            _write_json(path, task)
            tasks_changed += 1
        else:  # a task made of clips that could not be scored; its annotations (none possible to keep) stay in the database
            path.unlink()
            tasks_removed.append(task["name"])
    return {
        "nan_clips_removed": nan_clips_removed,
        "recordings_to_rescore": recordings_to_rescore,
        "tasks_cleaned": tasks_changed,
        "tasks_removed": tasks_removed,
    }


MIGRATIONS = [
    Migration(
        from_version=1,
        description=(
            "Remove scores of clips that could not be read (stored as NaN by earlier runs, they broke the "
            "Insights page and annotation tasks), and the same clips from annotation tasks. Audio files "
            "without any valid clip are scored again the next time you run the model on them."
        ),
        apply=_v1_apply,
    ),
]


# ---------------------------------------------------------------------- running them
def _read_config(folder):
    path = Project.config_path(folder)
    if not path.exists():
        raise ProjectError(f"{folder} is not a Dipper project (no project.dipper)")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def pending_migrations(config):
    """The steps that bring a project with `config` (its project.dipper) to the current version."""
    version = config["version"]
    if version > PROJECT_FORMAT_VERSION:
        raise ProjectError(
            f"This project was made by a newer Dipper (format version {version}, this Dipper reads "
            f"{PROJECT_FORMAT_VERSION}). Update Dipper to open it."
        )
    steps = [m for m in MIGRATIONS if m.from_version >= version]
    assert [m.from_version for m in steps] == list(range(version, PROJECT_FORMAT_VERSION)), (
        "MIGRATIONS must have one step for every format version"
    )
    return steps


def describe(folder):
    """What migrating the project in `folder` would do: None when it is up to date, else
    {from_version, to_version, steps: [{description}]}. Reads only project.dipper."""
    config = _read_config(folder)
    steps = pending_migrations(config)
    if not steps:
        return None
    return {
        "from_version": config["version"],
        "to_version": PROJECT_FORMAT_VERSION,
        "steps": [{"description": m.description} for m in steps],
    }


def migrate(folder):
    """Bring the project in `folder` (which must not be open) up to the current format version.

    Returns [{description, result}] for the steps that ran. Each step is followed by writing its
    version to project.dipper, so a failure leaves a project that is valid at the last finished
    step and can be migrated again.
    """
    config = _read_config(folder)
    steps = pending_migrations(config)
    db = open_database(folder, config["class_labels"]) if steps else None
    done = []
    try:
        for m in steps:
            logger.info(f"Migrating project {folder} from format version {m.from_version}: {m.description}")
            result = m.apply(folder, config, db)
            db.db.execute("CHECKPOINT")
            config["version"] = m.to_version
            _write_json(Project.config_path(folder), config)
            done.append({"description": m.description, "result": result})
            logger.info(f"Migrated to format version {m.to_version}: {result}")
    finally:
        if db is not None:
            db.db.close()
    return done
