"""The table of models Dipper supports (`data/supported_models.json`): for each model its class-label
column, score scale and default detection threshold. The frontend reads the same table through
`GET /models/supported`, so there is one place to add a model.
"""

import json
import os
import sys

# In a PyInstaller frozen build sys._MEIPASS is the extraction root;
# in development __file__ is backend/scripts/supported_models.py so data is one level up.
_BASE = getattr(sys, "_MEIPASS", os.path.join(os.path.dirname(__file__), ".."))
_TABLE_PATH = os.path.join(_BASE, "data", "supported_models.json")

SCORE_SCALES = ("probability", "unbounded")
_FIELDS = ("class_col", "score_scale", "default_threshold")


def _load():
    with open(_TABLE_PATH) as f:
        models = json.load(f)["models"]
    for name, entry in models.items():
        if set(entry) != set(_FIELDS):
            raise ValueError(f"{_TABLE_PATH}: model {name} must have exactly the fields {_FIELDS}")
        if entry["score_scale"] not in SCORE_SCALES:
            raise ValueError(f"{_TABLE_PATH}: model {name} has score_scale {entry['score_scale']!r}, expected one of {SCORE_SCALES}")
    return models


SUPPORTED_MODELS = _load()


def model_entry(name):
    """The table row of model `name`; an unsupported model is an error, not a guess."""
    if name not in SUPPORTED_MODELS:
        raise ValueError(f"Unsupported model {name!r}; supported: {sorted(SUPPORTED_MODELS)}")
    return SUPPORTED_MODELS[name]
