"""Tests for importing annotation tables (label_import.py, Project.import_annotation_table).

Run from the backend/ directory:
    uv run python -m unittest tests.test_label_import -v
"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

import pandas as pd

import label_export
from project_db import TASK_FORMAT_VERSION, Project, ProjectError
from tests.test_project_db import CLASSES, make_scores

NAME = "20240101_060000.wav"  # recorders often name files by timestamp only


class TwoSiteProjectCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.audio = self.tmp / "audio"
        self.project = Project.create(self.tmp / "proj", "Test", {"model": "x"}, CLASSES)
        self.addCleanup(self.project.close)
        # the same base name in two deployments
        for site in ("site1", "site2"):
            info = self.project.begin_ingest(site)
            self.project.ingest_batch(
                info["deployment_id"], [str(self.audio / site / NAME)] * 2, [0.0, 3.0], [3.0, 6.0], make_scores(2, 1)
            )
            self.project.commit_ingest(info["deployment_id"])

    def spec(self, rows, **overrides):
        path = self.tmp / "labels.csv"
        pd.DataFrame(rows).to_csv(path, index=False)
        spec = dict(
            labels_path=str(path), label_column="annotation", class_column=None, class_name="a", class_map={},
            label_map={}, user_id="sam", user_column=None, comment_column=None, low_freq_column=None,
            high_freq_column=None, audio_root=str(self.audio), path_replace=None, create_missing=True, deployment=None,
            grouping="parent_folder",
        )
        spec.update(overrides)
        return spec

    def annotations(self):
        return self.project.db.db.execute(
            "SELECT r.filename, a.start_time, a.label, a.label_type, a.provenance, a.low_freq "
            "FROM annotations a JOIN recordings r ON r.id = a.recording_id ORDER BY 1, 2"
        ).fetchall()



class AnnotationImportTest(TwoSiteProjectCase):
    def test_same_base_name_in_two_deployments_is_matched_by_relative_path(self):
        spec = self.spec([
            {"file": f"site1/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes"},
            {"file": f"site2/{NAME}", "start_time": 3, "end_time": 6, "annotation": "no"},
        ])
        preview = self.project.preview_annotation_import(spec)
        self.assertTrue(preview["ok"], preview["errors"])
        self.assertEqual(preview["recordings"], {"matched": 2, "to_create": 0, "new_deployments": []})
        self.project.import_annotation_table(spec)
        rows = self.annotations()
        self.assertEqual([(Path(r[0]).parent.name, r[1], r[4]) for r in rows], [("site1", 0.0, "sam"), ("site2", 3.0, "sam")])

    def test_absolute_paths_from_another_audio_root_are_swapped(self):
        old = "/old/machine/audio"
        spec = self.spec([
            {"file": f"{old}/site1/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes"},
            {"file": f"{old}/site2/{NAME}", "start_time": 3, "end_time": 6, "annotation": "no"},
        ], audio_root=None, path_replace=[old, str(self.audio)])
        preview = self.project.preview_annotation_import(spec)
        self.assertTrue(preview["ok"], preview["errors"])
        self.assertEqual(preview["recordings"], {"matched": 2, "to_create": 0, "new_deployments": []})
        # without the swap they are different recordings
        self.assertEqual(self.project.preview_annotation_import({**spec, "path_replace": None})["recordings"]["to_create"], 2)
        # a prefix that is only a partial folder name does not match
        self.assertEqual(self.project.preview_annotation_import({**spec, "path_replace": ["/old/machine/aud", str(self.audio)]})["recordings"]["to_create"], 2)
        with self.assertRaises(ProjectError):
            self.project.preview_annotation_import({**spec, "path_replace": [old]})

    def test_table_description_and_preview_example(self):
        spec = self.spec([{"file": f"site1/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes"}])
        from label_import import describe_table
        info = describe_table(spec["labels_path"])
        self.assertEqual((info["n_rows"], info["n_files"], info["first_file"]), (1, 1, f"site1/{NAME}"))
        preview = self.project.preview_annotation_import(spec)
        self.assertEqual(preview["example"], [f"site1/{NAME}", str(self.audio / "site1" / NAME)])
        self.assertEqual(preview["classes"], 1)

    def test_relative_file_without_audio_root_is_never_stored(self):
        spec = self.spec([{"file": NAME, "start_time": 0, "end_time": 3, "annotation": "yes"}], audio_root=None)
        preview = self.project.preview_annotation_import(spec)
        self.assertFalse(preview["ok"])
        with self.assertRaises(ProjectError):
            self.project.import_annotation_table(spec)
        self.assertEqual(self.annotations(), [])
        # without creating recordings the row is only left out
        preview = self.project.preview_annotation_import({**spec, "create_missing": False})
        self.assertTrue(preview["ok"])
        self.assertEqual(sum(preview["skipped"].values()), 1)

    def test_missing_recordings_are_created_in_a_deployment(self):
        spec = self.spec([
            {"file": f"site3/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes"},
            {"file": f"site1/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes"},
        ])
        self.assertEqual(
            self.project.preview_annotation_import(spec)["recordings"],
            {"matched": 1, "to_create": 1, "new_deployments": ["site3"]},
        )
        summary = self.project.import_annotation_table(spec)
        self.assertEqual(summary["recordings_created"], 1)
        created = self.project.db.db.execute(
            "SELECT r.filename, r.datetime, d.name, r.score_chunk_path FROM recordings r "
            "JOIN deployments d ON d.id = r.deployment_id WHERE d.name = 'site3'"
        ).fetchall()
        self.assertEqual(len(created), 1)
        self.assertEqual(created[0][0], str(self.audio / "site3" / NAME))
        self.assertIsNotNone(created[0][1])  # datetime parsed from the file name
        self.assertIsNone(created[0][3])  # no scores

    def test_created_recordings_can_be_scored_later(self):
        self.project.import_annotation_table(self.spec(
            [{"file": f"site3/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes"}]
        ))
        info = self.project.begin_ingest("site3")
        self.assertEqual(info["scored_files"], [])
        path = str(self.audio / "site3" / NAME)
        self.project.ingest_batch(info["deployment_id"], [path], [0.0], [3.0], make_scores(1, 2))
        self.assertEqual(self.project.commit_ingest(info["deployment_id"]), 1)
        self.assertEqual(self.project.begin_ingest("site3")["scored_files"], [path])

    def test_creating_needs_a_deployment(self):
        spec = self.spec(
            [{"file": f"site3/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes"}], grouping=None
        )
        self.assertFalse(self.project.preview_annotation_import(spec)["ok"])

    def test_existing_deployment_coordinates_survive(self):
        dep = self.project.db.db.execute("SELECT id FROM deployments WHERE name = 'site1'").fetchone()[0]
        self.project.db.db.execute("UPDATE deployments SET latitude = 5.0 WHERE id = ?", [dep])
        spec = self.spec(
            [{"file": f"elsewhere/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes"}],
            grouping=None, deployment="site1",
        )
        self.project.import_annotation_table(spec)
        self.assertEqual(self.project.db.db.execute("SELECT latitude FROM deployments WHERE id = ?", [dep]).fetchone()[0], 5.0)

    def test_users_comments_and_replacement(self):
        rows = [
            {"file": f"site1/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes", "who": "ann", "note": "nice"},
            {"file": f"site1/{NAME}", "start_time": 0, "end_time": 3, "annotation": "no", "who": "bob", "note": ""},
            {"file": f"site1/{NAME}", "start_time": 3, "end_time": 6, "annotation": "", "who": "ann", "note": "unsure"},
        ]
        spec = self.spec(rows, user_id=None, user_column="who", comment_column="note")
        self.project.import_annotation_table(spec)
        self.assertEqual([(r[4], r[3]) for r in self.annotations()], [("ann", 1), ("bob", 0)])
        self.assertEqual(self.project.db.db.execute("SELECT COUNT(*) FROM clip_comments").fetchone()[0], 2)
        # importing again replaces rather than duplicates
        self.project.import_annotation_table(spec)
        self.assertEqual(len(self.annotations()), 2)

    def test_frequency_bounds_keep_separate_boxes(self):
        rows = [
            {"file": f"site1/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes", "lo": 1000, "hi": 2000},
            {"file": f"site1/{NAME}", "start_time": 0, "end_time": 3, "annotation": "yes", "lo": 4000, "hi": 5000},
        ]
        spec = self.spec(rows, low_freq_column="lo", high_freq_column="hi")
        self.project.import_annotation_table(spec)
        self.project.import_annotation_table(spec)
        self.assertEqual(sorted(r[5] for r in self.annotations()), [1000.0, 4000.0])

    def test_classes_and_labels_must_be_resolved(self):
        rows = [
            {"file": f"site1/{NAME}", "start_time": 0, "end_time": 3, "annotation": "present", "sp": "zzz"},
            {"file": f"site1/{NAME}", "start_time": 3, "end_time": 6, "annotation": "yes", "sp": "b"},
        ]
        spec = self.spec(rows, class_column="sp", class_name=None)
        preview = self.project.preview_annotation_import(spec)
        self.assertFalse(preview["ok"])
        self.assertEqual(preview["problems"]["unknown_classes"], ["zzz"])
        self.assertEqual(preview["problems"]["unknown_labels"], ["present"])
        spec = {**spec, "class_map": {"zzz": "c"}, "label_map": {"present": "yes"}}
        self.assertTrue(self.project.preview_annotation_import(spec)["ok"])
        spec = {**spec, "class_map": {"zzz": None}}
        preview = self.project.preview_annotation_import(spec)
        self.assertTrue(preview["ok"], preview["errors"])
        self.assertEqual(preview["annotations"], 1)

    def test_request_must_be_complete(self):
        spec = self.spec([{"file": "x", "start_time": 0, "end_time": 3, "annotation": "yes"}])
        del spec["user_id"]
        with self.assertRaises(ProjectError):
            self.project.preview_annotation_import(spec)


class AnnotationExportTest(TwoSiteProjectCase):
    """Exported tables import back (inherits the two-site project of the import tests)."""

    IMPORT_COLUMNS = dict(
        label_column="annotation", class_column="class", class_name=None, user_id=None, user_column="user_id",
        comment_column="comment", low_freq_column="low_freq", high_freq_column="high_freq", audio_root=None,
    )

    def setUp(self):
        super().setUp()
        site1, site2 = (str(self.audio / s / NAME) for s in ("site1", "site2"))
        rid = lambda path: self.project.db.db.execute("SELECT id FROM recordings WHERE filename = ?", [path]).fetchone()[0]
        item = lambda path, start, end, label, cls="a": dict(
            recording_id=rid(path), start_time=start, end_time=end, class_name=cls, annotation=label
        )
        self.project.set_annotations("ann", "task1", [item(site1, 0, 3, "yes"), item(site1, 3, 6, "no")])
        self.project.set_annotations("bob", None, [item(site2, 0, 3, "uncertain", "b")])
        self.project.set_comments("ann", "task1", [
            dict(recording_id=rid(site1), start_time=0, end_time=3, class_name="a", comment="nice"),
            dict(recording_id=rid(site2), start_time=3, end_time=6, class_name="a", comment="only a comment"),
        ])
        (self.project.tasks_dir).mkdir(parents=True, exist_ok=True)
        self.task_path = self.project.tasks_dir / "task1.json"
        self.task_path.write_text(json.dumps({"version": TASK_FORMAT_VERSION, "task_id": "task1", "clips": []}))

    def test_whole_project(self):
        out = self.tmp / "all.csv"
        result = self.project.export_annotations(out, None)
        self.assertEqual((result["annotations"], result["comments"], result["users"]), (3, 2, ["ann", "bob"]))
        table = pd.read_csv(out, keep_default_na=False)
        self.assertEqual(list(table.columns), list(label_export.COLUMNS))
        self.assertEqual(len(table), 4)  # 3 annotations + 1 comment on an unlabeled clip
        self.assertEqual(table.loc[table["annotation"] == "yes", "comment"].item(), "nice")

    def test_one_task(self):
        result = self.project.export_annotations(self.tmp / "t.csv", self.task_path)
        self.assertEqual((result["annotations"], result["comments"], result["users"]), (2, 2, ["ann"]))

    def test_round_trip(self):
        out = self.tmp / "all.csv"
        self.project.export_annotations(out, None)
        other = Project.create(self.tmp / "other", "Other", {"model": "x"}, CLASSES)
        self.addCleanup(other.close)
        for site in ("site1", "site2"):
            info = other.begin_ingest(site)
            other.ingest_batch(info["deployment_id"], [str(self.audio / site / NAME)] * 2, [0.0, 3.0], [3.0, 6.0], make_scores(2, 1))
            other.commit_ingest(info["deployment_id"])
        spec = self.spec([], labels_path=str(out), create_missing=False, deployment=None, grouping=None, class_map={}, **self.IMPORT_COLUMNS)
        preview = other.preview_annotation_import(spec)
        self.assertTrue(preview["ok"], preview["errors"])
        other.import_annotation_table(spec)
        query = ("SELECT r.filename, a.start_time, a.label, a.label_type, a.provenance FROM annotations a "
                 "JOIN recordings r ON r.id = a.recording_id ORDER BY 1, 2, 3")
        self.assertEqual(other.db.db.execute(query).fetchall(), self.project.db.db.execute(query).fetchall())
        self.assertEqual(other.db.db.execute("SELECT COUNT(*) FROM clip_comments").fetchone()[0], 2)


if __name__ == "__main__":
    unittest.main()
