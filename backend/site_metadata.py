"""Site (deployment) metadata from a CSV: one row per deployment.

The table is read as text and each column's type is inferred from its values (integer, number
or text). `match_deployments` compares the CSV's deployment names with the project's, and
`typed_values` / `database_column_name` prepare a column for the project database's
`deployments` table (see project_db.Project.import_site_metadata).
"""

import functools
import re
from collections import Counter

import duckdb
import pandas as pd


class SiteMetadataError(Exception):
    """A problem with the metadata file or the import choices (message is shown to the user)."""


# Columns the deployments table has by itself: metadata columns cannot reuse these names
BUILTIN_COLUMNS = ("id", "name", "project", "latitude", "longitude")


def read_table(path):
    """The CSV as text. Needs a header row and at least one data row."""
    try:
        table = pd.read_csv(path, dtype=str, keep_default_na=False, skipinitialspace=True)
    except (OSError, pd.errors.ParserError, pd.errors.EmptyDataError, UnicodeDecodeError) as e:
        raise SiteMetadataError(f"Could not read {path} as a CSV file: {e}") from e
    if len(table) == 0:
        raise SiteMetadataError("The metadata file has no rows")
    table.columns = [str(c).strip() for c in table.columns]
    if table.columns.duplicated().any():
        raise SiteMetadataError("The metadata file has columns with the same name")
    return table


def cells(table, column):
    """The column's cell texts, stripped, with None for empty cells."""
    return [v.strip() or None for v in table[column].tolist()]


def _column_type(values):
    present = [v for v in values if v is not None]
    for kind, parse in (("integer", int), ("number", float)):
        try:
            for v in present:
                parse(v)
        except ValueError:
            continue
        return kind
    return "text"


def column_summaries(table):
    """[{name, type ('integer' | 'number' | 'text'), example}] for each column."""
    summaries = []
    for name in table.columns:
        values = cells(table, name)
        example = next((v for v in values if v is not None), None)
        summaries.append({"name": name, "type": _column_type(values), "example": example})
    return summaries


def typed_values(table, column):
    """The column's values as (python type, list with None for empty cells)."""
    values = cells(table, column)
    kind = _column_type(values)
    parse, python_type = {"integer": (int, int), "number": (float, float), "text": (str, str)}[kind]
    return python_type, [None if v is None else parse(v) for v in values]


@functools.lru_cache(maxsize=1)
def _reserved_words():
    """SQL words DuckDB reserves. perch-hoplite uses column names unquoted, so a column called
    `group` or `order` would be a syntax error there."""
    return frozenset(
        row[0] for row in duckdb.sql("SELECT keyword_name FROM duckdb_keywords() WHERE keyword_category = 'reserved'").fetchall()
    )


def database_column_name(name):
    """A CSV column name as a database column name: lowercase letters, digits and underscores.

    A name that is a reserved SQL word gets a trailing underscore (`group` -> `group_`); cleaned
    names never end in an underscore, so this cannot collide with another column."""
    cleaned = re.sub(r"[^0-9a-z]+", "_", name.lower()).strip("_")
    if not cleaned:
        raise SiteMetadataError(f"Column '{name}' has no letters or digits to name a database column from")
    if cleaned[0].isdigit():
        cleaned = "_" + cleaned
    if cleaned in _reserved_words():
        cleaned += "_"
    if cleaned in BUILTIN_COLUMNS:
        raise SiteMetadataError(
            f"Column '{name}' would be stored as '{cleaned}', which the project already uses: "
            "pick it as the name or coordinate column, or rename it in the file"
        )
    return cleaned


def match_deployments(table, name_column, deployment_names):
    """Compare the metadata file's deployment names with the project's.

    Returns {matched, project_only, file_only}: lists of names. Names are compared exactly
    (surrounding spaces ignored). A name that appears in two rows is an error, since it is
    unclear which row describes the deployment.
    """
    if name_column not in table.columns:
        raise SiteMetadataError(f"No column named '{name_column}' in the metadata file")
    names = cells(table, name_column)
    if None in names:
        raise SiteMetadataError(f"Column '{name_column}' has empty deployment names")
    duplicated = sorted(n for n, count in Counter(names).items() if count > 1)
    if duplicated:
        raise SiteMetadataError(
            f"Deployment names must be unique, but these appear more than once: {', '.join(duplicated[:5])}"
        )
    in_file, in_project = set(names), set(deployment_names)
    return {
        "matched": sorted(in_file & in_project),
        "project_only": sorted(in_project - in_file),
        "file_only": sorted(in_file - in_project),
    }
