"""Tests for resource_log: when the inference log gets memory lines, and their format.

Run in the ML environment from the backend/ directory (needs torch and psutil):
    <ml_env>/bin/python -m unittest tests.test_resource_log -v
"""

import logging
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

try:
    import resource_log
except ImportError as e:  # the backend env has no torch
    resource_log = None
    IMPORT_ERROR = e


@unittest.skipIf(resource_log is None, "needs the ML environment (torch)")
class ScheduleTest(unittest.TestCase):
    def test_short_run_is_never_logged_periodically(self):
        self.assertEqual(resource_log.periodic_log_batches(60), [])

    def test_200_batches_logs_twice(self):
        self.assertEqual(resource_log.periodic_log_batches(200), [100, 200])

    def test_long_run_logs_every_fifth(self):
        self.assertEqual(resource_log.periodic_log_batches(1000), [200, 400, 600, 800, 1000])

    def test_never_more_than_five(self):
        self.assertLessEqual(len(resource_log.periodic_log_batches(100_003)), 5)


@unittest.skipIf(resource_log is None, "needs the ML environment (torch)")
class LoggingTest(unittest.TestCase):
    def logged(self, total_batches, upto):
        logger = logging.getLogger("test_resource_log")
        log = resource_log.ResourceLog(logger, total_batches)
        with self.assertLogs(logger, level="INFO") as captured:
            log.log_start()
            for n in range(1, upto + 1):
                log.after_batch(n)
            log.log_failure()
        return captured.output

    def test_start_first_periodic_and_failure(self):
        lines = self.logged(200, 200)
        self.assertEqual(len(lines), 5)  # start, batch 1, 100, 200, failure
        self.assertIn("Resources at start", lines[0])
        self.assertIn("after batch 1 of 200", lines[1])
        self.assertIn("after batch 100 of 200", lines[2])
        self.assertIn("after batch 200 of 200", lines[3])
        self.assertIn("Resources at failure", lines[4])

    def test_failure_log_does_not_raise(self):
        logger = logging.getLogger("test_resource_log")
        log = resource_log.ResourceLog(logger, 10)
        with mock.patch.object(resource_log, "read_gpu_memory", side_effect=RuntimeError("driver gone")):
            with self.assertLogs(logger, level="WARNING") as captured:
                log.log_failure()
        self.assertIn("driver gone", captured.output[0])

    def test_describe_with_and_without_gpu(self):
        system = SimpleNamespace(available=8 * 1024**3, total=16 * 1024**3, percent=50)
        without = resource_log.describe(system, 2 * 1024**3, 37.0, None)
        self.assertIn("8.0 of 16.0 GB available", without)
        self.assertIn("CPU load 37%", without)
        self.assertNotIn("GPU", without)
        gpu = {"free": 3 * 1024**3, "total": 12 * 1024**3, "peak_allocated": 5 * 1024**3, "reserved": 6 * 1024**3}
        with_gpu = resource_log.describe(system, 2 * 1024**3, 37.0, gpu)
        self.assertIn("GPU memory 3.0 of 12.0 GB free", with_gpu)
        self.assertIn("peak allocated 5.0 GB", with_gpu)


if __name__ == "__main__":
    unittest.main()
