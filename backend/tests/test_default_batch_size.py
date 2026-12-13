"""Auto batch size on CUDA scales with the GPU's free memory (run in the ML environment).

    <ml_env>/bin/python -m unittest tests.test_default_batch_size   (from backend/)
"""

import sys
import unittest
from pathlib import Path
from unittest import mock

try:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
    import inference
except ImportError:  # backend env has no torch / opensoundscape
    inference = None


@unittest.skipIf(inference is None, "needs the ML environment")
class DefaultBatchSizeTest(unittest.TestCase):
    def batch_size(self, free_gib, model):
        config = {"model_source": "bmz", "model": model}
        with mock.patch.object(inference, "_get_available_device", return_value="cuda"), \
                mock.patch.object(inference, "_cuda_free_memory_gib", return_value=free_gib):
            return inference.get_default_batch_size(config)

    def test_scales_with_free_memory(self):
        self.assertEqual(self.batch_size(24, "BirdNET_V2"), 64)
        self.assertEqual(self.batch_size(8, "BirdNET_V2"), 16)
        self.assertEqual(self.batch_size(8, "Perch2"), 4)
        self.assertEqual(self.batch_size(8, "HawkEars"), 64)

    def test_never_exceeds_reference_and_is_at_least_one(self):
        self.assertEqual(self.batch_size(80, "BirdNET_V2"), 64)
        self.assertEqual(self.batch_size(0.1, "Perch2"), 1)


if __name__ == "__main__":
    unittest.main()
