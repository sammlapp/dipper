"""Tests for failure_hints: recognizing resource failures and naming the run's settings.

Run from the backend/ directory:
    uv run python -m unittest tests.test_failure_hints -v
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import failure_hints  # noqa: E402

HAWKEARS_LOG = (
    "fatal   : Memory allocation failure\n"
    "torch.AcceleratorError: CUDA error: unknown error\n"
    "Search for `cudaErrorUnknown' in https://docs.nvidia.com/cuda/\n"
)


def diagnose(text="", exit_code=None, batch_size=256, num_workers=6):
    return failure_hints.diagnose(text, exit_code, batch_size, num_workers)


class ClassifyTest(unittest.TestCase):
    def test_cuda_oom_names_batch_size(self):
        hint = diagnose("torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB")
        self.assertEqual(hint["kind"], failure_hints.KIND_CUDA_OOM)
        self.assertEqual(hint["settings"], "This run used batch size 256 and 6 workers.")
        self.assertTrue(any("it was 256; try 128" in s for s in hint["suggestions"]))
        self.assertTrue(any("it was 6; try 3" in s for s in hint["suggestions"]))

    def test_windows_memory_errors(self):
        for text in (
            "[WinError 1455] The paging file is too small for this operation to complete",
            "fatal   : Memory allocation failure",
            "MemoryError",
        ):
            self.assertEqual(diagnose(text)["kind"], failure_hints.KIND_HOST_OOM, text)

    def test_cuda_oom_wins_over_host_message(self):
        hint = diagnose("CUDA out of memory\nfatal   : Memory allocation failure")
        self.assertEqual(hint["kind"], failure_hints.KIND_CUDA_OOM)

    def test_cuda_unknown_error_after_allocation_failure(self):
        # the host-memory message comes first in the log, and is the more specific cause
        self.assertEqual(diagnose(HAWKEARS_LOG)["kind"], failure_hints.KIND_HOST_OOM)
        self.assertEqual(
            diagnose("CUDA error: unknown error")["kind"], failure_hints.KIND_CUDA_UNKNOWN
        )

    def test_silent_crash_from_exit_code(self):
        self.assertEqual(diagnose("", 3221225477)["kind"], failure_hints.KIND_CRASH)
        self.assertEqual(diagnose("", -9)["kind"], failure_hints.KIND_CRASH)
        self.assertEqual(diagnose("", 137)["kind"], failure_hints.KIND_CRASH)

    def test_unrelated_failure_is_not_explained(self):
        self.assertIsNone(diagnose("FileNotFoundError: no such file", 1))
        self.assertIsNone(diagnose("", None))


class AdviceTest(unittest.TestCase):
    def test_batch_size_one_cannot_be_lowered(self):
        hint = diagnose("CUDA out of memory", batch_size=1, num_workers=0)
        text = " ".join(hint["suggestions"])
        self.assertIn("already 1", text)
        self.assertNotIn("worker", text)

    def test_single_worker_gets_no_worker_advice(self):
        hint = diagnose("CUDA out of memory", num_workers=1)
        self.assertFalse(any("number of workers" in s for s in hint["suggestions"]))

    def test_unknown_settings_are_not_invented(self):
        hint = diagnose("MemoryError", batch_size=None, num_workers=None)
        self.assertIsNone(hint["settings"])
        self.assertFalse(any("it was" in s for s in hint["suggestions"]))


if __name__ == "__main__":
    unittest.main()
