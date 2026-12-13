"""The table of models Dipper supports (`data/supported_models.json`): for each model its class-label
column, score scale and default detection threshold. The frontend reads the same table through
`GET /models/supported`, so there is one place to add a model.
"""

import json
import os
import sys

import pandas as pd

# In a PyInstaller frozen build sys._MEIPASS is the extraction root;
# in development __file__ is backend/scripts/supported_models.py so data is one level up.
_BASE = getattr(sys, "_MEIPASS", os.path.join(os.path.dirname(__file__), ".."))
_TABLE_PATH = os.path.join(_BASE, "data", "supported_models.json")

SCORE_SCALES = ("probability", "unbounded")
_FIELDS = ("class_col", "score_scale", "default_threshold", "name_types")


def _load():
    with open(_TABLE_PATH, encoding="utf-8") as f:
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


def _name_table(model_name):
    return pd.read_csv(os.path.join(_BASE, "data", "class_names", f"{model_name}.csv"), dtype=str)


def _names_of_type(table, class_col, name_type, class_labels):
    names = table.set_index(class_col, drop=False)[name_type].dropna()
    names = names[names.str.strip() != ""]
    return {label: names[label] for label in class_labels if label in names.index}


def class_names(model_name, name_type, class_labels):
    """{class label: name of that class in the model's own `name_type` column}, from the class table.

    Only names the model provides are returned: a class without a name of this type is left out
    (the caller keeps showing its class label).
    """
    entry = model_entry(model_name)
    if name_type not in entry["name_types"]:
        raise ValueError(f"Model {model_name} provides no class names of type {name_type!r}; it provides {entry['name_types']}")
    return _names_of_type(_name_table(model_name), entry["class_col"], name_type, class_labels)


def all_class_names(model_name, class_labels):
    """{name type: {class label: name}} for every name type the model provides ({} for a model that provides none)."""
    entry = model_entry(model_name)
    if not entry["name_types"]:
        return {}
    table = _name_table(model_name)
    return {t: _names_of_type(table, entry["class_col"], t, class_labels) for t in entry["name_types"]}
