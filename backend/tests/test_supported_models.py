import os
import unittest

from scripts import geomodel
from scripts.supported_models import SUPPORTED_MODELS, model_entry


class SupportedModelsTest(unittest.TestCase):
    def test_every_model_with_a_class_column_has_a_class_table(self):
        for name, entry in SUPPORTED_MODELS.items():
            if entry["class_col"] is None or name == "BirdNET_V3.0.3":  # V3 is not in the app yet: no class table
                continue
            self.assertTrue(os.path.exists(os.path.join(geomodel._CLASS_TABLES_DIR, f"{name}.csv")), name)
            self.assertIn(entry["class_col"], geomodel.get_class_table(name).columns)

    def test_ribbit_has_no_default_threshold(self):
        self.assertIsNone(model_entry("ribbit")["default_threshold"])

    def test_unknown_model_is_an_error(self):
        with self.assertRaises(ValueError):
            model_entry("nope")


if __name__ == "__main__":
    unittest.main()
