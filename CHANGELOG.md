# Changelog

Notable changes in each Dipper release, newest first. Releases before 0.0.9 and patch releases without user-visible changes are not listed. Versions 0.3.0-rc1/rc2 and 0.4.0-rc0 were pre-releases whose changes are included in the next full release.

## 0.4.3 (2027-01-01)

- Inference no longer fails on unreadable audio files with HawkEars: the bad files are skipped and counted, and the rest is scored.
- NaN scores are kept out of projects. Projects now have a format version, and older projects are migrated (after confirmation) when opened.
- Clearer messages when a run fails for lack of memory (CUDA out of memory, Windows virtual memory, killed process), with suggestions for the batch size and number of workers; a new help topic explains how to choose them.
- Inference job logs include system and GPU resource use; the debug log is more informative, and the app suggests a restart if the backend was broken by OS cleanup of bundled files.
- A helpful message when the backend cannot be reached.
- Help: LLM help instructions, new video tutorials, funding acknowledgment, updated website and splash screen.

## 0.4.2 (2026-12-13)

- Fix the Windows build missing `hf-xet`, which made Hugging Face downloads fall back to slow HTTP.
- Fix a text encoding error in the GeoModel class filter on Windows.
- Update the suggested citation.

## 0.4.1 (2026-12-13)

- Editable deployment table on the Project page.
- GeoModel updated to BirdNET GeoModel V4.0; the week is optional (default year-round).
- BirdNET renamed `BirdNET_V2` and model versions are labeled; model attribution and licenses added to the Help page.
- Create new classes from the Review tab's class box.
- Open a species in Review from its progress circle; task-specific species hover card.
- A getting-started pop-up when opening a project without scores.
- Annotation import: one reviewer for all rows, default column detection by name.
- Site metadata import asks before overwriting existing values.
- Review grid: "No" clips are shown with an outline and tint instead of faded.
- Help page published on the website, generated from the app's Help tab.

## 0.4.0 (2026-12-11)

Major release: Dipper is now organized around **projects**.

- A project is a folder with a database of model scores (DuckDB + Parquet), deployments, annotation tasks and annotations. Inference writes scores into the open project and skips files that already have scores.
- New Project page: deployments, site metadata (including coordinates and a site map), species summaries with headshots, annotation progress, and import.
- Annotation tasks are created in a step-through wizard from the project's scores: top / random / score-binned selection, stratified by species, site and date, with recipes for common designs. Tasks can be renamed, removed, and shared as task packages (audio excerpts, task file and annotations) that a reviewer opens without a project.
- Review tab reworked: species panel, bins with completion status, paging within bins, a group matrix (sites by dates), histogram with filtering, and annotations saved directly to the project database.
- New Soundscape tab: review a whole recording with a lane per class, fed by the clips of the project's annotation tasks; a focus view is also available from the Review tab.
- Import and export: annotation tables, scores (other Dipper projects or legacy CSV/pickle), annotations from other projects, label export to CSV, and detection-history tables (with effort and site metadata) for occupancy models.
- Supported models: BirdNET V3.0 and HawkEars v2.3 added; a supported-models table defines each model's score scale, default threshold and class-name columns.
- Inference form: date/time file filter, folder selection by default, batch size and workers in Advanced settings (CUDA auto batch size scales with free GPU memory).
- Settings: system load card (CPU and GPU use, system-wide and by Dipper tasks). Debug log has a system-information header.
- One theme across the app (warm cards, MUI theme); improved grid rendering and default colormaps; species illustrations.
- Help tab rewritten with an overview, workflow, Review guide, how-tos and parameter reference.
- Fix the GPU architecture check rejecting Ada GPUs (sm_89); fix stale backend after updates on Windows.

## 0.3.0-rc1 / rc2 (2026-10-28 and 2026-10-30)

- The ML environment is installed with `uv` from a lockfile (CUDA 12.8 or CPU PyTorch) instead of conda-pack. The backend environment also moved to `uv`, and both use Python 3.13.
- Friendlier environment install errors, disk size checks, detection of an outdated environment, and a choice of PyTorch build in Settings.
- Linux: `.deb` and `.rpm` packages alongside the AppImage, and an AppImage fix for EGL/Wayland problems.
- The separate review-only app was removed.
- New rounded-square app icon; install instructions for every download on the website and README.

## 0.2.3 (2026-09-16)

- RIBBIT: expose `window_samples` and the audio sample rate.

## 0.2.2 (2026-08-21)

- Support for other audio file types, with a sensible default number of workers.
- Fix the class-name mapping when subsetting BirdNET classes.
- Show the backend version and port in Settings.
- Dark mode fixes; fixes for server-mode installation and launch.

## 0.2.1 (2026-08-21)

- Audio clips are no longer normalized by default.
- Suggested citation and DOI added; tutorials and a RUGR tutorial with a dataset link.
- Linux builds use Ubuntu 22.04.

## 0.2.0 (2026-07-25)

- Class name tables (common / scientific / alpha names) for each model, with an improved species selection panel.
- Batch size defaults to automatic; the default number of workers is 0.
- Xeno-canto integration fixed, using an API key stored as a GitHub secret.
- MP3 and OGG audio read natively (no ffmpeg workaround).
- Running, failed and completed jobs are shown with a status dot; better startup environment checks, environment download behavior and backend logging; debug log download fixed.
- Windows: window opens maximized; improved ML environment packaging.
- macOS builds are signed and notarized.

## 0.1.0 (2026-07-01)

- New models: RUGR and RIBBIT (inference), Perch V2 (inference; opensoundscape 0.13.1), HawkEars dependency fixed.
- GeoModel for filtering class lists by location.
- Reference clips from Xeno-canto in the Review tab.
- Focus view shows audio context before and after the clip.
- Histogram of scores, colored by label, with a mini histogram for score filtering.
- Clip extraction: date and folder stratification.
- Grid view: Ctrl/Cmd + and - change the number of columns; N jumps to the next incomplete bin.
- A first, in-progress SongSpace tab.
- Toast notifications and a suggestion to download the ML environment; ML environment packaging and storage moved to pre-built conda-pack environments.
- Backend renamed `dipper-backend` (`app.py`).

## 0.0.13 (2026-03-19)

- Dark mode, updated fonts and form styling.
- Website with release downloads, tutorials and screenshots; release workflow for new tags.

## 0.0.12 (2026-03-13)

- Bounding boxes can be drawn in grid and focus views and edited by dragging; clip download in focus view; axes in focus view.
- Multi-clip simultaneous annotation and right-click options in the Review grid.
- More filtering options, global score/random sort, and a selectable binary annotation column.
- Training updates for hoplite and custom models.
- ML environment setup changed (conda-lock, then pip-first); temp directory is chosen dynamically.
- Fixes to clip extraction, the Explore tab and redundant save dialogues.

## 0.0.9 (2026-01-13)

- Concurrent background tasks, persistent tab states, and resuming an inference task.
- Server mode: install and run scripts, direct path entry for remote file browsing, larger annotation file size limit.
- Score histogram in Review; button to close an annotation task.
- Clip extraction retains columns and scores.
