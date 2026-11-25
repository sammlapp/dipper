# CLAUDE.md

This file provides guidance to Claude Code ([claude.ai/code](http://claude.ai/code)) when working with code in this repository.

When starting fresh: Take a look at [README.md](http://readme.md) [CLAUDE.md](http://claude.md) and [DEVELOPMENT.md](./DEVELOPMENT.md). We're going to work from [plan.md](http://plan.md) but first I want you to have a good sense for how the code base works and what is currently implemented. If needed, carefully read the main implementation files: src/App.js, [app.py](http://app.py), scripts/train_model.py, scripts/inference.py, scripts/clip_extraction.py

**Note:** When making significant changes to the project (new features, architecture changes, setup requirements), also update [README.md](http://readme.md) [CLAUDE.md](http://claude.md) and [DEVELOPMENT.md](./DEVELOPMENT.md) to keep them from getting stale.

Guidance:

No dumb hard-coded fallbacks! These make things harder rather than easier to maintain, debug, and refactor. For instance: don't use `params.get(min_f, 500)` which makes a hard-coded assumption of a fallback for a value that should not be missing from the provided parameters.

Do NOT confuse the "backend", which builds a pyinstaller executable for [app.py](http://app.py), with the python ml environment, which is a uv-managed environment (defined by `backend/ml_env/pyproject.toml` + `uv.lock`) used by python scripts for background machine learning processes.

No hacky workarounds. This is a production-level codebase built for stability, easy of maintenance, and a modular design for future improvements and extensions.

## Project Overview

Dipper is a bioacoustics machine learning desktop application built with:

- **Frontend**: Tauri + React with Material-UI
- **Backend**: Python HTTP server (aiohttp) on port 8000
- **Communication**: HTTP REST API (frontend → backend)
- **ML Processing**: Separate Python subprocesses for inference, training, and extraction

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
- `clip_extraction.py` - Create annotation tasks
- `load_model.py` - Model loading utilities
- `file_selection.py` - Audio file resolution
- `config_utils.py` - Configuration handling

## Architecture

### Communication Flow
1. User interacts with React UI (InferenceTab, TrainingTab, etc.)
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
│   │   ├── components/               # React components (tabs, FocusView, ReviewSettings, etc.)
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
- `POST /extraction/run` - Start extraction job
- `GET /clip` - Get audio clip/spectrogram (supports arbitrary start/end for context windows)
- `POST /clips/batch` - Get multiple clips in one request
- `POST /annotation/load` - Load annotation task (ReviewTab)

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

### Job Folder Structure
```
<output_dir>/<task_name>_<timestamp>/
├── config.json           # Job configuration
├── logs.txt              # Console output
├── .status               # Real-time progress (JSON)
├── predictions.csv       # Inference results
└── model.pt              # Training results
```

### Focus Mode Context Window (ReviewTab)
Focus mode loads a configurable amount of audio before and after each annotation clip (default ±4 s, set via "Focus mode: context (seconds)" in ReviewSettings). `loadFocusClipSpectrogram` in ReviewTab expands `start_time`/`end_time` and passes the original clip bounds as `clip_start_time`/`clip_end_time`. `FocusView` uses these to draw a highlight overlay on the spectrogram, position the playback cursor at the annotation clip start, and display original clip times in the info row. No backend changes are needed — `/clip` already accepts arbitrary time windows.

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
9. **num_workers defaults to 0**: DataLoader `num_workers > 0` spawns subprocesses on Windows which is fragile. Default is 0 (main-process loading).
10. **soundfile handles mp3/ogg natively** (as of 2026) — no ffmpeg conversion needed for XC audio clips.
11. **Backend lifetime**: the desktop app passes `--parent-pid` and the backend exits when the app does; in server mode (no `--parent-pid`) it runs until stopped. Job subprocesses are independent of the backend and keep running if it exits. The Windows installer runs `taskkill` on `dipper-backend.exe` first (`frontend/src-tauri/windows/installer-hooks.nsh`) because Windows locks running exes. See "Backend lifetime" in DEVELOPMENT.md.
12. **Debug log**: each backend start logs the Dipper version (passed by Tauri as `--app-version`), OS/CPU/RAM/disk, NVIDIA driver and, in the background, the ML env and GPU status (`log_system_info` / `log_ml_env_info` in `app.py`). Ask users for `GET /debug/log`.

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
