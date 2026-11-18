"""Stand-in for scripts/songspace_worker.py used by tests.test_songspace_worker_calls.

Same protocol (one JSON request per stdin line, one JSON reply per stdout line). Methods:
echo (reply with params.n and this process's pid after params.delay seconds), die (exit).
"""

import json
import os
import sys
import time

for line in sys.stdin:
    request = json.loads(line)
    method, params = request["method"], request["params"]
    if method == "die":
        os._exit(1)
    time.sleep(params.get("delay", 0))
    print(json.dumps({"status": "ok", "n": params.get("n"), "pid": os.getpid()}), flush=True)
