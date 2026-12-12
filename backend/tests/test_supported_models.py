import os
import unittest

from scripts import geomodel
from scripts.supported_models import SUPPORTED_MODELS, class_names, model_entry


class SupportedModelsTest(unittest.TestCase):
    def test_every_model_with_a_class_column_has_a_class_table(self):
        for name, entry in SUPPORTED_MODELS.items():
            if entry["class_col"] is None:
                continue
            self.assertTrue(os.path.exists(os.path.join(geomodel._CLASS_TABLES_DIR, f"{name}.csv")), name)
            self.assertIn(entry["class_col"], geomodel.get_class_table(name).columns)

    def test_name_types_are_class_table_columns(self):
        for name, entry in SUPPORTED_MODELS.items():
            for name_type in entry["name_types"]:
                self.assertIn(name_type, geomodel.get_class_table(name).columns, f"{name}: {name_type}")

    def test_class_names(self):
        names = class_names("HawkEars2", "scientific_name", ["Acadian Flycatcher", "not a class"])
        self.assertEqual(names, {"Acadian Flycatcher": "Empidonax virescens"})

    def test_class_names_refuses_a_type_the_model_does_not_provide(self):
        with self.assertRaises(ValueError):
            class_names("Perch2", "common_name", ["Abeillia abeillei"])

    def test_ribbit_has_no_default_threshold(self):
        self.assertIsNone(model_entry("ribbit")["default_threshold"])

    def test_unknown_model_is_an_error(self):
        with self.assertRaises(ValueError):
            model_entry("nope")


if __name__ == "__main__":
    unittest.main()
