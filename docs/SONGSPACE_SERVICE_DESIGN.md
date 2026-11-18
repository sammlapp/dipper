# SongSpace service: the better design (not implemented)

Status: **proposal.** What exists today is the stdin/stdout worker described under
"Current implementation". This document says what to build instead if SongSpace / active learning
becomes a real tab rather than a demo backend. The API it would serve is
[ACTIVE_LEARNING_API.md](ACTIVE_LEARNING_API.md); the endpoints would not change.

## Why SongSpace needs its own process

A SongSpace holds a feature-extractor model (TensorFlow/PyTorch), a hoplite sqlite + usearch
database, and in-memory state (pool embeddings, labels, probes). The PyInstaller backend cannot
contain the ML libraries, so, unlike the project database (`project_db.py`, owned by the backend),
the SongSpace must live in a process that runs in the ML environment.

## Current implementation (the minimal fix)

`DipperServer._call_worker` in `backend/app.py` keeps one `scripts/songspace_worker.py`
subprocess per SongSpace folder and talks to it with one JSON line in, one JSON line out.
The protocol has no request ids, so it only works with one request in flight. Therefore:

- a lock per SongSpace folder is held across worker start, write and read;
- a worker that fails or times out is killed and reaped, never reused (a late reply would be read
  as the answer to the next request);
- all workers are killed when the backend shuts down.

Remaining weaknesses: one slow call (t-SNE, a big fit) blocks quick ones for that SongSpace; no
progress reporting while busy; the worker does not see clips ingested after it started; labels
live in a CSV plus an in-memory cache; two backends can still each start a worker on one folder;
a restart loses the probes.

Tests: `tests/test_songspace_worker_calls.py` (stub worker, no ML environment).

## The better design

**One supervised SongSpace service process that owns all the state and speaks HTTP; the backend
(or the frontend) is a thin client.** It copies how the project database is owned.

### Process and protocol

- A small aiohttp app in the ML environment, listening on a localhost port or unix socket. HTTP
  gives request/response matching, timeouts and many concurrent clients for free, replacing the
  hand-rolled line protocol.
- Inside it, **one worker thread** (like `Project.run` in `project_db.py`) runs everything that
  touches mutable state: labels, probes, index, pool cache. Serialization by construction, no lock
  to forget. Read-only work on cached arrays (scoring, top-k) could run concurrently, but at
  1e4 to 1e6 clips it takes milliseconds, so it is not worth the complexity.
- Requests carry an id and a deadline; a request that waited past its deadline is dropped, not run.

### Lifecycle

- The backend starts one service per backend process, health-checks it, restarts it if it dies,
  and kills it on shutdown (the parent-pid monitor pattern the backend already uses).
- **Ownership of a SongSpace folder is enforced with a lock file**, like DuckDB's one writer: a
  second backend gets "already open elsewhere" instead of silently starting a second copy.
- A SongSpace is opened once per service, and only there. No code path creates a duplicate.

### State

- **Labels** live in a real table (sqlite or DuckDB), written on every change. No CSV with an
  in-memory cache that can diverge.
- **Probes** are persisted with their fit arguments, so a restart reloads the same version
  instead of resetting to 1.
- **Pool embeddings** are a memory-mapped float16 array with norms precomputed at ingest, instead
  of two float32 copies per process. Startup is instant, memory is shared, and 1M clips of Perch2
  is about 3 GB mapped rather than about 12 GB resident.

### Slow work

- Ingest, t-SNE and large fits are **jobs** with a status file and progress (like the inference
  jobs), so a slow call never blocks a 5 ms `suggest`.
- Ingest runs inside the service, or notifies it to reload the index when it finishes (today a
  worker never sees clips added after it started).

### Why not just keep subprocess + stdin

It can be made correct (that is the minimal fix above), but it stays single-flight, cannot report
progress while busy, cannot be shared by two clients safely, and every new feature has to work
around the line protocol.

## Migration

1. Put the `active_learning.py` API functions behind the aiohttp service unchanged (they are plain
   functions taking `db_path` and JSON arguments).
2. Replace `_call_worker` with a client of that service; keep the `/songspace/al/*` routes.
3. Move labels and probes to the persistent store; add the lock file.
4. Add job endpoints for ingest / t-SNE / fit.
