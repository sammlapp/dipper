"""Tests for project_migrations: projects written by an older Dipper are brought up to date.

Run from the backend/ directory:
    uv run python -m unittest tests.test_project_migrations -v
"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

import project_migrations
from project_db import PROJECT_FORMAT_VERSION, Project, ProjectError, ProjectNeedsMigration
from tests import test_project_db
from tests.test_project_db import CLASSES, make_scores

FILES = [f"/aud/site1/{name}_2024010{i}_060000.wav" for i, name in enumerate("ABCD", start=1)]


def set_version(folder, version):
    path = Project.config_path(folder)
    config = json.loads(path.read_text(encoding="utf-8"))
    config["version"] = version
    path.write_text(json.dumps(config), encoding="utf-8")


def make_nan_clips(chunk_path, recording_ids, only_start=None):
    """Rewrite a chunk the way earlier versions wrote unreadable files: NaN scores."""
    table = pq.read_table(chunk_path)
    rows = np.isin(table["recording_id"].to_numpy(), recording_ids)
    if only_start is not None:
        rows &= table["start_time"].to_numpy() == only_start
    columns = {}
    for name in table.column_names:
        values = table[name].to_numpy(zero_copy_only=False).copy()
        if name in CLASSES:
            values[rows] = np.nan
        columns[name] = pa.array(values, type=table.schema.field(name).type)
    pq.write_table(pa.table(columns), chunk_path)


class ProjectMigrationsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.folder = self.tmp / "proj"
        project = Project.create(self.folder, "Test", {"model": "x"}, CLASSES)
        info = project.begin_ingest("site1")
        for i, filename in enumerate(FILES):
            project.ingest_batch(info["deployment_id"], [filename] * 2, [0.0, 3.0], [3.0, 6.0], make_scores(2, i))
        project.commit_ingest(info["deployment_id"])
        self.ids = {
            filename: recording_id
            for recording_id, filename in project.db.db.execute("SELECT id, filename FROM recordings").fetchall()
        }
        self.chunk = project.db.all_chunk_paths()[0].as_posix()
        # what an earlier version stored: file C unreadable (all clips NaN), file D's second clip too
        make_nan_clips(self.chunk, [self.ids[FILES[2]]])
        make_nan_clips(self.chunk, [self.ids[FILES[3]]], only_start=3.0)
        self.task_path = Path(
            project.create_annotation_task(test_project_db.ProjectTest.make_spec(None, classes=["a"], max_clips_per_bin=None))["task_path"]
        )
        project.close()
        set_version(self.folder, 1)

    def scored_files(self, project):
        return sorted(
            row[0] for row in project.db.db.execute(
                "SELECT filename FROM recordings WHERE score_chunk_path IS NOT NULL"
            ).fetchall()
        )

    def test_old_project_must_be_migrated_before_it_opens(self):
        with self.assertRaises(ProjectNeedsMigration) as raised:
            Project.open(self.folder)
        self.assertEqual(raised.exception.version, 1)

    def test_newer_project_is_refused(self):
        set_version(self.folder, PROJECT_FORMAT_VERSION + 1)
        with self.assertRaises(ProjectError):
            Project.open(self.folder)
        with self.assertRaises(ProjectError):
            project_migrations.describe(self.folder)

    def test_current_project_needs_nothing(self):
        set_version(self.folder, PROJECT_FORMAT_VERSION)
        self.assertIsNone(project_migrations.describe(self.folder))
        self.assertEqual(project_migrations.migrate(self.folder), [])

    def test_describe_is_static_and_changes_nothing(self):
        before = Path(self.chunk).read_bytes()
        info = project_migrations.describe(self.folder)
        self.assertEqual((info["from_version"], info["to_version"]), (1, PROJECT_FORMAT_VERSION))
        self.assertEqual(len(info["steps"]), 1)
        self.assertIn("NaN", info["steps"][0]["description"])
        self.assertEqual(Path(self.chunk).read_bytes(), before)
        with self.assertRaises(ProjectNeedsMigration):
            Project.open(self.folder)

    def test_migrate_removes_nan_clips_tasks_and_unscores_empty_recordings(self):
        (done,) = project_migrations.migrate(self.folder)
        self.assertEqual(
            done["result"],
            {"nan_clips_removed": 3, "recordings_to_rescore": 1, "tasks_cleaned": 1, "tasks_removed": []},
        )
        table = pq.read_table(self.chunk)
        for name in CLASSES:
            self.assertFalse(np.isnan(table[name].to_numpy(zero_copy_only=False)).any())
        self.assertEqual(table.num_rows, 8 - 3)

        project = Project.open(self.folder)  # opens now
        self.addCleanup(project.close)
        # C has no valid clip, so inference will score it again; D keeps its first clip
        self.assertEqual(self.scored_files(project), sorted([FILES[0], FILES[1], FILES[3]]))
        task = json.loads(self.task_path.read_text(encoding="utf-8"))
        self.assertNotIn("NaN", self.task_path.read_text(encoding="utf-8"))
        self.assertEqual(len(task["clips"]), 5)
        # the queries that failed with NaN scores work
        project.species_detail("a", 0.5)
        self.assertTrue(np.isfinite(project.species_summary(0.5)["species"][0]["top_score"]))
        project.list_tasks("u")

    def test_migrate_can_be_repeated_after_an_interruption(self):
        project_migrations.migrate(self.folder)
        set_version(self.folder, 1)  # as if the run stopped before writing the new version
        (done,) = project_migrations.migrate(self.folder)
        self.assertEqual(done["result"]["nan_clips_removed"], 0)
        project = Project.open(self.folder)
        self.addCleanup(project.close)
        self.assertEqual(self.scored_files(project), sorted([FILES[0], FILES[1], FILES[3]]))

    def test_a_task_of_only_nan_clips_is_removed(self):
        data = json.loads(self.task_path.read_text(encoding="utf-8"))
        data["clips"] = [c for c in data["clips"] if c["score"] != c["score"]]  # NaN != NaN
        self.task_path.write_text(json.dumps(data), encoding="utf-8")
        (done,) = project_migrations.migrate(self.folder)
        self.assertEqual(done["result"]["tasks_removed"], ["S"])
        self.assertFalse(self.task_path.exists())


if __name__ == "__main__":
    unittest.main()
