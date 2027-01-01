#!/usr/bin/env python3
"""
Inference script for bioacoustics models from model zoo or local model file
"""

import gc
import argparse
import json
import time
import sys
import os
import platform
import logging
import pandas as pd
import numpy as np
from pathlib import Path

import torch
from load_model import load_model
from file_selection import resolve_files_from_config
import opensoundscape as opso

from config_utils import load_config_file
from filepath_grouping import filter_files_by_time, group_name
from project_client import ProjectClient
from resource_log import ResourceLog

# Set up logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)],
)
logger = logging.getLogger(__name__)


def update_status(
    job_folder, status, stage=None, progress=None, message=None, **metadata
):
    """Write status update to .status file in job directory

    Args:
        job_folder: Path to directory where job stores outputs
        status: Current status (e.g., 'running', 'completed', 'error')
        stage: Current stage of processing (e.g., 'loading_model', 'processing_files')
        progress: Progress percentage (0-100)
        message: Human-readable status message
        **metadata: Additional metadata to include in status file
    """
    status_file = Path(job_folder) / ".status"
    status_data = {"status": status, "timestamp": time.time()}
    if stage:
        status_data["stage"] = stage
    if message:
        status_data["message"] = message
    if progress is not None:
        status_data["progress"] = progress
    if metadata:
        status_data["metadata"] = metadata

    try:
        with open(status_file, "w", encoding="utf-8") as f:
            json.dump(status_data, f, indent=2)
        logger.info(f"Updated status: {status_data}")
    except Exception as e:
        logger.warning(f"Failed to update status file: {e}")


def run_settings(config_data):
    """The batch size and worker count the run uses, for the status file.

    The job's failure explanation (`failure_hints`) names them; they are None until "auto" has
    been resolved.
    """
    settings = config_data["inference_settings"]
    return {"batch_size": settings["batch_size"], "num_workers": settings["num_workers"]}


def audio_decodes(path):
    """Whether PyAV can decode at least one audio frame of `path`.

    This is the decoder HawkEars (britekit 1.8) uses, and it raises only when nothing decodes
    (a truncated file keeps its decoded prefix), so a file that fails here fails in HawkEars.
    """
    import av

    try:
        with av.open(str(path), metadata_errors="replace") as container:
            stream = next(iter(container.streams.audio), None)
            if stream is None:
                return False
            for packet in container.demux(stream):
                for frame in packet.decode():
                    if frame.samples > 0:
                        return True
    except (av.error.FFmpegError, OSError, ValueError):
        return False
    return False


def predict_skipping_unreadable(predict, files, unreadable_error, is_readable):
    """(list of `predict(files)` results, the files it could not read).

    HawkEars raises `unreadable_error` (britekit's InferenceError) on the first recording it
    cannot decode, which would fail the whole run because of one corrupt file. When a batch
    fails: (1) `is_readable` is checked for each file of the batch and the unreadable ones
    are removed; (2) if the rest still fails, it is split in halves until the files that
    fail are isolated (about log2(n) extra calls per file). Nothing is checked before the
    first attempt, so a batch without unreadable files costs nothing extra. Any other error
    propagates.

    TODO: remove this once the ML environment has a HawkEars release with the `skip_unreadable`
    option of `Analyzer.run` (on HawkEars main, not in 2.3.x; it needs britekit 2.x) and bmz passes
    `skip_unreadable=True`: unreadable files are then omitted by bmz itself. Also remove the
    HawkEars branch in `run_inference`, `audio_decodes` and the unreadable-files return value.
    """
    try:
        return [predict(files)], []
    except unreadable_error as e:
        error = e
    unreadable = [f for f in files if not is_readable(f)]
    for f in unreadable:
        logger.warning(f"Skipping unreadable file {f}")
    unreadable_set = set(unreadable)
    readable = [f for f in files if f not in unreadable_set]
    if not readable:
        return [], unreadable
    if unreadable:
        try:
            return [predict(readable)], unreadable
        except unreadable_error as e:
            error = e
    results, failing = _split_until_readable(predict, readable, unreadable_error, error)
    return results, unreadable + failing


def _split_until_readable(predict, files, unreadable_error, error):
    """Halve `files`, known to fail with `error` as a batch, until the failing files are isolated."""
    if len(files) == 1:
        logger.warning(f"Skipping unreadable file {files[0]}: {error}")
        return [], list(files)
    results, failing = [], []
    middle = len(files) // 2
    for half in (files[:middle], files[middle:]):
        try:
            results.append(predict(half))
        except unreadable_error as e:
            half_results, half_failing = _split_until_readable(predict, half, unreadable_error, e)
            results += half_results
            failing += half_failing
    return results, failing


def run_inference(files, model, config_data):
    """Run inference on audio files and return (predictions DataFrame, unreadable files).

    Only the HawkEars models skip unreadable files here (see `predict_skipping_unreadable`);
    the other models return NaN rows for them (see `drop_failed_clips`).

    Dispatches to the appropriate algorithm based on model_source:
    - 'ribbit': RIBBIT pulse-rate detector
    - 'cwt_detector': CWT peak-sequence detector
    - anything else: model.predict() (BMZ / local file / hoplite)
    """
    model_source = config_data.get("model_source", "bmz")
    job_folder = config_data["job_folder"]
    logger.info(f"Processing {len(files)} audio files (model_source='{model_source}')")

    unreadable = []
    try:
        if model_source == "ribbit":
            predictions = _run_ribbit(files, config_data)

        elif model_source == "cwt_detector":
            predictions = _run_cwt(files, config_data)

        else:
            logger.info("Starting model prediction...")
            if config_data.get("mode") == "classify_from_hoplite":
                predictions = classify_from_hoplite_embeddings(
                    files, model, config_data
                )
            else:
                settings = config_data["inference_settings"]
                if _model_zoo_name(config_data) in ("HawkEars", "HawkEars2"):
                    from britekit.core.exceptions import InferenceError

                    results, unreadable = predict_skipping_unreadable(
                        lambda f: model.predict(f, **settings), files, InferenceError, audio_decodes
                    )
                    predictions = (
                        pd.concat(results)
                        if results
                        else pd.DataFrame(
                            columns=config_data["class_labels"],
                            index=pd.MultiIndex.from_arrays(
                                [[], [], []], names=["file", "start_time", "end_time"]
                            ),
                        )
                    )
                else:
                    predictions = model.predict(files, **settings)

        predictions = select_project_classes(predictions, config_data["class_labels"])
        logger.info(f"Predictions generated with shape: {predictions.shape}")
        return predictions, unreadable

    except Exception as e:
        logger.error(f"Error during inference: {e}")
        update_status(
            job_folder,
            "error",
            stage="processing_files",
            message=f"Error during inference: {str(e)}",
            **run_settings(config_data),
        )
        import traceback

        logger.error(f"Traceback: {traceback.format_exc()}")
        raise


def resolve_inference_settings(config_data):
    """Replace "auto" (None) batch size and worker count with defaults for the model and device."""
    settings = config_data["inference_settings"]
    if settings["batch_size"] is None:
        settings["batch_size"] = get_default_batch_size(config_data)
    if settings["num_workers"] is None:
        settings["num_workers"] = get_default_num_workers(config_data)
    logger.info(
        f"Inference settings: {settings} (device: {_get_available_device()})"
    )


def select_project_classes(predictions, class_labels):
    """Columns of `predictions` in the project's class order.

    The project database stores scores for exactly the project's classes, so every one of
    them must be present in the model output.
    """
    missing = [c for c in class_labels if c not in predictions.columns]
    if missing:
        raise ValueError(
            f"{len(missing)} project class(es) are not in the model's output, e.g. {missing[:5]}. "
            "Was the project created with a different model?"
        )
    return predictions[list(class_labels)]


def drop_failed_clips(predictions):
    """(`predictions` without the clips the model could not score, the files that lost clips).

    A clip that fails to load or preprocess (a corrupt or unreadable file, a file that vanished,
    an external drive that disconnected) comes back from the model as a row of NaN. Such rows
    are not scores: stored, they would sort above every real score and be selected first for
    annotation. The files keep no row for them, so they hold no scores in the project and
    are tried again when inference is re-run.
    """
    failed = predictions.isna().any(axis=1).to_numpy()
    if not failed.any():
        return predictions, []
    failed_files = list(dict.fromkeys(predictions.index.get_level_values("file")[failed]))
    logger.warning(
        f"{int(failed.sum())} clips of {len(failed_files)} file(s) could not be read and are not "
        f"stored, e.g. {failed_files[:5]}"
    )
    return predictions[~failed], failed_files


def assign_deployments(files, deployment_config):
    """Group files by deployment name.

    deployment_config is {"mode": "single", "name": str} (every file in one deployment) or
    {"mode": "grouping", "grouping": <option of filepath_grouping.GROUPING_FUNCS>}.
    Returns {deployment name: [files]} ordered by name.
    """
    mode = deployment_config["mode"]
    if mode == "single":
        return {deployment_config["name"]: list(files)}
    if mode == "grouping":
        groups = {}
        for f in files:
            groups.setdefault(group_name(f, deployment_config["grouping"]), []).append(f)
        return dict(sorted(groups.items()))
    raise ValueError(f"Unknown deployment mode '{mode}'")


def _run_ribbit(files, config_data):
    """RIBBIT pulse-rate detector. Returns (file, start_time, end_time) indexed DataFrame."""
    from opensoundscape.audio import Audio
    from opensoundscape.spectrogram import Spectrogram
    from opensoundscape.ribbit import ribbit

    rs = config_data["ribbit_settings"]
    class_name = rs["class_name"] or "ribbit_score"
    noise_bands = [
        b for b in rs.get("noise_bands", []) if b[0] is not None and b[1] is not None
    ]
    clip_duration = rs["clip_duration"]
    frames = []

    for path in files:
        try:
            spec = Spectrogram.from_audio(
                Audio.from_file(path, sample_rate=rs.get("audio_sample_rate", 32000)),
                window_samples=rs.get("spec_window_samples", 512),
            )
            score_df = ribbit(
                spec,
                pulse_rate_range=rs["pulse_rate_range"],
                signal_band=rs["signal_band"],
                clip_duration=clip_duration,
                clip_overlap=rs.get("clip_overlap", 0.0),
                noise_bands=noise_bands if noise_bands else None,
                plot=False,
            )
            if len(score_df) > 0:
                out = score_df[["start_time", "score"]].copy()
                out["end_time"] = out["start_time"] + clip_duration
                out.rename(columns={"score": class_name}, inplace=True)
                out.insert(0, "file", path)
                frames.append(out)
        except Exception as e:
            logger.warning(f"Skipping {path}: {e}")

    if frames:
        return pd.concat(frames).set_index(["file", "start_time", "end_time"])
    return pd.DataFrame(
        columns=["file", "start_time", "end_time", class_name]
    ).set_index(["file", "start_time", "end_time"])


def _run_cwt(files, config_data):
    """CWT peak-sequence detector. Returns (file, start_time, end_time) indexed DataFrame."""
    from opensoundscape.audio import Audio
    from opensoundscape.signal_processing import detect_peak_sequence_cwt

    cs = config_data["cwt_settings"]
    class_name = cs["class_name"] or "seq_len"
    frames = []

    for path in files:
        try:
            det_df = detect_peak_sequence_cwt(
                Audio.from_file(path),
                sample_rate=cs["sample_rate"],
                window_len=cs["window_len"],
                center_frequency=cs["center_frequency"],
                wavelet=cs["wavelet"],
                peak_threshold=cs["peak_threshold"],
                peak_separation=cs["peak_separation"],
                dt_range=cs["dt_range"],
                dy_range=cs["dy_range"],
                d2y_range=cs["d2y_range"],
                max_skip=cs["max_skip"],
                duration_range=cs["duration_range"],
                points_range=cs["points_range"],
                plot=False,
            )
            if det_df is not None and len(det_df) > 0:
                out = det_df[["seq_start_time", "seq_end_time", "seq_len"]].rename(
                    columns={
                        "seq_start_time": "start_time",
                        "seq_end_time": "end_time",
                        "seq_len": class_name,
                    }
                )
                out.insert(0, "file", path)
                frames.append(out)
        except Exception as e:
            logger.warning(f"Skipping {path}: {e}")

    if frames:
        return pd.concat(frames).set_index(["file", "start_time", "end_time"])
    return pd.DataFrame(
        columns=["file", "start_time", "end_time", class_name]
    ).set_index(["file", "start_time", "end_time"])


def release_device_memory():
    """Return memory that the finished batch left cached on the GPU to the system.

    PyTorch keeps freed GPU blocks cached for reuse. On Apple Silicon the GPU shares the
    machine's memory, so a cache that keeps growing pushes the system into swap and inference
    slows down dramatically.
    """
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    elif torch.backends.mps.is_available():
        torch.mps.empty_cache()


def run_classification(model, files, config_data):
    """Run the model on `files` and write the scores into the project database.

    Files are processed in batches of `db_write.files_per_batch` files. After each batch the
    scores are sent to the backend (which owns the database); every
    `db_write.batches_per_commit` batches the backend writes them to disk and commits. Nothing
    accumulates in this process, and a crashed or cancelled run keeps everything that was
    committed: re-running skips files that already have scores.
    """
    job_folder = config_data["job_folder"]
    class_labels = config_data["class_labels"]
    resolve_inference_settings(config_data)
    files_per_batch = config_data["db_write"]["files_per_batch"]
    batches_per_commit = config_data["db_write"]["batches_per_commit"]
    client = ProjectClient(config_data["backend_url"])

    deployments = assign_deployments(files, config_data["deployment"])
    logger.info(
        f"{len(files)} files in {len(deployments)} deployment(s): {list(deployments)[:10]}"
    )

    # Register every deployment first, so the total number of files to process in this run
    # (excluding files that already have scores) is known for the progress report
    plan = []  # (deployment name, deployment id, files to process)
    files_skipped = 0
    for deployment_name, deployment_files in deployments.items():
        deployment_id, already_scored = client.begin_deployment(deployment_name)
        todo = [f for f in deployment_files if f not in already_scored]
        skipped = len(deployment_files) - len(todo)
        files_skipped += skipped
        logger.info(
            f"Deployment '{deployment_name}': {len(todo)} files to process, {skipped} already scored"
        )
        plan.append((deployment_name, deployment_id, todo))
    files_total = sum(len(todo) for _, _, todo in plan)

    started = time.time()
    files_done = 0
    clips_written = 0
    files_failed = 0
    total_batches = sum(-(-len(todo) // files_per_batch) for _, _, todo in plan)
    resource_log = ResourceLog(logger, total_batches)
    resource_log.log_start()
    batches_done = 0

    def report_progress(deployment_index, deployment_name):
        """Write progress: counts, elapsed time, and the estimated time remaining.

        The estimate extrapolates the average time per file of this run; it is None until
        the first batch has finished.
        """
        elapsed = time.time() - started
        eta = elapsed * (files_total - files_done) / files_done if files_done else None
        update_status(
            job_folder,
            "running",
            stage="processing_files",
            progress=int(100 * files_done / files_total) if files_total else 100,
            message=f"Deployment '{deployment_name}': {files_done} of {files_total} files",
            files_done=files_done,
            files_total=files_total,
            files_skipped=files_skipped,
            files_failed=files_failed,
            clips_written=clips_written,
            deployment=deployment_name,
            deployment_index=deployment_index + 1,
            deployments_total=len(plan),
            elapsed_s=elapsed,
            eta_s=eta,
            **run_settings(config_data),
        )

    try:
        for deployment_index, (deployment_name, deployment_id, todo) in enumerate(plan):
            report_progress(deployment_index, deployment_name)
            batches_since_commit = 0
            for i in range(0, len(todo), files_per_batch):
                batch_files = todo[i : i + files_per_batch]
                predictions, unreadable_files = run_inference(batch_files, model, config_data)
                release_device_memory()
                predictions, failed_files = drop_failed_clips(predictions)
                files_failed += len(failed_files) + len(unreadable_files)
                if len(predictions):
                    index = predictions.index
                    client.send_batch(
                        deployment_id,
                        index.get_level_values("file"),
                        index.get_level_values("start_time"),
                        index.get_level_values("end_time"),
                        predictions.to_numpy(),
                    )
                files_done += len(batch_files)
                batches_since_commit += 1
                batches_done += 1
                resource_log.after_batch(batches_done)
                if batches_since_commit == batches_per_commit:
                    clips_written += client.commit(deployment_id)
                    batches_since_commit = 0
                report_progress(deployment_index, deployment_name)
            clips_written += client.commit(deployment_id)
    except Exception:
        resource_log.log_failure()
        raise

    logger.info("Inference completed successfully")
    update_status(
        job_folder,
        "completed",
        stage="finished",
        progress=100,
        message="Inference completed successfully",
        files_done=files_done,
        files_total=files_total,
        files_skipped=files_skipped,
        files_failed=files_failed,
        clips_written=clips_written,
        elapsed_s=time.time() - started,
        eta_s=0,
    )
    print(
        json.dumps(
            {
                "status": "success",
                "total_files": len(files),
                "files_skipped": files_skipped,
                "files_failed": files_failed,
                "deployments": len(deployments),
                "clips_written": clips_written,
            }
        )
    )


def embed_hoplite(model, files, config_data):
    from hoplite_utils import load_or_create_db

    # initialize new database or connect to existing database at path config_data["hoplite_db_path"]
    db = load_or_create_db(
        config_data, embedding_dim=model.classifier.in_features, logger=logger
    )

    ## Embed all audio to into the database under the specified dataset
    # Note that multiple datasets can be within the same db
    # Samples with the same dataset name, file path, and offset that have already been embedded are skipped
    model.embed_to_hoplite_db(
        files,
        db=db,
        dataset_name=config_data["dataset_name"],
        audio_root=config_data["audio_root"],
        batch_size=config_data.get("inference_config")["batch_size"],
        num_workers=config_data.get("inference_config")["num_workers"],
    )

    logger.info("completed embedding samples to Hoplite DB")


def classify_from_hoplite_embeddings(files, classifier, config_data):
    # establish db connection
    from hoplite_utils import load_or_create_db

    db = load_or_create_db(config_data, embedding_dim=None, logger=logger)

    # retrieve features from db
    clips = opso.make_clip_df(
        files,
        config_data.get("clip_duration"),
        clip_overlap=None,
        clip_overlap_fraction=None,
        clip_step=None,
        final_clip=None,
        return_invalid_samples=False,
        raise_exceptions=False,
        audio_root=None,
    )
    index_values = []
    train_embeddings = []
    for f, s, e in clips.index:
        ids = db.get_embeddings_by_source(
            dataset_name=config_data.get("dataset_name"),
            source_id=f,
            offsets=np.array([s], dtype=np.float16),
        )
        assert (
            len(ids) == 1
        ), f"Expected exactly one embedding for file {f} at offset {s}, but found {len(ids)}"
        emb = db.get_embedding(id)
        train_embeddings.append(emb)
        # index_values.append((f, s, e))
    train_embeddings = np.vstack(train_embeddings)

    preds = classifier(torch.tensor(train_embeddings)).detach().numpy()
    return pd.DataFrame(preds, index=clips.index, columns=classifier.class_names)


# define a table of default inference settings
# fall back to higher defaults when less specific defaults are not defined

import os
import subprocess
import platform


def _get_available_device():
    if torch.cuda.is_available():
        return "cuda"
    elif torch.backends.mps.is_available():
        return "mps"
    else:
        return "cpu"


def _get_cores():
    try:
        # on slurm clusters, get allocated cores instead of total cores
        return len(os.sched_getaffinity(0))
    except AttributeError:
        return os.cpu_count()


def _model_zoo_name(config_data):
    """Name of the bioacoustics model zoo model being run, or None for other model sources."""
    return config_data["model"] if config_data["model_source"] == "bmz" else None


# CUDA batch sizes were tuned for a GPU with this much memory; they are deliberately
# conservative (headroom for activations, other processes and long clips) and scaled down
# linearly for GPUs with less free memory
CUDA_REFERENCE_MEMORY_GIB = 24


def _cuda_free_memory_gib():
    """Free memory (GiB) of the current CUDA device."""
    free_bytes, _total_bytes = torch.cuda.mem_get_info()
    return free_bytes / 1024**3


def _scale_batch_size_to_memory(batch_size, free_memory_gib):
    """Scale a batch size tuned for CUDA_REFERENCE_MEMORY_GIB to the free GPU memory.

    Rounded down to a power of two (at least 1); never larger than the reference batch size.
    """
    scaled = batch_size * min(1.0, free_memory_gib / CUDA_REFERENCE_MEMORY_GIB)
    return max(1, 2 ** int(np.floor(np.log2(max(scaled, 1)))))


def get_default_batch_size(config_data):
    """select reasonable or empirically determined default parameters for inference based on the model name and available device"""
    # defaults for cpu: 1 batch size and 0 workers
    # revisit these defaults as we gather more empirical data on inference performance across different models and hardware
    batch_size = 1
    device = _get_available_device()
    model_name = _model_zoo_name(config_data)
    if device == "cuda":
        # conservative defaults for a 24 GB CUDA GPU without model-specific tuning,
        # scaled to the free memory of the GPU in use
        batch_size = 64
        if model_name in ("HawkEars", "HawkEars2"):
            batch_size = 256
        if model_name in ("Perch", "Perch2", "Perch2LiteRT", "Perch2ONNX"):
            # larger model, stick to smaller batch size
            batch_size = 16
        batch_size = _scale_batch_size_to_memory(batch_size, _cuda_free_memory_gib())
    elif device == "mps":
        # defaults for MPS (Apple Silicon GPU) without model-specific tuning
        batch_size = 32
        if model_name in ("HawkEars", "HawkEars2"):
            batch_size = 32
        elif model_name in ("Perch", "Perch2", "Perch2LiteRT", "Perch2ONNX", "BirdCODE", "BirdNET_V3"):
            # larger model, stick to smaller batch size
            batch_size = 16

    return batch_size


# Windows starts every worker as a new process that loads torch and CUDA, which commits gigabytes
# of virtual memory; a laptop with 6 GB of GPU memory ran out of it with about 6-10 workers
# ("paging file too small", CUDA "unknown error"). A cautious cap for the *automatic* choice
# only: the user can set any number, e.g. on a desktop with many cores and plenty of RAM.
# TODO: not measured yet. Time inference at 1, 2, 4, 6 workers on Windows while watching
# Task Manager's "Committed" memory, then set this (or scale it with available RAM).
WINDOWS_CUDA_MAX_AUTO_WORKERS = 2


def get_default_num_workers(config_data):
    device = _get_available_device()
    num_workers = 0
    if device == "cuda":
        # typically on linux, using several workers optimizes performance for GPU inference
        # up to about 8-12 workers
        num_workers = min(_get_cores(), 10)
        if platform.system() == "Windows":
            num_workers = min(num_workers, WINDOWS_CUDA_MAX_AUTO_WORKERS)
    elif device == "mps":
        # empirically, workers=0 often fastest for inference on MPS
        num_workers = 0
    return num_workers


def main():
    parser = argparse.ArgumentParser(description="Run bioacoustics model inference")
    parser.add_argument(
        "--config", required=True, help="Path to inference configuration file"
    )
    parser.add_argument(
        "--backend-url",
        required=True,
        help="URL of the Dipper backend, which owns the project database",
    )
    args = parser.parse_args()

    # Load configuration from file
    config_data = load_config_file(args.config, logger=logger)
    config_data["backend_url"] = args.backend_url

    # Get job folder for status updates
    job_folder = Path(config_data["job_folder"])

    try:

        # Resolve files from any of the specified methods in the config
        update_status(
            job_folder,
            "running",
            stage="resolving_files",
            message="Resolving audio files from configuration",
        )
        files = resolve_files_from_config(config_data, logger)
        if config_data["time_filter"] is not None:
            n_before = len(files)
            files = filter_files_by_time(files, config_data["time_filter"])
            logger.info(f"Date/time filter kept {len(files)} of {n_before} files")
            if not files:
                raise ValueError("No audio files match the date/time filter")

        # Validate first file exists
        if not os.path.exists(files[0]):
            raise FileNotFoundError(
                f"Did not find first file {files[0]}: was this config generated for a different file system? Perhaps an external drive is detached?"
            )

        # initialize model from BMZ or local file (skipped for signal-processing methods)
        model_source = config_data.get("model_source", "bmz")
        if model_source in ("ribbit", "cwt_detector"):
            logger.info(f"Skipping model load for model_source='{model_source}'")
            model = None
        else:
            logger.info("Loading and initializing model from configuration")
            update_status(
                job_folder,
                "running",
                stage="loading_model",
                message="Loading and initializing model",
            )
            model = load_model(config_data, logger)

        # missing_files = [f for f in files if not os.path.exists(f)]
        # if missing_files:
        #     logger.error(f"Missing files: {missing_files[:5]}...")  # Show first 5
        #     raise FileNotFoundError(f"Missing {len(missing_files)} files")

        # Save config to the output directory
        job_dir = Path(config_data["job_folder"])
        config_save_path = job_dir / "inference_config.json"
        Path(config_save_path).parent.mkdir(parents=True, exist_ok=True)
        with open(config_save_path, "w", encoding="utf-8") as f:
            json.dump(config_data, f, indent=4)

        # Run on a small subset of data if specified
        testing_mode = config_data["testing_mode"]
        if testing_mode["enabled"] and testing_mode["subset_size"] is not None:
            subset_size = min(testing_mode["subset_size"], len(files))
            logger.info(f"Using a SUBSET of {subset_size} files as a test run")
            files = np.random.choice(files, size=subset_size, replace=False).tolist()
        else:
            logger.info(f"Running model on {len(files)} files")

        # Inference comes in three flavors:
        # run a classification procedure with model.predict(), or embed to database with .embed_to_hoplite_db()
        # or run a classifier on hoplite embeddings with .classify_from_hoplite_embeddings()
        mode = config_data.get("mode")
        if mode is None:
            mode = "classification"
        logger.info("current mode: " + mode)
        if mode == "classification":
            run_classification(model, files, config_data)
        elif mode == "embed_to_hoplite":
            assert hasattr(
                model, "embed_to_hoplite_db"
            ), "Embedding to a HopLite database is not supported by the selected model: the model object does not have a method `embed_to_hoplite_db()`"
            embed_hoplite(model, files, config_data)
        elif mode == "classify_from_hoplite":
            assert (
                config_data.get("model_source") == "mlp_classifier"
            ), "When classifying from Hoplite embeddings, you must select a shallow classifier as the model (model_source = 'mlp_classifier')"
            raise NotImplementedError(
                "Classifying from Hoplite embeddings is not yet implemented in this script"
            )
        else:
            raise ValueError(
                f"Unknown mode: {mode}. Supported modes are 'classification', 'embed_to_hoplite', and 'classify_from_hoplite'"
            )

    except Exception as e:
        logger.error(f"Inference failed: {e}")
        update_status(
            job_folder,
            "error",
            stage="failed",
            message=f"Inference failed: {str(e)}",
            **run_settings(config_data),
        )
        error_summary = {"status": "error", "error": str(e)}
        print(json.dumps(error_summary))
        sys.exit(1)


if __name__ == "__main__":
    main()
