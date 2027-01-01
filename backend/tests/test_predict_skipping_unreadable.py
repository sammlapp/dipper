"""Tests for inference.predict_skipping_unreadable: one unreadable file must not fail a batch.

Run in the ML environment from the backend/ directory:
    <ml_env>/bin/python -m unittest tests.test_predict_skipping_unreadable -v
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

try:
    import inference
except ImportError:  # the backend env has no torch
    inference = None


class Unreadable(Exception):
    pass


def make_predict(bad, calls):
    """A predict that raises Unreadable when `bad` files are in the batch."""

    def predict(files):
        calls.append(list(files))
        for f in files:
            if f in bad:
                raise Unreadable(f"Could not load {f}")
        return list(files)

    return predict


@unittest.skipIf(inference is None, "needs the ML environment (torch)")
class PredictSkippingUnreadableTest(unittest.TestCase):
    def run_split(self, files, bad, invalid=None):
        """`bad`: files predict fails on. `invalid`: files the validity check flags (default: all of `bad`)."""
        calls = []
        invalid = bad if invalid is None else invalid
        results, unreadable = inference.predict_skipping_unreadable(
            make_predict(bad, calls), files, Unreadable, lambda f: f not in invalid
        )
        return [f for r in results for f in r], unreadable, calls

    def test_all_readable_is_one_call_and_no_check(self):
        checked = []
        calls = []
        results, unreadable = inference.predict_skipping_unreadable(
            make_predict(set(), calls), ["a", "b"], Unreadable, lambda f: checked.append(f) or True
        )
        self.assertEqual(results, [["a", "b"]])
        self.assertEqual((unreadable, checked, len(calls)), ([], [], 1))

    def test_invalid_files_are_removed_without_splitting(self):
        files = [f"f{i}" for i in range(8)]
        scored, unreadable, calls = self.run_split(files, bad={"f2", "f5"})
        self.assertEqual(unreadable, ["f2", "f5"])
        self.assertEqual(sorted(scored), sorted(set(files) - {"f2", "f5"}))
        self.assertEqual(len(calls), 2)  # the failed batch, then the batch without them

    def test_failing_file_the_check_misses_is_found_by_splitting(self):
        files = [f"f{i}" for i in range(8)]
        scored, unreadable, _ = self.run_split(files, bad={"f3", "f6"}, invalid={"f6"})
        self.assertEqual(sorted(unreadable), ["f3", "f6"])
        self.assertEqual(sorted(scored), sorted(set(files) - {"f3", "f6"}))

    def test_check_misses_everything(self):
        files = [f"f{i}" for i in range(4)]
        scored, unreadable, _ = self.run_split(files, bad={"f1"}, invalid=set())
        self.assertEqual(unreadable, ["f1"])
        self.assertEqual(sorted(scored), ["f0", "f2", "f3"])

    def test_every_file_invalid(self):
        scored, unreadable, calls = self.run_split(["a", "b"], bad={"a", "b"})
        self.assertEqual((scored, unreadable, len(calls)), ([], ["a", "b"], 1))

    def test_single_failing_file_the_check_misses(self):
        scored, unreadable, _ = self.run_split(["a"], bad={"a"}, invalid=set())
        self.assertEqual((scored, unreadable), ([], ["a"]))

    def test_other_errors_propagate(self):
        def predict(files):
            raise ValueError("model broke")

        with self.assertRaises(ValueError):
            inference.predict_skipping_unreadable(predict, ["a", "b"], Unreadable, lambda f: True)


@unittest.skipIf(inference is None, "needs the ML environment (torch)")
class AudioDecodesTest(unittest.TestCase):
    def test_wav_good_bad_and_missing(self):
        import tempfile

        import numpy as np
        import soundfile as sf

        with tempfile.TemporaryDirectory() as tmp:
            good, bad, empty = Path(tmp, "good.wav"), Path(tmp, "bad.wav"), Path(tmp, "empty.wav")
            sf.write(good, np.zeros(16000, dtype="float32"), 16000)
            bad.write_bytes(b"RIFF\x00\x00\x00\x00WAVEjunkjunkjunk")
            empty.write_bytes(b"")
            self.assertTrue(inference.audio_decodes(good))
            self.assertFalse(inference.audio_decodes(bad))
            self.assertFalse(inference.audio_decodes(empty))
            self.assertFalse(inference.audio_decodes(Path(tmp, "missing.wav")))


if __name__ == "__main__":
    unittest.main()
