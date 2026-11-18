"""Tests for how the backend talks to its SongSpace worker processes (DipperServer._call_worker).

A stub worker with the same stdin/stdout protocol replaces scripts/songspace_worker.py, so no
ML environment is needed. Run from backend/:
    uv run python -m unittest tests.test_songspace_worker_calls -v
"""

import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path

import app

STUB = Path(__file__).with_name("songspace_stub_worker.py")


class WorkerCallsTest(unittest.TestCase):
    def setUp(self):
        self.server = app.DipperServer()
        self.server.songspace_worker_script = STUB
        self.server._get_songspace_python = lambda: sys.executable
        self.db_path = tempfile.mkdtemp()
        self.addCleanup(self.server._stop_ss_workers)

    def call(self, method="echo", **params):
        return self.server._call_worker(self.db_path, method, **params)

    def alive(self, pid):
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        return True

    def test_concurrent_calls_share_one_worker_and_get_their_own_replies(self):
        replies = {}

        def run(n):
            replies[n] = self.call(n=n, delay=0.02)

        threads = [threading.Thread(target=run, args=(n,)) for n in range(25)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual({n: r["n"] for n, r in replies.items()}, {n: n for n in range(25)})
        self.assertEqual({r["pid"] for r in replies.values()}, {self.server._ss_workers[str(Path(self.db_path).resolve())].pid})
        self.assertEqual(len(self.server._ss_workers), 1)

    def test_a_dead_worker_is_replaced_and_reaped(self):
        first = self.call(n=1)
        error = self.call("die")
        self.assertEqual(error["status"], "error")
        self.assertEqual(self.server._ss_workers, {})
        self.assertFalse(self.alive(first["pid"]))
        second = self.call(n=2)
        self.assertEqual((second["status"], second["n"]), ("ok", 2))
        self.assertNotEqual(second["pid"], first["pid"])

    def test_a_timed_out_worker_is_killed_so_its_late_reply_is_never_misread(self):
        self.server.songspace_call_timeout = 0.5
        first = self.call(n=1)
        slow = self.call(n=2, delay=3)
        self.assertEqual(slow["status"], "error")
        self.assertIn("timed out", slow["error"])
        self.assertFalse(self.alive(first["pid"]))
        after = self.call(n=3)
        self.assertEqual((after["status"], after["n"]), ("ok", 3))
        self.assertNotEqual(after["pid"], first["pid"])

    def test_stop_kills_all_workers(self):
        pid = self.call(n=1)["pid"]
        other = tempfile.mkdtemp()
        other_pid = self.server._call_worker(other, "echo", n=2)["pid"]
        self.server._stop_ss_workers()
        self.assertEqual(self.server._ss_workers, {})
        self.assertFalse(self.alive(pid))
        self.assertFalse(self.alive(other_pid))


if __name__ == "__main__":
    unittest.main()
