"""Detection-nondetection histories of an annotation task, in the layout occupancy packages
(R `unmarked`, `spOccupancy`, ...) read.

Pure pandas, no database access: `Project.detection_history_tables` (project_db.py) supplies the
audio effort of every site and period and the confirmed detections of the task's clips; this
module builds the tables and the summary the export dialog shows.

For each species: one row per site (the task's site axis: deployments, or the values of a site
metadata column) and one column per period (the task's date strata, or a single column when the
task has none). A cell is 1 when the task's clips of that species at that site and period hold a
"yes" annotation, 0 when there was audio there but no confirmed detection, and empty when there was
no audio. Uncertain labels and unconfirmed model predictions count as non-detections. The effort
table has the same layout and holds the audio duration in minutes.
"""

import numpy as np
import pandas as pd

NO_DATES_PERIOD = "all_dates"  # the one column of a task without date strata


def history_table(effort, detected):
    """Detection history of one species.

    effort: DataFrame, sites x periods, audio minutes (0: no audio)
    detected: set of (site, period) with a confirmed detection
    """
    history = pd.DataFrame(np.where(effort > 0, 0.0, np.nan), index=effort.index, columns=effort.columns)
    for site, period in detected:
        history.loc[site, period] = 1.0
    return history


def naive_occupancy(history):
    """(sites with a detection, sites with audio): the naive occupancy is the first over the second."""
    sampled = history.notna().any(axis=1)
    detected = (history == 1).any(axis=1)
    return int(detected.sum()), int(sampled.sum())


def summarize(history):
    """Counts the export dialog reports for one species' history."""
    detected, sampled = naive_occupancy(history)
    return {
        "sites": int(sampled),
        "visits": int(history.notna().any(axis=0).sum()),
        "detected_sites": detected,
        "naive_occupancy": detected / sampled if sampled else None,
    }


def to_csv_table(table, site_label):
    """A history or effort table as written to CSV: the site as the first column, empty cells for NaN."""
    return table.rename_axis(site_label).reset_index()
