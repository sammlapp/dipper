"""Derive group names (e.g. deployment names) and timestamps from audio file paths.

Shared by inference (to assign each audio file to a deployment) and annotation task
creation. Pure Python: importable from both the backend and the ML environment.
"""

import datetime as dt
from pathlib import Path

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
