"""Tests for project_db.Project: creation, score ingest, task creation, annotations.

Run from the backend/ directory:
    uv run python -m unittest tests.test_project_db -v
"""

import os
import signal
import subprocess
import sys
import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np

from project_db import Project, ProjectError, _task_progress

CLASSES = ["a", "b", "c"]


def make_scores(n, seed):
    return np.random.default_rng(seed).random((n, len(CLASSES))).astype(np.float16)


class ProjectTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.project = Project.create(self.tmp / "proj", "Test", {"model": "x"}, CLASSES)
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def tearDown(self):
        self.project.close()

    def ingest(self, deployment, files, seed=0):
        """Ingest one file per batch (two clips each), then commit once."""
        info = self.project.begin_ingest(deployment)
        for i, filename in enumerate(files):
            self.project.ingest_batch(
                info["deployment_id"], [filename] * 2, [0.0, 3.0], [3.0, 6.0], make_scores(2, seed + i)
            )
        return info["deployment_id"], self.project.commit_ingest(info["deployment_id"])

    def test_create_rejects_bad_class_lists(self):
        with self.assertRaises(ProjectError):
            Project.create(self.tmp / "p2", "x", {}, [])
        with self.assertRaises(ProjectError):
            Project.create(self.tmp / "p3", "x", {}, ["a", "a"])

    def test_ingest_resume_and_dashboard(self):
        dep, written = self.ingest("site1", ["/aud/site1/A_20240101_060000.wav", "/aud/site1/B.wav"])
        self.assertEqual(written, 4)
        again = self.project.begin_ingest("site1")
        self.assertEqual(again["deployment_id"], dep)
        self.assertCountEqual(
            again["scored_files"], ["/aud/site1/A_20240101_060000.wav", "/aud/site1/B.wav"]
        )
        dash = self.project.dashboard("alice")
        self.assertEqual(dash["totals"], {"deployments": 1, "recordings": 2, "windows": 4})

    def test_annotations_saved_without_the_task_still_belong_to_its_clips(self):
        """Labels from an import (no task id) count in a task's progress and export, like those saved under it."""
        self.ingest("site1", ["/aud/site1/A_20240101_060000.wav", "/aud/site1/B_20240102_060000.wav"])
        created = self.project.create_annotation_task(self.make_spec(name="T", classes=["a"], n_per_stratum=100))
        clips = self.project.load_task(created["task_path"], "alice")["clips"]
        item = lambda clip: {k: clip[k] for k in ("recording_id", "start_time", "end_time", "class_name")}

        self.project.set_annotations("alice", None, [{**item(clips[0]), "annotation": "yes"}])  # as an import writes them
        self.assertEqual(self.project.load_task(created["task_path"], "alice")["clips"][0]["annotation"], "yes")
        info = self.project.list_tasks("alice")[0]
        self.assertEqual((info["clips"]["annotated"], info["clips"]["yes"]), (1, 1))

        self.project.set_annotations("alice", created["task_id"], [{**item(clips[1]), "annotation": "no"}])
        info = self.project.list_tasks("alice")[0]
        self.assertEqual((info["clips"]["annotated"], info["clips"]["yes"], info["clips"]["no"]), (2, 1, 1))

        other = self.project.create_annotation_task(self.make_spec(name="U", classes=["b"], n_per_stratum=100))
        self.project.set_annotations("alice", None, [{**item(clips[0]), "class_name": "b", "annotation": "yes"}])
        result = self.project.export_annotations(self.tmp / "t.csv", created["task_path"])
        self.assertEqual(result["annotations"], 2)  # both of the task's labels, not the other class's
        result = self.project.export_annotations(self.tmp / "u.csv", other["task_path"])
        self.assertEqual(result["annotations"], 1)

    def test_ingest_validates_shape(self):
        info = self.project.begin_ingest("site1")
        with self.assertRaises(ProjectError):
            self.project.ingest_batch(info["deployment_id"], ["f.wav"], [0.0], [3.0], np.zeros((1, 2)))

    def test_ingest_rejects_nan_scores(self):
        info = self.project.begin_ingest("site1")
        scores = np.zeros((1, len(self.project.config["class_labels"])))
        scores[0, 0] = np.nan
        with self.assertRaises(ProjectError):
            self.project.ingest_batch(info["deployment_id"], ["f.wav"], [0.0], [3.0], scores)

    def test_rename_and_remove_task_keep_annotations(self):
        self.ingest("site1", ["/aud/site1/A_20240101_060000.wav", "/aud/site1/B_20240102_060000.wav"])
        created = self.project.create_annotation_task(self.make_spec(name="T", classes=["a"], n_per_stratum=100))
        clip = self.project.load_task(created["task_path"], "u")["clips"][0]
        self.project.set_annotations("u", created["task_id"], [
            {**{k: clip[k] for k in ("recording_id", "start_time", "end_time", "class_name")}, "annotation": "yes"}])
        self.project.rename_annotation_task(created["task_path"], " Renamed ")
        (listed,) = self.project.list_tasks("u")
        self.assertEqual((listed["name"], listed["task_id"]), ("Renamed", created["task_id"]))
        self.assertEqual(listed["clips"]["annotated"], 1)
        with self.assertRaises(ProjectError):
            self.project.rename_annotation_task(created["task_path"], "  ")
        self.project.remove_annotation_task(created["task_path"])
        self.assertEqual(self.project.list_tasks("u"), [])
        with self.assertRaises(ProjectError):
            self.project.remove_annotation_task(created["task_path"])
        n = self.project.db.db.execute("SELECT COUNT(*) FROM annotations").fetchone()[0]
        self.assertEqual(n, 1)

    def test_task_settings_can_start_a_new_task(self):
        self.ingest("site1", ["/aud/site1/A_20240101_060000.wav", "/aud/site1/B_20240102_060000.wav"])
        spec = self.make_spec(name="T", classes=["a"], n_per_stratum=2, by_deployment=True, date_bins={"unit": "day"})
        created = self.project.create_annotation_task(spec)
        info = self.project.task_settings(created["task_path"])
        self.assertEqual((info["name"], info["n_clips"]), ("T", created["n_clips"]))
        settings = info["settings"]
        self.assertEqual((settings["classes"], settings["n_per_stratum"], settings["date_bins"]), (["a"], 2, {"unit": "day"}))
        again = self.project.create_annotation_task({**spec, **{k: v for k, v in settings.items() if k in spec}, "name": "T2"})
        self.assertEqual(again["n_clips"], created["n_clips"])

    def test_preview_annotation_task_counts_without_writing(self):
        self.ingest("site1", ["/aud/site1/A_20240101_060000.wav", "/aud/site1/B_20240102_060000.wav"])
        self.ingest("site2", ["/aud/site2/C_20240101_060000.wav"], seed=5)
        spec = self.make_spec(name="T", classes=["a", "b"], n_per_stratum=1, by_deployment=True, date_bins={"unit": "day"})
        preview = self.project.preview_annotation_task(spec)
        self.assertEqual((preview["sites"], preview["dates"]), (2, 2))
        self.assertEqual(preview["clips"], preview["bins"])  # one clip per bin
        self.assertEqual(preview["clips_per_bin"], {"min": 1, "median": 1, "max": 1})
        self.assertEqual(list(self.project.tasks_dir.glob("*.json")), [])
        created = self.project.create_annotation_task(spec)
        self.assertEqual(created["n_clips"], preview["clips"])
        unstratified = self.project.preview_annotation_task({**spec, "by_deployment": False, "date_bins": None})
        self.assertEqual((unstratified["sites"], unstratified["dates"], unstratified["bins"]), (0, 0, 2))

    def test_task_annotation_roundtrip(self):
        self.ingest("site1", ["/aud/site1/A_20240101_060000.wav", "/aud/site1/B_20240102_060000.wav"])
        spec = self.make_spec(name="First task", classes=["a", "b"], n_per_stratum=2, by_deployment=True,
                              date_bins={"unit": "day"})
        created = self.project.create_annotation_task(spec)
        self.assertGreater(created["n_clips"], 0)
        loaded = self.project.load_task(created["task_path"], "alice")
        self.assertEqual(len(loaded["clips"]), created["n_clips"])
        self.assertTrue(all(c["annotation"] == "" for c in loaded["clips"]))
        self.assertEqual(loaded["task"]["stratification"]["site"], {"column": "deployment"})

        clip = loaded["clips"][0]
        item = {k: clip[k] for k in ("recording_id", "start_time", "end_time", "class_name")}
        self.project.set_annotations("alice", created["task_id"], [{**item, "annotation": "yes"}])
        self.project.set_annotations("alice", created["task_id"], [{**item, "annotation": "no"}])
        reloaded = self.project.load_task(created["task_path"], "alice")
        self.assertEqual(reloaded["clips"][0]["annotation"], "no")  # replaced, not duplicated
        other = self.project.load_task(created["task_path"], "bob")
        self.assertEqual(other["clips"][0]["annotation"], "")  # per-user annotations
        task_info = self.project.list_tasks("alice")[0]
        self.assertEqual((task_info["clips"]["annotated"], task_info["clips"]["no"], task_info["status"]), (1, 1, "in_progress"))
        self.assertEqual(self.project.list_tasks("bob")[0]["status"], "unstarted")  # progress is per user

        self.project.set_annotations("alice", created["task_id"], [{**item, "annotation": ""}])
        self.assertEqual(self.project.list_tasks("alice")[0]["status"], "unstarted")

    def test_select_all_clips_by_file(self):
        self.ingest("site1", ["/aud/site1/A.wav", "/aud/site1/B.wav"])
        with self.assertRaises(ProjectError):  # "all" is bounded by a score threshold
            self.project.create_annotation_task(self.make_spec(selection="all"))
        with self.assertRaises(ProjectError):
            self.project.create_annotation_task(self.make_spec(by_file=True, by_deployment=True))
        created = self.project.create_annotation_task(
            self.make_spec(selection="all", n_per_stratum=None, min_score=0.0, by_file=True))
        loaded = self.project.load_task(created["task_path"], "u")
        self.assertEqual(len(loaded["clips"]), created["n_clips"])
        self.assertEqual(loaded["task"]["stratification"]["site"], {"column": "file"})
        n_files = len({c["file"] for c in loaded["clips"]})
        self.assertEqual(self.project.list_tasks("u")[0]["bins"]["total"], n_files)

    def test_annotations_have_frequency_bounds_columns(self):
        self.ingest("site1", ["/aud/site1/A.wav"])
        created = self.project.create_annotation_task(self.make_spec())
        clip = self.project.load_task(created["task_path"], "u")["clips"][0]
        item = {k: clip[k] for k in ("recording_id", "start_time", "end_time", "class_name")}
        self.project.set_annotations("u", created["task_id"], [{**item, "annotation": "yes"}])
        row = self.project.db.db.execute(
            "SELECT start_time, end_time, low_freq, high_freq FROM annotations"
        ).fetchone()
        self.assertEqual(row, (item["start_time"], item["end_time"], None, None))  # window bounds, no frequency bounds

    def test_task_progress_counts_bins(self):
        def clip(rid, species, score):
            return dict(recording_id=rid, start_time=0.0, end_time=3.0, class_name=species, score=score)

        task = dict(
            clips=[clip(1, "a", 0.9), clip(2, "a", 0.8), clip(3, "a", 0.7), clip(4, "b", 0.9)],
            stratification=dict(species=dict(column="class_name"), site=None, date=None),
            stopping=dict(positives=1, negatives=2), sort="score_desc", max_clips_per_bin=3,
        )
        key = lambda c: (c["recording_id"], c["class_name"], round(c["start_time"] / 1e-3), round(c["end_time"] / 1e-3))
        labels = {key(task["clips"][0]): "yes", key(task["clips"][3]): "uncertain"}
        bins = _task_progress(task, labels)["bins"]
        # species a: a "yes" finishes the bin; species b: its only clip is uncertain -> finished, needs an expert
        self.assertEqual((bins["total"], bins["complete"], bins["present"], bins["unresolved"]), (2, 2, 1, 1))
        self.assertEqual([s["name"] for s in bins["by_species"]], ["a", "b"])

        labels = {key(task["clips"][1]): "no"}  # one "no" is below the stopping count of 2
        bins = _task_progress(task, labels)["bins"]
        self.assertEqual((bins["complete"], bins["open"]), (0, 2))

        task["stratification"] = dict(species=None, site=None, date=None)
        progress = _task_progress(task, labels)
        self.assertIsNone(progress["bins"])  # no bins: progress is by clips
        self.assertEqual((progress["clips"]["annotated"], progress["clips"]["total"]), (1, 4))

    def make_spec(self, **overrides):
        spec = dict(
            name="S", classes=["a"], selection="top", n_per_stratum=100, bin_edges=None,
            include_top=False, n_top=None, by_deployment=False, by_file=False, site_field=None, date_bins=None, min_score=None,
            max_score=None, deployments=None, start_date=None, end_date=None, random_seed=None,
            sort="score_desc", max_clips_per_bin=5, stopping={"positives": 1, "negatives": 3},
        )
        spec.update(overrides)
        return spec

    def dated_task_labels(self, date_bins):
        """Date group labels of a task over files dated Jan 1, Jan 3, Jan 9, Feb 2 2024, and 2025-03-01."""
        dates = ["20240101", "20240103", "20240109", "20240202", "20250301"]
        self.ingest("site1", [f"/aud/site1/A_{d}_060000.wav" for d in dates])
        created = self.project.create_annotation_task(self.make_spec(date_bins=date_bins))
        clips = self.project.load_task(created["task_path"], "u")["clips"]
        return sorted({c["date_group"] for c in clips})

    def test_calendar_date_bins_are_labeled_with_dates(self):
        self.assertEqual(
            self.dated_task_labels({"unit": "week"}),
            ["2024-01-01", "2024-01-08", "2024-01-29", "2025-02-24"],
        )

    def test_date_binning_units(self):
        self.assertEqual(
            self.dated_task_labels({"unit": "month"}),
            ["2024-01", "2024-02", "2025-03"],
        )

    def test_date_binning_year_and_three_days(self):
        self.assertEqual(self.dated_task_labels({"unit": "year"}), ["2024", "2025"])
        # a new project per call is cleaner, but bins are deterministic from the first date
        created = self.project.create_annotation_task(self.make_spec(date_bins={"unit": "3days"}))
        labels = {c["date_group"] for c in self.project.load_task(created["task_path"], "u")["clips"]}
        self.assertIn("2024-01-01", labels)  # Jan 1 and Jan 3 share the first 3-day bin
        self.assertIn("2024-01-07", labels)  # Jan 9 falls in the bin that starts Jan 7
        self.assertNotIn("2024-01-03", labels)

    def test_custom_date_ranges_exclude_outside(self):
        ranges = [{"start": "2024-01-01", "end": "2024-01-03", "label": "early"},
                  {"start": "2024-02-01", "end": "2024-02-28", "label": ""}]
        labels = self.dated_task_labels({"unit": "custom", "ranges": ranges})
        self.assertEqual(labels, ["2024-02-01_2024-02-28", "early"])  # Jan 9, 2025 are outside

    def test_custom_date_ranges_must_not_overlap(self):
        self.ingest("site1", ["/aud/site1/A_20240101_060000.wav"])
        ranges = [{"start": "2024-01-01", "end": "2024-01-10"}, {"start": "2024-01-05", "end": "2024-01-20"}]
        with self.assertRaises(ProjectError):
            self.project.create_annotation_task(self.make_spec(date_bins={"unit": "custom", "ranges": ranges}))

    def test_binned_selection_with_top(self):
        self.ingest("site1", [f"/aud/site1/F{i}.wav" for i in range(30)])
        spec = self.make_spec(selection="binned", n_per_stratum=2, bin_edges=[0, 0.5, 0.75, 1.0],
                              include_top=True, n_top=4)
        created = self.project.create_annotation_task(spec)
        clips = self.project.load_task(created["task_path"], "u")["clips"]
        counts = {}
        for c in clips:
            counts[c["selection_group"]] = counts.get(c["selection_group"], 0) + 1
        self.assertEqual(counts, {"bin 1": 2, "bin 2": 2, "bin 3": 2, "top": 4})
        keys = [(c["recording_id"], c["start_time"]) for c in clips]
        self.assertEqual(len(keys), len(set(keys)))  # no clip is selected twice
        top_scores = sorted((c["score"] for c in clips if c["selection_group"] == "top"), reverse=True)
        all_scores = sorted((c["score"] for c in clips), reverse=True)
        self.assertEqual(top_scores, all_scores[:4])  # the top set really is the highest-scoring
        with self.assertRaises(ProjectError):
            self.project.create_annotation_task(self.make_spec(include_top=True, n_top=5))  # not binned

    def test_comments_without_annotation(self):
        self.ingest("site1", ["/aud/site1/A.wav"])
        spec = self.make_spec(name="C", n_per_stratum=2)
        created = self.project.create_annotation_task(spec)
        clip = self.project.load_task(created["task_path"], "alice")["clips"][0]
        item = {k: clip[k] for k in ("recording_id", "start_time", "end_time", "class_name")}
        self.project.set_comments("alice", created["task_id"], [{**item, "comment": "faint call"}])
        loaded = self.project.load_task(created["task_path"], "alice")["clips"][0]
        self.assertEqual((loaded["annotation"], loaded["comments"]), ("", "faint call"))
        self.assertEqual(self.project.dashboard("alice")["annotations"]["total"], 0)  # not a label
        self.assertEqual(self.project.load_task(created["task_path"], "bob")["clips"][0]["comments"], "")
        self.project.set_comments("alice", created["task_id"], [{**item, "comment": "edited"}])
        self.assertEqual(self.project.load_task(created["task_path"], "alice")["clips"][0]["comments"], "edited")
        self.project.set_comments("alice", created["task_id"], [{**item, "comment": ""}])
        self.assertEqual(self.project.load_task(created["task_path"], "alice")["clips"][0]["comments"], "")

    def test_site_metadata_import_and_stratification(self):
        self.ingest("site1", ["/aud/site1/A.wav"])
        self.ingest("site2", ["/aud/site2/B.wav"], seed=5)
        self.ingest("site3", ["/aud/site3/C.wav"], seed=9)
        csv = self.tmp / "sites.csv"
        csv.write_text("Site ID,Lat,Lon,Habitat Type,Elev\nsite1,45.5,-122.1,forest,100\nsite2,45.6,-122.2,forest,250\nother,1,2,marsh,\n")

        info = self.project.read_site_metadata(csv)
        self.assertEqual({c["name"]: c["type"] for c in info["columns"]},
                         {"Site ID": "text", "Lat": "number", "Lon": "number", "Habitat Type": "text", "Elev": "integer"})
        match = self.project.preview_site_metadata(csv, "Site ID")
        self.assertEqual((match["matched"], match["project_only"], match["file_only"]),
                         (["site1", "site2"], ["site3"], ["other"]))
        with self.assertRaises(Exception):
            self.project.preview_site_metadata(csv, "Habitat Type")  # not unique

        result = self.project.import_site_metadata(csv, "Site ID", "Lat", "Lon", ["Habitat Type", "Elev"], False, "overwrite")
        self.assertEqual((result["updated"], result["ignored"]), (2, 1))
        self.assertEqual([c["name"] for c in self.project.site_columns()], ["habitat_type", "elev"])
        rows = self.project.db.db.execute(
            "SELECT name, latitude, habitat_type, elev FROM deployments ORDER BY name").fetchall()
        self.assertEqual(rows, [("site1", 45.5, "forest", 100), ("site2", 45.6, "forest", 250), ("site3", None, None, None)])

        # creating the file's unmatched deployments
        result = self.project.import_site_metadata(csv, "Site ID", "Lat", "Lon", ["Habitat Type", "Elev"], True, "overwrite")
        self.assertEqual((result["updated"], result["created"], result["ignored"]), (2, 1, 0))
        self.assertEqual(
            self.project.db.db.execute("SELECT latitude, habitat_type FROM deployments WHERE name = 'other'").fetchone(),
            (1.0, "marsh"))
        self.project.db.db.execute("DELETE FROM deployments WHERE name = 'other'")

        created = self.project.create_annotation_task(self.make_spec(by_deployment=False, site_field="habitat_type"))
        loaded = self.project.load_task(created["task_path"], "u")
        self.assertEqual(loaded["task"]["stratification"]["site"], {"column": "habitat_type"})
        self.assertEqual({c["habitat_type"] for c in loaded["clips"]}, {"forest", None})
        with self.assertRaises(ProjectError):
            self.project.create_annotation_task(self.make_spec(by_deployment=False, site_field="nope"))

        self.project.close()
        self.project = Project.open(self.tmp / "proj")  # the new columns survive a reopen
        self.assertEqual(len(self.project.site_columns()), 2)

    def test_description_persists(self):
        self.assertEqual(self.project.dashboard("u")["project"]["description"], "")
        self.project.set_description("Owl survey, 12 sites")
        self.project.close()
        self.project = Project.open(self.tmp / "proj")
        self.assertEqual(self.project.dashboard("u")["project"]["description"], "Owl survey, 12 sites")

    def test_species_summary_and_detail(self):
        dep_a, _ = self.ingest("siteA", ["/aud/siteA/A_20240101_060000.wav", "/aud/siteA/B_20240110_060000.wav"])
        dep_b, _ = self.ingest("siteB", ["/aud/siteB/C_20240101_060000.wav"], seed=5)
        before = self.project.species_summary(0.0)
        a = next(s for s in before["species"] if s["name"] == "a")
        self.assertEqual(a["clips_above"], 6)  # threshold 0 counts every clip
        self.assertEqual(a["sites_detected"], 2)
        self.assertEqual((a["sites_confirmed"], a["state"], a["annotated"]), (0, "candidate", 0))
        self.assertTrue(all(s["status"] == "unreviewed" for s in a["sites"]))

        detail = self.project.species_detail("a", 0.0)
        self.assertEqual(sum(b["unannotated"] for b in detail["histogram"]), 6)
        self.assertEqual(len(detail["histogram"]), 10)
        self.assertEqual(sum(w["clips"] for w in detail["weekly"]), 6)
        self.assertEqual(len(detail["best_clips"]), 2)  # one per deployment

        clip = detail["best_clips"][0]
        item = {"recording_id": clip["recording_id"], "start_time": clip["start_time"],
                "end_time": clip["end_time"], "class_name": "a", "annotation": "yes"}
        self.project.set_annotations("alice", "t", [item])
        after = self.project.species_summary(0.0)
        a = next(s for s in after["species"] if s["name"] == "a")
        self.assertEqual((a["sites_confirmed"], a["state"], a["annotated"]), (1, "confirmed", 1))
        self.assertEqual(sorted(s["status"] for s in a["sites"]), ["confirmed", "unreviewed"])
        detail = self.project.species_detail("a", 0.0)
        self.assertEqual(sum(b["yes"] for b in detail["histogram"]), 1)
        self.assertEqual(sum(b["unannotated"] for b in detail["histogram"]), 5)
        self.assertEqual(detail["best_clips"][0]["label"], "yes")  # confirmed clips first
        self.assertEqual(detail["best_clips"][0]["recording_id"], clip["recording_id"])

        # a high threshold leaves only the confirmed site
        high = self.project.species_summary(1.1)
        a = next(s for s in high["species"] if s["name"] == "a")
        self.assertEqual((a["clips_above"], a["sites_detected"], a["sites_confirmed"]), (0, 1, 1))
        with self.assertRaises(ProjectError):
            self.project.species_detail("nope", 0.5)

    def test_score_summary(self):
        self.ingest("siteA", ["/aud/siteA/A_20240101_060000.wav", "/aud/siteA/B_20240110_060000.wav"])
        self.ingest("siteB", ["/aud/siteB/C_20240101_060000.wav"], seed=5)
        everything = self.project.score_summary(["a"], None, None, None)["summaries"][0]
        self.assertEqual((everything["name"], everything["clips"]), ("a", 6))
        self.assertLessEqual(everything["min"], everything["median"])
        self.assertLessEqual(everything["median"], everything["p99"])
        self.assertLessEqual(everything["p99"], everything["max"])
        one_site = self.project.score_summary(["a", "b"], ["siteB"], None, None)["summaries"]
        self.assertEqual([s["name"] for s in one_site], ["a", "b"])
        self.assertEqual(one_site[0]["clips"], 2)
        later = self.project.score_summary(["a"], None, "2024-01-05", None)["summaries"][0]
        self.assertEqual(later["clips"], 2)
        with self.assertRaises(ProjectError):
            self.project.score_summary(["nope"], None, None, None)

    def test_task_progress_counts_clips_by_species(self):
        task = {"clips": [
            {"recording_id": 1, "class_name": "a", "start_time": 0, "end_time": 3, "score": .9},
            {"recording_id": 1, "class_name": "a", "start_time": 3, "end_time": 6, "score": .8},
            {"recording_id": 1, "class_name": "b", "start_time": 0, "end_time": 3, "score": .7}],
            "stratification": {}}
        progress = _task_progress(task, {(1, "a", 0, 3000): "yes", (1, "b", 0, 3000): "no"})
        self.assertEqual(progress["species"], [
            {"name": "a", "total": 2, "yes": 1, "no": 0, "uncertain": 0},
            {"name": "b", "total": 1, "yes": 0, "no": 1, "uncertain": 0}])

    def test_site_metadata_overlap_and_choice(self):
        self.ingest("site1", ["/aud/site1/A.wav"])
        self.ingest("site2", ["/aud/site2/B.wav"], seed=5)
        first = self.tmp / "first.csv"
        first.write_text("name,Lat,Lon,Habitat\nsite1,45.5,-122.1,forest\nsite2,,,\n")
        self.project.import_site_metadata(first, "name", "Lat", "Lon", ["Habitat"], False, "overwrite")

        again = self.tmp / "again.csv"
        again.write_text("name,Lat,Lon,Habitat,Elev\nsite1,46.0,-122.1,marsh,100\nsite2,10,20,forest,200\n")
        overlap = self.project.site_metadata_overlap(again, "name", "Lat", "Lon", ["Habitat", "Elev"])
        self.assertEqual(overlap["existing"], 3)  # site1's latitude, longitude and habitat
        self.assertEqual(overlap["changed"], 2)  # latitude and habitat differ, longitude is the same
        self.assertEqual(
            {c["name"]: (c["existing"], c["changed"]) for c in overlap["columns"]},
            {"latitude": (1, 1), "longitude": (1, 0), "Habitat": (1, 1)})

        with self.assertRaises(ProjectError):
            self.project.import_site_metadata(again, "name", "Lat", "Lon", ["Habitat"], False, "ask")

        def stored():
            return self.project.db.db.execute(
                "SELECT name, latitude, longitude, habitat FROM deployments ORDER BY name").fetchall()

        self.project.import_site_metadata(again, "name", "Lat", "Lon", ["Habitat"], False, "skip")
        self.assertEqual(stored(), [("site1", 45.5, -122.1, "forest"), ("site2", 10.0, 20.0, "forest")])

        self.project.import_site_metadata(again, "name", "Lat", "Lon", ["Habitat"], False, "overwrite")
        self.assertEqual(stored(), [("site1", 46.0, -122.1, "marsh"), ("site2", 10.0, 20.0, "forest")])

        no_overlap = self.project.site_metadata_overlap(again, "name", None, None, ["Elev"])
        self.assertEqual((no_overlap["existing"], no_overlap["columns"]), (0, []))

    def test_deployment_table_edit(self):
        self.ingest("site1", ["/aud/site1/A.wav"])
        self.ingest("site2", ["/aud/site2/B.wav"], seed=5)
        csv = self.tmp / "sites.csv"
        csv.write_text("name,Lat,Habitat,Elev\nsite1,45.5,forest,100\n")
        self.project.import_site_metadata(csv, "name", "Lat", None, ["Habitat", "Elev"], False, "overwrite")

        table = self.project.deployment_table()
        self.assertEqual(
            [(c["name"], c["type"], c["editable"]) for c in table["columns"]],
            [("name", "text", False), ("latitude", "number", True), ("longitude", "number", True),
             ("habitat", "text", True), ("elev", "integer", True), ("recordings", "integer", False),
             ("scored_recordings", "integer", False), ("first_recording", "text", False),
             ("last_recording", "text", False)])
        by_name = {r["values"]["name"]: r for r in table["rows"]}
        self.assertEqual(by_name["site1"]["values"]["habitat"], "forest")
        self.assertEqual((by_name["site2"]["values"]["habitat"], by_name["site2"]["values"]["recordings"]), (None, 1))

        id1, id2 = by_name["site1"]["id"], by_name["site2"]["id"]
        for bad in ({"name": "x"}, {"latitude": 91}, {"latitude": "north"}, {"elev": 1.5}, {"habitat": 3}, {"recordings": 5}):
            with self.assertRaises(ProjectError):
                self.project.update_deployments([{"id": id2, "values": {"habitat": "marsh"}}, {"id": id1, "values": bad}])
        with self.assertRaises(ProjectError):
            self.project.update_deployments([{"id": 999, "values": {"habitat": "marsh"}}])
        self.assertIsNone(  # a rejected save wrote nothing
            {r["values"]["name"]: r for r in self.project.deployment_table()["rows"]}["site2"]["values"]["habitat"])

        result = self.project.update_deployments([
            {"id": id1, "values": {"habitat": None, "elev": 250.0}},
            {"id": id2, "values": {"latitude": 1, "habitat": "marsh"}},
        ])
        self.assertEqual(result["updated"], 2)
        rows = {r["values"]["name"]: r["values"] for r in self.project.deployment_table()["rows"]}
        self.assertEqual((rows["site1"]["habitat"], rows["site1"]["elev"]), (None, 250))
        self.assertEqual((rows["site2"]["latitude"], rows["site2"]["habitat"]), (1.0, "marsh"))

    def test_deployment_table_export_round_trip(self):
        self.ingest("site1", ["/aud/site1/A.wav"])
        self.ingest("site2", ["/aud/site2/B.wav"], seed=5)
        csv = self.tmp / "sites.csv"
        csv.write_text("name,Lat,Lon,Habitat,Elev\nsite1,45.5,-122.1,forest,100\nsite2,,,,\n")
        self.project.import_site_metadata(csv, "name", "Lat", "Lon", ["Habitat", "Elev"], False, "overwrite")

        exported = self.tmp / "out" / "deployments.csv"
        result = self.project.export_deployment_table(exported)
        self.assertEqual((result["rows"], result["columns"]), (2, ["name", "latitude", "longitude", "habitat", "elev"]))
        self.assertEqual(
            exported.read_text().splitlines(),
            ["name,latitude,longitude,habitat,elev", "site1,45.5,-122.1,forest,100", "site2,,,,"])

        # edited elsewhere, then imported again over the stored values
        exported.write_text("name,latitude,longitude,habitat,elev\nsite1,46.0,-122.1,marsh,100\nsite2,1.5,2.5,forest,\n")
        overlap = self.project.site_metadata_overlap(exported, "name", "latitude", "longitude", ["habitat", "elev"])
        self.assertEqual((overlap["existing"], overlap["changed"]), (4, 2))
        self.project.import_site_metadata(exported, "name", "latitude", "longitude", ["habitat", "elev"], False, "overwrite")
        rows = {r["values"]["name"]: r["values"] for r in self.project.deployment_table()["rows"]}
        self.assertEqual((rows["site1"]["latitude"], rows["site1"]["habitat"], rows["site1"]["elev"]), (46.0, "marsh", 100))
        self.assertEqual((rows["site2"]["latitude"], rows["site2"]["habitat"], rows["site2"]["elev"]), (1.5, "forest", None))

    def test_site_metadata_reserved_word_columns(self):
        self.ingest("site1", ["/aud/site1/A.wav"])
        self.ingest("site2", ["/aud/site2/B.wav"], seed=5)
        csv = self.tmp / "sites.csv"
        csv.write_text("name,Group,Order,Habitat\nsite1,north,1,forest\nsite2,south,2,marsh\n")
        result = self.project.import_site_metadata(csv, "name", None, None, ["Group", "Order", "Habitat"], False, "overwrite")
        self.assertEqual([c["name"] for c in result["columns"]], ["group", "order", "habitat"])
        created = self.project.create_annotation_task(self.make_spec(by_deployment=False, site_field="group"))
        loaded = self.project.load_task(created["task_path"], "u")
        self.assertEqual({c["group"] for c in loaded["clips"]}, {"north", "south"})

    def test_ingest_into_deployment_with_site_metadata(self):
        self.ingest("site1", ["/aud/site1/A.wav"])
        csv = self.tmp / "sites.csv"
        csv.write_text("name,Group\nsite1,north\n")
        self.project.import_site_metadata(csv, "name", None, None, ["Group"], False, "overwrite")
        info = self.project.begin_ingest("site1")
        self.assertEqual(info["scored_files"], ["/aud/site1/A.wav"])

    def test_reopens_after_crash(self):
        """A killed process (no clean close) must not leave an unopenable project."""
        crash_script = (
            "import os, signal, sys, numpy as np\n"
            "from project_db import Project\n"
            "p = Project.create(sys.argv[1], 'K', {}, ['a', 'b'])\n"
            "info = p.begin_ingest('s')\n"
            "p.ingest_batch(info['deployment_id'], ['/x/a.wav'] * 2, [0., 3.], [3., 6.], np.zeros((2, 2)))\n"
            "p.commit_ingest(info['deployment_id'])\n"
            "os.kill(os.getpid(), signal.SIGKILL)\n"
        )
        folder = self.tmp / "crashed"
        subprocess.run([sys.executable, "-c", crash_script, str(folder)], cwd=os.getcwd())
        reopened = Project.open(folder)
        self.addCleanup(reopened.close)
        self.assertEqual(reopened.dashboard("alice")["totals"]["windows"], 2)

    def test_moved_project_reads_its_scores(self):
        self.ingest("site1", ["/aud/site1/A.wav"])
        self.project.close()
        moved = self.tmp / "moved"
        shutil.copytree(self.tmp / "proj", moved)
        shutil.rmtree(self.tmp / "proj")  # a stored path to the old location would now fail
        self.project = Project.open(moved)
        self.assertEqual(self.project.dashboard("alice")["totals"]["windows"], 2)
        scores = self.project.db.get_scores()
        self.assertEqual(len(scores), 2)
        self.assertEqual(self.project.species_summary(0.0)["threshold"], 0.0)


if __name__ == "__main__":
    unittest.main()
