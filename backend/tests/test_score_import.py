"""Tests for importing scores and annotations (score_import.py, Project.import_scores).

Run from the backend/ directory:
    uv run python -m unittest tests.test_score_import -v
"""

import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

from project_db import Project, ProjectError
from tests.test_project_db import CLASSES, make_scores

NAME = "20240101_060000.wav"


def spec(**overrides):
    base = dict(
        source_kind="table", source_path=None, data="scores", class_map={}, audio_root=None, path_replace=None,
        create_missing=True, deployment="imported", grouping=None, tasks=False,
    )
    base.update(overrides)
    return base


class ScoreImportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.audio = self.tmp / "audio"
        self.project = Project.create(self.tmp / "target", "Target", {"model": "x"}, CLASSES)
        self.addCleanup(self.project.close)

    def wide(self, files, name="scores.csv", classes=CLASSES, seed=1):
        n = len(files)
        frame = pd.DataFrame(make_scores(n, seed).astype(np.float32), columns=CLASSES)[classes]
        frame.insert(0, "end_time", [3.0] * n)
        frame.insert(0, "start_time", [0.0] * n)
        frame.insert(0, "file", files)
        path = self.tmp / name
        frame.to_csv(path, index=False)
        return str(path), frame

    def scores_of(self, project=None):
        project = project or self.project
        return project.db.db.execute(
            "SELECT r.filename, d.name, r.score_chunk_path IS NOT NULL FROM recordings r "
            "JOIN deployments d ON d.id = r.deployment_id ORDER BY 1"
        ).fetchall()

    def stored_scores(self):
        """(filename, start_time, a, b, c) of every scored window of the target, in file / time order."""
        rows = []
        for filename, rid, chunk in self.project.db.db.execute(
            "SELECT filename, id, score_chunk_path FROM recordings WHERE score_chunk_path IS NOT NULL ORDER BY 1"
        ).fetchall():
            rows += [(filename, *r) for r in self.project.db.db.execute(
                "SELECT start_time, a, b, c FROM read_parquet(?) WHERE recording_id = ? ORDER BY start_time", [(self.project.db.scores_dir / chunk).as_posix(), rid]
            ).fetchall()]
        return rows

    # ---------------------------------------------------------------- tables
    def test_legacy_wide_csv_scores_are_matched_by_relative_path(self):
        path, frame = self.wide([f"site1/{NAME}", f"site2/{NAME}"])
        s = spec(source_path=path, audio_root=str(self.audio))
        preview = self.project.preview_score_import(s)
        self.assertTrue(preview["ok"], preview["errors"])
        self.assertEqual(preview["recordings"]["to_create"], 2)
        result = self.project.import_scores(s)
        self.assertEqual(result["written"], 2)
        self.assertEqual(
            [r[0] for r in self.scores_of()], [str(self.audio / "site1" / NAME), str(self.audio / "site2" / NAME)]
        )
        np.testing.assert_allclose([row[2:] for row in self.stored_scores()], frame[CLASSES].to_numpy(), atol=1e-3)

    def test_table_with_absolute_paths_from_another_audio_root(self):
        old = "/old/machine/audio"
        path, _ = self.wide([f"{old}/site1/{NAME}"])
        s = spec(source_path=path, path_replace=[old, str(self.audio)])
        self.project.import_scores(s)
        self.assertEqual([r[0] for r in self.scores_of()], [str(self.audio / "site1" / NAME)])

    def test_existing_scored_recordings_are_left_alone(self):
        path, _ = self.wide([f"site1/{NAME}"])
        s = spec(source_path=path, audio_root=str(self.audio))
        self.project.import_scores(s)
        again = self.project.import_scores(s)
        self.assertEqual(again["written"], 0)
        self.assertEqual(again["recordings_already_scored"], 1)

    def test_relative_files_need_an_audio_root(self):
        path, _ = self.wide([f"site1/{NAME}"])
        self.assertFalse(self.project.preview_score_import(spec(source_path=path))["ok"])

    def test_scores_need_every_project_class_and_no_gaps(self):
        path, _ = self.wide([f"site1/{NAME}"], classes=["a", "b"])
        preview = self.project.preview_score_import(spec(source_path=path, audio_root=str(self.audio)))
        self.assertEqual(preview["problems"]["classes_without_scores"], ["c"])
        sparse = self.tmp / "sparse.csv"
        pd.DataFrame({"file": ["x/y.wav"], "start_time": [0.0], "end_time": [3.0], "a": [0.9], "b": [np.nan], "c": [np.nan]}).to_csv(sparse, index=False)
        preview = self.project.preview_score_import(spec(source_path=str(sparse), audio_root=str(self.audio)))
        self.assertFalse(preview["ok"])
        self.assertIn("empty", " ".join(preview["errors"]))

    def test_sources_are_described(self):
        path, _ = self.wide([f"site1/{NAME}", f"site2/{NAME}"])
        info = self.project.describe_score_source(dict(source_kind="table", source_path=path))
        self.assertEqual((info["n_rows"], info["n_files"], info["classes"], info["empty_cells"], info["first_file"]),
                         (2, 2, 3, 0, f"site1/{NAME}"))
        source, _ = self.make_source()
        info = self.project.describe_score_source(dict(source_kind="project", source_path=source))
        self.assertEqual((info["scores"]["windows"], info["scores"]["classes"], info["annotations"]["count"]), (2, 3, 0))
        self.assertEqual(info["first_file"], str(self.audio / "siteA" / NAME))
        preview = self.project.preview_score_import(spec(source_kind="project", source_path=source, deployment=None))
        self.assertEqual(preview["example"], [str(self.audio / "siteA" / NAME)] * 2)

    def test_request_combinations_are_checked(self):
        for bad in (dict(data="detections"), dict(data="annotations"), dict(deployment="a", grouping="parent_folder")):
            with self.assertRaises(ProjectError):
                self.project.preview_score_import(spec(source_path="x.csv", **bad))
        with self.assertRaises(ProjectError):  # a project source brings its own deployments
            self.project.preview_score_import(spec(source_kind="project", source_path="x", deployment="a"))

    # ---------------------------------------------------------------- projects
    def make_source(self, name="source", moved_from=None):
        source = Project.create(self.tmp / name, "Source", {"model": "x"}, CLASSES)
        info = source.begin_ingest("siteA", latitude=1.5, longitude=2.5)
        files = [str(self.audio / "siteA" / NAME)] * 2
        scores = np.array([[0.9, 0.1, 0.1], [0.2, 0.8, 0.1]], dtype=np.float16)
        source.ingest_batch(info["deployment_id"], files, [0.0, 3.0], [3.0, 6.0], scores)
        source.commit_ingest(info["deployment_id"])
        source.close()
        return str(self.tmp / name), scores

    def test_scores_from_another_project(self):
        source, scores = self.make_source()
        result = self.project.import_scores(spec(source_kind="project", source_path=source, deployment=None))
        self.assertEqual(result["written"], 2)
        self.assertEqual(result["deployments"], ["siteA"])
        self.assertEqual(
            self.project.db.db.execute("SELECT latitude, longitude FROM deployments WHERE name = 'siteA'").fetchone(), (1.5, 2.5)
        )
        np.testing.assert_allclose([row[2:] for row in self.stored_scores()], scores.astype(float), atol=1e-3)
        again = self.project.import_scores(spec(source_kind="project", source_path=source, deployment=None))
        self.assertEqual((again["written"], again["recordings_already_scored"]), (0, 1))

    def test_project_source_with_moved_audio_matches_recordings(self):
        source, _ = self.make_source()
        # the target already knows the recording, under the audio's new location
        new_audio = self.tmp / "moved"
        info = self.project.begin_ingest("existing")
        self.project.db.insert_recording(filename=str(new_audio / "siteA" / NAME), deployment_id=info["deployment_id"])
        self.project.db.commit()
        s = spec(source_kind="project", source_path=source, deployment=None,
                 path_replace=[str(self.audio), str(new_audio)])
        preview = self.project.preview_score_import(s)
        self.assertEqual(preview["recordings"]["matched"], 1)
        self.assertEqual(preview["recordings"]["to_create"], 0)
        self.project.import_scores(s)
        self.assertEqual([r[1:] for r in self.scores_of()], [("existing", True)])

    def test_annotations_and_comments_from_another_project(self):
        source = Project.create(self.tmp / "ann", "Ann", {"model": "x"}, CLASSES)
        info = source.begin_ingest("siteA")
        path = str(self.audio / "siteA" / NAME)
        source.ingest_batch(info["deployment_id"], [path] * 2, [0.0, 3.0], [3.0, 6.0], make_scores(2, 1))
        source.commit_ingest(info["deployment_id"])
        rid = source.db.db.execute("SELECT id FROM recordings").fetchone()[0]
        items = [dict(recording_id=rid, start_time=0.0, end_time=3.0, class_name="a", annotation="yes"),
                 dict(recording_id=rid, start_time=3.0, end_time=6.0, class_name="b", annotation="no")]
        source.set_annotations("ann", "task1", items)
        source.set_annotations("bob", "task1", items[:1])
        source.set_comments("ann", "task1", [dict(recording_id=rid, start_time=0.0, end_time=3.0, class_name="a", comment="nice")])
        source.close()
        s = spec(source_kind="project", source_path=str(self.tmp / "ann"), data="annotations", deployment=None)
        preview = self.project.preview_score_import(s)
        self.assertTrue(preview["ok"], preview["errors"])
        self.assertEqual(preview["n_rows"], 3)
        result = self.project.import_scores(s)
        self.assertEqual(result["written"], 3)
        rows = self.project.db.db.execute(
            "SELECT provenance, label, label_type, task_id, timestamp IS NOT NULL FROM annotations ORDER BY 1, 2"
        ).fetchall()
        self.assertEqual(rows, [("ann", "a", 1, None, True), ("ann", "b", 0, None, True), ("bob", "a", 1, None, True)])
        self.assertEqual(self.project.db.db.execute("SELECT provenance, comment FROM clip_comments").fetchall(), [("ann", "nice")])
        self.project.import_scores(s)  # again: replaced, not duplicated
        self.assertEqual(self.project.db.db.execute("SELECT COUNT(*) FROM annotations").fetchone()[0], 3)

    def test_annotation_classes_must_be_project_classes(self):
        source = Project.create(self.tmp / "ann", "Ann", {"model": "x"}, ["a", "zzz"])
        info = source.begin_ingest("siteA")
        source.ingest_batch(info["deployment_id"], [str(self.audio / "siteA" / NAME)], [0.0], [3.0], make_scores(1, 1)[:, :2])
        source.commit_ingest(info["deployment_id"])
        rid = source.db.db.execute("SELECT id FROM recordings").fetchone()[0]
        source.set_annotations("ann", "t", [dict(recording_id=rid, start_time=0.0, end_time=3.0, class_name="zzz", annotation="yes")])
        source.close()
        s = spec(source_kind="project", source_path=str(self.tmp / "ann"), data="annotations", deployment=None)
        self.assertEqual(self.project.preview_score_import(s)["problems"]["unknown_classes"], ["zzz"])
        s["class_map"] = {"zzz": "c"}
        self.project.import_scores(s)
        self.assertEqual(self.project.db.db.execute("SELECT label FROM annotations").fetchall(), [("c",)])

    def test_annotation_tasks_come_along_with_a_projects_annotations(self):
        source = Project.create(self.tmp / "ann", "Ann", {"model": "x"}, CLASSES)
        info = source.begin_ingest("siteA")
        path = str(self.audio / "siteA" / NAME)
        source.ingest_batch(info["deployment_id"], [path] * 2, [0.0, 3.0], [3.0, 6.0], make_scores(2, 1))
        source.commit_ingest(info["deployment_id"])
        task = source.create_annotation_task(dict(
            name="T", classes=["a", "b"], selection="top", n_per_stratum=100, bin_edges=None, include_top=False, n_top=None,
            by_deployment=True, by_file=False, site_field=None, date_bins=None, min_score=None, max_score=None, deployments=None,
            start_date=None, end_date=None, random_seed=None, sort="score_desc", max_clips_per_bin=5,
            stopping={"positives": 1, "negatives": 3}))
        source.close()
        # the target has another recording first, so the recording ids differ
        info = self.project.begin_ingest("other")
        self.project.ingest_batch(info["deployment_id"], [str(self.audio / "other" / NAME)], [0.0], [3.0], make_scores(1, 2))
        self.project.commit_ingest(info["deployment_id"])
        s = spec(source_kind="project", source_path=str(self.tmp / "ann"), data="annotations", deployment=None, tasks=True,
                 class_map={"b": None})
        preview = self.project.preview_score_import(s)
        self.assertTrue(preview["ok"], preview["errors"])
        self.assertEqual(preview["tasks"], {"to_import": 1, "already_in_project": 0})
        self.assertEqual(preview["skipped"]["task clips of recordings or classes that are not imported"], 2)
        result = self.project.import_scores(s)
        self.assertEqual(result["tasks_imported"], 1)
        loaded = self.project.load_task(str(self.project.tasks_dir / f"{task['task_id']}.json"), "me")
        self.assertEqual({c["class_name"] for c in loaded["clips"]}, {"a"})
        self.assertEqual({c["file"] for c in loaded["clips"]}, {str(self.audio / "siteA" / NAME)})
        self.assertEqual(loaded["task"]["selection"]["classes"], ["a"])
        again = self.project.preview_score_import(s)
        self.assertEqual(again["tasks"], {"to_import": 0, "already_in_project": 1})
        self.assertEqual(self.project.import_scores(s)["tasks_imported"], 0)
        s["tasks"] = False
        self.assertIsNone(self.project.preview_score_import(s)["tasks"])
        with self.assertRaises(ProjectError):
            self.project.preview_score_import(spec(source_path="x.csv", tasks=True))

    def test_project_from_an_older_version_is_refused_clearly(self):
        source = Project.create(self.tmp / "old", "Old", {"model": "x"}, CLASSES)
        for (index,) in source.db.db.execute("SELECT index_name FROM duckdb_indexes() WHERE table_name = 'annotations'").fetchall():
            source.db.db.execute(f"DROP INDEX {index}")
        source.db.db.execute("ALTER TABLE annotations RENAME COLUMN low_freq TO box_low_freq")
        source.db.db.execute("CHECKPOINT")
        source.close()
        s = spec(source_kind="project", source_path=str(self.tmp / "old"), data="annotations", deployment=None)
        with self.assertRaisesRegex(ProjectError, "older version of Dipper.*low_freq"):
            self.project.preview_score_import(s)

    def test_annotations_cannot_come_from_a_table(self):
        with self.assertRaises(ProjectError):
            self.project.preview_score_import(spec(source_path="x.csv", data="annotations"))

    def test_project_source_must_not_be_itself_and_must_exist(self):
        for path in (str(self.tmp / "target"), str(self.tmp / "nothing")):
            with self.assertRaises(ProjectError):
                self.project.preview_score_import(spec(source_kind="project", source_path=path, deployment=None))


if __name__ == "__main__":
    unittest.main()
