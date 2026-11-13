#!/usr/bin/env python3
"""Print the class names of a local model file as JSON (used when creating a project).

Usage: python model_classes.py <model_path> <model_source>
Runs in the ML environment.
"""

import json
import sys

from load_model import load_model

model_path, model_source = sys.argv[1], sys.argv[2]
model = load_model({"model_source": model_source, "model": model_path})
print(json.dumps({"classes": [str(c) for c in model.classes]}))
