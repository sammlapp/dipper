"""Run inference.run_classification with a stub model (executed by the ML environment's Python).

Usage: python ml_inference_stub_driver.py <config.json>
"""

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import inference  # noqa: E402


class StubModel:
    """Two 3 s clips per file; score columns = a superset of the project classes."""

    classes = ["c", "b", "a", "extra"]
    calls = 0
    settings_seen = []

    def predict(self, files, **settings):
        StubModel.calls += 1
        StubModel.settings_seen.append(settings)
        rows = [(f, s, s + 3.0) for f in files for s in (0.0, 3.0)]
        index = pd.MultiIndex.from_tuples(rows, names=["file", "start_time", "end_time"])
        scores = np.random.default_rng(len(rows)).random((len(rows), len(self.classes)))
        return pd.DataFrame(scores, index=index, columns=self.classes)


with open(sys.argv[1], encoding="utf-8") as f:
    config = json.load(f)
inference.run_classification(StubModel(), config["files"], config)
print(f"model.predict calls: {StubModel.calls}")
print(f"predict settings: {json.dumps(StubModel.settings_seen[0]) if StubModel.settings_seen else None}")
