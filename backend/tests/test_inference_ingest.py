"""Integration test: inference.py run_classification -> backend -> project database.

Starts a backend, creates a project over HTTP, runs the inference loop with a stub model in
the ML environment's Python, and checks what reached the database (batching, commits,
deployment grouping, resume).

Run from the backend/ directory, with the ML environment installed:
    DIPPER_ML_PYTHON=/path/to/ml_env/bin/python uv run python -m unittest tests.test_inference_ingest -v
"""

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
ML_PYTHON = os.environ.get("DIPPER_ML_PYTHON")


def free_port():
    with socket.socket() as s:
        s.bind(("localhost", 0))
        return s.getsockname()[1]


@unittest.skipUnless(ML_PYTHON, "set DIPPER_ML_PYTHON to the ML environment's python")
class InferenceIngestTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.port = free_port()
        cls.url = f"http://localhost:{cls.port}"
        cls.backend = subprocess.Popen(
            [sys.executable, "app.py", "--port", str(cls.port)],
            cwd=BACKEND_DIR, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        for _ in range(60):
            try:
                urllib.request.urlopen(cls.url + "/health", timeout=1)
                break
            except OSError:
                time.sleep(0.5)
        else:
            raise RuntimeError("backend did not start")

    @classmethod
    def tearDownClass(cls):
        cls.backend.terminate()
        cls.backend.wait(timeout=20)
        cls.tmp.cleanup()

    def post(self, path, payload):
        request = urllib.request.Request(
            self.url + path, json.dumps(payload).encode(), {"Content-Type": "application/json"}
        )
        return json.load(urllib.request.urlopen(request))

    def run_inference(self, files, deployment, class_labels=("a", "b"), inference_settings=(1, 0)):
        job = Path(self.tmp.name) / "job"
        job.mkdir(exist_ok=True)
        config = {
            "files": files,
            "job_folder": str(job),
            "class_labels": list(class_labels),
            "backend_url": self.url,
            "deployment": deployment,
            "db_write": {"files_per_batch": 2, "batches_per_commit": 2},
            "model_source": "stub",
            "inference_settings": {"batch_size": inference_settings[0], "num_workers": inference_settings[1]},
        }
        config_path = job / "config.json"
        config_path.write_text(json.dumps(config))
        result = subprocess.run(
            [ML_PYTHON, str(BACKEND_DIR / "tests" / "ml_inference_stub_driver.py"), str(config_path)],
            capture_output=True, text=True, cwd=BACKEND_DIR / "scripts",
        )
        self.assertEqual(result.returncode, 0, result.stderr[-3000:])
        return result.stdout

    def test_batches_deployments_and_resume(self):
        project_folder = str(Path(self.tmp.name) / "project")
        self.post("/project/create", {
            "folder": project_folder, "name": "T", "model_config": {}, "class_labels": ["a", "b"],
        })
        files = [f"/audio/{site}/{i}.wav" for site in ("s1", "s2") for i in range(5)]

        stdout = self.run_inference(files, {"mode": "grouping", "grouping": "parent_folder"})
        # 5 files per deployment, 2 files per batch -> 3 predict calls each
        self.assertIn("model.predict calls: 6", stdout)
        status = json.loads((Path(self.tmp.name) / "job" / ".status").read_text())
        self.assertEqual(status["status"], "completed")
        self.assertEqual(
            {k: status["metadata"][k] for k in ("files_done", "files_total", "files_skipped", "clips_written")},
            {"files_done": 10, "files_total": 10, "files_skipped": 0, "clips_written": 20},
        )
        self.assertGreater(status["metadata"]["elapsed_s"], 0)
        with urllib.request.urlopen(self.url + "/project/dashboard") as r:
            dash = json.load(r)
        self.assertEqual(dash["totals"], {"deployments": 2, "recordings": 10, "windows": 20})

        # Re-running scores nothing new
        stdout = self.run_inference(files, {"mode": "grouping", "grouping": "parent_folder"})
        self.assertIn("model.predict calls: 0", stdout)
        status = json.loads((Path(self.tmp.name) / "job" / ".status").read_text())
        self.assertEqual(
            {k: status["metadata"][k] for k in ("files_done", "files_total", "files_skipped")},
            {"files_done": 0, "files_total": 0, "files_skipped": 10},
        )
        with urllib.request.urlopen(self.url + "/project/dashboard") as r:
            self.assertEqual(json.load(r)["totals"]["windows"], 20)

    def test_auto_batch_size_and_workers_are_resolved(self):
        self.post("/project/create", {
            "folder": str(Path(self.tmp.name) / "project3"), "name": "T3", "model_config": {},
            "class_labels": ["a", "b"],
        })
        stdout = self.run_inference(["/audio/s1/0.wav"], {"mode": "single", "name": "s1"}, inference_settings=(None, None))
        settings = json.loads(stdout.split("predict settings: ")[1].splitlines()[0])
        self.assertIsInstance(settings["batch_size"], int)  # chosen for the device, not left as None
        self.assertIsInstance(settings["num_workers"], int)
        self.assertGreaterEqual(settings["batch_size"], 1)

    def test_class_missing_from_model_output_fails(self):
        self.post("/project/create", {
            "folder": str(Path(self.tmp.name) / "project2"), "name": "T2", "model_config": {},
            "class_labels": ["a", "zzz"],
        })
        with self.assertRaises(AssertionError) as ctx:
            self.run_inference(["/audio/s1/0.wav"], {"mode": "single", "name": "s1"}, class_labels=("a", "zzz"))
        self.assertIn("not in the model's output", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
