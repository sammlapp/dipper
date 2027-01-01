# -*- mode: python ; coding: utf-8 -*-

# PyInstaller spec for app.py
# This server handles all backend communication with the frontend

import os
from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_submodules

# Get the directory containing this spec file
spec_root = os.path.abspath(SPECPATH)

# Collect all Python files from scripts directory
scripts_dir = os.path.join(spec_root, 'scripts')
script_datas = []
if os.path.exists(scripts_dir):
    for root, dirs, files in os.walk(scripts_dir):
        for file in files:
            if file.endswith('.py'):
                # Get relative path from scripts directory
                rel_dir = os.path.relpath(root, spec_root)
                src_path = os.path.join(root, file)
                # Add as (source, destination_folder)
                script_datas.append((src_path, rel_dir))

birdnames_datas = collect_data_files('birdnames')
certifi_datas = collect_data_files('certifi')
# huggingface_hub only finds hf_xet (faster downloads) at runtime, so PyInstaller's analysis
# misses it; it needs the native module and the dist-info metadata the availability check reads.
hf_xet_datas, hf_xet_binaries, hf_xet_hiddenimports = collect_all('hf_xet')

# Include class name tables for all classifiers
class_names_dir = os.path.join(spec_root, 'data', 'class_names')
class_names_datas = []
if os.path.exists(class_names_dir):
    for f in os.listdir(class_names_dir):
        if f.endswith('.csv'):
            class_names_datas.append((os.path.join(class_names_dir, f), 'data/class_names'))

# Table of supported models (scores scale, thresholds, class columns)
supported_models_datas = [(os.path.join(spec_root, 'data', 'supported_models.json'), 'data')]

# Include species headshots (served by /species/headshot)
headshots_dir = os.path.join(spec_root, 'data', 'headshots')
headshots_datas = []
if os.path.exists(headshots_dir):
    for f in os.listdir(headshots_dir):
        if f.endswith(('.svg', '.json')):
            headshots_datas.append((os.path.join(headshots_dir, f), 'data/headshots'))

# Include species illustrations (preferred over the headshots)
art_dir = os.path.join(spec_root, 'data', 'art')
art_datas = []
if os.path.exists(art_dir):
    for f in os.listdir(art_dir):
        if f.endswith('.jpg'):
            art_datas.append((os.path.join(art_dir, f), 'data/art'))

# Include _secrets.py if present (generated from .env at build time, never committed)
secrets_datas = []
secrets_path = os.path.join(spec_root, '_secrets.py')
if os.path.exists(secrets_path):
    secrets_datas = [(secrets_path, '.')]

# The ML environment is installed on first use by the bundled uv executable, from
# the lockfile in ml_env/ (see get_uv_executable / get_ml_project_dir in app.py).
from uv import find_uv_bin
uv_binaries = [(find_uv_bin(), 'uv')]
ml_env_datas = [
    (os.path.join(spec_root, 'ml_env', 'pyproject.toml'), 'ml_env'),
    (os.path.join(spec_root, 'ml_env', 'uv.lock'), 'ml_env'),
]

a = Analysis(
    ['app.py'],
    pathex=[],
    binaries=uv_binaries + hf_xet_binaries,
    datas=script_datas + birdnames_datas + certifi_datas + secrets_datas + class_names_datas + supported_models_datas + headshots_datas + art_datas + ml_env_datas + hf_xet_datas,
    hiddenimports=[
        'aiohttp',
        'aiohttp_cors',
        'pandas',
        'numpy',
        'librosa',
        'soundfile',
        'PIL',
        'scipy.signal',
        'matplotlib.pyplot',
        # Add script modules as hidden imports
        'scan_folder',
        'get_sample_detections',
        'load_scores',
        'geomodel',
        'onnxruntime',
        'project_db',
        'project_migrations',
        'project_api',
    ] + collect_submodules('perch_hoplite.db') + ['duckdb', 'pyarrow'] + hf_xet_hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        # Exclude ML libraries to keep executable smaller
        'torch',
        'torchvision',
        'torchaudio',
        'tensorflow',
        'sklearn',
        'opensoundscape',
        'bioacoustics_model_zoo'
    ],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='dipper-backend',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=['uv', 'uv.exe'],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
