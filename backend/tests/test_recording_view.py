"""Tests for recording_view (events, spectrogram tiles, audio segments) and the review-workspace
methods of project_db.Project.

Run from the backend/ directory:
    uv run python -m unittest tests.test_recording_view -v
"""

import io
import shutil
import struct
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
import scipy.signal
import soundfile as sf

import recording_view
from project_db import Project, ProjectError

SAMPLE_RATE = 16000
CLASSES = ["a", "b"]


def pred(i, class_name, start, end, score=0.5):
    return {"id": i, "class_name": class_name, "start_time": start, "end_time": end, "score": score}


def ann(i, class_name, start, end, label="yes", low=None, high=None):
    return {"id": i, "class_name": class_name, "start_time": start, "end_time": end,
            "low_freq": low, "high_freq": high, "label": label}


def write_tone(path, seconds, frequency, sample_rate=SAMPLE_RATE):
    t = np.arange(int(seconds * sample_rate)) / sample_rate
    sf.write(path, (0.5 * np.sin(2 * np.pi * frequency * t)).astype(np.float32), sample_rate, subtype="PCM_16")


def unpack(blob):
    (n,) = struct.unpack("<I", blob[:4])
    header = json.loads(blob[4:4 + n])
    data = np.frombuffer(blob[4 + n:], dtype=np.uint8)
    return header, data.reshape(header["rows"], header["cols"]) if header["cols"] else data


class PairEventsTest(unittest.TestCase):
    def test_unannotated_predictions_are_unreviewed_events(self):
        events = recording_view.pair_events([pred(1, "a", 3, 6), pred(2, "a", 0, 3)], [])
        self.assertEqual([e["prediction_id"] for e in events], [2, 1])  # sorted by start
        self.assertTrue(all(e["annotation_id"] is None and e["label"] == "" for e in events))

    def test_refined_annotation_stays_with_its_prediction(self):
        events = recording_view.pair_events([pred(1, "a", 0, 3)], [ann(7, "a", 0.8, 1.6, low=2000, high=4000)])
        (event,) = events
        self.assertEqual((event["prediction_id"], event["annotation_id"]), (1, 7))
        self.assertEqual((event["start_time"], event["end_time"], event["low_freq"]), (0.8, 1.6, 2000))
        self.assertEqual(event["model_class"], "a")
        self.assertEqual(event["comment_key"], ["a", 0, 3])  # the prediction's window, whatever the annotation did

    def test_other_class_or_no_overlap_is_a_separate_event(self):
        events = recording_view.pair_events(
            [pred(1, "a", 0, 3)], [ann(7, "b", 0, 3), ann(8, "a", 3, 6)])  # touching is not overlapping
        self.assertEqual(len(events), 3)
        drawn = [e for e in events if e["prediction_id"] is None]
        self.assertEqual({e["annotation_id"] for e in drawn}, {7, 8})
        self.assertTrue(all(e["model_class"] is None and e["score"] is None for e in drawn))

    def test_two_boxes_in_one_window_keep_both(self):
        events = recording_view.pair_events([pred(1, "a", 0, 3)], [ann(7, "a", 0, 1), ann(8, "a", 1.5, 2.5)])
        self.assertEqual(len(events), 2)
        self.assertEqual(sorted(e["annotation_id"] for e in events), [7, 8])
        self.assertEqual(sum(e["prediction_id"] is not None for e in events), 1)

    def test_best_overlap_wins_and_is_one_to_one(self):
        predictions = [pred(1, "a", 0, 3), pred(2, "a", 3, 6)]
        events = recording_view.pair_events(predictions, [ann(7, "a", 2.5, 5.5), ann(8, "a", 0, 3)])
        by_prediction = {e["prediction_id"]: e["annotation_id"] for e in events if e["prediction_id"]}
        self.assertEqual(by_prediction, {1: 8, 2: 7})  # the exact match is not stolen by the larger overlap


class TileTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.path = str(self.tmp / "tone.wav")
        write_tone(self.path, 70, 2000)  # 70 s: tiles 0, 1 and a short tile 2

    def test_tone_lands_in_the_expected_row(self):
        header, pixels = unpack(recording_view.spectrogram_tile(self.path, 0, 512))
        self.assertEqual((header["rows"], header["fmax"]), (256, 8000))
        row = pixels.mean(axis=1).argmax()
        frequency = (255 - row + 1) * SAMPLE_RATE / 512  # row 0 is the top (highest) bin; bins start at 1
        self.assertAlmostEqual(frequency, 2000, delta=SAMPLE_RATE / 512)

    def test_tiles_join_without_gaps_and_match_the_whole_file(self):
        window = 512
        t0, t1 = (unpack(recording_view.spectrogram_tile(self.path, k, window))[0] for k in (0, 1))
        cols0 = t0["cols"]
        self.assertAlmostEqual(t1["t0"], cols0 * t0["column_seconds"], places=6)
        samples, _ = sf.read(self.path, dtype="float32")
        _, _, power = scipy.signal.spectrogram(samples, fs=SAMPLE_RATE, nperseg=window, noverlap=window // 2, nfft=window)
        db = 10 * np.log10(power[1:] + 1e-30)
        expected = np.round(np.clip((db + 150) / 150, 0, 1)[::-1] * 255)
        _, tile1 = unpack(recording_view.spectrogram_tile(self.path, 1, window))
        np.testing.assert_allclose(tile1[:, :50], expected[:, cols0:cols0 + 50], atol=1)

    def test_last_tile_is_shorter_and_past_the_end_is_an_error(self):
        window = 1024
        full, _ = unpack(recording_view.spectrogram_tile(self.path, 0, window))
        last, pixels = unpack(recording_view.spectrogram_tile(self.path, 2, window))
        self.assertLess(last["cols"], full["cols"])
        self.assertEqual(pixels.shape, (512, last["cols"]))
        with self.assertRaises(recording_view.RecordingError):
            recording_view.spectrogram_tile(self.path, 3, window)

    def test_invalid_window_size(self):
        with self.assertRaises(recording_view.RecordingError):
            recording_view.spectrogram_tile(self.path, 0, 500)

    def test_audio_segment(self):
        wav = recording_view.audio_segment(self.path, 10.0, 12.5)
        samples, rate = sf.read(io.BytesIO(wav))
        self.assertEqual(rate, SAMPLE_RATE)
        self.assertEqual(len(samples), int(2.5 * SAMPLE_RATE))
        with self.assertRaises(recording_view.RecordingError):
            recording_view.audio_segment(self.path, 0, recording_view.MAX_SEGMENT_SECONDS + 1)
        with self.assertRaises(recording_view.RecordingError):
            recording_view.audio_segment(self.path, 100, 101)


class ProjectRecordingsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.project = Project.create(self.tmp / "proj", "Test", {"model": "x"}, CLASSES)
        self.addCleanup(self.project.close)
        self.audio = str(self.tmp / "rec1.wav")
        write_tone(self.audio, 12, 1000)
        info = self.project.begin_ingest("site1")
        scores = np.array([[0.9, 0.1], [0.2, 0.7], [0.3, 0.2], [0.05, 0.1]], dtype=np.float16)
        self.project.ingest_batch(info["deployment_id"], [self.audio] * 4, [0, 3, 6, 9], [3, 6, 9, 12], scores)
        self.project.commit_ingest(info["deployment_id"])
        self.rid = self.project.db.db.execute("SELECT id FROM recordings").fetchone()[0]
        # every clip scoring at least 0.5: a at 0-3 s and b at 3-6 s
        self.task = self.make_task(classes=["a", "b"], selection="all", min_score=0.5)

    def make_task(self, **overrides):
        self.n_tasks = getattr(self, "n_tasks", 0) + 1  # a task's file is named after its name and the second
        spec = dict(
            name=f"S{self.n_tasks}", classes=["a"], selection="top", n_per_stratum=100, bin_edges=None,
            include_top=False, n_top=None, by_deployment=False, by_file=False, site_field=None, date_bins=None,
            min_score=None, max_score=None, deployments=None, start_date=None, end_date=None, random_seed=None,
            sort="score_desc", max_clips_per_bin=5, stopping={"positives": 1, "negatives": 3},
        )
        return self.project.create_annotation_task({**spec, **overrides})

    def events(self, user="alice"):
        return self.project.recording_events(self.rid, user, self.task["task_path"])

    def test_events_are_the_clips_of_the_tasks(self):
        result = self.events()
        self.assertEqual(result["recording"]["duration"], 12)
        self.assertEqual([(e["class_name"], e["start_time"]) for e in result["events"]], [("a", 0), ("b", 3)])
        self.assertTrue(all(e["clip_id"] is not None and e["model_class"] == e["class_name"] for e in result["events"]))
        self.assertTrue(all(e["task_id"] == self.task["task_id"] for e in result["events"]))
        self.assertAlmostEqual(result["scores"]["min"], 0.7, places=2)

    def test_the_soundscape_view_has_no_task_and_shows_the_clips_of_all_tasks(self):
        other = self.make_task()  # class a: all four windows, one of them (a at 0) also in the first task
        events = self.project.recording_events(self.rid, "alice", None)["events"]
        self.assertEqual([(e["class_name"], e["start_time"]) for e in events], [("a", 0), ("a", 3), ("b", 3), ("a", 6), ("a", 9)])
        self.assertTrue(all(e["clip_id"] is None for e in events))  # no task is being reviewed
        by = {(e["class_name"], e["start_time"]): e["task_id"] for e in events}
        self.assertEqual(by[("a", 0)], self.task["task_id"])  # in both: the first task holds it
        self.assertEqual((by[("b", 3)], by[("a", 6)]), (self.task["task_id"], other["task_id"]))
        listed = self.project.list_recordings("alice", None, 0, 10)
        self.assertEqual(listed["total"], 1)
        self.assertEqual((listed["recordings"][0]["detections"], listed["recordings"][0]["annotations"]), (5, 0))
        self.assertEqual(self.project.list_recordings("alice", 999, 0, 10)["total"], 0)

    def test_the_reviewed_task_marks_its_clips_among_the_others(self):
        other = self.make_task()
        events = self.project.recording_events(self.rid, "alice", other["task_path"])["events"]
        by = {(e["class_name"], e["start_time"]): e for e in events}
        self.assertEqual(len(events), 5)
        self.assertIsNone(by[("b", 3)]["clip_id"])  # another task's clip: backdrop, still editable
        self.assertEqual(by[("b", 3)]["task_id"], self.task["task_id"])
        loaded = self.project.load_task(other["task_path"], "alice")
        ids = {c["start_time"]: c["id"] for c in loaded["clips"]}
        self.assertEqual(by[("a", 0)]["clip_id"], ids[0])  # a clip of both tasks is the reviewed task's
        self.assertEqual(by[("a", 0)]["task_id"], other["task_id"])
        # a label on a clip that belongs to the other task counts in that task
        item = {"recording_id": self.rid, "start_time": 3.0, "end_time": 6.0, "class_name": "b"}
        self.project.save_annotation("alice", self.rid, {
            "annotation_id": None, "drawn": False, "task_id": by[("b", 3)]["task_id"], "class_name": "b",
            "start_time": 3.0, "end_time": 6.0, "low_freq": None, "high_freq": None, "label": "yes"})
        listed = next(t for t in self.project.list_tasks("alice") if t["task_id"] == self.task["task_id"])
        self.assertEqual(listed["clips"]["yes"], 1)

    def test_tasks_added_later_are_picked_up(self):
        self.assertEqual(len(self.events()["events"]), 2)
        self.make_task()
        self.assertEqual(len(self.events()["events"]), 5)

    def test_annotation_lifecycle(self):
        first = self.events()["events"][0]
        base = {"annotation_id": None, "drawn": False, "task_id": None, "class_name": "a",
                "start_time": 0.0, "end_time": 3.0, "low_freq": None, "high_freq": None, "label": "yes"}
        annotation_id = self.project.save_annotation("alice", self.rid, base)
        event = self.events()["events"][0]
        self.assertEqual((event["annotation_id"], event["label"]), (annotation_id, "yes"))
        self.assertEqual(self.events("bob")["events"][0]["label"], "")  # annotations are per user

        refined = {**base, "annotation_id": annotation_id, "start_time": 0.5, "end_time": 1.5,
                   "low_freq": 800.0, "high_freq": 1200.0, "label": "uncertain"}
        self.assertEqual(self.project.save_annotation("alice", self.rid, refined), annotation_id)
        event = self.events()["events"][0]
        self.assertEqual((event["start_time"], event["low_freq"], event["label"]), (0.5, 800.0, "uncertain"))
        self.assertEqual(event["clip_id"], first["clip_id"])  # still attached

        self.project.delete_annotation("alice", self.rid, annotation_id, False)
        event = self.events()["events"][0]
        self.assertEqual((event["annotation_id"], event["label"], event["start_time"]), (None, "", 0))

    def test_drawn_event_and_its_comment_follow_the_annotation(self):
        drawn = {"annotation_id": None, "drawn": True, "task_id": None, "class_name": "b", "start_time": 7.0, "end_time": 8.0,
                 "low_freq": 500.0, "high_freq": 900.0, "label": "yes"}
        annotation_id = self.project.save_annotation("alice", self.rid, drawn)
        event = next(e for e in self.events()["events"] if e["annotation_id"] == annotation_id)
        self.assertIsNone(event["clip_id"])
        self.assertIsNone(event["model_class"])
        key = dict(zip(("class_name", "start_time", "end_time"), event["comment_key"]))
        self.project.set_comments("alice", None, [{**key, "recording_id": self.rid, "comment": "weak call"}])
        moved = {**drawn, "annotation_id": annotation_id, "class_name": "a", "start_time": 7.5}
        self.project.save_annotation("alice", self.rid, moved)
        event = next(e for e in self.events()["events"] if e["annotation_id"] == annotation_id)
        self.assertEqual((event["class_name"], event["comment"]), ("a", "weak call"))
        self.project.delete_annotation("alice", self.rid, annotation_id, True)
        self.assertEqual(len(self.events()["events"]), 2)
        comments = self.project.db.db.execute("SELECT COUNT(*) FROM clip_comments").fetchone()[0]
        self.assertEqual(comments, 0)

    def test_comment_on_an_unreviewed_clip(self):
        event = self.events()["events"][1]
        key = dict(zip(("class_name", "start_time", "end_time"), event["comment_key"]))
        self.project.set_comments("alice", None, [{**key, "recording_id": self.rid, "comment": "check"}])
        self.assertEqual(self.events()["events"][1]["comment"], "check")
        self.assertEqual(self.project.dashboard("alice")["annotations"]["total"], 0)

    def test_task_clips_are_the_candidates(self):
        task = self.make_task()  # the top clips of class a: all four windows, whatever their score
        loaded = self.project.load_task(task["task_path"], "alice")
        clip_ids = {c["start_time"]: c["id"] for c in loaded["clips"]}
        self.assertEqual(sorted(clip_ids), [0, 3, 6, 9])

        events = self.project.recording_events(self.rid, "alice", task["task_path"])["events"]
        by_start = {(e["class_name"], e["start_time"]): e for e in events}
        self.assertEqual(sorted(by_start), [("a", 0), ("a", 3), ("a", 6), ("a", 9), ("b", 3)])  # the first task's b clip is backdrop
        low = by_start[("a", 3)]
        self.assertEqual((low["clip_id"], low["model_class"]), (clip_ids[3], "a"))
        self.assertAlmostEqual(low["score"], 0.2, places=2)
        self.assertEqual(low["comment_key"], ["a", 3, 6])
        self.assertAlmostEqual(self.project.recording_events(self.rid, "alice", task["task_path"])["scores"]["min"], 0.05, places=2)

        # a label written by the grid shows on the clip; moving its bounds in the focus view keeps it
        item = {"recording_id": self.rid, "start_time": 3, "end_time": 6, "class_name": "a"}
        self.project.set_annotations("alice", task["task_id"], [{**item, "annotation": "no"}])
        low = {(e["class_name"], e["start_time"]): e for e in
               self.project.recording_events(self.rid, "alice", task["task_path"])["events"]}[("a", 3)]
        self.assertEqual(low["label"], "no")
        self.project.save_annotation("alice", self.rid, {
            "annotation_id": low["annotation_id"], "drawn": False, "task_id": task["task_id"], "class_name": "a",
            "start_time": 3.4, "end_time": 5.6, "low_freq": 500.0, "high_freq": 900.0, "label": "yes"})
        again = self.project.load_task(task["task_path"], "alice")
        self.assertEqual(again["clips"][clip_ids[3]]["annotation"], "yes")
        listed = next(t for t in self.project.list_tasks("alice") if t["task_id"] == task["task_id"])
        self.assertEqual(listed["clips"]["yes"], 1)

    def test_new_class_is_kept_as_extra_class(self):
        item = {"annotation_id": None, "drawn": True, "task_id": None, "class_name": "Dog bark", "start_time": 1.0,
                "end_time": 2.0, "low_freq": None, "high_freq": None, "label": "yes"}
        self.assertEqual(self.project.recording_events(self.rid, "alice", None)["extra_classes"], [])
        self.project.save_annotation("alice", self.rid, item)
        result = self.project.recording_events(self.rid, "bob", None)  # another reviewer sees the class too
        self.assertEqual(result["extra_classes"], ["Dog bark"])
        classes = [e["class_name"] for e in self.project.recording_events(self.rid, "alice", None)["events"]]
        self.assertIn("Dog bark", classes)

    def test_save_validation(self):
        base = {"annotation_id": None, "drawn": True, "task_id": None, "class_name": "a", "start_time": 1.0, "end_time": 2.0,
                "low_freq": None, "high_freq": None, "label": "yes"}
        for bad in ({"class_name": ""}, {"class_name": " a"}, {"label": "maybe"}, {"end_time": 1.0},
                    {"low_freq": 500.0}, {"low_freq": 900.0, "high_freq": 500.0}):
            with self.assertRaises(ProjectError, msg=bad):
                self.project.save_annotation("alice", self.rid, {**base, **bad})
        with self.assertRaises(ProjectError):
            self.project.save_annotation("", self.rid, base)
        mine = self.project.save_annotation("alice", self.rid, base)
        with self.assertRaises(ProjectError):  # another user's annotation cannot be edited or deleted
            self.project.save_annotation("bob", self.rid, {**base, "annotation_id": mine})
        with self.assertRaises(ProjectError):
            self.project.delete_annotation("bob", self.rid, mine, True)


if __name__ == "__main__":
    unittest.main()
