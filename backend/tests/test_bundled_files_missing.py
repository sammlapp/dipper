"""A bundled file that vanished from the frozen backend's temp folder is reported
with a restart hint, and the failure is logged (not silently turned into an env state).

Run from the backend/ directory:
    uv run python -m unittest tests.test_bundled_files_missing -v
"""

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import app  # noqa: E402


class BundledFileMissingTest(unittest.TestCase):
    def test_frozen_missing_definition_suggests_restart(self):
        with tempfile.TemporaryDirectory() as bundle:
            with mock.patch.object(app.sys, "frozen", True, create=True), \
                    mock.patch.object(app, "_bundle_dir", return_value=bundle):
                with self.assertRaises(app.BundledFileMissing) as ctx:
                    app.get_ml_project_dir()
        self.assertIn("restart Dipper", str(ctx.exception))

    def test_check_environment_logs_and_reports_hint(self):
        with tempfile.TemporaryDirectory() as bundle, tempfile.TemporaryDirectory() as env:
            with mock.patch.object(app.sys, "frozen", True, create=True), \
                    mock.patch.object(app, "_bundle_dir", return_value=bundle), \
                    mock.patch.object(app, "get_default_env_path", return_value=env), \
                    mock.patch.object(app, "_read_text", return_value="complete"), \
                    mock.patch.object(app, "_env_python_path", return_value=sys.executable), \
                    self.assertLogs(app.logger, level="WARNING") as logs:
                result = app.check_environment(env)
        self.assertEqual(result["status"], "error")
        self.assertIn("restart Dipper", result["error"])
        self.assertTrue(any("Environment check" in line for line in logs.output))

    def test_not_ready_message_shows_the_error(self):
        message = app.env_not_ready_message({"status": "error", "error": "boom"})
        self.assertIn("boom", message)


if __name__ == "__main__":
    unittest.main()
