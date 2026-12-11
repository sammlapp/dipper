"""Tests for the date / time-of-day filter of inference files (scripts/filepath_grouping.py).

Run from the backend/ directory:
    uv run python -m unittest tests.test_time_filter -v
"""

import datetime as dt
import unittest

from scripts.filepath_grouping import TimeFilter, filter_files_by_time

FILES = [f"/audio/site/20240601_{t}.wav" for t in ("013000", "053000", "120000", "233000")] + [
    "/audio/site/20240602_020000.wav"
]


def spec(**overrides):
    base = {
        "file_timezone": "UTC",
        "filter_timezone": "UTC",
        "first_date": None,
        "last_date": None,
        "earliest_time": None,
        "latest_time": None,
    }
    return {**base, **overrides}


class TimeFilterTest(unittest.TestCase):
    def names(self, files):
        return [f.rsplit("/", 1)[1] for f in files]

    def test_no_filter_keeps_everything(self):
        self.assertEqual(filter_files_by_time(FILES, None), FILES)

    def test_date_range_is_inclusive(self):
        kept = filter_files_by_time(FILES, spec(first_date="2024-06-02", last_date="2024-06-02"))
        self.assertEqual(self.names(kept), ["20240602_020000.wav"])
        kept = filter_files_by_time(FILES, spec(first_date="2024-06-01", last_date="2024-06-02"))
        self.assertEqual(kept, FILES)

    def test_time_range_is_inclusive(self):
        kept = filter_files_by_time(FILES, spec(earliest_time="05:30", latest_time="12:00:00"))
        self.assertEqual(self.names(kept), ["20240601_053000.wav", "20240601_120000.wav"])

    def test_time_range_wraps_midnight(self):
        kept = filter_files_by_time(FILES, spec(earliest_time="23:00", latest_time="02:00"))
        self.assertEqual(self.names(kept), ["20240601_013000.wav", "20240601_233000.wav", "20240602_020000.wav"])

    def test_date_and_time_must_both_match(self):
        kept = filter_files_by_time(
            FILES, spec(first_date="2024-06-01", last_date="2024-06-01", earliest_time="23:00", latest_time="02:00")
        )
        self.assertEqual(self.names(kept), ["20240601_013000.wav", "20240601_233000.wav"])

    def test_file_time_zone_is_converted_to_filter_time_zone(self):
        # Denver is UTC-6 in June: 01:30 is 07:30 UTC, 23:30 is 05:30 UTC the next day and 02:00 is 08:00 UTC
        kept = filter_files_by_time(
            FILES, spec(file_timezone="America/Denver", earliest_time="05:00", latest_time="08:00")
        )
        self.assertEqual(self.names(kept), ["20240601_013000.wav", "20240601_233000.wav", "20240602_020000.wav"])
        kept = filter_files_by_time(
            FILES, spec(file_timezone="America/Denver", earliest_time="05:00", latest_time="07:59")
        )
        self.assertEqual(self.names(kept), ["20240601_013000.wav", "20240601_233000.wav"])
        # The date is the date in the filter's time zone: 23:30 Denver on June 1 is June 2 in UTC
        kept = filter_files_by_time(
            FILES, spec(file_timezone="America/Denver", first_date="2024-06-02", last_date="2024-06-02")
        )
        self.assertEqual(self.names(kept), ["20240601_233000.wav", "20240602_020000.wav"])

    def test_undated_files_are_an_error(self):
        with self.assertRaisesRegex(ValueError, "no timestamp"):
            filter_files_by_time(FILES + ["/audio/site/notes.wav"], spec(earliest_time="00:00", latest_time="23:59"))

    def test_invalid_specs(self):
        for bad, message in [
            (spec(), "needs a date range"),
            (spec(first_date="2024-06-01"), "both first_date and last_date"),
            (spec(first_date="2024-06-03", last_date="2024-06-01"), "not be after"),
            (spec(earliest_time="25:00", latest_time="26:00"), "invalid"),
            (spec(file_timezone="Mars/Olympus", earliest_time="01:00", latest_time="02:00"), "unknown time zone"),
        ]:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                TimeFilter(bad)
        with self.assertRaisesRegex(ValueError, "missing"):
            TimeFilter({"file_timezone": "UTC"})


if __name__ == "__main__":
    unittest.main()
