"""Small, model-free regression tests for extraction from prediction files."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from scripts import clip_extraction  # noqa: E402


class TestPredictionExtraction(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.root = Path(self.temp_dir.name)
        self.predictions = self.root / "predictions"
        self.predictions.mkdir()

    def write_csv(self, name, scores):
        path = self.predictions / name
        pd.DataFrame(
            {
                "file": [f"clip_{i}.wav" for i in range(len(scores))],
                "start_time": [float(i) for i in range(len(scores))],
                "end_time": [float(i + 1) for i in range(len(scores))],
                "bird": scores,
            }
        ).to_csv(path, index=False)
        return path

    def write_pickle(self, name, scores):
        path = self.predictions / name
        index = pd.MultiIndex.from_tuples(
            [(f"clip_{i}.wav", float(i), float(i + 1)) for i in range(len(scores))],
            names=["file", "start_time", "end_time"],
        )
        predictions = pd.DataFrame({"bird": scores}, index=index)
        predictions.astype(pd.SparseDtype("float", fill_value=np.nan)).to_pickle(path)
        return path

    def config(
        self,
        method="highest_scoring",
        class_list=None,
        job_name="job",
        extraction_mode="binary",
    ):
        extraction = {
            "highest_scoring": {"enabled": False, "count": 3},
            "score_bin_stratified": {
                "enabled": False,
                "count_per_bin": 3,
                "percentile_bins": "[[0, 100]]",
            },
            "random_clips": {"enabled": False, "count": 3},
        }
        extraction[method]["enabled"] = True
        job_folder = self.root / job_name
        job_folder.mkdir()
        config = {
            "predictions_folder": str(self.predictions),
            "job_folder": str(job_folder),
            "class_list": ["bird"] if class_list is None else class_list,
            "extraction": extraction,
            "extraction_mode": extraction_mode,
            "export_audio_clips": False,
            "separate_files_per_class": True,
        }
        config_path = job_folder / "input.json"
        config_path.write_text(json.dumps(config))
        return config_path

    def test_empty_csv_with_valid_csv_in_both_orders(self):
        empty = self.write_csv("empty_predictions.csv", [])
        valid = self.write_csv("valid_predictions.csv", [0.2, 0.9, 0.5])
        for files in ([empty, valid], [valid, empty]):
            with self.subTest(files=[p.name for p in files]):
                combined = clip_extraction.load_prediction_files(
                    [str(p) for p in files]
                )
                self.assertEqual(len(combined), 3)
                self.assertTrue(pd.api.types.is_numeric_dtype(combined["bird"]))
                clips = clip_extraction.extract_highest_scoring(
                    combined,
                    ["bird"],
                    {"extraction": {"highest_scoring": {"count": 2}}},
                )
                self.assertEqual([c["score"] for c in clips], [0.9, 0.5])
                self.assertEqual(
                    [c["file"] for c in clips], ["clip_1.wav", "clip_2.wav"]
                )
                self.assertEqual({c["source_file"] for c in clips}, {str(valid)})

    def test_empty_pickle_with_valid_pickle_in_both_orders(self):
        empty = self.write_pickle("empty_sparse_preds.pkl", [])
        valid = self.write_pickle("valid_sparse_preds.pkl", [0.2, 0.9, 0.5])
        for files in ([empty, valid], [valid, empty]):
            with self.subTest(files=[p.name for p in files]):
                combined = clip_extraction.load_prediction_files(
                    [str(p) for p in files]
                )
                self.assertTrue(pd.api.types.is_numeric_dtype(combined["bird"]))
                self.assertEqual(combined["bird"].tolist(), [0.2, 0.9, 0.5])

    def test_empty_pickle_with_valid_csv_in_both_orders(self):
        empty = self.write_pickle("empty_sparse_preds.pkl", [])
        valid = self.write_csv("valid_predictions.csv", [0.2, 0.9])
        for files in ([empty, valid], [valid, empty]):
            with self.subTest(files=[p.name for p in files]):
                combined = clip_extraction.load_prediction_files(
                    [str(p) for p in files]
                )
                self.assertTrue(pd.api.types.is_numeric_dtype(combined["bird"]))
                self.assertEqual(combined["bird"].tolist(), [0.2, 0.9])
                self.assertEqual(combined["source_file"].tolist(), [str(valid)] * 2)

    def test_sparse_scores_with_nans_match_valid_only_input(self):
        empty = self.write_pickle("empty_sparse_preds.pkl", [])
        valid = self.write_pickle("valid_sparse_preds.pkl", [0.2, np.nan, 0.9])
        valid_only = clip_extraction.load_prediction_files([str(valid)])
        self.assertIsInstance(valid_only["bird"].dtype, pd.SparseDtype)

        config = {"extraction": {"highest_scoring": {"count": 3}}}
        expected_clips = clip_extraction.extract_highest_scoring(
            valid_only, ["bird"], config
        )
        for files in ([empty, valid], [valid, empty]):
            with self.subTest(files=[p.name for p in files]):
                combined = clip_extraction.load_prediction_files(
                    [str(p) for p in files]
                )
                pd.testing.assert_frame_equal(combined, valid_only)
                self.assertEqual(
                    clip_extraction.extract_highest_scoring(combined, ["bird"], config),
                    expected_clips,
                )
        self.assertEqual([c["score"] for c in expected_clips], [0.9, 0.2])

    def test_empty_file_does_not_change_duplicate_resolution(self):
        first = self.write_csv("first_predictions.csv", [0.2, 0.9])
        second = self.write_csv("second_predictions.csv", [0.8, 0.1])
        empty = self.write_csv("empty_predictions.csv", [])
        for files in ([empty, first, second], [first, second, empty]):
            with self.subTest(files=[p.name for p in files]):
                combined = clip_extraction.load_prediction_files(
                    [str(p) for p in files]
                )
                self.assertEqual(combined["bird"].tolist(), [0.2, 0.9])
                self.assertEqual(combined["source_file"].tolist(), [str(first)] * 2)

    def test_only_empty_files_return_no_predictions(self):
        self.write_csv("empty_predictions.csv", [])
        self.write_pickle("empty_sparse_preds.pkl", [])
        result = clip_extraction.extract_clips(str(self.config()))
        self.assertEqual(result["status"], "error")
        self.assertIn("No predictions", result["error"])

    def test_all_unreadable_files_preserve_load_error(self):
        broken_pickle = self.predictions / "broken_sparse_preds.pkl"
        broken_pickle.write_bytes(b"not a pickle")
        broken_csv = self.predictions / "broken_predictions.csv"
        broken_csv.write_bytes(b"\xff\xfe")
        with self.assertRaises(ValueError) as error:
            clip_extraction.load_prediction_files([str(broken_pickle), str(broken_csv)])
        self.assertIn("No prediction files could be loaded", str(error.exception))
        self.assertIn("invalid load key", str(error.exception))

    def test_empty_and_unreadable_files_report_load_error_in_both_orders(self):
        empty = self.write_pickle("empty_sparse_preds.pkl", [])
        broken = self.predictions / "broken_sparse_preds.pkl"
        broken.write_bytes(b"not a pickle")
        for files in ([empty, broken], [broken, empty]):
            with self.subTest(files=[p.name for p in files]):
                with self.assertRaises(ValueError) as error:
                    clip_extraction.load_prediction_files([str(p) for p in files])
                self.assertIn(broken.name, str(error.exception))
                self.assertIn("invalid load key", str(error.exception))
                self.assertIn("contained no rows", str(error.exception))

    def test_valid_file_survives_empty_and_unreadable_files(self):
        empty = self.write_pickle("empty_sparse_preds.pkl", [])
        broken = self.predictions / "broken_sparse_preds.pkl"
        broken.write_bytes(b"not a pickle")
        valid = self.write_csv("valid_predictions.csv", [0.9])
        combined = clip_extraction.load_prediction_files(
            [str(empty), str(broken), str(valid)]
        )
        self.assertEqual(combined["bird"].tolist(), [0.9])
        self.assertEqual(combined["source_file"].tolist(), [str(valid)])

    def test_missing_class_returns_no_clips(self):
        self.write_csv("valid_predictions.csv", [0.9])
        for method in ("highest_scoring", "score_bin_stratified", "random_clips"):
            with self.subTest(method=method):
                result = clip_extraction.extract_clips(
                    str(
                        self.config(
                            method=method, class_list=["missing"], job_name=method
                        )
                    )
                )
                self.assertEqual(result["status"], "error")
                self.assertIn("No clips were selected", result["error"])

    def test_malformed_scores_are_not_silently_coerced(self):
        self.write_pickle("empty_sparse_preds.pkl", [])
        self.write_csv("malformed_predictions.csv", ["bad", "0.9"])
        result = clip_extraction.extract_clips(str(self.config()))
        self.assertEqual(result["status"], "error")
        self.assertNotIn("No predictions found", result["error"])
        self.assertFalse(list((self.root / "job").glob("*selected_clips.csv")))

    def test_all_extraction_methods_with_empty_and_valid_files(self):
        self.write_csv("empty_predictions.csv", [])
        self.write_csv("valid_predictions.csv", [0.2, 0.9, 0.5])
        for method in ("highest_scoring", "score_bin_stratified", "random_clips"):
            with self.subTest(method=method):
                result = clip_extraction.extract_clips(
                    str(self.config(method=method, job_name=method))
                )
                self.assertEqual(result["status"], "success", result)
                self.assertEqual(result["total_clips"], 3)
                output = pd.read_csv(result["extraction_files"][0])
                self.assertEqual(
                    set(output["file"]), {f"clip_{i}.wav" for i in range(3)}
                )
                self.assertEqual(set(output["score"]), {0.2, 0.5, 0.9})
                if method == "highest_scoring":
                    self.assertEqual(output["score"].tolist(), [0.9, 0.5, 0.2])

    def test_numeric_predictions_without_empty_files(self):
        self.write_csv("valid_predictions.csv", [0.2, 0.9, 0.5])
        result = clip_extraction.extract_clips(str(self.config()))
        self.assertEqual(result["status"], "success", result)
        output = pd.read_csv(result["extraction_files"][0])
        self.assertEqual(output["score"].tolist(), [0.9, 0.5, 0.2])

    def test_multiclass_highest_scoring_with_empty_file(self):
        self.write_csv("empty_predictions.csv", [])
        self.write_csv("valid_predictions.csv", [0.2, 0.9, 0.5])
        result = clip_extraction.extract_clips(
            str(self.config(extraction_mode="multiclass"))
        )
        self.assertEqual(result["status"], "success", result)
        output = pd.read_csv(result["extraction_files"][0])
        self.assertEqual(output["bird"].tolist(), [0.9, 0.5, 0.2])
        self.assertEqual(
            output["file"].tolist(), ["clip_1.wav", "clip_2.wav", "clip_0.wav"]
        )


if __name__ == "__main__":
    unittest.main()
