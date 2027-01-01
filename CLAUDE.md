# CLAUDE.md

This file provides guidance to Claude Code ([claude.ai/code](http://claude.ai/code)) when working with code in this repository.

When starting fresh: Take a look at [README.md](http://readme.md) [CLAUDE.md](http://claude.md) and [DEVELOPMENT.md](./DEVELOPMENT.md). We're going to work from [plan.md](http://plan.md) but first I want you to have a good sense for how the code base works and what is currently implemented. If needed, carefully read the main implementation files: src/App.js, [app.py](http://app.py), scripts/train_model.py, scripts/inference.py, scripts/clip_extraction.py

**Note:** When making significant changes to the project (new features, architecture changes, setup requirements), also update [README.md](http://readme.md) [CLAUDE.md](http://claude.md) and [DEVELOPMENT.md](./DEVELOPMENT.md) to keep them from getting stale.

Guidance:

No dumb hard-coded fallbacks! These make things harder rather than easier to maintain, debug, and refactor. For instance: don't use `params.get(min_f, 500)` which makes a hard-coded assumption of a fallback for a value that should not be missing from the provided parameters.

Do NOT confuse the "backend", which builds a pyinstaller executable for [app.py](http://app.py), with the python ml environment, which is a uv-managed environment (defined by `backend/ml_env/pyproject.toml` + `uv.lock`) used by python scripts for background machine learning processes.

Always pass `encoding="utf-8"` to text-mode `open()`, `Path.read_text()` / `write_text()` and to `subprocess` calls that use `text=True`. Python's default on Windows is the locale code page (cp1252), so a file with non-ASCII text (e.g. accented species names in the GeoModel `labels.txt`) fails there with `'charmap' codec can't decode byte ...` while working on macOS/Linux. (`pd.read_csv` / `to_csv` already default to UTF-8; ML subprocesses also get `PYTHONUTF8=1` from `env_python_subprocess_env()`.)

No hacky workarounds. This is a production-level codebase built for stability, easy of maintenance, and a modular design for future improvements and extensions.

## Project Overview

Dipper is a bioacoustics machine learning desktop application built with:

- **Frontend**: Tauri + React with Material-UI
- **Backend**: Python HTTP server (aiohttp) on port 8000
- **Communication**: HTTP REST API (frontend → backend)
- **ML Processing**: Separate Python subprocesses for inference and training
- **Project database**: a perch-hoplite `ParquetScoresDB` (DuckDB + Parquet) in each project folder, owned by the backend process (see "Projects and the project database")

## Developer Setup

### Prerequisites

**All platforms:**
- Git
- Node.js (v18+)
- Python (3.9+)
- Rust and Cargo (required for Tauri)

**Windows-specific:**
1. Install [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with "Desktop development with C++" workload
2. Install [Rust](https://www.rust-lang.org/tools/install) via rustup-init.exe
3. Restart terminal after installation

**macOS-specific:**
1. Install Xcode Command Line Tools: `xcode-select --install`
2. Install Rust: `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`

**Linux-specific:**
1. Install system dependencies:
   ```bash
   sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget libssl-dev libayatana-appindicator3-dev librsvg2-dev
   ```
2. Install Rust: `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`

### Initial Setup

```bash
# Clone and enter repository
git clone <repository-url>
cd dipper

# Install frontend dependencies
cd frontend
npm install

# Verify Rust/Cargo is available
cargo --version

# Backend Python setup for running the backend from source (uv installs Python 3.13 itself)
cd ../backend
uv sync                   # creates backend/.venv from backend/uv.lock; run with: uv run python app.py
```

## Quick Start Commands

### Frontend Development
```bash
cd frontend
npm install                                # Install dependencies
npm run tauri:dev:full                     # Full dev mode with backend (recommended)
npm run tauri:dev                          # Frontend only (limited functionality)
npm run build                              # Build React app
npm run tauri:build:all                    # Build desktop app with PyInstaller backend
```

### Backend Development
```bash
cd backend
uv run --isolated --no-project python build_pyinstaller.py   # uv sync --frozen --group build, then PyInstaller; copies to frontend/python-dist and src-tauri/bin
```

### Python Scripts Location
All ML scripts are in `backend/scripts/`:
- `inference.py` - Run model inference
- `train_model.py` - Train custom models
- `filepath_grouping.py` - Deployment names / timestamps from audio file paths
- `project_client.py` - HTTP client that scripts use to write scores into the project database
- `check_models_load.py` - Check that every supported Model Zoo model loads (run in the ML env after bumping bmz)
- `model_classes.py` - Class names of a local model file
- `load_model.py` - Model loading utilities
- `file_selection.py` - Audio file resolution
- `config_utils.py` - Configuration handling

## Architecture

### Communication Flow
1. User interacts with React UI (Project page, TrainingTab, etc.)
2. Frontend TaskManager.js sends HTTP POST/GET to localhost:8000
3. Backend app.py receives request
4. Backend spawns subprocess running ML script in the uv-managed ML environment
5. Frontend polls status endpoint every 2 seconds
6. Subprocess writes `.status` file with progress updates
7. Backend reads .status and returns to frontend
8. Results saved to job folder

### File Structure
```
dipper/
├── frontend/
│   ├── src/
│   │   ├── App.js                    # Main React app
│   │   ├── components/               # React components (tabs; review/ holds the Review tab's panels)
│   │   └── utils/TaskManager.js      # Task orchestration
│   ├── src-tauri/                    # Tauri Rust backend (desktop builds)
│   ├── python-dist/                  # PyInstaller backend executable
│   └── package.json
├── backend/
│   ├── app.py         # HTTP server (2500 lines, 30+ endpoints)
│   ├── scripts/                      # ML task scripts
│   ├── build_pyinstaller.py          # Build standalone server
│   └── http_server.spec              # PyInstaller config
└── docs/                             # Markdown documentation
```

### Key Endpoints
- `POST /inference/run` - Start inference job
- `GET /inference/status/{job_id}` - Check job status
- `POST /training/run` - Start training job
- `POST /project/create`, `POST /project/open`, `GET /project/dashboard?user_id=` (summary; task progress is that user's, by bin completion, by clips for tasks without bins), `GET /project/deployments`, `GET /project/tasks?user_id=` - Project lifecycle and summary
- `POST /project/ingest/{begin,batch,commit}` - Score ingest (used by inference.py)
- `POST /project/tasks/create`, `POST /project/tasks/load`, `POST /project/annotations/set` - Annotation tasks and annotations
- `GET /clip` - Get audio clip/spectrogram (supports arbitrary start/end for context windows)
- `POST /clips/batch` - Get multiple clips in one request
- `GET /system/usage` - System-wide CPU / GPU load plus the share of Dipper's job processes (`backend/system_usage.py`; shown by `SystemUsageCard` in Settings, polled every 2 s). NVIDIA GPUs via `nvidia-smi` (utilization, memory, memory per Dipper process); Apple silicon via `ioreg` (system-wide only: macOS has no per-process GPU counter without root, so Dipper's GPU share is reported as unavailable). Tests: `tests/test_system_usage.py`.
- `POST /review/load-task` - Load a plain annotation CSV (ReviewTab, legacy path)

## Important Patterns

### Status Tracking
Jobs write `.status` JSON files:
```json
{
  "status": "running",
  "stage": "processing_files",
  "progress": 45,
  "message": "Processing 100 audio files",
  "timestamp": 1699564829.123
}
```

Backend reads these files and returns via status endpoints. Frontend displays in TaskMonitor.

Inference jobs also put structured progress in the status file's `metadata`: `files_done`, `files_total` (files to process in this run; files that already have scores are excluded and counted in `files_skipped`), `clips_written`, `deployment`, `deployment_index`/`deployments_total`, `elapsed_s` and `eta_s` (None until the first batch finishes; extrapolated from the average time per file). `TaskManager.pollInferenceStatus` keeps it as `task.progressDetail` with a `receivedAt` time, and `TaskProgress` in `TaskMonitor.js` draws the bar and ticks elapsed/remaining between reports.

**Resource failures** (`backend/scripts/failure_hints.py`, tests `tests/test_failure_hints.py`): a CUDA out-of-memory error, Windows running out of virtual memory (`WinError 1455`, the CUDA compiler's `fatal : Memory allocation failure`, `CUDA error: unknown error`) or a process killed by the OS (exit code only) looks like a random crash. When an inference job fails, `app.diagnose_failed_job` reads the status message, the log tail and the exit code, and `failure_hints.diagnose` returns `failure_hint` (`summary`, `settings` = the batch size / workers the run used, `suggestions`) in the failed status response. `inference.py` writes the resolved `batch_size` / `num_workers` into every status update's metadata for this. `TaskManager` passes it on as `result.failureHint` and `TaskMonitor` shows it above the raw error. Not yet applied to training jobs. To see what memory looked like before such a failure, `inference.py` writes resource lines to the job log (`backend/scripts/resource_log.py`, tests `tests/test_resource_log.py`, run in the ML env): system memory, CPU load, the job's own memory (process + workers) and, with CUDA, GPU memory (free, peak allocated since the last line), at the start, after batch 1, at most 5 times during the run (every fifth of the batches, but not more often than every 100 batches) and when the run fails. It measures only its own process with `psutil` / `torch`; the Settings display (`system_usage.py`) runs in the backend and is not shared. `GET /system/usage` answers 503 (not 500) when the OS refuses with an `OSError` such as 1455.

### Projects and the project database
A project is a folder (see `backend/project_db.py`, the only module that touches the database):
```
<project>/
├── project.dipper        # JSON: name, model config, class list (fixed for the project's life)
├── db/                   # ParquetScoresDB: hoplite.duckdb + scores/*.parquet (float16 score chunks)
├── annotation_tasks/     # task JSON files (created from the database)
└── inference_jobs/<task>_<timestamp>/   # config.json, logs, .status
```
- **The backend owns the database.** DuckDB allows one read-write connection, so `app.py` (via `project_api.py`) holds it; every call runs on one worker thread (`Project.run`) so the event loop is never blocked. Inference scripts do not open the database: `scripts/project_client.py` posts each batch to `/project/ingest/batch` and asks for a commit (`/project/ingest/commit`) every N batches. The backend buffers those batches and writes one Parquet chunk per commit. Review can therefore write annotations while inference runs.
- **Unreadable audio**: a clip the model cannot load or score comes back from opensoundscape as a row of NaN. `inference.drop_failed_clips` removes those rows before sending (the file then has no scores and is retried on the next run; `files_failed` is in the status metadata). **HawkEars** does not return NaN: its analyzer raises britekit's `InferenceError` on the first undecodable recording, which used to fail the whole job. For the HawkEars models `inference.predict_skipping_unreadable` reacts to that failure only: it checks each file of the failed batch with PyAV (`audio_decodes`, the decoder HawkEars uses), drops the ones that do not decode and retries; if that still fails it halves the batch until the failing files are isolated. The rest is scored and the skipped files are counted in `files_failed` (a batch without bad files costs nothing extra; temporary: HawkEars main has `Analyzer.run(skip_unreadable=True)` but no release does, and it needs britekit 2.x; remove this wrapper once the ML env has it and bmz passes the flag). Tests: `tests/test_predict_skipping_unreadable.py` (ML env) and `Project.ingest_batch` rejects NaN, because DuckDB sorts NaN above every real score (top-N selection would pick it first and write NaN into task JSON).
- **Project format version and migrations** (`backend/project_migrations.py`): `project.dipper` has a `version`; `Project.open` opens only `PROJECT_FORMAT_VERSION` and raises `ProjectNeedsMigration` for an older project (a newer one is refused). `POST /project/open` then answers 409 with `needs_migration` and the pending steps' descriptions (read from `project.dipper` only, so the answer is instant; the open project stays open), the frontend's `MigrationDialog` asks the user to confirm (warning that large projects take a long time and Dipper must stay open; no backup is made), and `POST /project/migrate` runs the steps with the project closed and opens it. **When you change the project format** (tables, columns, Parquet layout, `project.dipper`, or an invariant the code relies on), bump `PROJECT_FORMAT_VERSION` and append a `Migration` to `MIGRATIONS`: steps are idempotent, never lose user data, and the version is written only after the step, so an interrupted migration is simply repeated. Version 1 -> 2 removes NaN scores (see "Unreadable audio") from the chunks and task files. Tests: `tests/test_project_migrations.py`.
- **Scores**: float16, one column per project class, rows keyed by (recording, start, end); a *deployment* groups recordings (names come from the inference form: one name, or a file-path grouping from `filepath_grouping.py`). Re-running inference skips files that already have scores.
- **Annotations**: `provenance` = reviewer's user id; extra columns `timestamp`, `task_id`, `low_freq`, `high_freq`. An annotation *is* its bounds (`start_time`, `end_time`, `low_freq`, `high_freq`): a model prediction's coarse window (e.g. 0-3 s) with null frequencies, or precise bounds from focus mode / imports (no separate "box on an annotation"). Grid mode writes the clip window with null frequencies; one annotation per user, clip window and class (re-labeling replaces it). **An annotation belongs to a task's clip by overlap (same class, overlapping window; `_pair_task_annotations`), not by its `task_id`**: labels from imports (no task id) or saved under another task count in the task's Review grid, its progress on the Project page and its label export alike. Comments are in a separate `clip_comments` table (the annotations table requires a label, and a comment on an unlabeled clip must not count as one); the Review tab saves a comment when its text box loses focus.
- **Annotation task JSON** (version 2, `Project.create_annotation_task`): clip keys (recording id, start, end, class, score, deployment, date bin, `selection_group` = `top` / `random` / `bin k`), selected with `select_scores` per class (top / random / score-binned / `all` = every clip with score ≥ the required `min_score`, optionally also the top-scoring clips; per deployment; `by_file` makes the review's site axis the audio file instead of the deployment (a review stratification only, the selection is not made per file); date strata of day, 3 days, week, month, year or custom ranges). The form's recipes (`frontend/src/utils/annotationRecipes.js`) are presets of these settings. None of them stops a bin after N negatives; "All detections" selects every clip scoring at least the project model's default detection threshold (empty when the model has none, e.g. RIBBIT). **Supported models table**: `backend/data/supported_models.json` (read by `scripts/supported_models.py`, used by `scripts/geomodel.py`, bundled by the PyInstaller spec, served by `GET /models/supported`, read in the frontend through `utils/supportedModels.js`) gives per model its class-label column, score scale (`probability` 0-1 or `unbounded` logits) and default threshold (0 for logits, 0.5 for 0-1 scores, none for RIBBIT, 9 for the CWT detector). Model names are the bioacoustics model zoo class names (`BirdNET_V2` is BirdNET V2.4, `BirdNET_V3` BirdNET V3.0.1, `HawkEars` v1.0.8, `HawkEars2` v2.3; the last two return 0-1 scores). **Class names**: `name_types` lists the columns of the model's class table in which the *model itself* provides names (BirdNET V3: scientific / common / eBird / ~35 languages; HawkEars V2: common / scientific / eBird / alpha; `[]` for the others, whose tables hold birdnames conversions that are not offered); never fill them from our own taxonomy. The Review settings panel (General tab, `ReviewSettingsPanel.js`) has a "Class names" menu when a model offers more than one (`hooks/useClassNames.js`, chosen per project in localStorage, served by `GET /project/class-names?name_type=` -> `Project.class_names`, `scripts/supported_models.class_names`); components show `displayName(label)` from `useDisplayName()` / `ProjectContext.classNames`, a class the model gives no name of that type keeps its class label, and everything stored (annotations, tasks, exports) keeps the class label. New components that show a class name must use `displayName`. A new model also needs its class table `data/class_names/<model>.csv` (generate with `scripts/dev_utils/create_class_tables.py`) and an entry in the `ModelConfigPanel.js` picker. Add every new supported model there. A project saves `score_scale` and `default_threshold` in `project.dipper` (a local model file's scale is chosen when the project is created). Score-binned selection samples randomly within each percentile bin (`random_seed` makes it reproducible); with "include top", the top clips are chosen first and the bins are filled with a random subset of the rest, the selection settings, and the review settings (sort, `max_clips_per_bin`, stopping rule). `Project.load_task` resolves them to file names and the user's annotations for the Review tab.
- **Site metadata** (`backend/site_metadata.py`, `Project.import_site_metadata`, `GET /project/site-metadata`, `POST /project/site-metadata/{read,preview,import}`, UI in `SiteMetadataImport.js`, the "Site metadata" choice of the Project page's Import view): a CSV with one row per deployment is matched to the `deployments` table by name (the UI reports matched / unmatched counts before importing; with `create_missing` (a checkbox) the file's unmatched rows become new deployments without recordings, otherwise they are ignored; the inference form likewise reports how many of the deployments its file grouping yields already exist, via `POST /project/deployment-preview`); chosen columns become coordinates (`latitude`/`longitude`) or extra columns of the `deployments` table (names lowercased to identifiers; reserved SQL words such as `group` work because the hoplite fork quotes column names, types inferred: integer / number / text). Task creation can then group sites by such a column (`site_field`: clips are selected per value via hoplite's `by_deployment_fields`, and it becomes the review's site axis). When the file gives values the project already holds, the import view reports them (`Project.site_metadata_overlap`, `POST /project/site-metadata/overlap`: existing / changed counts per column) and the user must choose `on_overlap` (a required field of `import_site_metadata`): `overwrite` (the file's values replace them; an empty cell clears) or `skip` (keep stored values, fill only empty ones). Adding columns is followed by a `CHECKPOINT` (see `Project.create`).
- **Renaming / removing a task** (`Project.rename_annotation_task`, `remove_annotation_task`, `POST /project/tasks/{rename,remove}`; double-click a task name to rename, Remove… on the Annotation Tasks tab): the displayed `name` is separate from the stable `task_id` (the file name; annotations and exports refer to it), so renaming changes only `name`. Removing deletes the task file, never annotations or comments.
- **Sharing a task (task packages)**: `Project.export_annotation_task` (`backend/task_export.py`, `POST /project/tasks/export`) writes a folder with `task.json` (review settings + an `export` section listing each audio file's recording id, original file and offset, plus the model's own `class_names` {name type: {class label: name}} for the task's classes only and the sender's `default_name_type`, chosen in the Export dialog; the same Review settings menu switches a package's names through `usePackageClassNames`, and App swaps the context's `classNames` for the package's while the Review tab shows one; labels stay class labels), `annotations.csv` (one row per clip) and `clips/` (audio excerpts: each clip plus N seconds of padding; windows of one recording that overlap or touch are merged into a single file). In the CSV, `file`/`start_time`/`end_time` are relative to the excerpt, `recording_id`/`original_file`/`original_start_time`/`original_end_time` identify the clip in the sender's database, `file_offset` is the excerpt's start in the recording. The reviewer opens `task.json` in the Review tab ("Open exported task package…", `POST /package/load`, needs no project; saves to the package's `annotations.csv` through the CSV store). `Project.import_annotations` (`POST /project/annotations/import`) maps a reviewed CSV back to the database as a given reviewer, checking recording id + file name. Tests: `tests/test_task_export.py`.
- **Scores and detections** (design, not all implemented): a model produces either *scores* (classifier models: fixed windows, one float16 column per class, the current format) or *detections* (sound event detection (SED) models, not yet supported: one row per event with recording, start, end, class, score and, later, optional frequency bounds), never both, so a project stores one or the other. Detections are the SED counterpart of scores: stored in a long format instead of wide, but treated as equivalent, as the **source of clips for annotation tasks** (`Project.create_annotation_task` will draw clips from whichever the project's model produces; scores are never converted into a stored detections table). Putative detections of a classifier are *not stored*: they are scores filtered on the fly, which an annotation task does when it selects clips above a threshold (selection "all" with `min_score`) and shows in the Review focus view. The `detections` table that hoplite creates in every database is therefore unused (the Soundscape tab no longer reads or creates it; its putative detections are the clips of annotation tasks). Once SED models exist, their detections become another source of task clips, so the Soundscape tab and focus view need no change. Open design points before SED support: a per-recording "processed" record (scores show coverage through `score_chunk_path`; detections do not), the model's score scale (probability or logit) and default threshold in the project config, a unique key for detections that includes frequency bounds (SQL unique constraints treat NULLs as distinct), and detection-based selection and stratification for task creation (hoplite's `select_scores` reads score files only). Union projects (detections from several models) are not built.
- **Importing annotation tables** (`backend/label_import.py`, `Project.preview_annotation_import` / `import_annotation_table`, `POST /project/annotations/import-table/{columns,preview}` and `/project/annotations/import-table`; UI in the Project page's **Import** view (first choose what to import: Scores, Annotations or Site metadata; for scores and annotations then pick the CSV or project folder, and only then the configuration appears; choosing a file shows what it holds: `describe_table` / `POST /project/scores/import/describe`; the "Audio location" field is one audio folder (the new location: relative paths are joined to it) plus an optional old folder prefix that absolute paths are rewritten from; it shows the source's first file path and where the preview looks for it), `components/project/ImportView.js`, which previews on every change and offers mapping dropdowns for classes / labels the project does not know): a CSV with `file`, `start_time`, `end_time` plus a label column (yes/no/uncertain), the class (column or one name), the reviewer (one `user_id` or a column; ids are kept as given), and optional comment / frequency columns. `label_import.py` is pure pandas and builds a plan (the preview: matched / to-create recordings, unknown classes or labels, skipped rows; any error blocks the commit); `Project` writes it. **Files are matched by full path only, never by base name** (recorders name files by timestamp, so the same name exists in every deployment folder): an absolute path as given, or a relative one joined to `audio_root`; a relative path without `audio_root` cannot be located and is never stored. Tables written elsewhere (absolute paths from another machine or audio location) use `path_replace: [old folder, new folder]`, which swaps the prefix of absolute paths (whole folder names only); the same swap exists for score / detection tables and project sources. Files not in the project become new recordings (no scores; inference scores them later) when `create_missing` is set, in the named `deployment` or the `filepath_grouping` option. The spec has no defaults (`AnnotationImportSpec`, every field required). A reviewer's annotation of the same clip, class and frequency bounds is replaced. Tests: `tests/test_label_import.py`. Not yet: score / detection imports, other-project import, legacy v0.3.2 scores, Raven / Audacity / annotaJSON readers, class-name crosswalk (`birdnames`).
- **Exporting labels** (`backend/label_export.py`, `Project.export_annotations`, `POST /project/annotations/export` with `output_path` and `task_path` (null = whole project); UI: "Export all labels…" and each task's "Export labels…" on the Annotation Tasks tab, `ExportLabelsDialog` in `TaskPackageDialogs.js`): a CSV in the format the annotation import reads (`file` = full stored path, `start_time`, `end_time`, `class`, `annotation`, `user_id`, `comment`, `low_freq`, `high_freq`, plus `timestamp` and `task_id`, which the import ignores); every reviewer's rows; a comment on an unlabeled clip is a row with an empty `annotation`. A task's export is the annotations and comments saved with its task id (annotations imported from tables / projects carry none). Round trip tested in `tests/test_label_import.py` (`AnnotationExportTest`). Not yet: annotaJSON, Raven, occupancy summary.
- **Detection histories** (`backend/detection_history.py`, `Project.detection_history_summary` / `export_detection_history`, `POST /project/detection-history/{summary,export}`; UI: a task's Export… on the Annotation Tasks tab, "Detection histories", `ExportDetectionHistoryDialog` in `TaskPackageDialogs.js`): detection-nondetection tables for occupancy models (unmarked-style) from an annotation task. Rows follow the task's site axis (deployments, or the values of a site metadata column; a task whose sites are audio files or that has none is refused), columns its date strata (one `all_dates` column when it has none: each site is 1 if it has a confirmed detection). One `detection_history_<species>.csv` per selected species: 1 = any reviewer's "yes" on a clip of that species at that site and period, 0 = audio but no confirmed detection (uncertain labels and unconfirmed predictions are non-detections), empty = no audio. `effort.csv` has the same layout with audio minutes from hoplite's `sampling_effort` (windows x the task's clip length, so it assumes non-overlapping score windows); `site_metadata.csv` (the deployments table without database ids) only when the sites are deployments and site metadata was imported. The dialog first reports per species the sites, repeated visits and naive occupancy (sites with a detection / sites with audio) and warns about the task's bins that are incomplete or fully annotated but unresolved (`_task_progress` over all reviewers pooled). Tests: `tests/test_detection_history.py`.
- **Importing scores and annotations** (`backend/score_import.py`, `Project.preview_score_import` / `import_scores`, `POST /project/scores/import/preview` and `/project/scores/import`; UI in the same Import view; same pattern as annotation import: pure plan + preview, `Project` writes, every spec field required). Sources: another Dipper project folder (opened read-only with plain DuckDB, so the source must not be open in a backend; its deployments and coordinates come along; `path_replace` swaps a path prefix when the audio moved; scores from `db/scores/*.parquet`) or a table: the legacy opensoundscape / Dipper v0.3.2 wide CSV or pickle (`file, start_time, end_time` + one column per class), imported as **scores**: no empty cells (a sparse table is refused; a missing score would read as larger than any real one in DuckDB), and the table must cover every project class. Recordings are matched by full path (see annotation import), created when missing (table sources: `deployment` / `grouping`), and a recording that already has scores keeps them. Source classes must be project classes or be mapped / dropped with `class_map`. Tests: `tests/test_score_import.py`. **Annotations from another project** use the same spec with `data: "annotations"` (project sources only; tables go through the annotation table import): annotations and comments keep their reviewer and time stamp but lose their task id, and replace that reviewer's annotation of the same clip, class and frequency bounds; the source's labels must be project classes or be mapped with `class_map`. With `tasks: true` (the Import view's opt-out checkbox) the source's annotation tasks are copied too (`score_import.translate_task`: recording ids are re-mapped by path, clips of recordings or classes that are not imported are dropped, the task id is kept and a task already in the project is left alone). Not yet: HawkEars / BirdNET GUI formats, adding classes to a project, a check that a score source used the same model.
- **Active learning on a SongSpace** (`backend/scripts/active_learning.py`, endpoints `POST /songspace/al/*`, contract in `docs/ACTIVE_LEARNING_API.md`): a SongSpace (opensoundscape: Perch2 embeddings in a hoplite sqlite + usearch db, separate from the project's `ParquetScoresDB`) is embedded with `active_learning.py ingest` (CLI, resumable, writes `ingest.status`); the API functions (pool, map, labels, `similar`, `suggest`, linear `probe/*`) run in the `songspace_worker.py` process and are routed by `SONGSPACE_AL_ENDPOINTS` in `app.py`. Defaults live in the function signatures, not in `app.py`. The ML env therefore contains `perch-hoplite` + `usearch` (see `override-dependencies` in `ml_env/pyproject.toml`; regenerate the lock with the backend's `uv`, `backend/.venv/bin/uv lock`, so the lock format does not churn). Tests: `<ml_env>/bin/python -m unittest tests.test_active_learning` from `backend/` (skipped in the backend env). SongSpace workers are one subprocess per folder on a stdin/stdout JSON protocol with no request ids, so `_call_worker` serializes per folder under a lock and kills a worker that fails or times out (`tests/test_songspace_worker_calls.py`); the planned better design (an HTTP SongSpace service with a single state-owning thread, persistent labels/probes, mmap embeddings, jobs) is in `docs/SONGSPACE_SERVICE_DESIGN.md`.
- **Project page** (`components/project/`, own look ported from `mockups/project/v4-combined.html` (warm background, pastel label colors, round headshots, `--pj-*` tokens in `project.css`, not the global Dipper styling); `ProjectTab.js` keeps only the create/open forms): *Deployments* (`DeploymentsView.js`: the deployments table as an editable grid, `GET /project/deployment-table` / `POST /project/deployments/update` -> `Project.deployment_table` / `update_deployments`; coordinates and every other column of the `deployments` table are editable, the name and the recording counts are not; edits are kept in the component (which stays mounted, the tab shows "unsaved changes") and stored only by the Save button, which validates every value first and writes nothing if one is invalid; Export CSV (`Project.export_deployment_table`, `POST /project/deployments/export`) writes the saved name, coordinates and other editable columns (no counts) in the format Import -> Site metadata reads back, so the table can be edited in another program and imported again; columns come from the table's own schema, so a column added to the `deployments` table shows up without frontend changes), *Insights* (description autosaved to `project.dipper` via `POST /project/description`; at-a-glance tiles; a Leaflet site map with a basemap switcher (Esri light or dark gray following the app theme by default, plus satellite and OpenTopoMap terrain; all free without an account or key (CARTO tiles now need a key, so they are not used); the choice is kept in localStorage; a button zooms to the sites; markers still work offline), recording effort, and hovering a species face shows its status card with the photo credit; a species side panel, list of detected classes by default, "All classes" to switch) and *Import*. Annotation progress (task accordion with per-species rings, `project/ProgressView.js`) lives in the **Annotation Tasks tab** (`AnnotationTasksTab.js`, the main view there, with the **New Annotation Task** button). Data: `GET /project/species?threshold=` (`Project.species_summary`: per class sites detected/confirmed, clips above the threshold; the per-chunk aggregates are cached in memory because Parquet chunks never change), `GET /project/species/detail?class_name=&threshold=` (score histogram by label, weekly counts, best clips), dashboard `deployments` with coordinates, task progress `species` (clip labels per class). *Detected* = a clip scores >= the detection threshold (the model's default from the supported models table; the Insights page has a field to change it, kept per project in localStorage by `hooks/useDetectionThreshold.js`, and the species lists stay empty for a model without a default until one is entered); *confirmed* at a deployment = any "yes" annotation of the class there; *absent* = detected and reviewed without a yes. Hooks: `useProjectSummary`, `useHeadshots`. "Create task for X" opens the New Annotation Task wizard with the class selected (`classRequest`). Tests: `tests/test_project_db.py` (`test_species_summary_and_detail`).
- Frontend: `hooks/useProject.js` (ProjectContext), `ProjectTab.js`, `ModelConfigPanel.js` (model + class list, used when creating a project), `AnnotationTasksTab.js` + `AnnotationTaskWizard.js` (pop-up, step-through creation: setup (name; recipe / custom / config file), classes, selection (clip selection, stratification, filters), review procedure, preview; settings saved and loaded as JSON, see `utils/annotationTaskForm.js`; the preview step describes the settings, and its dry-run button (`Project.preview_annotation_task`, `POST /project/tasks/preview`) selects the clips as creation would, without writing, and counts clips, site bins, date bins and review bins; a new task can start from an existing task's rules via `Project.task_settings`, `POST /project/tasks/settings`), `hooks/useProjectAnnotationStore.js` (Review store that writes to the database).
- **Inference and annotation tasks need the open project.** Inference is the **New Model Run** pop-up (`ModelRunDialog.js` wrapping `TaskCreationForm.js`) on the Project page, next to **New Annotation Task**, which jumps to the Annotation Tasks tab and opens its wizard (there is no Inference tab). The forms say so and point to the Project tab: a different model, class set or output folder means a new project, and a task from other predictions means opening (or importing into) that project. `/inference/run` returns 409 if the job's `project_folder` is not the open project (scores are ingested into the open project).
- **Date / time filter for inference files** (`filepath_grouping.TimeFilter` / `filter_files_by_time`, config key `time_filter`: null or `{file_timezone, filter_timezone, first_date, last_date, earliest_time, latest_time}`, a date pair and/or a time-of-day pair, each both-or-null; UI in `TaskCreationForm.js`, preview `POST /files/time-filter-preview`, also applied by `POST /project/deployment-preview`). Applied by `inference.py` after `resolve_files_from_config`. The start time is the wall-clock time in the file name (`parse_recording_datetime`), read as `file_timezone`, converted to `filter_timezone`, and compared with the inclusive date range / inclusive time-of-day range (an end before the start wraps midnight). A file name without a timestamp is an error when the filter is on. This only selects files: the recording datetimes stored in the database are still the file-name wall-clock labeled UTC. The inference form defaults to folder selection; the audio extensions list (default = `AUDIO_EXTENSIONS`) is a multi-select in Advanced settings and only builds the folder selection's globs: glob patterns (`resolve_files_from_config`, `/files/count-glob`) are never filtered by extension (only non-files such as folders are dropped), so the user writes the extension in the pattern. Tests: `tests/test_time_filter.py`.
- A project folder can be moved or copied: the database stores each score chunk's path relative to `db/scores/` (hoplite resolves it), so nothing is rewritten on open; read chunk paths through `ParquetScoresDB.all_chunk_paths()` / `deployment_chunk_paths()`, never from `recordings.score_chunk_path` directly. The same project cannot be open in two backends at once (DuckDB lock). `Project.create` checkpoints the database because DuckDB cannot replay ALTER TABLE ADD COLUMN from its write-ahead log (regression test: `tests/test_project_db.py::test_reopens_after_crash`).

### Debug log
`dipper-backend.log` (rotating, in the user log dir) is downloaded from Settings > Debugging via `GET /debug/log?app_version=`, which prepends a system header (Dipper version, OS, CPU, RAM, GPU, ML environment; `backend/debug_info.py`); the same machine description is also logged at each backend start. Access logging (`debug_info.AccessLogger`) skips successful GET/OPTIONS polling and read-only POSTs (`READ_ONLY_POSTS`), logs errors with backoff for repeats (1st, 2nd, 4th... occurrence), and logs other requests in one short line. Put per-poll messages at `logger.debug`, not `info`.

### Job Folder Structure
```
<project>/inference_jobs/<task_name>_<timestamp>/
├── inference_config.json # Job configuration
├── inference_log.txt     # Console output
└── .status               # Real-time progress (JSON)
```
(Scores are written to the project database, not to the job folder.)

### Review tab: tasks, bins, and the annotation store
- **Annotation task** (`utils/reviewTask.js` documents the schema): the clips of a project task (resolved from the database by the backend), naming the species/site/date columns that stratify them into bins, the ordering, `max_clips_per_bin`, and the stopping rule (`positives`/`negatives` counts, or all clips reviewed). Bin states (present/absent/unresolved/open/none) come from `binProgress`. The UI follows the task: species panel if species-stratified; group matrix with **site = rows, date = columns**.
- **Plain CSV** (no task) opens as pages of clips with filtering and sorting. Annotations are binary (yes/no/uncertain) in one column; multi-class is gone.
- **`hooks/useAnnotationStore.js`** (CSV) and **`hooks/useProjectAnnotationStore.js`** (project database; writes each label immediately) implement the same store interface; ReviewTab uses the database store when a task is open and the CSV store otherwise.
- **Spectrogram colormaps**: matplotlib names plus Dipper's own (`paper_forest`, `moss_umber`, `night_mist`, `ember`, `dusk`). The stops live twice and must match: `backend/custom_colormaps.py` (grid view images, `spec_to_image`) and `COLORMAPS` in `frontend/src/utils/spectrogramTiles.js` (focus view; its `COLORMAP_LABELS` feeds every colormap dropdown). Tests: `tests/test_custom_colormaps.py`.
- **Reference-frequency line** is drawn by `FrequencyLine` over the spectrogram from the clip's `frequency_range`; the backend no longer burns it into the image.
- **Species headshots**: `POST /species/headshots` maps class names (any name type `birdnames` knows) to `backend/data/art/<slug>.jpg` (our own illustrations, preferred; no credit) or else `backend/data/headshots/<slug>.svg` (stylized vector derivatives of Avicommons photos; photo credits in `attribution.json` there (generated with `mockups/headshots/avicommons/annotate/make_attribution.py`, human-readable copy in `ATTRIBUTION.md`)), served by `GET /species/headshot/{filename}`; `GET /species/headshot-credits` returns the credits, which `utils/headshotCredits.js` shows as the tooltip of each headshot (`SpeciesShot`, soundscape `Shot`); the UI shows a chip when there is none.
- Grid paging: every view (a bin, or all clips when unstratified / a plain CSV) is split into pages of `grid_rows * grid_columns` clips (`page` state in `ReviewTab.js`; `pageTarget` steps pages and crosses into the neighboring bin at its ends, `binTarget` jumps bins). Bin progress and the stopping rule always use the whole bin, not the page; labeling the last clip of a page advances to the next page.
- Keys: J/K clips, U/I pages (continuing into the next / previous bin at the ends of a bin), O/P bins, Shift+U/I species, N next unfinished bin, Cmd/Ctrl+Z undo.
- **Review workspace: the Soundscape tab and the Review tab's focus view** (`components/SoundscapeTab.js`, `components/soundscape/`, ported from `mockups/soundscape/variant-a5-real.html`): one recording at a time on its spectrogram, with lanes per class. The *events* of a recording are its **putative detections, the clips of every annotation task of the project** (`Project._task_clips_by_recording`, cached per task file; one event per class and window when tasks overlap), each with the reviewer's annotation (`recording_view.pair_events`: an annotation belongs to the clip of the same class it overlaps in time, best IoU first; unmatched annotations are events the reviewer drew). There is no detections table: a task that selects *all clips above a threshold* (selection "all" with a minimum score, all species) is how everything a model found on a recording gets there. `POST /project/recordings/events` takes the optional `task_path`; `POST /project/recordings/list` lists the recordings that have clips. Each event from a clip has `task_id` (the reviewed task if the clip is in it, else the first task that holds it): its annotation is saved under that task, so it counts in that task's progress. **Soundscape tab** (no task): the reviewer cycles through all events or one species ("focus", per-class review thresholds hide low scores). **Focus view of the Review tab** (`soundscape/TaskFocus.js`; Esc or the toolbar button in the grid, Esc again to return; annotation tasks in the project database only): the same workspace for the active clip's recording; the task's clips have `clip_id` and are the *candidates*, prev/next/auto-advance go through the task's clips only (continuing into the neighboring bin or species), the other tasks' events are drawn and editable but never stepped through, and there are no species chips, thresholds or class focus (the task is the unit of review; `RecordingReview` hides them when it has a `task`). Each change is saved at once (`useRecordingEvents`: one write at a time, undo stack); a prediction is rejected, never deleted, and changing the class rejects it and draws a new event. `Project._clip_labels` pairs annotations to task clips by overlap, so a clip keeps its label when its bounds are edited. Labels and comments changed in the focus view are copied into the grid's store (`applyExternal`). Recordings can be hours long: the backend serves the spectrogram as 30 s tiles of 8-bit dB values (`GET /project/recordings/spectrogram`, coloured in the browser so dB range and colormap change without refetching) and audio as <=60 s WAV segments played in chunks (`utils/spectrogramTiles.js`, `utils/segmentPlayer.js`). Window size, dB range and colormap are the Review tab's settings (shared through `utils/reviewSettings.js`). **New classes**: the class box of the inspector offers "Create class" for a typed name that is no class; `Project.save_annotation` accepts any non-empty name, and such classes (no score column, only annotations; `Project.extra_classes`, returned by `recording_events` as `extra_classes`) are merged into the box's list for every reviewer. Tests: `tests/test_recording_view.py`.

### Help tab
`components/HelpTab.js` is the shell (side navigation, expand / collapse all, handles the `navigateToHelp` event that the `?` icons of `HelpIcon.js` send); the content is in `components/help/`: `GettingStarted.js` (overview, project concept, the 8-step workflow), `HowTo.js` (pages, task-oriented guides), `ReviewGuide.js` (grid / focus / histogram views, filter, XC, settings, shortcuts), `ParameterReference.js` (model-run and training form settings), `ModelAttribution.js` (developer, license and citation of each supported model: add a row when a model is added to `supported_models.json`), `parts.js` (`Topic` = expandable `<details>` with a link id, `goToHelp`, `Keys`). **When a feature or shortcut changes, update the matching topic.** The same content is mirrored on the website as `docs/help.html` (+ `help.css`, `help.js`), **generated** from these components (`help/groups.js` lists the sections; `HelpModeContext` in `parts.js` turns links into anchors) by `cd frontend && npm run build:help-site` (`frontend/scripts/build-help-site.js`; `-- --check` fails when it is stale). Re-run it and commit `docs/help.html` after editing any help topic; never edit that file by hand. The website's screenshots (`docs/img/*.jpg`, shown in the `#screenshots` gallery of `docs/index.html`) are downscaled app screenshots. A `HelpIcon section="x"` needs an element with `id="x"` in the help content (it opens the topics around it).

### UI style
One look across the app: warm page background (`--bg`), white cards with a 1px line (`--card-shadow`), small radii (`--radius-sm` 6px, `--radius-md` 10px), teal-dark primary (`--primary-button-bg`), uppercase 11px section labels, soft status chips (`--chip-*`). The tokens are global in `App.css` (`:root` / `body.dark-mode`); Project, Review and Soundscape alias them (`--pj-*`, `--rv-*`, `--sc-*`). MUI components get the look from `frontend/src/theme.js` (one theme for light and dark: overrides use the CSS variables, the palette itself must stay plain hex because MUI's `alpha()` rejects `var()`). New UI should use MUI defaults or the tokens, not hard-coded colors; legacy classes (`.task-creation-form`, `.section`, `.segmented-control`, `.button-*`) in `App.css` are already restyled.

### Environment Management
- **Backend env**: PyInstaller executable (bundled with app). Its dependencies are a uv project in `backend/` (`pyproject.toml` + `uv.lock`): `uv sync` then `uv run python app.py` to develop; `uv run --isolated --no-project python build_pyinstaller.py` to build (it runs `uv sync --frozen --group build`). Change dependencies with `uv lock` and commit both files. No system Python is needed; uv installs Python 3.13.
- **Heavy env**: uv-managed venv with PyTorch, TensorFlow, opensoundscape etc., installed on first use (3-9 GB depending on the torch build)
- **Definition**: `backend/ml_env/pyproject.toml` + `uv.lock` (bundled into the PyInstaller backend together with the `uv` executable). The lockfile pins every package, so no resolution happens on user machines. After changing dependencies: `cd backend/ml_env && uv lock`, commit both files.
- **Install**: `install_environment()` in `app.py` runs `uv sync --frozen --system-certs --extra <cpu|cuda>`; uv downloads its own managed Python 3.13, so nothing is needed on the system
- **Torch build**: `cpu` or `cuda` extra. `detect_torch_variant()` picks `cuda` on Windows/Linux when `nvidia-smi` reports a driver >= the minimum in `[tool.dipper.cuda]` of `ml_env/pyproject.toml` (CUDA 12.8 wheels), else `cpu`; macOS always uses the standard PyPI build (MPS). The user can override in Settings. Always pass an extra — a plain `uv sync` on Linux/Windows would give the PyPI default torch.
- **Import order**: TensorFlow bundles its own LLVM and clashes with numba/llvmlite on Linux if imported *before* opensoundscape (`LLVM ERROR: ... registered more than once`). Import opensoundscape/bioacoustics_model_zoo first.
- **Location**: `~/Library/Caches/Dipper/envs/ml_env` (macOS); uv's package cache and managed Python are in `uv-cache/` and `python/` in the same cache dir. Install state is in `ml_env.install_status` / `ml_env.torch_variant` / `ml_env.lock_hash` next to the env dir; if the bundled `uv.lock` hash differs, `check_environment()` reports `outdated` and Settings offers an Update.
- **Updating torch/CUDA**: the torch pins, the CUDA index name and `[tool.dipper.cuda]` (version + minimum drivers) in `ml_env/pyproject.toml` change together; see "Updating the ML environment" in DEVELOPMENT.md. `.github/workflows/check-ml-env-lock.yml` runs weekly to catch removed wheels.
- **Subprocess env**: processes that run the env's Python use `env_python_subprocess_env()`, which strips `PYTHONHOME`/`PYTHONPATH` (set by some packaged launchers such as the Linux AppImage).

## Development Modes

### Desktop Mode

#### Recommended: Full Dev Mode with Backend
```bash
npm run tauri:dev:full
```
- Starts Python backend from source (localhost:8000)
- Starts React dev server with hot reload
- Launches Tauri desktop app with full functionality
- Backend changes apply immediately (no rebuild needed)

#### Limited: Frontend Only Mode
```bash
npm run tauri:dev
```
- Only starts React dev server
- No backend running (HTTP calls fail)
- Use for UI-only testing

### Server Mode

#### Development (Hot Reload)
```bash
./scripts/launch-server-dev.sh [config_file]
```
- Starts Python backend from source
- Starts React dev server with hot reload
- No Tauri compilation
- Access via web browser

#### Production
```bash
./scripts/launch-server.sh [config_file]
```
- Uses PyInstaller backend executable
- Serves built React app
- Requires PyInstaller rebuild after backend changes

## Build System

### Full Desktop Application
```bash
npm run tauri:build:all   # Build for current platform
```

Builds include:
- React app (built static files)
- Tauri framework (Rust-based)
- PyInstaller backend executable
- Does NOT include the ML environment (installed on first use by the bundled uv)

## Common Development Tasks

### Modifying Backend API
1. Edit `backend/app.py`
2. Rebuild PyInstaller: `cd backend && uv run --isolated --no-project python build_pyinstaller.py`
3. Copy to frontend: `cp dist/dipper-backend ../frontend/python-dist/`
4. Restart dev server

### Modifying ML Scripts
1. Edit script in `backend/scripts/`
2. If using PyInstaller dev mode: Rebuild PyInstaller (scripts are bundled)
3. If using custom Python env: Changes apply immediately

### Adding New HTTP Endpoint
1. Add handler method in `BackendServer` class
2. Register in `setup_routes()`: `self.app.router.add_post("/path", self.handler)`
3. Add CORS in `setup_cors()`
4. Rebuild PyInstaller

### Adding New Tab/Component
1. Create component in `frontend/src/components/`
2. Import in `App.js`
3. Add to tab list
4. Add Material-UI tab panel

## Testing

### Quick Validation
```bash
# Test React app in browser
cd frontend && npm start

# Test Tauri desktop app
cd frontend && npm run tauri:dev:full

# Test Python backend standalone
cd backend && uv run python app.py --port 8000
```

### Backend Health Check
```bash
curl http://localhost:8000/health
```

## Configuration

Settings stored in JSON files with structure:
- Inference settings (batch_size, overlap, num_workers)
- Training parameters (learning_rate, epochs, augmentation)
- Model configurations
- File paths (input/output directories)

Managed through Settings tab, saved/loaded via HTTP endpoints.

## Important Notes

1. **HTTP-based communication**: Frontend communicates with backend via HTTP REST API, not Tauri commands
2. **Two Python environments**: PyInstaller for backend, uv-managed venv for ML tasks
3. **Status polling**: Frontend polls every 2 seconds for job updates
4. **Subprocess isolation**: Each job runs in separate Python process
5. **Desktop vs Server mode**: Desktop uses Tauri wrapper, server mode runs React + backend without Tauri
6. **Python version must match**: PyInstaller backend and the ML env must both use **Python 3.13**. A mismatch (e.g. PyInstaller built with 3.11, ML env on 3.13) causes `python311.dll conflicts` when multiprocessing spawns DataLoader workers on Windows. CI workflow (`build-full.yml`) must use `python-version: '3.13'`.
7. **Class name CSVs must be git-tracked**: `backend/data/class_names/*.csv` are required for classifier label lookup (geomodel filtering etc.). The `*.csv` gitignore pattern must not apply to this directory.
8. **Testing PyInstaller backend standalone is insufficient for Windows DLL issues**: Some multiprocessing/DLL conflicts only manifest in the full built app, not when running `dipper-backend.exe` directly.
9. **Automatic `num_workers`** (`get_default_num_workers`): 0 on CPU and MPS; on CUDA `min(cores, 10)`, capped at `WINDOWS_CUDA_MAX_AUTO_WORKERS` (2) on Windows, because each worker is a spawned process that commits gigabytes of virtual memory (a 6 GB-GPU laptop hit "paging file too small" / CUDA "unknown error" at 6-10 workers). The cap is a cautious guess, **not yet measured on Windows** (TODO in `inference.py`: time 1/2/4/6 workers while watching Task Manager's Committed memory); users with many cores and RAM can set more.
10. **soundfile handles mp3/ogg natively** (as of 2026) — no ffmpeg conversion needed for XC audio clips.
11. **Backend lifetime**: the desktop app passes `--parent-pid` and the backend exits when the app does; in server mode (no `--parent-pid`) it runs until stopped. Job subprocesses are independent of the backend and keep running if it exits. The Windows installer runs `taskkill` on `dipper-backend.exe` first (`frontend/src-tauri/windows/installer-hooks.nsh`) because Windows locks running exes. See "Backend lifetime" in DEVELOPMENT.md.
12. **Debug log**: each backend start logs the Dipper version (passed by Tauri as `--app-version`), OS/CPU/RAM/disk, NVIDIA driver and, in the background, the ML env and GPU status (`log_system_info` / `log_ml_env_info` in `app.py`). Ask users for `GET /debug/log`.
13. **PyInstaller misses runtime-only imports**: a package installed in the backend env can be absent from the frozen app if nothing imports it statically (e.g. `hf_xet`, which `huggingface_hub` probes for at runtime). Add it to `http_server.spec` with `collect_all('<pkg>')`.

## Dependencies

**Frontend:**
- React 18.3.1, Material-UI 5.15.0, Tauri 2.x

**Backend:**
- Python 3.13, aiohttp, PyTorch, OpenSoundscape, SoundFile, pandas

**Build:**
- Tauri CLI, PyInstaller, uv

## Windows Code Signing

Azure Artifact Signing, in `build-full.yml` only: always on for version tags, a checkbox (default off) for manual runs. `scripts/setup-windows-signing.ps1` generates a Tauri config overlay with a `signCommand` (signtool + Microsoft's dlib), passed with `tauri build --config`. Setup is in RELEASE.md.

## Version Management

### Bumping Version

Version numbers are defined in three places:
1. `frontend/package.json` (line 3)
2. `frontend/src-tauri/Cargo.toml` (line 3)
3. `frontend/src-tauri/tauri.conf.json` (line 10)

To update all three at once:
```bash
cd frontend
npm run version-bump <new-version>
```

Examples:
```bash
npm run version-bump 0.0.7       # Next patch
npm run version-bump 0.1.0       # Next minor
npm run version-bump 1.0.0       # Next major
npm run version-bump 1.0.0-beta  # Pre-release
```

The script automatically updates all files and shows next steps:
1. Review changes: `git diff`
2. Update Cargo.lock: `cd frontend/src-tauri && cargo check`
3. Commit: `git add -A && git commit -m "bump version to X.Y.Z"`
4. Tag: `git tag vX.Y.Z`
5. Build: `npm run tauri:build:all`

See `scripts/README.md` for more details.

## Troubleshooting

**Issue**: `npm run tauri:dev` fails with "cargo metadata" or "program not found"
**Fix**: Rust/Cargo is not installed. See "Developer Setup > Prerequisites" above. On Windows, install Visual Studio Build Tools and Rust via rustup-init.exe, then restart your terminal.

**Issue**: Tauri dev mode shows blank screen
**Fix**: Ensure backend is running on port 8000. Try `npm run tauri:dev:full`

**Issue**: Backend API not responding
**Fix**: Check if dipper-backend is running on port 8000: `curl http://localhost:8000/health`

**Issue**: ML tasks fail
**Fix**: Check if the ML environment is installed: `~/Library/Caches/Dipper/envs/` (and `[uv]` lines in the backend log)

**Issue**: PyInstaller changes not reflected in desktop build
**Fix**: Rebuild: `cd backend && uv run --isolated --no-project python build_pyinstaller.py` (copies the executable to `frontend/python-dist/` and `src-tauri/bin/`)

**Issue**: Status messages not showing in UI
**Fix**: Check `.status` file exists in job folder and backend logs show file reads

**Issue**: Server mode: `npm start` tries to build Tauri desktop app
**Fix**: Use `./scripts/launch-server-dev.sh` instead for server mode development
