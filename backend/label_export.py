"""Export a project's annotations as a CSV table that `label_import` reads back.

Pure pandas, no database access: `Project.export_annotations` (project_db.py) supplies the
annotation and comment rows, this module joins them into one table. Each row is one annotation
(`annotation` = yes / no / uncertain) with the comment of the same reviewer, clip window and
class; a comment on a clip without a label is a row with an empty `annotation`.

`file` is the recording's full stored path, so a table exported here imports into any project
that holds the same audio at the same path (or with `path_replace` / `audio_root` otherwise).
Import it with `label_column="annotation"`, `class_column="class"`, `user_column="user_id"`,
`comment_column="comment"`, `low_freq_column` / `high_freq_column`; `timestamp` and `task_id`
are informational and ignored by the import.
"""

import numpy as np
import pandas as pd

COLUMNS = (
    "file", "start_time", "end_time", "class", "annotation", "user_id", "comment",
    "low_freq", "high_freq", "timestamp", "task_id",
)


def build_table(annotations, comments, time_epsilon):
    """The export table, with COLUMNS.

    annotations: recording_id, file, start_time, end_time, class, annotation, user_id,
        low_freq, high_freq, timestamp, task_id
    comments: recording_id, file, start_time, end_time, class, user_id, comment, timestamp, task_id
    time_epsilon: tolerance (s) when matching a comment's window to an annotation's
    """
    annotations = annotations.assign(comment="")
    unmatched = []
    for _, c in comments.iterrows():
        same_clip = (
            (annotations["recording_id"] == c["recording_id"]) & (annotations["class"] == c["class"])
            & (annotations["user_id"] == c["user_id"])
            & ((annotations["start_time"] - c["start_time"]).abs() < time_epsilon)
            & ((annotations["end_time"] - c["end_time"]).abs() < time_epsilon)
        )
        if same_clip.any():
            annotations.loc[same_clip, "comment"] = c["comment"]
        else:
            unmatched.append({**c.to_dict(), "annotation": "", "low_freq": np.nan, "high_freq": np.nan})
    table = pd.concat([annotations, pd.DataFrame(unmatched, columns=annotations.columns)], ignore_index=True)
    table = table.sort_values(["file", "start_time", "end_time", "class", "user_id"], kind="stable")
    return table[list(COLUMNS)].reset_index(drop=True)
