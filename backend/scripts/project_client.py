"""Client used by ML scripts (running in the ML environment) to write into the project database.

The backend process owns the project database (DuckDB allows a single read-write
connection), so scripts never open it themselves: they send score batches to the backend's
/project/ingest/* endpoints. Standard library only.
"""

import base64
import json
import urllib.error
import urllib.request

import numpy as np

# Committing writes a Parquet chunk and may queue behind other database work
REQUEST_TIMEOUT_S = 600


class ProjectClientError(RuntimeError):
    pass


class ProjectClient:
    def __init__(self, backend_url):
        self.backend_url = backend_url.rstrip("/")

    def _post(self, path, payload):
        request = urllib.request.Request(
            self.backend_url + path,
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_S) as response:
                return json.load(response)
        except urllib.error.HTTPError as e:
            detail = json.load(e).get("error", e.reason)
            raise ProjectClientError(f"{path} failed: {detail}") from e
        except urllib.error.URLError as e:
            raise ProjectClientError(f"Could not reach the backend at {self.backend_url}: {e.reason}") from e

    def begin_deployment(self, name, latitude=None, longitude=None):
        """Register a deployment. Returns (deployment_id, set of file names already scored)."""
        result = self._post(
            "/project/ingest/begin",
            {"deployment_name": name, "latitude": latitude, "longitude": longitude},
        )
        return result["deployment_id"], set(result["scored_files"])

    def send_batch(self, deployment_id, files, start_times, end_times, scores):
        """Buffer one batch in the backend. `scores`: array (n_clips, n_classes), project class order."""
        scores = np.ascontiguousarray(scores, dtype=np.float16)
        self._post(
            "/project/ingest/batch",
            {
                "deployment_id": deployment_id,
                "files": list(files),
                "start_times": [float(t) for t in start_times],
                "end_times": [float(t) for t in end_times],
                "scores": base64.b64encode(scores.tobytes()).decode(),
            },
        )

    def commit(self, deployment_id):
        """Write the buffered batches to the database. Returns the number of clips written."""
        return self._post("/project/ingest/commit", {"deployment_id": deployment_id})["windows_written"]
