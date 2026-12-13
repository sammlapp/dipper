"""
Example Usage:
geo = BirdNETGeomodel()
local_sp = geo(40.7128, -74.0060, 20) # Example for New York City, week 20 (1-48)
year_round_sp = geo(40.7128, -74.0060) # week=None: year-round
subset_classifier_labels("HawkEars", local_sp)
"""

import os
import sys
import numpy as np
import onnxruntime as ort
import pandas as pd
import huggingface_hub

from scripts.supported_models import SUPPORTED_MODELS

# In a PyInstaller frozen build sys._MEIPASS is the extraction root;
# in development __file__ is backend/scripts/geomodel.py so data is one level up.
_BASE = getattr(sys, "_MEIPASS", os.path.join(os.path.dirname(__file__), ".."))
_CLASS_TABLES_DIR = os.path.join(_BASE, "data", "class_names")


def load_labels(labels_path):
    """Load species labels (id, scientific name, common name; tab-separated) from labels.txt."""
    labels = []
    with open(labels_path, encoding="utf-8") as f:
        for line in f:
            parts = line.strip().split("\t")
            labels.append({"id": parts[0], "sci": parts[1], "common": parts[2]})
    return labels


def get_class_table(classifier_name):
    """Return the full class name table for a classifier as a DataFrame.

    The first column is the model's native class label (the value the model
    actually outputs). Remaining columns are scientific_name, common_name,
    ebird_code, alpha — with NaN where a mapping is unavailable.
    """
    csv_path = os.path.join(_CLASS_TABLES_DIR, f"{classifier_name}.csv")
    if not os.path.exists(csv_path):
        raise ValueError(f"No class table found for classifier: {classifier_name}")
    return pd.read_csv(csv_path, dtype=str).fillna("")


def get_classifier_labels(classifier_name):
    """Return the list of native class labels for a classifier (first CSV column)."""
    df = get_class_table(classifier_name)
    return df.iloc[:, 0].tolist()


# Which column of a class table is the model's native class label (from the supported models table)
MODEL_CLASS_COL = {name: entry["class_col"] for name, entry in SUPPORTED_MODELS.items() if entry["class_col"]}


def subset_classifier_labels(classifier_name, geo_df):
    """Subset the class table to species present in the geomodel result.

    The geomodel always produces scientific_name, so we join on that column
    regardless of which column is the model's native class label.  The returned
    DataFrame contains all class-table columns (native label, scientific_name,
    common_name, ebird_code, alpha) plus the geomodel probability, sorted by
    probability descending.
    """
    class_df = get_class_table(classifier_name)

    # Join class table onto geomodel result via scientific_name
    merged = class_df.merge(
        geo_df[["scientific_name", "probability"]],
        on="scientific_name",
        how="inner",
    )
    return merged.sort_values("probability", ascending=False)


# Pinned commit of the HF repo, as in bioacoustics_model_zoo (v0.14.2): files come from the cache once downloaded
GEOMODEL_REPO_ID = "sammlapp/BirdNET_GeoModel"
GEOMODEL_HF_REVISION = "976d2041372e442807f67cb9dfca7e1d08e9f68b"
GEOMODEL_VERSION = "4.0"
N_WEEKS = 48  # four per month (days 1-7, 8-14, 15-21, 22-end)


def _is_year_round(week):
    """week None means year-round"""
    return week is None


class BirdNETGeomodel:
    """BirdNET+ Geomodel V4.0 (17,612 species), run with onnxruntime.

    Scores follow encounter rates; 0.1 is the threshold the BirdNET team recommends.
    Weeks run from 1 to 48. A week of None gives year-round occurrence: the maximum
    score over the 48 weeks (as in bioacoustics_model_zoo's BirdNETGeomodel).
    """

    def __init__(self):
        labels_path = huggingface_hub.hf_hub_download(
            repo_id=GEOMODEL_REPO_ID,
            filename=f"BirdNET+_Geomodel_V{GEOMODEL_VERSION}_Global_17K_Labels.txt",
            revision=GEOMODEL_HF_REVISION,
        )
        onnx_path = huggingface_hub.hf_hub_download(
            repo_id=GEOMODEL_REPO_ID,
            filename=f"BirdNET+_Geomodel_V{GEOMODEL_VERSION}_Global_17K_FP32.onnx",
            revision=GEOMODEL_HF_REVISION,
        )

        self.session = ort.InferenceSession(onnx_path, providers=["CPUExecutionProvider"])
        self._input_name = self.session.get_inputs()[0].name
        self.labels = load_labels(labels_path)

    def _scores(self, lat, lon, week):
        """Species scores (len(self.labels),) for one location; week None = max over all weeks"""
        if _is_year_round(week):
            weeks = np.arange(1, N_WEEKS + 1)
        elif int(week) == week and 1 <= week <= N_WEEKS:
            weeks = np.array([week])
        else:
            raise ValueError(f"week must be an integer 1-{N_WEEKS} or None (year-round), got {week}")
        inputs = np.stack(
            [np.full(len(weeks), lat), np.full(len(weeks), lon), weeks], axis=1
        ).astype(np.float32)
        return self.session.run(None, {self._input_name: inputs})[0].max(axis=0)

    def __call__(self, lat, lon, week=None, min_probability=0.1):
        """Species presence probabilities for a single lat/lon/week.

        week: 1-48, or None (default) for year-round occurrence.
        """
        probs = self._scores(lat, lon, week)

        probs_df = pd.DataFrame(
            {
                "species_id": [label["id"] for label in self.labels],
                "scientific_name": [label["sci"] for label in self.labels],
                "common_name": [label["common"] for label in self.labels],
                "probability": probs,
            }
        )

        if min_probability is not None:
            probs_df = probs_df[probs_df["probability"] >= min_probability]

        return probs_df.sort_values(by="probability", ascending=False)
