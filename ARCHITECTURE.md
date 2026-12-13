# Dipper - Application Architecture

**Last Updated:** July 2026

## Overview

Dipper is a cross-platform bioacoustics machine learning application with two deployment modes:

- **Desktop Mode**: Tauri + React desktop application
- **Server Mode**: React web app + Python backend (no Tauri)
- **Backend**: Python HTTP server (aiohttp) for ML processing
- **Communication**: HTTP REST API
- **Process Model**: Separate Python subprocesses for ML tasks (inference, training); the backend owns the project database

## Architecture Diagram

Key points:
1. Backend: The python executable (app.py) serves as the backend, providing the API to the frontend via aiohttp.
2. Frontend: ReactJS front end is run either via Tauri (desktop mode) or launched with npx (server mode)
3. File system operations: implemented via Tauri (desktop mode, see main.rs) or directly in app.py (server mode)
4. Background Tasks: The backend launches background ml tasks by running python scripts in a dedicated uv-managed Python environment (the "ML environment"), installed on first use from a bundled lockfile. Task management is handled by TaskManager.js in the React app.


### Desktop Mode

```
┌─────────────────────────────────────────────┐
│         Tauri Desktop App                   │
│  ┌───────────────────────────────────────┐  │
│  │   React UI (Material-UI)              │  │
│  │   - InferenceTab, TrainingTab, etc.   │  │
│  │   - TaskManager.js (frontend)         │  │
│  └───────────────┬───────────────────────┘  │
│                  │ fetch() HTTP calls        │
│  ┌───────────────▼───────────────────────┐  │
│  │   Tauri Core (Rust: main.rs)          │  │
│  │   - Window management                 │  │
│  │   - Native file dialogs               │  │
│  └───────────────────────────────────────┘  │
└──────────────────┼───────────────────────────┘
                   │ HTTP (localhost:8000)
       ┌───────────▼──────────────────────────┐
       │   Python HTTP Server                 │
       │   (dipper-backend - PyInstaller) │
       │   - aiohttp web server               │
       │   - Audio processing (librosa, etc.) │
       │   - Job tracking & status            │
       │   - Environment setup                │
       └───────────┬──────────────────────────┘
                   │ subprocess.Popen()
       ┌───────────▼──────────────────────────┐
       │   ML Task Processes (separate)       │
       │   - inference.py                     │
       │   - train_model.py                   │
       │   - project_client.py (-> backend)   │
       │   (Run in the ML environment)           │
       └──────────────────────────────────────┘
```

### Server Mode

```
┌─────────────────┐
│  Web Browser    │
│  (React App)    │
└────────┬────────┘
         │ HTTP/HTTPS
┌────────▼────────────────┐
│  Static File Server     │
│  (npx serve or nginx)   │
│  - Serves React build   │
│  - Port 3001            │
└─────────────────────────┘
         │ fetch() API calls
┌────────▼────────────────┐
│  Python HTTP Server     │
│  (dipper-backend)       │
│  - Port 8001            │
│  - CORS enabled         │
│  - File access controls │
└────────┬────────────────┘
         │ subprocess
┌────────▼────────────────┐
│  ML Task Processes      │
│  (inference, training)  │
└─────────────────────────┘
```

## Communication Flow

1. **User Action** → React component event
2. **React → Frontend Task Manager** → TaskManager.js manages tasks
3. **Frontend → Backend** → `fetch('http://localhost:PORT/...')` HTTP POST/GET
4. **Backend Server** → Receives HTTP request, validates, starts subprocess
5. **Subprocess** → Runs ML script in the separate uv-managed ML environment
6. **Status Updates** → Frontend polls HTTP endpoint every 2 seconds
7. **Results** → Subprocess writes to files, frontend fetches via HTTP

## Server Configuration

Server mode uses a YAML configuration file for settings:

```yaml
server:
  host: 0.0.0.0              # Host to bind to
  port: 8001                 # Python backend port
  static_port: 3001          # React static server port

file_access:
  allowed_base_paths:        # Directories accessible to users
    - /home/username/data
    - /media/audio

jobs:
  max_concurrent: 2          # Max simultaneous ML tasks

logging:
  level: INFO                # Log level
```

**Launch Commands:**
- Development: `./scripts/launch-server-dev.sh [config_file]`
- Production: `./scripts/launch-server.sh [config_file]`

## HTTP API Endpoints

### Health & Utility

- `GET /health` - Health check
- `POST /scan_folder` - Scan directory for audio files
- `DELETE /cache` - Clear audio cache

### Audio Processing

- `GET /clip` - Get audio clip with spectrogram
  - Query params: `file`, `start_time`, `end_time`, `sr`, `spec_height`
- `POST /clips/batch` - Get multiple clips
- `POST /load_scores` - Load prediction scores

### Configuration

- `POST /config/save` - Save configuration to file
- `POST /config/load` - Load configuration from file
- `POST /config/validate` - Validate configuration

### Environment Management

- `POST /env/check` - Check Python environment availability
- `POST /env/setup` - Install the ML environment if needed (same installer as below)
- `GET /env/plan` - What an install would do: torch build, expected size, free disk space
- `POST /env/install` - Start a background install or update (`torch_variant`: `auto`/`cpu`/`cuda`; optional `installer_env` for proxy/mirror settings); poll `GET /env/install/status`
- `GET /env/gpu` - GPU detection and whether the installed environment can use it
- `POST /env/remove` - Delete the installed ML environment

### ML Tasks - Inference

- `POST /inference/run` - Start inference job
  - Body: `{config: {...}, env_path: "..."}`
  - Returns: `{job_id: "...", job_folder: "..."}`
- `GET /inference/status/{job_id}` - Check inference status
  - Returns: `{status, stage, progress, message, metadata}`
- `POST /inference/cancel/{job_id}` - Cancel inference job

### ML Tasks - Training

- `POST /training/run` - Start training job
  - Body: `{config: {...}, env_path: "..."}`
  - Returns: `{job_id: "...", job_folder: "..."}`
- `GET /training/status/{job_id}` - Check training status
- `POST /training/cancel/{job_id}` - Cancel training job

### Projects (project database)

A project is a folder with `project.dipper` and a `db/` ParquetScoresDB; the backend holds the one open project (`backend/project_db.py`, `backend/project_api.py`). See CLAUDE.md "Projects and the project database".

- `POST /project/create` - Body `{folder, name, model_config, class_labels}`
- `POST /project/open` - Body `{folder}`; `POST /project/close`; `GET /project/current`
- `GET /project/dashboard` - Totals, per-deployment counts, annotation counts, annotation task progress
- `POST /project/deployment-preview` - Deployment names a file selection + grouping would produce
- `POST /project/model-classes` - Class names of a local model file
- `POST /project/ingest/begin` - Register a deployment; returns `{deployment_id, scored_files}`
- `POST /project/ingest/batch` - Buffer a batch of scores (base64 float16, project class order)
- `POST /project/ingest/commit` - Write buffered batches as one Parquet chunk and commit
- `POST /project/tasks/create` - Body `{spec}`; selects clips from the database and writes a task JSON
- `POST /project/tasks/load` - Body `{task_path, user_id}`; clips with file names and the user's annotations
- `POST /project/annotations/set` - Body `{user_id, task_id, items}`; writes/clears annotations

### Annotation (Review Tab)

- `POST /annotation/load` - Load annotation task
  - Body: `{csv_file, audio_folder, ...}`
- `POST /annotation/save` - Save annotations
  - Body: `{csv_file, data: [{...}, ...]}`
- `POST /annotation/export` - Export annotations
- `POST /annotation/stats` - Get annotation statistics

### Classifier / Geomodel

- `GET /geomodel/classifier_labels?classifier=<name>` - Get full class name table for a classifier (all naming columns)
- `GET /geomodel/species_list?classifier=<name>&lat=<lat>&lon=<lon>&week=<week>` (week 1-48 optional; omitted/null = year-round) - Run BirdNET geomodel (GeoModel V4.0, ONNX from HuggingFace) and return classifier-subset species list with probabilities

### Xeno-Canto

- `GET /xeno-canto/search` - Search Xeno-Canto recordings
- `GET /xeno-canto/clip` - Fetch XC recording, return spectrogram + audio base64

The `/clip` endpoint supports arbitrary `start_time`/`end_time` ranges and returns the spectrogram's `frequency_range`, which the UI uses to draw overlays (reference-frequency line, bounding boxes).

### File Management (Server Mode)

- `POST /files/browse` - Browse files on server
  - Body: `{path: "/path/to/dir"}`
  - Returns: `{current_path, parent_path, items: [{name, type, ...}]}`
- `POST /files/save` - Save file to server
  - Body: `{file_path, content}`
- `POST /files/validate_path` - Check if path is accessible

## Python Environment Strategy

### Backend Environment (PyInstaller)

**Purpose:** HTTP server and basic audio processing
**Build:** PyInstaller bundles Python + dependencies into standalone executable
**Location:** `frontend/python-dist/dipper-backend`
**Included in:** All desktop builds
**Size:** ~50MB

**Dependencies:**
- aiohttp, pandas, numpy, librosa, soundfile, Pillow, scipy
- uv (installs the ML environment; its executable is bundled)
- platformdirs (for cache and log directories)
- PyYAML (for config file parsing)

### Heavy Environment (uv)

**Purpose:** ML model inference and extraction (PyTorch, TensorFlow, OpenSoundscape)
**Definition:** `backend/ml_env/pyproject.toml` + `uv.lock`, bundled into the PyInstaller backend together with the `uv` executable. The lockfile pins every package for both torch builds (`cpu`, `cuda`), so nothing is resolved on user machines.
**Install:** Via the Settings panel (`POST /env/install`): `uv sync --frozen --extra cpu|cuda`. uv downloads its own managed Python, so nothing needs to be installed on the system. The torch build is chosen from the NVIDIA driver version (`detect_torch_variant()`), or by the user. A hash of `uv.lock` is stored with the install, so a newer Dipper with a different lockfile reports the environment as `outdated` and updates it in place.
**Location:** System cache directory via `platformdirs.user_cache_dir("Dipper", "Dipper")`; uv's package cache and managed Python are beside it (`uv-cache/`, `python/`)
- macOS: `~/Library/Caches/Dipper/envs/ml_env`
- Linux: `~/.cache/Dipper/envs/ml_env`
- Windows: `C:\Users\<user>\AppData\Local\Dipper\Dipper\Cache\envs\ml_env`

**Size:** about 2.4-3.7 GB for the CPU build and 6.5-9.5 GB for the CUDA build (measured in CI; shown to the user before installing)

**Dependencies:**
- PyTorch, torchaudio, timm, lightning
- OpenSoundscape, bioacoustics-model-zoo
- librosa, pandas, numpy, matplotlib, seaborn
- scikit-learn, scikit-image

**Custom Environment:**
- Users can specify custom Python environment path in settings
- Bypasses default cache environment
- Useful for development or custom package installations

## Process Management

### Job Lifecycle

1. **Job Creation**
   - Frontend creates config JSON with job parameters
   - Sends to `/inference/run`, `/training/run`, or `/project/tasks/create`

2. **Job Start**
   - Backend generates unique `job_id` (timestamp-based)
   - Creates job folder: `<output_dir>/<task_name>_<timestamp>/`
   - Writes config to `job_folder/config.json`
   - Creates log file: `job_folder/logs.txt`
   - Spawns subprocess: `python <script> --config <config_path>`
   - Stores job info in `running_jobs[job_id]` dict

3. **Job Execution**
   - Subprocess runs in separate process
   - Writes `.status` file with progress updates
   - Logs to `logs.txt` (stdout/stderr)
   - Generates outputs in job folder

4. **Status Polling**
   - Frontend polls status endpoint every 2 seconds
   - Backend reads `.status` file and process state
   - Returns: status, stage, progress %, message, metadata

5. **Job Completion**
   - Subprocess exits with code 0 (success) or non-zero (error)
   - Backend reads final status from `.status`
   - Frontend displays results or error message

6. **Cancellation**
   - User clicks cancel in TaskMonitor
   - Frontend sends cancel request
   - Backend kills subprocess via `process.terminate()`
   - Status marked as cancelled

### Job Storage Structure

```
<project>/inference_jobs/
  └── <task_name>_<timestamp>/     # Job folder
      ├── inference_config.json     # Job configuration
      ├── inference_log.txt         # Console output
      └── .status                   # Real-time status (JSON)
# Inference scores go to the project database (<project>/db), annotation tasks to <project>/annotation_tasks/
```

### Status File Format

```json
{
  "status": "running",
  "stage": "processing_files",
  "progress": 45,
  "message": "Processing 100 audio files",
  "timestamp": 1699564829.123,
  "metadata": {
    "files_processed": 45,
    "total_files": 100
  }
}
```

## Build System

### Desktop Application

```bash
cd frontend
npm run tauri:build:all
```

**Build Process:**
1. Build React app to `frontend/build/`
2. Build PyInstaller executable (if using `:build:all`)
3. Tauri packages everything into platform-specific installer

**Output:**
- macOS: `.dmg` installer
- Windows: `.msi` or `.exe` installer
- Linux: `.AppImage` or `.deb`

**Bundled:**
- React app (built, static HTML/CSS/JS)
- Tauri framework (Rust-based)
- PyInstaller Python server executable
- NOT bundled: the heavy ML environment (installed on-demand by the bundled uv)

### Server Mode Build

**Build React app for server:**
```bash
cd frontend
npm run build:server
```

**Build PyInstaller backend:**
```bash
cd backend
uv run --isolated --no-project python build_pyinstaller.py
cp dist/dipper-backend ../frontend/python-dist/
```

## Development Modes

### Desktop Mode

**Full dev mode (recommended):**
```bash
cd frontend
npm run tauri:dev:full
```
- Starts Python backend from source (localhost:8000)
- Starts React dev server with hot reload
- Launches Tauri desktop app with full functionality
- Backend changes apply immediately (no rebuild needed)

**Frontend-only mode:**
```bash
cd frontend
npm run tauri:dev
```
- Only starts React dev server
- No backend running (HTTP calls fail)
- Use for UI-only testing

### Server Mode

**Development (hot reload):**
```bash
./scripts/launch-server-dev.sh [config_file]
```
- Starts Python backend from source
- Starts React dev server with hot reload
- No Tauri compilation
- Access via web browser at `http://localhost:3001`

**Production:**
```bash
./scripts/launch-server.sh [config_file]
```
- Uses PyInstaller backend executable
- Serves built React app via `npx serve`
- Requires PyInstaller rebuild after backend changes

## Components

### Frontend (React)

**Location:** `frontend/src/`

**Main Files:**
- `App.js` - Main React component with tab navigation
- `components/` - All React components

**React Components:**
- `InferenceTab.js` - Model inference UI
- `TrainingTab.js` - Model training UI
- `ProjectTab.js` - Create/open a project, dashboard (`ModelConfigPanel.js` is its model + class list selector)
- `AnnotationTaskCreationForm.js` - Annotation task creation from the project database
- `ExploreTab.js` - Results exploration and visualization
- `ReviewTab.js` - Clip review interface (task bins or plain-CSV pages); panels in `review/`, label storage in `hooks/useAnnotationStore.js`, task logic in `utils/reviewTask.js`
- `AnnotationCard.js` - Grid-mode annotation card component
- `SpectrogramContextMenu.js` - Right-click context menu on spectrograms
- `HttpAudioLoader.js` - Hook for fetching audio clips and spectrograms from backend
- `TaskMonitor.js` - Task queue and status display
- `TaskCreationForm.js` / `TrainingTaskCreationForm.js` - Job configuration forms
- `SettingsTab.js` - App-wide settings
- `HelpTab.js` - In-app help
- `SongSpaceTab.js` - Song space exploration
- `ServerFileBrowser.js` - Server-side file browsing (server mode)
- `utils/TaskManager.js` - Task orchestration and HTTP communication

**Environment Variables:**
- `REACT_APP_MODE=server` - Enable server mode (no native file dialogs)
- `REACT_APP_BACKEND_PORT=8001` - Backend port (defaults to 8000)

### Backend (Python)

**Location:** `backend/`

**Main Server:**
- `app.py` - aiohttp HTTP server
  - Handles all HTTP endpoints (30+ routes)
  - Manages running jobs in `running_jobs` dict
  - Spawns ML task subprocesses
  - Serves audio clips and spectrograms
  - Reads `.status` files for detailed task progress
  - Implements file access controls for server mode

**Build:**
- `build_pyinstaller.py` - Builds standalone executable
- `http_server.spec` - PyInstaller specification
- Output: `frontend/python-dist/dipper-backend`

**ML Task Scripts:** `backend/scripts/`
- `inference.py` - Run model inference
- `train_model.py` - Train custom models
- `project_client.py`, `filepath_grouping.py` - Write scores to the project database via the backend; deployment names from file paths
- `load_model.py` - Model loading utilities
- `file_selection.py` - Audio file resolution (glob patterns, file lists)
- `config_utils.py` - Configuration file handling
- `geomodel.py` - BirdNET geomodel for location-based species filtering; loads classifier class name tables from `backend/data/class_names/`

**Class Name Tables:** `backend/data/class_names/`
- CSV per classifier (e.g. `HawkEars.csv`, `BirdNET_V2.csv`, `Perch2.csv`)
- First column = model's native class label; remaining columns: `scientific_name`, `common_name`, `ebird_code`, `alpha`
- Used by geomodel to join geographic species presence to classifier labels
- Must be git-tracked (not gitignored); bundled into PyInstaller via `http_server.spec`

## Technology Stack

**Frontend:**
- React 18.3.1
- Material-UI 5.15.0
- Tauri 2.x
- react-select 5.10.1

**Backend:**
- Python 3.13
- aiohttp (HTTP server)
- PyTorch (ML framework)
- OpenSoundscape (bioacoustics)
- SoundFile (audio I/O including mp3/ogg)
- pandas, numpy (data processing)
- PyYAML (config files)
- onnxruntime (geomodel inference)
- huggingface_hub (model downloads)
- platformdirs (system paths)

**Build Tools:**
- Tauri CLI 2.x
- PyInstaller
- uv (backend and ML environment dependency management)
- concurrently, wait-on (dev orchestration)

## Server Mode Features

### File Access Control

Server mode restricts file system access to configured directories:

```yaml
file_access:
  allowed_base_paths:
    - /home/username/data
    - /media/audio
```

**Security:**
- All file paths normalized and validated
- Paths outside allowed directories are rejected
- Symlinks resolved and checked
- Directory traversal attacks prevented

### Server File Browser

Server mode provides a file browser UI component for remote file selection:

**Features:**
- Browse directories on server
- Navigate with breadcrumbs or text input
- Filter by file type (audio, csv, folders)
- Save mode with filename input
- Load mode for selecting existing files

**API:**
- `POST /files/browse` - List directory contents
- `POST /files/validate_path` - Check if path is accessible

### Multi-User Considerations

**Current Implementation:**
- Single-user design (no authentication)
- Job IDs are globally unique
- No user isolation

**Future Enhancements:**
- User authentication and sessions
- Per-user job namespaces
- Resource quotas
- Job queue with priority
- User-specific file access controls

## Version Management

Version numbers defined in three files:
1. `frontend/package.json` (line 3)
2. `frontend/src-tauri/Cargo.toml` (line 3)
3. `frontend/src-tauri/tauri.conf.json` (line 10)

**Update all versions:**
```bash
cd frontend
npm run version-bump 0.1.0
```

See `scripts/README.md` for details.
