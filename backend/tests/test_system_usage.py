"""Tests for system_usage: parsers and the live sampler.

Run from the backend/ directory:
    uv run python -m unittest tests.test_system_usage -v
"""

import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import system_usage  # noqa: E402

IOREG_SAMPLE = (
    '"model" = "Apple M5"\n'
    '"PerformanceStatistics" = {"In use system memory (driver)"=0,'
    '"Device Utilization %"=22,"In use system memory"=1073741824}'
)


class ParserTest(unittest.TestCase):
    def test_nvidia_number(self):
        self.assertEqual(system_usage.parse_nvidia_smi_number(" 512 "), 512.0)
        self.assertIsNone(system_usage.parse_nvidia_smi_number("[N/A]"))
        self.assertIsNone(system_usage.parse_nvidia_smi_number("[Not Supported]"))

    def test_ioreg(self):
        gpu = system_usage.parse_ioreg_gpu(IOREG_SAMPLE)
        self.assertEqual(gpu["name"], "Apple M5")
        self.assertEqual(gpu["utilization_percent"], 22.0)
        self.assertEqual(gpu["memory_used_mb"], 1024.0)
        self.assertIsNone(gpu["dipper_memory_mb"])

    def test_ioreg_without_statistics_is_an_error(self):
        with self.assertRaises(RuntimeError):
            system_usage.parse_ioreg_gpu('"model" = "Apple M5"')


class NvidiaTest(unittest.TestCase):
    def test_dipper_memory_sums_its_processes_only(self):
        outputs = {
            "query-gpu": "GPU-a, RTX 4090, 40, 3000, 24000\n",
            "query-compute-apps": "GPU-a, 100, 500\nGPU-a, 101, 250\nGPU-a, 999, 1000\n",
        }

        def fake_run(nvidia_smi, flag, fields):
            return system_usage._csv_rows(outputs[flag])

        with mock.patch("shutil.which", return_value="nvidia-smi"), mock.patch.object(
            system_usage, "_run_nvidia_smi", fake_run
        ):
            gpus = system_usage.read_nvidia_gpus({100, 101})
        self.assertEqual(gpus[0]["dipper_memory_mb"], 750.0)
        self.assertEqual(gpus[0]["memory_total_mb"], 24000.0)

    def test_unreported_per_process_memory_is_none(self):
        outputs = {
            "query-gpu": "GPU-a, RTX 4090, 40, 3000, 24000\n",
            "query-compute-apps": "GPU-a, 100, [N/A]\n",
        }
        with mock.patch("shutil.which", return_value="nvidia-smi"), mock.patch.object(
            system_usage,
            "_run_nvidia_smi",
            lambda smi, flag, fields: system_usage._csv_rows(outputs[flag]),
        ):
            gpus = system_usage.read_nvidia_gpus({100})
        self.assertIsNone(gpus[0]["dipper_memory_mb"])

    def test_missing_driver_is_an_error(self):
        with mock.patch("shutil.which", return_value=None):
            with self.assertRaises(RuntimeError):
                system_usage.read_nvidia_gpus(set())


class MonitorTest(unittest.TestCase):
    def test_counts_child_processes_of_a_root(self):
        child = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"]
        )
        self.addCleanup(child.wait)
        self.addCleanup(child.kill)
        monitor = system_usage.UsageMonitor()
        usage = monitor.sample([child.pid])
        self.assertEqual(usage["cpu"]["dipper_processes"], 1)
        self.assertGreaterEqual(usage["cpu"]["system_percent"], 0)
        self.assertEqual(usage["cpu"]["cores"], os.cpu_count())

    def test_no_roots_means_no_dipper_processes(self):
        usage = system_usage.UsageMonitor().sample([])
        self.assertEqual(usage["cpu"]["dipper_processes"], 0)
        self.assertEqual(usage["cpu"]["dipper_percent"], 0)

    def test_out_of_memory_when_starting_nvidia_smi_is_a_gpu_problem(self):
        # Windows error 1455 (paging file too small) surfaces as OSError from subprocess
        error = OSError(1455, "The paging file is too small for this operation to complete")
        with mock.patch.object(system_usage.platform, "system", return_value="Windows"), \
                mock.patch.object(system_usage, "read_nvidia_gpus", side_effect=error):
            usage = system_usage.UsageMonitor().sample([])
        self.assertEqual(usage["gpus"], [])
        self.assertIn("paging file", usage["gpu_problem"])
        self.assertEqual(usage["cpu"]["dipper_processes"], 0)


if __name__ == "__main__":
    unittest.main()
