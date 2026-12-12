"""Tests for detection histories of an annotation task (detection_history.py, Project.export_detection_history).

Run from the backend/ directory:
    uv run python -m unittest tests.test_detection_history -v
"""

import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

import detection_history
from project_db import Project, ProjectError

CLASSES = ["a", "b"]


class DetectionHistoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.project = Project.create(self.tmp / "proj", "Test", {"model": "x"}, CLASSES)
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.addCleanup(self.project.close)
        # site1: weeks of Jan 1 and Jan 8 2024; site2: week of Jan 1 only; each file has two 3 s windows
        self.ingest("site1", ["A_20240101_060000", "B_20240108_060000"])
        self.ingest("site2", ["C_20240101_060000"])

    def ingest(self, deployment, names):
        info = self.project.begin_ingest(deployment)
        for i, name in enumerate(names):
            scores = np.random.default_rng(i).random((2, len(CLASSES))).astype(np.float16)
            self.project.ingest_batch(info["deployment_id"], [f"/aud/{deployment}/{name}.wav"] * 2, [0.0, 3.0], [3.0, 6.0], scores)
        self.project.commit_ingest(info["deployment_id"])

    def make_task(self, **overrides):
        spec = dict(
            name="S", classes=["a"], selection="top", n_per_stratum=100, bin_edges=None,
            include_top=False, n_top=None, by_deployment=True, by_file=False, site_field=None,
            date_bins={"unit": "week"}, min_score=None, max_score=None, deployments=None, start_date=None,
            end_date=None, random_seed=None, sort="score_desc", max_clips_per_bin=5,
            stopping={"positives": 1, "negatives": 2},
        )
        spec.update(overrides)
        created = self.project.create_annotation_task(spec)
        return created["task_path"], self.project.load_task(created["task_path"], "u")["clips"]

    def label(self, clip, annotation, user="alice"):
        item = {k: clip[k] for k in ("recording_id", "start_time", "end_time", "class_name")}
        self.project.set_annotations(user, None, [{**item, "annotation": annotation}])

    def test_history_effort_and_summary(self):
        path, clips = self.make_task()
        in_file = lambda name: [c for c in clips if name in c["file"]]
        self.label(in_file("A_2024")[0], "yes")
        self.label(in_file("A_2024")[1], "no", user="bob")
        self.label(in_file("B_2024")[0], "uncertain")
        self.label(in_file("B_2024")[1], "no")
        self.label(in_file("C_2024")[0], "no")

        out = self.tmp / "out"
        result = self.project.export_detection_history(path, out, ["a"])
        self.assertCountEqual([Path(f).name for f in result["files"]], ["detection_history_a.csv", "effort.csv"])
        history = pd.read_csv(out / "detection_history_a.csv", index_col="deployment")
        self.assertEqual(list(history.columns), ["2024-01-01", "2024-01-08"])
        self.assertEqual(history.loc["site1"].tolist(), [1.0, 0.0])  # an uncertain label is a non-detection
        self.assertEqual(history.loc["site2"].tolist()[0], 0.0)
        self.assertTrue(np.isnan(history.loc["site2", "2024-01-08"]))  # no audio at site2 that week
        effort = pd.read_csv(out / "effort.csv", index_col="deployment")
        self.assertAlmostEqual(effort.loc["site1", "2024-01-01"], 0.1)  # two 3 s windows
        self.assertEqual(effort.loc["site2", "2024-01-08"], 0)

        summary = self.project.detection_history_summary(path)
        species = summary["species"][0]
        self.assertEqual((species["sites"], species["visits"], species["detected_sites"]), (2, 2, 1))
        self.assertEqual(species["naive_occupancy"], 0.5)
        # site1 week 2 (uncertain + no) is finished but unresolved; site2 has one "no" of the 2 needed, so it
        # is open; site1 week 1 is present
        self.assertEqual((summary["bins"]["unresolved"], summary["bins"]["open"], summary["bins"]["total"]), (1, 1, 3))
        self.assertFalse(summary["site_metadata"])

    def test_recordings_without_a_datetime_are_left_out_of_date_bins(self):
        self.ingest("site2", ["undated"])
        for unit in ("week", "3days"):
            path, clips = self.make_task(date_bins={"unit": unit})
            self.assertFalse([c for c in clips if "undated" in c["file"]])
            self.assertFalse([c for c in clips if str(c["date_group"]) in ("nan", "NaT", "")])
            tables = self.project._detection_history_tables(path)
            self.assertFalse(tables["effort"].isna().any().any())
            self.assertFalse(any(str(p) in ("nan", "NaT") for p in tables["effort"].columns))

    def test_no_dates_gives_one_column_and_site_metadata_follows_deployments(self):
        csv = self.tmp / "sites.csv"
        csv.write_text("Site,Lat,Lon,Habitat\nsite1,45.5,-120.1,forest\nsite2,45.6,-120.2,bog\n")
        self.project.import_site_metadata(csv, "Site", "Lat", "Lon", ["Habitat"], False, "overwrite")
        path, clips = self.make_task(date_bins=None)
        self.label(clips[0], "yes")
        out = self.tmp / "out"
        result = self.project.export_detection_history(path, out, ["a"])
        self.assertIn("site_metadata.csv", [Path(f).name for f in result["files"]])
        history = pd.read_csv(out / "detection_history_a.csv", index_col="deployment")
        self.assertEqual(list(history.columns), [detection_history.NO_DATES_PERIOD])
        self.assertEqual(history[detection_history.NO_DATES_PERIOD].sum(), 1.0)
        metadata = pd.read_csv(out / "site_metadata.csv", index_col="deployment")
        self.assertEqual(metadata.loc["site2", "habitat"], "bog")
        self.assertNotIn("id", metadata.columns)

    def test_sites_from_a_site_metadata_column_have_no_metadata_table(self):
        csv = self.tmp / "sites.csv"
        csv.write_text("Site,Lat,Lon,Habitat\nsite1,45.5,-120.1,forest\nsite2,45.6,-120.2,forest\n")
        self.project.import_site_metadata(csv, "Site", "Lat", "Lon", ["Habitat"], False, "overwrite")
        path, clips = self.make_task(by_deployment=False, site_field="habitat")
        self.label(clips[0], "yes")
        summary = self.project.detection_history_summary(path)
        self.assertEqual((summary["site_label"], summary["species"][0]["sites"], summary["site_metadata"]), ("habitat", 1, False))

    def test_tasks_without_sites_are_refused(self):
        path, _ = self.make_task(by_deployment=False)
        with self.assertRaises(ProjectError):
            self.project.detection_history_summary(path)
        path, _ = self.make_task(by_deployment=False, by_file=True)
        with self.assertRaises(ProjectError):
            self.project.detection_history_summary(path)


if __name__ == "__main__":
    unittest.main()
