"""Derive group names (e.g. deployment names) and timestamps from audio file paths.

Shared by inference (to assign each audio file to a deployment) and annotation task
creation. Pure Python: importable from both the backend and the ML environment.
"""

import datetime as dt
import re
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from aru_metadata_parser.parse import ARUFileTimestampParser

_timestamp_parser = ARUFileTimestampParser()


def parent_folder_name(file_path):
    """Name of the immediate parent folder."""
    return Path(file_path).parent.name


def two_parents_name(file_path):
    """'<grandparent>_<parent>' folder names."""
    p = Path(file_path).parent
    return f"{p.parent.name}_{p.name}"


def second_parent_name(file_path):
    """Name of the grandparent folder."""
    return Path(file_path).parent.parent.name


def filename_first_part(file_path):
    """Part of the file name before the first underscore."""
    return Path(file_path).stem.split("_")[0]


# Grouping options offered in the UI (value -> function from file path to group name)
GROUPING_FUNCS = {
    "parent_folder": parent_folder_name,
    "second_parent": second_parent_name,
    "two_parents": two_parents_name,
    "filename_prefix": filename_first_part,
}


def _path_segments(file_path):
    """(start, end) character spans of the folder / file names in `file_path` (either separator)."""
    return [m.span() for m in re.finditer(r"[^/\\]+", str(file_path))]


def _spans_parent_folder(file_path):
    return [_path_segments(file_path)[-2]]


def _spans_second_parent(file_path):
    return [_path_segments(file_path)[-3]]


def _spans_two_parents(file_path):
    segments = _path_segments(file_path)
    return [segments[-3], segments[-2]]


def _spans_filename_prefix(file_path):
    start, _ = _path_segments(file_path)[-1]
    return [(start, start + len(filename_first_part(file_path)))]


# Per grouping option: the character spans of the file path that make up the group name
# (what the form highlights). Same keys as GROUPING_FUNCS.
GROUPING_SPANS = {
    "parent_folder": _spans_parent_folder,
    "second_parent": _spans_second_parent,
    "two_parents": _spans_two_parents,
    "filename_prefix": _spans_filename_prefix,
}


def group_name_spans(file_path, grouping):
    """Character spans [(start, end), ...] of `file_path` that the group name is made from."""
    if grouping not in GROUPING_SPANS:
        raise ValueError(
            f"Unknown file path grouping '{grouping}'; options: {sorted(GROUPING_SPANS)}"
        )
    try:
        return GROUPING_SPANS[grouping](file_path)
    except IndexError:
        raise ValueError(f"File path '{file_path}' has too few folders for grouping '{grouping}'")


def group_name(file_path, grouping):
    """Group name of `file_path` under the named grouping option."""
    if grouping not in GROUPING_FUNCS:
        raise ValueError(
            f"Unknown file path grouping '{grouping}'; options: {sorted(GROUPING_FUNCS)}"
        )
    name = GROUPING_FUNCS[grouping](file_path)
    if not name:
        raise ValueError(
            f"Grouping '{grouping}' gives an empty name for file path '{file_path}'"
        )
    return name


def parse_recording_datetime(file_path):
    """Recording start time parsed from the file name, or None if it has no timestamp.

    The wall-clock time in the file name is stored labeled as UTC: no time zone conversion
    is applied, because the recorder's time zone is not known. The database requires
    timezone-aware datetimes.
    """
    try:
        timestamp = _timestamp_parser.parse(str(file_path))
    except Exception:
        return None
    if timestamp is None:
        return None
    return timestamp.replace(tzinfo=dt.timezone.utc)


# ---------------------------------------------------------------------------- date / time filter
TIME_FILTER_FIELDS = (
    "file_timezone",
    "filter_timezone",
    "first_date",
    "last_date",
    "earliest_time",
    "latest_time",
)


def _timezone(name, field):
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, TypeError) as e:
        raise ValueError(f"time_filter.{field}: unknown time zone {name!r}") from e


class TimeFilter:
    """Selects recordings by the date and/or time of day at which they start.

    The start time is the wall-clock time in the file name, which was recorded in
    `file_timezone`; it is converted to `filter_timezone` and then compared with the
    inclusive date range (`first_date`..`last_date`, 'YYYY-MM-DD') and/or the inclusive
    time-of-day range (`earliest_time`..`latest_time`, 'HH:MM' or 'HH:MM:SS'; a range whose
    end is earlier than its start wraps midnight, e.g. 22:00-04:00). A date range and a
    time range are each either fully given or null; at least one is required, and a file
    must satisfy both. Only the recording's start is considered, not its duration.

    A wall-clock time that does not exist (spring-forward gap) is read with the offset in
    effect before the transition; an ambiguous one (fall-back) is read as its first
    occurrence.
    """

    def __init__(self, spec):
        missing = [k for k in TIME_FILTER_FIELDS if k not in spec]
        if missing:
            raise ValueError(f"time_filter is missing {missing}")
        self.file_timezone = _timezone(spec["file_timezone"], "file_timezone")
        self.filter_timezone = _timezone(spec["filter_timezone"], "filter_timezone")
        self.dates = self._pair(spec, "first_date", "last_date", dt.date.fromisoformat)
        self.times = self._pair(spec, "earliest_time", "latest_time", dt.time.fromisoformat)
        if self.dates is None and self.times is None:
            raise ValueError("time_filter needs a date range, a time-of-day range, or both")
        if self.dates is not None and self.dates[0] > self.dates[1]:
            raise ValueError("time_filter.first_date must not be after last_date")

    @staticmethod
    def _pair(spec, first_key, last_key, parse):
        first, last = spec[first_key], spec[last_key]
        if first is None and last is None:
            return None
        if first is None or last is None:
            raise ValueError(f"time_filter: give both {first_key} and {last_key}, or neither")
        try:
            return parse(first), parse(last)
        except ValueError as e:
            raise ValueError(f"time_filter: invalid {first_key} / {last_key}: {e}") from e

    def matches(self, wall_clock):
        """Whether a recording that starts at the naive `wall_clock` datetime (file name) is selected."""
        local = wall_clock.replace(tzinfo=self.file_timezone).astimezone(self.filter_timezone)
        if self.dates is not None and not self.dates[0] <= local.date() <= self.dates[1]:
            return False
        if self.times is not None:
            earliest, latest = self.times
            time_of_day = local.time()
            if earliest <= latest:
                return earliest <= time_of_day <= latest
            return time_of_day >= earliest or time_of_day <= latest
        return True


def filter_files_by_time(files, spec):
    """The files whose start time (parsed from the file name) passes the `spec` filter, in order.

    `spec` is a dict with the keys of `TIME_FILTER_FIELDS` (see `TimeFilter`), or None for no
    filtering. A file whose name has no timestamp cannot be placed, so it raises a ValueError
    that names such files: restrict the file selection to files with timestamps instead.
    """
    if spec is None:
        return list(files)
    time_filter = TimeFilter(spec)
    selected, undated = [], []
    for file in files:
        timestamp = parse_recording_datetime(file)
        if timestamp is None:
            undated.append(file)
        elif time_filter.matches(timestamp.replace(tzinfo=None)):
            selected.append(file)
    if undated:
        examples = ", ".join(Path(f).name for f in undated[:3])
        raise ValueError(
            f"{len(undated)} of {len(files)} files have no timestamp in their name, so the date/time filter "
            f"cannot be applied (e.g. {examples})"
        )
    return selected
