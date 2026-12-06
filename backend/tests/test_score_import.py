"""Tests for importing scores and detections (score_import.py, Project.import_scores).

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
        source_kind="table", source_path=None, data="scores", layout="wide", class_column=None,
        score_column=None, min_score=None, class_map={}, audio_root=None, path_replace=None,
        create_missing=True, deployment="imported", grouping=None,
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
                "SELECT start_time, a, b, c FROM read_parquet(?) WHERE recording_id = ? ORDER BY start_time", [chunk, rid]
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
        self.assertIn("min_score", " ".join(preview["errors"]))

    def test_sparse_legacy_pickle_becomes_detections(self):
        index = pd.MultiIndex.from_tuples(
            [(str(self.audio / "s" / NAME), 0.0, 3.0), (str(self.audio / "s" / NAME), 3.0, 6.0)],
            names=["file", "start_time", "end_time"],
        )
        sparse = pd.DataFrame({"a": [0.9, np.nan], "b": [np.nan, 0.6], "c": [np.nan, np.nan]}, index=index)
        path = self.tmp / "sparse.pkl"
        sparse.to_pickle(path)
        s = spec(source_path=str(path), data="detections", min_score=0.5)
        self.assertEqual(self.project.preview_score_import(s)["n_rows"], 2)
        self.project.import_scores(s)
        rows = self.project.db.db.execute("SELECT start_time, class_name, score FROM detections ORDER BY 1").fetchall()
        self.assertEqual([(r[0], r[1], round(r[2], 2)) for r in rows], [(0.0, "a", 0.9), (3.0, "b", 0.6)])
        self.project.import_scores(s)  # again: updated, not duplicated
        self.assertEqual(self.project.db.db.execute("SELECT COUNT(*) FROM detections").fetchone()[0], 2)

    def test_negative_threshold_for_logit_scores(self):
        table = self.tmp / "logits.csv"
        pd.DataFrame({"file": [f"s/{NAME}"] * 2, "start_time": [0.0, 3.0], "end_time": [3.0, 6.0],
                      "a": [-2.0, -6.5], "b": [-9.0, -1.0], "c": [-8.0, -8.0]}).to_csv(table, index=False)
        s = spec(source_path=str(table), data="detections", min_score=-3.0, audio_root=str(self.audio))
        self.assertEqual(self.project.preview_score_import(s)["n_rows"], 2)
        self.project.import_scores(s)
        rows = self.project.db.db.execute("SELECT start_time, class_name, score FROM detections ORDER BY 1").fetchall()
        self.assertEqual(rows, [(0.0, "a", -2.0), (3.0, "b", -1.0)])

    def test_long_detections_table_with_class_map(self):
        table = self.tmp / "dets.csv"
        pd.DataFrame({
            "file": [f"s/{NAME}"] * 3, "start_time": [0, 3, 6], "end_time": [3, 6, 9],
            "species": ["a", "Old name", "dropme"], "confidence": [0.8, 0.7, 0.99],
        }).to_csv(table, index=False)
        s = spec(source_path=str(table), data="detections", layout="long", class_column="species",
                 score_column="confidence", audio_root=str(self.audio))
        self.assertFalse(self.project.preview_score_import(s)["ok"])
        s["class_map"] = {"Old name": "b", "dropme": None}
        self.project.import_scores(s)
        rows = self.project.db.db.execute("SELECT class_name FROM detections ORDER BY start_time").fetchall()
        self.assertEqual([r[0] for r in rows], ["a", "b"])

    def test_sources_are_described(self):
        path, _ = self.wide([f"site1/{NAME}", f"site2/{NAME}"])
        info = self.project.describe_score_source(dict(source_kind="table", source_path=path, layout="wide", class_column=None))
        self.assertEqual((info["n_rows"], info["n_files"], info["classes"], info["empty_cells"], info["first_file"]),
                         (2, 2, 3, 0, f"site1/{NAME}"))
        source, _ = self.make_source()
        info = self.project.describe_score_source(dict(source_kind="project", source_path=source, layout=None, class_column=None))
        self.assertEqual((info["scores"]["windows"], info["scores"]["classes"], info["detections"]["count"], info["annotations"]["count"]), (2, 3, 2, 0))
        self.assertEqual(info["first_file"], str(self.audio / "siteA" / NAME))
        preview = self.project.preview_score_import(spec(source_kind="project", source_path=source, layout=None, deployment=None))
        self.assertEqual(preview["example"], [str(self.audio / "siteA" / NAME)] * 2)

    def test_request_combinations_are_checked(self):
        for bad in (dict(layout="long", data="scores"), dict(min_score=0.5), dict(data="detections")):
            with self.assertRaises(ProjectError):
                self.project.preview_score_import(spec(source_path="x.csv", **bad))

    # ---------------------------------------------------------------- projects
    def make_source(self, name="source", moved_from=None):
        source = Project.create(self.tmp / name, "Source", {"model": "x"}, CLASSES)
        info = source.begin_ingest("siteA", latitude=1.5, longitude=2.5)
        files = [str(self.audio / "siteA" / NAME)] * 2
        scores = np.array([[0.9, 0.1, 0.1], [0.2, 0.8, 0.1]], dtype=np.float16)
        source.ingest_batch(info["deployment_id"], files, [0.0, 3.0], [3.0, 6.0], scores)
        source.commit_ingest(info["deployment_id"])
        source.create_detections(0.5)
        source.close()
        return str(self.tmp / name), scores

    def test_scores_and_detections_from_another_project(self):
        source, scores = self.make_source()
        result = self.project.import_scores(spec(source_kind="project", source_path=source, layout=None, deployment=None))
        self.assertEqual(result["written"], 2)
        self.assertEqual(result["deployments"], ["siteA"])
        self.assertEqual(
            self.project.db.db.execute("SELECT latitude, longitude FROM deployments WHERE name = 'siteA'").fetchone(), (1.5, 2.5)
        )
        np.testing.assert_allclose([row[2:] for row in self.stored_scores()], scores.astype(float), atol=1e-3)
        result = self.project.import_scores(
            spec(source_kind="project", source_path=source, data="detections", layout=None, deployment=None)
        )
        self.assertEqual(result["written"], 2)
        self.assertEqual(self.project.db.db.execute("SELECT COUNT(*) FROM detections").fetchone()[0], 2)

    def test_project_source_with_moved_audio_matches_recordings(self):
        source, _ = self.make_source()
        # the target already knows the recording, under the audio's new location
        new_audio = self.tmp / "moved"
        info = self.project.begin_ingest("existing")
        self.project.db.insert_recording(filename=str(new_audio / "siteA" / NAME), deployment_id=info["deployment_id"])
        self.project.db.commit()
        s = spec(source_kind="project", source_path=source, layout=None, deployment=None,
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
        s = spec(source_kind="project", source_path=str(self.tmp / "ann"), data="annotations", layout=None, deployment=None)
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
        s = spec(source_kind="project", source_path=str(self.tmp / "ann"), data="annotations", layout=None, deployment=None)
        self.assertEqual(self.project.preview_score_import(s)["problems"]["unknown_classes"], ["zzz"])
        s["class_map"] = {"zzz": "c"}
        self.project.import_scores(s)
        self.assertEqual(self.project.db.db.execute("SELECT label FROM annotations").fetchall(), [("c",)])

    def test_annotations_cannot_come_from_a_table(self):
        with self.assertRaises(ProjectError):
            self.project.preview_score_import(spec(source_path="x.csv", data="annotations"))

    def test_project_source_must_not_be_itself_and_must_exist(self):
        for path in (str(self.tmp / "target"), str(self.tmp / "nothing")):
            with self.assertRaises(ProjectError):
                self.project.preview_score_import(spec(source_kind="project", source_path=path, layout=None, deployment=None))


if __name__ == "__main__":
    unittest.main()
