#!/usr/bin/env python3
"""
Extraction Task Creation Script

Creates extraction tasks from ML predictions by:
1. Scanning prediction files and extracting available classes
2. Applying stratification (by subfolder, etc.)
3. Applying filtering (score thresholds, etc.)
4. Extracting clips using various methods (random, score-bin, highest)
5. Creating extraction CSV files (binary or multiclass)
6. Optionally extracting audio clips

Usage:
    python clip_extraction.py config.json
"""

import argparse
import json
import logging
import os
import sys
import traceback
from pathlib import Path
import pandas as pd
import numpy as np
from typing import Dict, List, Tuple, Any, Optional
import pickle
from aru_metadata_parser.parse import ARUFileTimestampParser

# Add the backend path to import opensoundscape if available
# sys.path.append(os.path.dirname(os.path.dirname(__file__)))


def setup_logging(log_file_path: Optional[str] = None):
    """Set up logging configuration"""
    log_format = "%(asctime)s - %(levelname)s - %(message)s"

    if log_file_path:
        logging.basicConfig(
            level=logging.INFO,
            format=log_format,
            handlers=[
                logging.FileHandler(log_file_path),
                logging.StreamHandler(sys.stdout),
            ],
        )
    else:
        logging.basicConfig(level=logging.INFO, format=log_format)


def scan_predictions_folder(folder_path: str) -> Dict[str, Any]:
    """
    Scan a folder for prediction files (CSV/PKL) and extract available classes

    Returns:
        Dict with 'available_classes', 'file_count', 'files' keys
    """
    folder_path = Path(folder_path)
    if not folder_path.exists():
        raise ValueError(f"Folder does not exist: {folder_path}")

    # Find prediction files
    prediction_files = []
    for ext in ["*predictions.csv", "*sparse_preds.pkl"]:
        # prediction_files.extend(list(folder_path.glob(ext)))
        prediction_files.extend(list(folder_path.rglob(ext)))  # Recursive search

    if not prediction_files:
        return {"available_classes": [], "file_count": 0, "files": []}

    # Extract classes — prefer predicted_classes.txt written by inference.py (fast, format-agnostic)
    available_classes = []
    classes_txt = folder_path / "predicted_classes.txt"

    if classes_txt.exists():
        try:
            available_classes = [
                line.strip()
                for line in classes_txt.read_text().splitlines()
                if line.strip()
            ]
        except Exception as e:
            logging.warning(f"Could not read {classes_txt}: {e}")

    if not available_classes:
        # Fall back to reading the first prediction file directly
        first_file = prediction_files[0]
        try:
            if first_file.suffix == ".csv":
                df_header = pd.read_csv(first_file, nrows=0)
                skip_cols = ["file", "start_time", "end_time"]
                available_classes = [
                    col for col in df_header.columns if col not in skip_cols
                ]

            elif first_file.suffix == ".pkl":
                with open(first_file, "rb") as f:
                    data = pickle.load(f)
                if isinstance(data, pd.DataFrame):
                    skip_cols = ["file", "start_time", "end_time"]
                    available_classes = [
                        col for col in data.columns if col not in skip_cols
                    ]

        except Exception as e:
            logging.warning(f"Could not extract classes from {first_file}: {e}")

    return {
        "available_classes": available_classes,
        "file_count": len(prediction_files),
        "files": [str(f) for f in prediction_files],
    }


def load_prediction_files(file_paths: List[str]) -> pd.DataFrame:
    """
    Load and concatenate multiple prediction files

    Returns:
        Combined DataFrame with all predictions
    """
    dfs = []
    empty_files = 0
    first_load_error = None

    for file_path in file_paths:
        file_path = Path(file_path)

        try:
            if file_path.suffix == ".csv":
                df = pd.read_csv(file_path)
            elif file_path.suffix == ".pkl":
                df = pd.read_pickle(
                    file_path
                ).reset_index()  # TODO: consider whether to keep multi-index or columns
            else:
                logging.warning(f"Unsupported file format: {file_path}")
                continue

            # Zero-row files can turn numeric scores into object columns when
            # concatenated with non-empty predictions.
            if len(df) == 0:
                empty_files += 1
                continue

            # Add source file column for tracking
            df["source_file"] = str(file_path)
            dfs.append(df)

        except Exception as e:
            logging.error(f"Failed to load {file_path}: {e}")
            if first_load_error is None:
                first_load_error = (file_path, e)
            continue

    if not dfs:
        if empty_files:
            if first_load_error is not None:
                failed_path, error = first_load_error
                raise ValueError(
                    f"Failed to load {failed_path.name}: {error}. "
                    "Other prediction files contained no rows"
                ) from error
            raise ValueError("No predictions found in prediction files")
        # Re-raise with detail about what went wrong for the first file
        if file_paths:
            try:
                pd.read_pickle(Path(file_paths[0])).reset_index()
            except Exception as first_err:
                raise ValueError(
                    f"No prediction files could be loaded. "
                    f"First file error ({Path(file_paths[0]).name}): {first_err}"
                )
        raise ValueError("No prediction files could be loaded")

    # Combine all dataframes
    combined_df = pd.concat(dfs, ignore_index=True)

    # drop duplicates based on file, start_time, end_time
    combined_df = combined_df.drop_duplicates(subset=["file", "start_time", "end_time"])

    logging.info(f"Loaded {len(combined_df)} predictions from {len(dfs)} files")

    return combined_df


# generic, flexible timestamp parsing for turning file names into datetimes
default_datetime_parser = ARUFileTimestampParser()


def parse_timestamp_from_filename(file_path):
    return default_datetime_parser.parse(file_path)


# utilities for guessing deployment name from file path
def parent_folder_name(file_path):
    """Utility function to extract the parent folder name from a file path"""
    return Path(file_path).parent.name


def two_parents_name(file_path):
    """Utility function to extract "grandparent_parent" folder name from a file path"""
    p = Path(file_path).parent
    gp = p.parent
    return f"{gp.name}_{p.name}"


def second_parent_name(file_path):
    """Utility function to extract the second parent folder name from a file path"""
    return Path(file_path).parent.parent.name


def filename_first_part(file_path):
    """Utility function to extract the part of the filename before the first underscore from a file path"""
    return Path(file_path).stem.split("_")[0]


_GROUPING_FUNCS = {
    "parent_folder": parent_folder_name,
    "second_parent": second_parent_name,
    "two_parents": two_parents_name,
    "filename_prefix": filename_first_part,
}


def _assign_date_group(
    timestamp, date_grouping: str, date_ranges: list
) -> Optional[str]:
    """Return the date-group label for a timestamp, or None if it falls in no group."""
    if timestamp is None:
        return None
    if date_grouping == "by_day":
        return timestamp.strftime("%Y-%m-%d")
    if date_grouping == "custom":
        from datetime import date as _date

        ts_date = timestamp.date() if hasattr(timestamp, "date") else timestamp
        for r in date_ranges:
            try:
                start = _date.fromisoformat(r["start"])
                end = _date.fromisoformat(r["end"])
            except (KeyError, ValueError):
                continue
            if start <= ts_date <= end:
                return r.get("label") or f"{r['start']}_{r['end']}"
        return None  # outside all ranges → exclude row
    return None


def apply_stratification(
    df: pd.DataFrame, config: Dict[str, Any]
) -> Dict[str, pd.DataFrame]:
    """
    Apply stratification to group predictions.

    Path grouping (filepath_grouping):
        none             – all files in a single group
        parent_folder    – immediate parent directory name
        second_parent    – grandparent directory name
        two_parents      – "grandparent_parent"
        filename_prefix  – filename stem up to first underscore

    Date grouping (date_grouping):
        none    – no date splitting
        by_day  – one group per calendar date parsed from filename
        custom  – user-supplied list of {start, end, label} date ranges (inclusive)

    The two axes are intersected: a row's group key is
    "<path_group>|<date_group>" (or just one part when the other is "none").
    Rows whose timestamp falls outside all custom ranges are excluded.

    Returns:
        Dictionary mapping group names to DataFrames
    """
    stratification = config.get("stratification", {})
    path_grouping = stratification.get("filepath_grouping", "none")
    # backwards-compat
    if path_grouping == "none" and stratification.get("by_subfolder", False):
        path_grouping = "parent_folder"

    date_grouping = stratification.get("date_grouping", "none")
    date_ranges = stratification.get("date_ranges", [])

    df = df.copy()

    # ── path component ────────────────────────────────────────────────────────
    path_func = _GROUPING_FUNCS.get(path_grouping)
    use_path = path_func is not None
    if use_path:
        df["_path_group"] = df["file"].apply(
            lambda x: path_func(x) if pd.notna(x) else "unknown"
        )

    # ── date component ────────────────────────────────────────────────────────
    use_date = date_grouping != "none"
    if use_date:
        if "start_timestamp" not in df.columns:
            df["start_timestamp"] = df["file"].apply(parse_timestamp_from_filename)
        df["_date_group"] = df["start_timestamp"].apply(
            lambda ts: _assign_date_group(ts, date_grouping, date_ranges)
        )
        # rows outside all custom ranges get None → drop them
        if date_grouping == "custom":
            before = len(df)
            df = df[df["_date_group"].notna()].copy()
            logging.info(
                f"Date stratification: dropped {before - len(df)} rows outside all date ranges"
            )

    # ── build combined group key ──────────────────────────────────────────────
    if use_path and use_date:
        df["_group"] = (
            df["_path_group"].astype(str) + "|" + df["_date_group"].astype(str)
        )
    elif use_path:
        df["_group"] = df["_path_group"]
    elif use_date:
        df["_group"] = df["_date_group"]
    else:
        return {"all_data": df}

    groups = {g: gdf for g, gdf in df.groupby("_group")}
    logging.info(
        f"Stratification (path={path_grouping}, date={date_grouping}) "
        f"created {len(groups)} groups: {list(groups.keys())}"
    )
    return groups


def apply_filtering(
    df: pd.DataFrame, config: Dict[str, Any], class_list: List[str]
) -> pd.DataFrame:
    """
    Apply filtering to remove rows where no classes exceed minimum score threshold

    Returns:
        Filtered DataFrame
    """
    filtering = config.get("filtering", {})
    original_length = len(df)

    # Apply score threshold filtering
    if filtering.get("score_threshold_enabled", False):
        threshold = filtering.get("score_threshold")

        # For each selected class, keep rows where at least one class exceeds threshold
        if class_list:
            # Create mask for rows where any selected class exceeds threshold
            mask = pd.Series(False, index=df.index)
            for class_name in class_list:
                if class_name in df.columns:
                    mask |= df[class_name] > threshold

            df = df[mask].copy()
            logging.info(
                f"Score threshold filtering: {original_length} -> {len(df)} predictions"
            )

    # apply start timestamp based filtering

    return df


def _format_sampled_clips(
    df, method, class_name=None, multiclass=False, class_list=[], extras=None
):
    selected_clips = []
    cols = ["file", "start_time", "end_time", "source_file"]
    if multiclass:
        cols.extend(class_list)
    for _, row in df.iterrows():
        clip_data = row[cols].to_dict()
        clip_data["method"] = method
        if class_name:
            clip_data["score"] = row[class_name]
            clip_data["class"] = class_name
        if extras:
            clip_data.update(extras)
        selected_clips.append(clip_data)
    return selected_clips


def extract_random_clips(
    group_df: pd.DataFrame, class_list: List[str], config: Dict[str, Any]
) -> List[Dict]:
    """Extract random N clips across all classes (for multiclass) or per class (for binary)"""
    extraction_config = config["extraction"]["random_clips"]
    count = extraction_config.get("count")
    extraction_mode = config.get("extraction_mode")

    selected_clips = []

    if extraction_mode == "multiclass":
        # For multiclass: select N clips total across all classes
        # Get rows that have predictions for any of the selected classes
        mask = pd.Series(False, index=group_df.index)
        for class_name in class_list:
            if class_name in group_df.columns:
                mask |= group_df[class_name].notna()

        valid_predictions = group_df[mask].copy()

        if len(valid_predictions) == 0:
            logging.warning("No predictions found for any selected classes")
            return selected_clips

        # Sample random clips across all classes
        n_sample = min(count, len(valid_predictions))
        sampled = valid_predictions.sample(n=n_sample)

        selected_clips.extend(
            _format_sampled_clips(
                sampled,
                method="random",
                multiclass=True,
                class_list=class_list,
            )
        )

    else:  # binary mode
        # For binary: select N clips per class (original behavior)
        for class_name in class_list:
            if class_name not in group_df.columns:
                logging.warning(f"Class {class_name} not found in data")
                continue

            # Get all predictions for this class (any positive score)
            class_predictions = group_df[group_df[class_name] > -np.inf].copy()

            if len(class_predictions) == 0:
                logging.warning(f"No predictions found for class {class_name}")
                continue

            # Sample random clips
            n_sample = min(count, len(class_predictions))
            sampled = class_predictions.sample(n=n_sample)

            selected_clips.extend(
                _format_sampled_clips(
                    sampled, method="random", class_name=class_name, multiclass=False
                )
            )

    logging.info(f"Random extraction: selected {len(selected_clips)} clips")
    return selected_clips


def extract_score_bin_stratified(
    group_df: pd.DataFrame, class_list: List[str], config: Dict[str, Any]
) -> List[Dict]:
    """Extract N clips for each score percentile bin"""
    extraction_config = config["extraction"]["score_bin_stratified"]
    count_per_bin = extraction_config.get("count_per_bin")
    percentile_bins_str = extraction_config.get("percentile_bins")
    extraction_mode = config.get("extraction_mode", "binary")

    try:
        percentile_bins = json.loads(percentile_bins_str)
    except json.JSONDecodeError:
        logging.error(f"Invalid percentile bins format: {percentile_bins_str}")
        return []

    selected_clips = []

    for class_name in class_list:
        if class_name not in group_df.columns:
            continue

        # Get predictions for this class
        class_predictions = group_df[group_df[class_name] > -np.inf].copy()

        if len(class_predictions) == 0:
            continue

        # Calculate percentiles for this class
        scores = class_predictions[class_name]

        for bin_start, bin_end in percentile_bins:
            # Get percentile thresholds
            start_threshold = np.percentile(scores, bin_start)
            end_threshold = np.percentile(scores, bin_end)

            # Select clips in this percentile range
            bin_mask = (scores >= start_threshold) & (scores <= end_threshold)
            bin_predictions = class_predictions[bin_mask]

            if len(bin_predictions) == 0:
                continue

            # Sample from this bin
            n_sample = min(count_per_bin, len(bin_predictions))
            sampled = bin_predictions.sample(n=n_sample)

            selected_clips.extend(
                _format_sampled_clips(
                    sampled,
                    method=f"score_bin_{bin_start}-{bin_end}",
                    class_name=class_name,
                    multiclass=(extraction_mode == "multiclass"),
                    class_list=class_list,
                    extras={
                        "score_percentile_bin": [bin_start, bin_end],
                    },
                )
            )
    logging.info(f"Score-bin extraction: selected {len(selected_clips)} clips")
    return selected_clips


def extract_highest_scoring(
    group_df: pd.DataFrame, class_list: List[str], config: Dict[str, Any]
) -> List[Dict]:
    """Extract highest scoring N clips for each class"""
    extraction_config = config["extraction"]["highest_scoring"]
    count = extraction_config.get("count")
    extraction_mode = config.get("extraction_mode")

    selected_clips = []

    for class_name in class_list:
        if class_name not in group_df.columns:
            continue

        # Get all predictions for this class, sorted by score descending
        # class_predictions = group_df[group_df[class_name] > -np.inf].copy()
        n_sample = min(count, sum(group_df[class_name] > -np.inf))
        if n_sample == 0:
            continue
        top_clips = group_df.nlargest(n_sample, class_name)
        selected_clips.extend(
            _format_sampled_clips(
                top_clips,
                method="highest_scoring",
                class_name=class_name,
                multiclass=(extraction_mode == "multiclass"),
                class_list=class_list,
            )
        )

    logging.info(f"Highest scoring extraction: selected {len(selected_clips)} clips")
    return selected_clips


def extract_clips_from_groups(
    groups: Dict[str, pd.DataFrame], config: Dict[str, Any]
) -> List[Dict]:
    """
    Extract clips from each group using configured methods

    Returns:
        List of selected clip dictionaries
    """
    class_list = config["class_list"]
    extraction = config["extraction"]

    all_selected_clips = []

    for group_name, group_df in groups.items():
        # Ensure each group is a DataFrame; some calling patterns can
        # accidentally pass a Series here, which breaks downstream code
        # that relies on the .columns attribute.
        if isinstance(group_df, pd.Series):
            group_df = group_df.to_frame().T

        logging.info(
            f"Processing group '{group_name}' with {len(group_df)} predictions"
        )

        # Apply filtering to this group
        filtered_df = apply_filtering(group_df, config, class_list)

        if len(filtered_df) == 0:
            logging.warning(
                f"No predictions remain after filtering in group {group_name}"
            )
            continue

        group_clips = []

        # Apply each enabled extraction method
        if extraction.get("highest_scoring", {}).get("enabled", False):
            group_clips.extend(extract_highest_scoring(filtered_df, class_list, config))

        if extraction.get("score_bin_stratified", {}).get("enabled", False):
            group_clips.extend(
                extract_score_bin_stratified(filtered_df, class_list, config)
            )

        if extraction.get("random_clips", {}).get("enabled", False):
            group_clips.extend(extract_random_clips(filtered_df, class_list, config))

        # Add group info to clips — split combined key back into its two axes
        # group_name is "<path_group>|<date_group>" when both axes are active,
        # or just one part when only one axis is active.
        parts = group_name.split("|", 1)
        path_part = parts[0] if len(parts) >= 1 else ""
        date_part = parts[1] if len(parts) == 2 else ""
        for clip in group_clips:
            clip["group"] = group_name  # kept for internal dedup / legacy use
            clip["audio_file_group"] = path_part
            clip["date_group"] = date_part

        all_selected_clips.extend(group_clips)

    clip_df = pd.DataFrame.from_records(all_selected_clips)
    # Deduplicate per class so the same clip can appear for multiple species,
    # but the same (file, start_time, end_time, class) combo isn't repeated.
    dedup_cols = (
        ["file", "start_time", "end_time", "class"]
        if "class" in clip_df.columns
        else ["file", "start_time", "end_time"]
    )
    clip_df = clip_df.drop_duplicates(subset=dedup_cols)

    logging.info(f"Total clips selected: {len(clip_df)}")
    return clip_df


def extract_audio_clips(
    selected_clips: pd.DataFrame, config: Dict[str, Any]
) -> Dict[str, str]:
    """
    Extract audio clips and return mapping of clip names to file paths

    Returns:
        Dictionary mapping original clip info to extracted clip filenames
    """

    if not config.get("export_audio_clips", False):
        return {}

    try:
        import opensoundscape as opso
    except ImportError:
        logging.error("opensoundscape not available - cannot extract audio clips")
        return {}

    clip_duration = config.get("clip_duration")
    save_dir = Path(config["job_folder"])
    clips_dir = save_dir / "clips"
    clips_dir.mkdir(parents=True, exist_ok=True)

    clip_mapping = {}
    extracted_files = set()  # Track to avoid duplicates

    for i in range(len(selected_clips)):
        clip = selected_clips.iloc[i]
        file_path = clip["file"]
        start_time = clip["start_time"]
        end_time = clip["end_time"]

        # Calculate extraction window (centered on detection)
        detection_center = (start_time + end_time) / 2
        extract_start = detection_center - clip_duration / 2
        extract_end = detection_center + clip_duration / 2

        # Ensure non-negative start time
        extract_start = max(0, extract_start)
        extract_duration = extract_end - extract_start

        # Create unique clip name
        clip_name = f"clip_{i:06d}_{Path(file_path).stem}_{start_time:.1f}s.wav"
        clip_path = clips_dir / clip_name

        # Check if we've already extracted this exact clip
        clip_key = f"{file_path}_{extract_start}_{extract_duration}"
        if clip_key in extracted_files:
            # Find existing clip for this exact segment
            for existing_clip, existing_name in clip_mapping.items():
                if existing_clip.startswith(clip_key):
                    clip_mapping[f"{file_path}_{start_time}_{end_time}"] = existing_name
                    break
            continue

        try:
            audio = opso.Audio.from_file(
                file_path, offset=extract_start, duration=extract_duration
            )
            audio.save(str(clip_path))

            # Store mapping
            clip_mapping[f"{file_path}_{start_time}_{end_time}"] = clip_name
            extracted_files.add(clip_key)

            logging.info(f"Extracted audio clip: {clip_name}")

        except Exception as e:
            logging.error(f"Failed to extract audio clip {clip_name}: {e}")
            # Use original file path as fallback
            clip_mapping[f"{file_path}_{start_time}_{end_time}"] = file_path

    logging.info(f"Extracted {len(extracted_files)} unique audio clips")
    return clip_mapping


def create_extraction_csvs(
    selected_clips: pd.DataFrame,
    config: Dict[str, Any],
    audio_clip_mapping: Dict[str, str],
) -> List[str]:
    """
    Create extraction CSV files based on mode (binary vs multiclass)

    Returns:
        List of created CSV file paths
    """
    extraction_mode = config.get("extraction_mode")
    save_dir = Path(config["job_folder"])

    created_files = []

    if extraction_mode == "binary":
        separate_files = config.get("separate_files_per_class", True)

        # Group clips by class
        class_clips = {}
        for i in range(len(selected_clips)):
            clip = selected_clips.iloc[i]
            class_name = clip["class"]
            if class_name not in class_clips:
                class_clips[class_name] = []
            class_clips[class_name].append(clip)

        if not separate_files:
            # Combine all classes into one CSV with a "class" column
            all_csv_data = []
            for class_name, clips in class_clips.items():
                for clip in clips:
                    original_key = (
                        f"{clip['file']}_{clip['start_time']}_{clip['end_time']}"
                    )
                    extracted_clip_info = clip.to_dict()
                    extracted_clip_info["annotation"] = ""
                    if (
                        config.get("export_audio_clips", False)
                        and original_key in audio_clip_mapping
                    ):
                        detection_center = (clip["start_time"] + clip["end_time"]) / 2
                        clip_duration = config.get("clip_duration")
                        clip_start = max(
                            0,
                            clip_duration / 2 - (detection_center - clip["start_time"]),
                        )
                        clip_end = min(
                            clip_duration,
                            clip_duration / 2 + (clip["end_time"] - detection_center),
                        )
                        extracted_clip_info.update(
                            {
                                "file": f"clips/{audio_clip_mapping[original_key]}",
                                "start_time": clip_start,
                                "end_time": clip_end,
                                "original_file": clip["file"],
                                "original_start_time": clip["start_time"],
                                "original_end_time": clip["end_time"],
                            }
                        )
                    strat = config.get("stratification", {})
                    if (
                        strat.get("filepath_grouping", "none") != "none"
                        or strat.get("date_grouping", "none") != "none"
                        or strat.get("by_subfolder", False)
                    ):
                        extracted_clip_info["audio_file_group"] = clip.get(
                            "audio_file_group", ""
                        )
                        extracted_clip_info["date_group"] = clip.get("date_group", "")
                    all_csv_data.append(extracted_clip_info)

            csv_filename = "selected_clips.csv"
            csv_path = save_dir / csv_filename
            df = pd.DataFrame(all_csv_data)
            df.to_csv(csv_path, index=False)
            created_files.append(str(csv_path))
            logging.info(
                f"Created combined binary extraction CSV: {csv_filename} with {len(df)} clips"
            )
            return created_files

        for class_name, clips in class_clips.items():
            csv_filename = f"{class_name}_selected_clips.csv"
            csv_path = save_dir / csv_filename

            # Prepare data for CSV
            csv_data = []
            for clip in clips:
                original_key = f"{clip['file']}_{clip['start_time']}_{clip['end_time']}"
                extracted_clip_info = clip.to_dict()
                extracted_clip_info.update(
                    {
                        "annotation": "",  # Empty for user to fill
                    }
                )

                if (
                    config.get("export_audio_clips", False)
                    and original_key in audio_clip_mapping
                ):
                    # Use extracted clip path
                    file_path = f"clips/{audio_clip_mapping[original_key]}"
                    # adjust start times to be relative to the _extracted_ clip
                    # rather than relative to the original full audio file
                    detection_center = (clip["start_time"] + clip["end_time"]) / 2
                    clip_duration = config.get("clip_duration")
                    clip_start = clip_duration / 2 - (
                        detection_center - clip["start_time"]
                    )
                    clip_end = clip_duration / 2 + (clip["end_time"] - detection_center)
                    clip_start = max(0, clip_start)
                    clip_end = min(clip_duration, clip_end)

                    # clip file, start_time, end_time, file now refer to extracted clip
                    # retain original file and times in separate columns for user reference
                    extracted_clip_info.update(
                        {
                            "file": file_path,
                            "start_time": clip_start,
                            "end_time": clip_end,
                            "original_file": clip["file"],
                            "original_start_time": clip["start_time"],
                            "original_end_time": clip["end_time"],
                        }
                    )
                else:
                    # Use original file path and times
                    # start and end refer to the clip's offset from full audio file
                    pass

                # Add group columns if any stratification is active
                strat = config.get("stratification", {})
                if (
                    strat.get("filepath_grouping", "none") != "none"
                    or strat.get("date_grouping", "none") != "none"
                    or strat.get("by_subfolder", False)
                ):
                    extracted_clip_info["audio_file_group"] = clip.get(
                        "audio_file_group", ""
                    )
                    extracted_clip_info["date_group"] = clip.get("date_group", "")

                csv_data.append(extracted_clip_info)

            # Create DataFrame and save
            df = pd.DataFrame(csv_data)
            df.to_csv(csv_path, index=False)
            created_files.append(str(csv_path))
            logging.info(
                f"Created binary extraction CSV: {csv_filename} with {len(df)} clips"
            )

    else:  # multiclass mode
        csv_filename = f"selected_clips.csv"
        csv_path = save_dir / csv_filename

        # For multiclass mode, selected_clips is a DataFrame, not a list of dicts
        # Convert to list of dicts if needed
        if isinstance(selected_clips, pd.DataFrame):
            clips_list = selected_clips.to_dict("records")
        else:
            clips_list = selected_clips

        # Get all unique clips (same clip might be selected for multiple classes)
        unique_clips = {}
        for clip in clips_list:
            original_key = f"{clip['file']}_{clip['start_time']}_{clip['end_time']}"
            if original_key not in unique_clips:
                unique_clips[original_key] = clip

        # Prepare data for multiclass CSV
        csv_data = []
        all_classes = config["class_list"]

        for original_key, row in unique_clips.items():
            row.update(
                {
                    "labels": "",  # Empty for user to fill
                    "annotation_status": "",  # Empty for user to fill
                }
            )

            if (
                config.get("export_audio_clips", False)
                and original_key in audio_clip_mapping
            ):

                # Use extracted clip path and adjust times
                file_path = f"clips/{audio_clip_mapping[original_key]}"
                detection_center = (row["start_time"] + row["end_time"]) / 2
                clip_duration = config.get("clip_duration")
                clip_start = clip_duration / 2 - (detection_center - row["start_time"])
                clip_end = clip_duration / 2 + (row["end_time"] - detection_center)

                clip_start = max(0, clip_start)
                clip_end = min(clip_duration, clip_end)

                # Create row retaining all info from clip
                row.update(
                    {
                        "file": file_path,
                        "start_time": clip_start,
                        "end_time": clip_end,
                        "original_file": row["file"],
                        "original_start_time": row["start_time"],
                        "original_end_time": row["end_time"],
                    }
                )
            else:
                # Use original file path and times
                pass

            # Add group columns if any stratification is active
            strat = config.get("stratification", {})
            if (
                strat.get("filepath_grouping", "none") != "none"
                or strat.get("date_grouping", "none") != "none"
                or strat.get("by_subfolder", False)
            ):
                row["audio_file_group"] = row.get("audio_file_group", "")
                row["date_group"] = row.get("date_group", "")

            # Add columns for each class with actual scores (not empty strings)
            for class_name in all_classes:
                if class_name in row and row[class_name] is not None:
                    # Use the actual classifier score for this class
                    row[class_name] = row[class_name]
                else:
                    # Empty string for user annotation if no score available
                    row[class_name] = ""

            csv_data.append(row)

        # Create DataFrame and save
        df = pd.DataFrame(csv_data)
        df.to_csv(csv_path, index=False)
        created_files.append(str(csv_path))
        logging.info(
            f"Created multiclass extraction CSV: {csv_filename} with {len(df)} clips"
        )

    return created_files


def extract_clips(config_path: str):
    """
    Main function to create extraction task from config file
    """
    # Load configuration
    with open(config_path, "r") as f:
        config = json.load(f)

    save_dir = Path(config["job_folder"])

    # Set up logging
    log_file = config.get("log_file_path")
    setup_logging(log_file)

    logging.info(f"Starting extraction task creation with config: {config_path}")

    try:
        # save config file to output dir
        with open(save_dir / "config.json", "w") as f:
            json.dump(config, f, indent=2, default=str)

        # Scan predictions folder to get file list
        scan_result = scan_predictions_folder(config["predictions_folder"])
        prediction_files = scan_result["files"]

        # Exclude any files that live inside the job output folder (e.g. from a
        # previous run or from the folder we just created for this job)
        job_folder_str = str(save_dir.resolve())
        prediction_files = [
            f
            for f in prediction_files
            if not str(Path(f).resolve()).startswith(job_folder_str)
        ]

        if not prediction_files:
            raise ValueError(
                f"No prediction files found in {config['predictions_folder']}"
            )
        # up to 5 classes
        cls_str = ", ".join(scan_result["available_classes"][:5])
        logging.info(
            f"Found {len(prediction_files)} prediction files with classes: {cls_str}"
        )
        logging.info(f"First prediction file: {prediction_files[0]}")

        # Load all prediction files
        combined_df = load_prediction_files(prediction_files)

        # Apply stratification by subfolder (more options can be added later)
        groups = apply_stratification(combined_df, config)

        # Extract clips from each group
        selected_clips_df = extract_clips_from_groups(groups, config)

        if selected_clips_df.empty:
            raise ValueError(
                "No clips were selected based on the current configuration"
            )

        # Extract audio clips if requested
        audio_clip_mapping = extract_audio_clips(selected_clips_df, config)

        # Create extraction CSV files
        created_files = create_extraction_csvs(
            selected_clips_df, config, audio_clip_mapping
        )

        # Save summary
        summary = {
            "total_clips_selected": len(selected_clips_df),
            "classes_processed": config["class_list"],
            "groups_processed": list(groups.keys()),
            "extraction_files_created": created_files,
            "audio_clips_extracted": (
                len(audio_clip_mapping) if audio_clip_mapping else 0
            ),
            "config_used": config,
        }

        summary_path = save_dir / f"extraction_task_summary.json"
        with open(summary_path, "w") as f:
            json.dump(summary, f, indent=2, default=str)

        logging.info(f"Extraction task creation completed successfully")
        logging.info(f"Summary saved to: {summary_path}")
        logging.info(f"Created {len(created_files)} extraction files")

        return {
            "status": "success",
            "extraction_files": created_files,
            "summary_file": str(summary_path),
            "total_clips": len(selected_clips_df),
        }

    except Exception as e:
        logging.error(f"Extraction task creation failed: {e}")
        logging.error(traceback.format_exc())
        return {"status": "error", "error": str(e)}


def main():
    parser = argparse.ArgumentParser(
        description="Create extraction tasks from ML predictions"
    )
    parser.add_argument("config", help="Path to configuration JSON file")

    args = parser.parse_args()

    result = extract_clips(args.config)

    if result["status"] == "error":
        sys.exit(1)
    else:
        print(f"SUCCESS: Created extraction task with {result['total_clips']} clips")


if __name__ == "__main__":
    main()
