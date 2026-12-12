"""Tests for portable task packages (task_export.py and Project.export_annotation_task /
import_annotations).

Run from the backend/ directory:
    uv run python -m unittest tests.test_task_export -v
"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd
import soundfile as sf

import task_export
from project_db import Project, ProjectError
from tests.test_project_db import CLASSES, make_scores

SAMPLE_RATE = 8000


def write_wav(path, seconds):
    sf.write(path, np.random.default_rng(0).uniform(-0.5, 0.5, int(seconds * SAMPLE_RATE)), SAMPLE_RATE)


class MergeWindowsTest(unittest.TestCase):
    def test_overlapping_windows_are_merged(self):
        # detections at 20-21 and 22-23 with 5 s of context share one window
        self.assertEqual(task_export.merge_windows([(20, 21), (22, 23)], 5, 100), [(15, 28)])

    def test_distant_windows_stay_apart_and_are_clamped(self):
        self.assertEqual(task_export.merge_windows([(1, 2), (50, 51)], 5, 52), [(0, 7), (45, 52)])

    def test_touching_windows_are_merged_and_order_is_irrelevant(self):
        self.assertEqual(task_export.merge_windows([(30, 31), (10, 11)], 9.5, 100), [(0.5, 40.5)])


class PackageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.audio = self.tmp / "audio"
        self.audio.mkdir()
        write_wav(self.audio / "A_20240101_060000.wav", 30)
        self.project = Project.create(self.tmp / "proj", "Test", {"model_source": "local_file", "model": "x"}, CLASSES)
        self.addCleanup(self.project.close)
        info = self.project.begin_ingest("site1")
        # clips 3-6 s and 12-15 s of one recording, scored in 3 s windows
        self.project.ingest_batch(
            info["deployment_id"], [str(self.audio / "A_20240101_060000.wav")] * 4,
            [3.0, 6.0, 12.0, 15.0], [6.0, 9.0, 15.0, 18.0], make_scores(4, 1),
        )
        self.project.commit_ingest(info["deployment_id"])
        spec = dict(
            name="S", classes=["a"], selection="top", n_per_stratum=100, bin_edges=None,
            include_top=False, n_top=None, by_deployment=False, by_file=False, site_field=None, date_bins=None, min_score=None,
            max_score=None, deployments=None, start_date=None, end_date=None, random_seed=None,
            sort="score_desc", max_clips_per_bin=5, stopping={"positives": 1, "negatives": 3},
        )
        self.created = self.project.create_annotation_task(spec)

    def export(self, padding):
        out = self.tmp / f"out_{padding}"
        summary = self.project.export_annotation_task(self.created["task_path"], out, padding, None)
        return out, summary

    def test_export_merges_nearby_clips_into_one_file(self):
        out, summary = self.export(2)  # windows 1-8, 4-11, 10-17, 13-20: all overlap pairwise
        self.assertEqual(summary["n_audio_files"], 1)
        (excerpt,) = list((out / "clips").iterdir())
        info = sf.info(excerpt)
        self.assertAlmostEqual(info.duration, 19.0)  # 1 s to 20 s
        table = pd.read_csv(out / "annotations.csv")
        self.assertEqual(len(table), self.created["n_clips"])
        self.assertTrue(((table["start_time"] + table["file_offset"] - table["original_start_time"]).abs() < 1e-6).all())
        self.assertTrue((table["file_offset"] == 1.0).all())
        self.assertEqual(table["file"].iloc[0], f"clips/{excerpt.name}")

    def test_export_keeps_far_apart_clips_separate(self):
        out, summary = self.export(0.5)
        self.assertEqual(summary["n_audio_files"], 2)
        package = json.loads((out / "task.json").read_text())
        self.assertEqual([e["offset"] for e in package["export"]["audio_files"]], [2.5, 11.5])

    def test_export_refuses_a_non_empty_folder(self):
        out, _ = self.export(1)
        with self.assertRaises(ProjectError):
            self.project.export_annotation_task(self.created["task_path"], out, 1, None)

    def test_load_package_and_import_roundtrip(self):
        out, _ = self.export(2)
        package = task_export.load_package(out / "task.json")
        self.assertEqual(package["task"]["annotation_column"], "annotation")
        self.assertEqual(len(package["clips"]), self.created["n_clips"])

        # Review as another user: label the first clip yes, the second no with a comment
        table = pd.read_csv(out / "annotations.csv", dtype={"annotation": str, "comments": str})
        table.loc[0, "annotation"] = "yes"
        table.loc[1, ["annotation", "comments"]] = ["no", "faint"]
        table.to_csv(out / "annotations.csv", index=False)

        result = self.project.import_annotations(out / "annotations.csv", "bob")
        self.assertEqual((result["annotations"], result["comments"]), (2, 1))
        loaded = self.project.load_task(self.created["task_path"], "bob")["clips"]
        by_label = {c["annotation"]: c for c in loaded if c["annotation"]}
        self.assertAlmostEqual(by_label["yes"]["start_time"], table.loc[0, "original_start_time"])
        self.assertEqual(by_label["no"]["comments"], "faint")
        self.assertEqual(sum(c["annotation"] != "" for c in self.project.load_task(self.created["task_path"], "alice")["clips"]), 0)

    def test_import_rejects_a_package_from_another_project(self):
        out, _ = self.export(2)
        table = pd.read_csv(out / "annotations.csv")
        table["annotation"] = "yes"
        table["original_file"] = "/elsewhere/other.wav"
        table.to_csv(out / "annotations.csv", index=False)
        with self.assertRaisesRegex(ProjectError, "another project"):
            self.project.import_annotations(out / "annotations.csv", "bob")

    def test_import_rejects_inconsistent_offsets_and_unknown_labels(self):
        out, _ = self.export(2)
        table = pd.read_csv(out / "annotations.csv")
        table["annotation"] = "maybe"
        table.to_csv(out / "annotations.csv", index=False)
        with self.assertRaisesRegex(ProjectError, "Unknown annotation"):
            self.project.import_annotations(out / "annotations.csv", "bob")
        table["annotation"] = "yes"
        table.loc[0, "start_time"] += 5
        table.to_csv(out / "annotations.csv", index=False)
        with self.assertRaisesRegex(ProjectError, "file_offset"):
            self.project.import_annotations(out / "annotations.csv", "bob")


class PackageClassNamesTest(unittest.TestCase):
    """A package carries the model's own names for the task's classes only."""

    CLASS_LABELS = ["Acadian Flycatcher", "Alder Flycatcher", "American Avocet"]

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        write_wav(self.tmp / "A_20240101_060000.wav", 30)
        self.project = Project.create(
            self.tmp / "proj", "Test", {"model_source": "bmz", "model": "HawkEars2"}, self.CLASS_LABELS
        )
        self.addCleanup(self.project.close)
        info = self.project.begin_ingest("site1")
        self.project.ingest_batch(
            info["deployment_id"], [str(self.tmp / "A_20240101_060000.wav")] * 2,
            [3.0, 6.0], [6.0, 9.0], np.full((2, 3), 0.9, dtype=np.float16),
        )
        self.project.commit_ingest(info["deployment_id"])
        spec = dict(
            name="S", classes=[self.CLASS_LABELS[0]], selection="top", n_per_stratum=100, bin_edges=None,
            include_top=False, n_top=None, by_deployment=False, by_file=False, site_field=None, date_bins=None, min_score=None,
            max_score=None, deployments=None, start_date=None, end_date=None, random_seed=None,
            sort="score_desc", max_clips_per_bin=5, stopping={"positives": 1, "negatives": 3},
        )
        self.task_path = self.project.create_annotation_task(spec)["task_path"]

    def test_package_has_the_names_of_the_task_classes_only(self):
        out = self.tmp / "out"
        self.project.export_annotation_task(self.task_path, out, 1, "scientific_name")
        export = json.loads((out / "task.json").read_text())["export"]
        self.assertEqual(export["default_name_type"], "scientific_name")
        self.assertEqual(set(export["class_names"]), {"common_name", "scientific_name", "ebird_code", "alpha"})
        self.assertEqual(export["class_names"]["scientific_name"], {"Acadian Flycatcher": "Empidonax virescens"})
        self.assertEqual(export["class_names"]["alpha"], {"Acadian Flycatcher": "ACFL"})

    def test_a_name_type_the_model_does_not_provide_is_refused(self):
        with self.assertRaises(ProjectError):
            self.project.export_annotation_task(self.task_path, self.tmp / "out", 1, "common_name_de")

    def test_default_name_type_can_be_the_class_label(self):
        out = self.tmp / "out"
        self.project.export_annotation_task(self.task_path, out, 1, None)
        self.assertIsNone(json.loads((out / "task.json").read_text())["export"]["default_name_type"])


if __name__ == "__main__":
    unittest.main()
