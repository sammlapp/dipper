# Project database overhaul: notes, plan, progress

Working document for the branch `soundscape_annotation`. Keep it updated as work proceeds; delete it only after the feature is complete and merged (user request).

## Goal

A Dipper **project** is a folder on disk containing:
1. project metadata (`.dipper` config: project name, backbone ML model, class list), and
2. a database (hoplite `ParquetScoresDB`, fork: https://github.com/sammlapp/perch-hoplite/, design doc `perch_hoplite/db/PARQUET_SCORES_DESIGN.md`) holding ML scores, detections derived from scores, and user annotations.

Only one project is open at a time. The hoplite authors plan their own variant of this backend; we may migrate later, so DB access is isolated behind one module (see "Architecture").

## Requirements (from the user)

- **Project tab** (new, first tab): create a project (name, save folder, ML model, class list) or open an existing one. Shows a dashboard summarizing the predictions DB and the status of annotation tasks.
- **Inference**: model and class list move from the inference config to the project config. User defines a **deployment**: a single manual value, or one of the audio-filepath stratification options currently in Extraction -> Filter & Stratify (e.g. parent folder); UI shows N unique values plus first and last alphabetically. No output dir, no "separate inference by subfolders". The inference script inserts predictions after each batch and commits every N batches, rather than aggregating in memory.
- **Annotation task creation** is based on the DB (not a folder of scores) and produces a JSON defining the task.
- **Review tab** reads an annotation-task JSON, fetches clips by referencing the DB, and commits annotations to the DB with user ID and timestamp (extra columns) for provenance.
- Careful documentation; point the user to ML-script changes for review.

## Decisions

| Question | Decision | Why |
|---|---|---|
| DuckDB single-writer, but Review must write during inference | **The backend (app.py) owns the one read-write connection.** The inference script does not open the DB: it POSTs each batch to a backend endpoint and requests commits every N batches. | Review must stay usable during inference; one owner avoids lock conflicts without a new worker process. (Proposed by Claude after the user asked whether a worker is needed; user can veto.) |
| How the backend gets `ParquetScoresDB` | Add `duckdb` + `pyarrow` + the fork to the **backend** env, without its heavy extras. | User choice |
| Legacy workflows | **Keep legacy review loading** (old annotation task CSV/JSON files still open in Review). Project is required for inference and DB-based task creation. | User choice |

### Backend responsiveness

- All DB calls run on one dedicated worker thread (`run_in_executor`), never on the aiohttp event loop. DuckDB releases the GIL, so health/status/clip endpoints stay responsive, and one thread satisfies DuckDB's single-connection rule.
- The fork writes one new Parquet chunk per `insert_deployment_scores` call. To avoid thousands of tiny chunks, the backend buffers up to N inference batches (bounded memory) and writes one chunk per commit. A long chunk write briefly queues Review reads, so N stays modest.

## Open questions / risks

- The fork's base dependencies (librosa, notebook, ipywidgets, geopandas, s2geometry, usearch...) are heavy; it is not currently a direct dependency of either lockfile. Handled with `override-dependencies` in backend/pyproject.toml (done, smoke-tested); a PyInstaller bundling test is still needed.
- `score_chunk_path` stores absolute paths, so moving a project folder breaks reads (known fork limitation). Mitigation to decide: relocate paths on open.
- Class vocabulary is fixed at DB creation: changing a project's class list later requires a new DB.
- Inference currently runs in the ML env; its batches must be sent to the backend (float16 arrays over localhost HTTP).

## Plan and status

1. [x] Dependencies: fork + duckdb + pyarrow in the backend env (ML env unchanged: the inference script talks to the backend over HTTP). PyInstaller build checked.
2. [x] `backend/project_db.py`: wrapper over `ParquetScoresDB`.
3. [x] Project config (`project.dipper`) and create/open/close/dashboard endpoints (`backend/project_api.py`).
4. [x] Score-ingest endpoints; `inference.py` rewritten to stream per batch.
5. [x] Annotation task creation from the database -> task JSON (`Project.create_annotation_task`); old folder-based extraction (`clip_extraction.py`, `/extraction/*`) removed.
6. [x] Review: `/project/tasks/load`, `useProjectAnnotationStore`, tasks open from the Project tab.
7. [x] Frontend: Project tab, `ModelConfigPanel` (moved out of the inference form), inference form (deployment picker, no output dir / sparse / subfolder split / Resume), Annotation Tasks form.
8. [x] Docs: README, CLAUDE.md, DEVELOPMENT.md, ARCHITECTURE.md, HelpTab/HelpIcon.
9. [x] Tests: `tests/test_project_db.py`, `tests/test_inference_ingest.py`.

## Verification status (2026-11-13)

Verified: unit tests above; real RIBBIT inference on synthetic audio in the ML env through a live backend into a project (2 deployments, 36 clips); task create/load/annotate/dashboard over HTTP; PyInstaller binary creates a project and ingests; `npm run build` compiles.

**UI checked in a browser (after the overnight work, once Chrome was connected):** Project tab dashboard, Review opening a database task, a comment saved on blur for an unlabeled clip, a label click written immediately. **Not looked at in the UI:** the inference form (deployment picker), the Annotation Tasks form, the create-project flow with `ModelConfigPanel`, undo, bounding boxes. Expect small bugs there. Also not exercised: Tauri desktop shell, server mode, a real BMZ model (Perch2 etc.), the local-model-file class lookup (`/project/model-classes`), and `/inference/run` itself (this machine's ML env is flagged "outdated" by the lockfile hash, a mismatch that predates this work, so the script was run directly with `--backend-url`).

## Known gaps / follow-ups

- **Pending hoplite fork fix (required for random score bins).** `select_scores(selection='binned')` in perch-hoplite at the pinned commit (acb79d2) returns the *highest-scoring* rows of each bin, not random ones. Fixed on branch `binned-random-within-bins` of the local clone (commit 59c7d97; patch in `hoplite-binned-random-within-bins.patch` at the repo root; 168 fork tests pass, including new ones that fail without the fix). Once it is pushed and merged in the fork: change the commit hash in `backend/pyproject.toml`, run `uv lock`, delete the patch file. Until then Dipper's score-binned tasks are biased toward high scores within each bin.

- Explore tab (`load_scores.py`) and the plain-CSV Review path still read CSV/pickle files; nothing produces prediction CSVs anymore. Decide whether to repoint Explore at the database.
- Comments are saved on blur even without a label, in the `clip_comments` table.
- Annotation bounds: the annotations table has `start_time`, `end_time`, `low_freq`, `high_freq`. Grid mode writes the clip window and null frequencies; precise time/frequency bounds (focus mode, imports, models with precise boxes) will use the same columns. The grid has no bounding-box tool (`BoundingBoxOverlay` was removed; it is in git history for focus mode). A task clip finds its annotation by exact window match; when annotations with other bounds exist, the clip's status must be derived from overlapping annotations (annotation = unit of review, clip = a query window).
- Task "complete" status = every clip has an annotation (ignores stopping rules).
- Datetimes parsed from file names are stored labeled UTC without conversion.
- Only `top`/`random`/`binned` selection; detections table is used by the Soundscape tab (`Project.create_detections` wraps `add_detections_from_threshold`; no frequency columns, annotations carry those).
- Score payload per batch is base64 JSON (client_max_size is 100 MB): keep `files_per_batch` small with very large class lists.
- Project class list is fixed at creation (hoplite limitation).
- Everything is uncommitted on branch `soundscape_annotation`.

## Progress log

- 2026-11-13: explored the codebase and the hoplite fork; decisions recorded; backend dependencies added (fork pinned to acb79d2, duckdb, pyarrow, dependency overrides).
- 2026-11-13: fixed auto batch size / workers (TaskManager coerced null to 1 and 1; inference.py looked up a `model_name` key that does not exist; defaults now resolved once in `resolve_inference_settings` and logged). HawkEars segfault in a forked DataLoader worker on MPS: fixed by the 0-worker default; could not re-run the real model (no network).
- 2026-11-13 (overnight): implemented steps 2-9; found and fixed a DuckDB WAL-replay failure (project unopenable after a crash right after creation) with a CHECKPOINT in `Project.create`.
- 2026-11-13: comments are saved on blur even for unlabeled clips (separate `clip_comments` table); checked in the browser.
- 2026-11-13: annotation task recipes (top per species / occupancy / activity pattern / binned calibration), date units (day, 3 days, week, month, year, custom ranges), binned selection with an extra top-scoring set, select all/none for deployments; backend tests added, form checked in the browser.
- 2026-11-13: inference progress (files done/total, elapsed, ETA) in the status file and a progress bar in the Task Queue; checked in the browser with a throttled test run.

## ML-script changes for review

- `backend/scripts/inference.py`: rewritten around the project database. Progress: every batch writes `files_done`, `files_total`, `files_skipped`, `clips_written`, `deployment`, `elapsed_s` and `eta_s` into the `.status` metadata (`report_progress`).
  - `run_classification` now groups files by deployment (`assign_deployments`), processes `db_write.files_per_batch` files at a time, sends each batch to the backend (`ProjectClient.send_batch`) and asks for a commit every `db_write.batches_per_commit` batches. Nothing is aggregated in memory. Re-running skips files the database already has scores for (resume).
  - Removed: `save_results` (CSV / sparse pickle output), `group_files_by_subfolder`, `output_dir`, `split_by_subfolder`, `sparse_outputs`, `species_filter` handling.
  - New `select_project_classes`: the model output must contain every project class (strict; the old species filter silently dropped missing ones).
  - Fixed an existing bug: `get_default_num_workers()` was called without its `config_data` argument.
  - New config keys: `class_labels`, `backend_url`, `deployment` ({mode: single, name} | {mode: grouping, grouping}), `db_write` ({files_per_batch, batches_per_commit}).
- New `backend/scripts/project_client.py` (stdlib HTTP client for /project/ingest/*) and `backend/scripts/filepath_grouping.py` (deployment names from file paths; the grouping functions moved out of `clip_extraction.py`).
- Tested by `backend/tests/test_inference_ingest.py` (stub model, real backend, real ML-env Python).
