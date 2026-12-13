"""Check that each supported Model Zoo model loads (run in the ML environment).

Usage: python check_models_load.py [model ...]   (default: every model in data/supported_models.json
that is a Model Zoo model; the signal-processing detectors have no model object to load)

Each model loads in its own process so a crash or a large model cannot affect the others.
Exit status 1 if any model fails to load. Loading may download weights on first use.
"""
import json
import subprocess
import sys
import time
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
SUPPORTED_MODELS = SCRIPTS.parent / "data" / "supported_models.json"
DETECTORS = ("ribbit", "cwt_detector")


def load_one(model_name):
    """Child process: load one model and print a JSON summary as the last line."""
    import bioacoustics_model_zoo  # noqa: F401  (before TensorFlow, see CLAUDE.md "Import order")
    from load_model import load_bmz_model

    start = time.time()
    model = load_bmz_model(model_name)
    classes = getattr(model, "classes", None)
    print(
        json.dumps(
            {
                "type": type(model).__name__,
                "n_classes": None if classes is None else len(classes),
                "seconds": round(time.time() - start, 1),
            }
        )
    )


def main(model_names):
    if not model_names:
        models = json.loads(SUPPORTED_MODELS.read_text(encoding="utf-8"))["models"]
        model_names = [name for name in models if name not in DETECTORS]
    failed = []
    for name in model_names:
        result = subprocess.run(
            [sys.executable, "-I", str(Path(__file__).resolve()), "--load-one", name],
            capture_output=True,
            text=True,
            encoding="utf-8",
            cwd=SCRIPTS,
            env={"PYTHONPATH": str(SCRIPTS)},
        )
        if result.returncode == 0:
            info = json.loads(result.stdout.strip().splitlines()[-1])
            print(f"OK    {name}: {info['n_classes']} classes, {info['seconds']} s")
        else:
            failed.append(name)
            print(f"FAIL  {name}:\n{result.stderr.strip().splitlines()[-1]}")
    print(f"{len(model_names) - len(failed)}/{len(model_names)} models loaded")
    return 1 if failed else 0


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--load-one":
        sys.path.insert(0, str(SCRIPTS))
        load_one(sys.argv[2])
    else:
        sys.exit(main(sys.argv[1:]))
