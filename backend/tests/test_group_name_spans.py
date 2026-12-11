"""Tests for the highlighted path spans of the deployment grouping options (scripts/filepath_grouping.py).

Run from the backend/ directory:
    uv run python -m unittest tests.test_group_name_spans -v
"""

import unittest

from scripts.filepath_grouping import GROUPING_FUNCS, group_name, group_name_spans

PATHS = ["/data/project/site_A/SM01/20240601_053000.wav"]


class GroupNameSpansTest(unittest.TestCase):
    def test_spans_cover_the_group_name(self):
        for path in PATHS:
            for grouping in GROUPING_FUNCS:
                with self.subTest(path=path, grouping=grouping):
                    spans = group_name_spans(path, grouping)
                    # the name is the highlighted pieces joined by "_" (two parents) or the single piece
                    self.assertEqual("_".join(path[a:b] for a, b in spans), group_name(path, grouping))

    def test_known_spans(self):
        path = "/data/site_A/SM01/20240601_053000.wav"
        self.assertEqual(group_name_spans(path, "parent_folder"), [(13, 17)])
        self.assertEqual(group_name_spans(path, "filename_prefix"), [(18, 26)])

    def test_windows_separators(self):
        path = "C:\\data\\site_A\\SM01\\20240601_053000.wav"
        self.assertEqual([path[a:b] for a, b in group_name_spans(path, "two_parents")], ["site_A", "SM01"])

    def test_too_few_folders(self):
        with self.assertRaisesRegex(ValueError, "too few folders"):
            group_name_spans("a.wav", "parent_folder")


if __name__ == "__main__":
    unittest.main()
