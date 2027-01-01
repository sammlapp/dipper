"""inference.drop_failed_clips: clips the model could not score (NaN rows) are not stored.

Run in the ML env: <ml_env>/bin/python -m unittest tests.test_drop_failed_clips (skipped in the backend env).
"""

import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))


try:
    import torch  # noqa: F401  (inference.py imports it; only the ML environment has it)
except ImportError:
    torch = None


@unittest.skipIf(torch is None, "needs the ML environment (run with its python)")
class DropFailedClipsTest(unittest.TestCase):
    def predictions(self, values):
        index = pd.MultiIndex.from_tuples(
            [("a.wav", 0.0, 3.0), ("a.wav", 3.0, 6.0), ("b.wav", 0.0, 3.0)],
            names=["file", "start_time", "end_time"],
        )
        return pd.DataFrame(values, index=index, columns=["x", "y"])

    def test_drops_nan_rows_and_names_their_files(self):
        import inference

        kept, failed = inference.drop_failed_clips(
            self.predictions([[0.1, 0.2], [0.3, 0.4], [np.nan, np.nan]])
        )
        self.assertEqual(failed, ["b.wav"])
        self.assertEqual(list(kept.index.get_level_values("file")), ["a.wav", "a.wav"])

    def test_nothing_failed(self):
        import inference

        predictions = self.predictions([[0.1, 0.2], [0.3, 0.4], [0.5, 0.6]])
        kept, failed = inference.drop_failed_clips(predictions)
        self.assertEqual(failed, [])
        self.assertEqual(len(kept), 3)


if __name__ == "__main__":
    unittest.main()
