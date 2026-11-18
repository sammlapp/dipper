# Active learning API (SongSpace)

Backend endpoints for the active-learning workflow: embed an audio dataset into a SongSpace
(opensoundscape `SongSpace` = feature extractor + hoplite/usearch vector database), then find
clips to review with similarity search, a linear probe, uncertainty sampling or random/diverse
sampling, label them, and refit.

The mock-ups in `mockups/active_learning/` have a fake pool (`AL.makePool`), a fake embedding
(`x`, `y`) and a fake classifier (`AL.fit`, `AL.looScores`, `AL.evalScores`). Each of those
has a real counterpart below.

| Mock-up (`al-common.js`)           | Real endpoint                         |
|------------------------------------|---------------------------------------|
| `AL.makePool()` (clips, site, day) | `pool/summary`, `pool/clips`          |
| `x`, `y` of each clip              | `map`                                 |
| `AL.nearest` / `AL.sim`            | `similar`                             |
| labelling (`labels` Map)           | `labels/set`, `labels/get`            |
| `AL.fit(pool, labels)`             | `probe/fit` then `scores`             |
| `AL.looScores`                     | `probe/cv-scores`                     |
| `AL.evalScores`                    | `probe/evaluate`                      |
| "what should I label next"         | `suggest`                             |

## Conventions

- All endpoints are `POST` with a JSON body, on the backend (`http://localhost:8000`).
- Prefix: `/songspace/al/`. Every body has `db_path`, the SongSpace folder
  (`/Users/sala6791/dipper_songspaces/pnre` for the PNRE demo).
- Responses are JSON with `"status": "ok"` or `{"status": "error", "error": "...", "traceback": "..."}`
  (HTTP 200 in both cases, like the other `/songspace/*` endpoints). `NaN` is sent as `null`.
- **`clip_id`** (int) is the hoplite window id. It identifies a clip everywhere and is stable for
  the life of the SongSpace. Never use list positions.
- **`target`** (str) names the class being labelled/trained (e.g. `"ovenbird_song"`). Labels,
  probe and cached scores are kept per target, so several targets can run side by side.
- Large per-clip results (`map`, `scores`) are **columnar** (parallel arrays), one entry per clip,
  all in the same order as `clip_id`. Lists of clips to review (`similar`, `suggest`,
  `pool/clips`, `labels/get`) are arrays of **clip objects**.
- The first call for a SongSpace opens it in the ML worker (the same worker `/songspace/open`
  starts; no separate open call is needed) and loads the embeddings of the whole pool into
  memory (about 12 MB per 1000 Perch2 clips). That takes a few seconds; later calls are fast.
  Calls are served one at a time per SongSpace (the backend queues them), so a slow call (`map` with `"tsne"`) delays others; concurrent requests are safe. See [SONGSPACE_SERVICE_DESIGN.md](SONGSPACE_SERVICE_DESIGN.md) for the planned redesign.
- Defaults listed below are the defaults of the Python functions in `backend/scripts/active_learning.py`;
  the HTTP layer forwards the body unchanged. An unknown or missing argument comes back as
  `{"status": "error", "error": "... unexpected keyword argument ..."}`.

### Clip object

```json
{
  "clip_id": 1234,
  "file": "/abs/path/Recording_1/Recording_1_Segment_30.wav",
  "start_time": 15.0,
  "end_time": 20.0,
  "deployment": "Recording_1",
  "recording_id": 31,
  "recording_datetime": "2024-05-14T05:30:00" ,
  "date": "2024-05-14"
}
```

`recording_datetime` and `date` are `null` when the file name has no parseable timestamp (true
for the PNRE demo). `start_time`/`end_time` are seconds from the start of `file`.

To show a clip, use the existing `GET /clip?file_path=<file>&start_time=<start_time>&end_time=<end_time>`
(spectrogram + audio) or `POST /clips/batch` with `[{file_path, start_time, end_time}, ...]`.

Fields added to clip objects by individual endpoints: `similarity`, `score`, `label`, `reason`
(see below).

## Setup (existing endpoints)

| Endpoint | Body | Notes |
|---|---|---|
| `POST /songspace/create` | `{db_path, feature_extractor: "perch2"}` | creates the folder, `songspace.json`, usearch + sqlite db |
| `POST /songspace/open`   | `{db_path}` | loads an existing SongSpace into the ML worker |
| `POST /songspace/info`   | `{db_path}` | feature extractor, embedding dim, datasets, classifiers, `n_embeddings` |

Embedding a dataset (minutes to hours) is a command-line job, not an HTTP call. From `backend/`,
with the ML environment's Python:

```bash
~/Library/Caches/Dipper/envs/ml_env/bin/python scripts/active_learning.py ingest \
    --db-path ~/dipper_songspaces/pnre --audio-dir <folder of audio> --dataset-name pnre \
    --feature-extractor perch2 --deployment-grouping parent_folder --timestamps none --chunk-files 2
```

`--deployment-grouping` (`parent_folder`, `second_parent`, `two_parents`, `filename_prefix`) names
each file's deployment (site) from its path; `--timestamps filename` parses recording start times
from file names, `none` stores none (use it when the names have no real timestamp: the parser
guesses dates from stray numbers). It is resumable (clips that are already embedded are skipped) and
writes `<db_path>/ingest.status` after every `--chunk-files` files (JSON: `status`
`starting|running|completed|failed`, `progress` 0-100, `message`, `files_done`, `files_total`,
`elapsed_s`, `eta_s`). Poll it to show progress.

Every endpoint below can also be run from the command line, for scripting or debugging:
`active_learning.py call similar --db-path ~/dipper_songspaces/pnre --params '{"query_clip_ids": [12]}'`.

## Pool

### `POST /songspace/al/pool/summary`
Body: `{db_path}`

```json
{
  "status": "ok",
  "n_clips": 4620,
  "clip_duration": 5.0,
  "embedding_dim": 1536,
  "feature_extractor": "perch2",
  "n_recordings": 77,
  "date_range": null,
  "deployments": [{"name": "Recording_1", "n_clips": 2160, "n_recordings": 36, "latitude": null, "longitude": null}],
  "targets": ["ovenbird_song"]
}
```
`targets` lists the targets that already have labels.

### `POST /songspace/al/pool/clips`
Body: `{db_path, clip_ids?: [int], filters?: Filters, offset?: 0, limit?: 100, sort?: "time" | "random", seed?: 0}`
(`"time"` = pool order: by recording, then by clip start.)

Returns `{status, total, clips: [Clip]}`. With `clip_ids`, returns exactly those clips (in order).

**Filters** (used by `pool/clips`, `map`, `similar`, `suggest`; all optional, combined with AND):
`{"deployments": ["Recording_1"], "date_range": ["2024-05-01", "2024-05-31"], "time_of_day": ["04:00:00", "09:00:00"], "files": ["/abs/path.wav"], "clip_ids": [1, 2, 3]}`

`clip_ids` restricts everything to that set of clips (a "working pool"); candidates outside it are never returned by `similar`, `suggest`, `map`, `scores` or `pool/clips`.

`date_range` (inclusive, either end may be `null`) and `time_of_day` (a window that may cross midnight)
use the clip's time (recording start + `start_time`); clips of recordings without a timestamp never match them.

## Map (the 2-D view of the embedding space)

### `POST /songspace/al/map`
Body: `{db_path, projection?: "tsne" | "pca", max_points?: 20000, seed?: 0, filters?: Filters}`

```json
{
  "status": "ok", "projection": "tsne", "n_clips": 4620, "sampled": false,
  "clip_id":    [1, 2, 3],
  "x":          [0.21, 0.55, 0.9],
  "y":          [0.4, 0.12, 0.7],
  "deployment": ["Recording_1", "Recording_1", "Recording_4"],
  "date":       [null, null, null],
  "start_time": [0.0, 5.0, 0.0]
}
```
`x`, `y` are scaled to 0..1. The projection is computed once per `(projection, seed, max_points)` and
cached in the SongSpace folder (`active_learning/map_*.npz`); the first `"tsne"` call on a few thousand clips takes tens of seconds
(`"pca"` is instant). If the pool has more than `max_points` clips, a random subset is returned
(`sampled: true`); use `pool/clips` to look up the rest.

## Labels

Label values: `"yes"`, `"no"`, `"uncertain"`. Stored in the SongSpace folder
(`active_learning/<target>_labels.csv`), so they survive restarts.

### `POST /songspace/al/labels/set`
Body: `{db_path, target, labels: [{clip_id, label: "yes"|"no"|"uncertain"|null, weight?: 1.0, split?: "train"|"val"}]}`

`label: null` removes the label. `weight` (default 1) weights the clip in the probe fit.
`split` (default `"train"`) puts a clip in the validation set used by `probe/evaluate`; it is never used to fit.
Returns `{status, counts: {yes, no, uncertain, train, val}}`.

### `POST /songspace/al/labels/get`
Body: `{db_path, target}`. Returns `{status, counts, labels: [Clip + {label, weight, split, labelled_at}]}`.

## Finding clips to review

### `POST /songspace/al/similar`  (similarity search with usearch)
Body:
```json
{
  "db_path": "...", "target": "ovenbird_song",
  "query_clip_ids": [12, 40],
  "query_audio": [{"file": "/abs/ref.wav", "start_time": 0, "end_time": 5}],
  "k": 50, "exclude_labeled": true, "filters": {},
  "exact": false, "min_similarity": null
}
```
Give `query_clip_ids` (clips in the pool), `query_audio` (clips from any audio file; embedded on the
fly with the SongSpace's feature extractor, so slower), or both. If `target` is given and neither
is, the query is the target's `"yes"` clips. A candidate's `similarity` is its **cosine similarity**
to the nearest query (0..1 for normal audio embeddings, 1 = identical direction);
`nearest_query` says which query it matched (a `clip_id`, or `"audio:<index>"`).
`exact: true` uses brute force instead of the approximate usearch index.

Returns `{status, clips: [Clip + {similarity, nearest_query}]}` sorted by `similarity`, descending.

### `POST /songspace/al/suggest`
Body: `{db_path, target, strategy, k?: 20, exclude_labeled?: true, filters?: Filters, score_range?: [lo, hi], seed?: int}`

`score_range` also restricts `top` and `uncertain`. `seed` makes `random`, `boundary` and `diverse` repeatable.
`exclude_labeled` leaves out clips that have any label (including `uncertain`) for the target.

`strategy`:

| value | picks | needs a probe? |
|---|---|---|
| `"top"` | highest probe score (find more positives) | yes |
| `"uncertain"` | probe score closest to 0.5 (most informative) | yes |
| `"boundary"` | random clips whose score is in the uncertain band `score_range` (default [0.2, 0.8]) | yes |
| `"similar"` | most similar to the target's `"yes"` clips (same as `similar`) | no |
| `"diverse"` | k-means++ style coverage of the embedding space, so labelling spans clusters | no |
| `"random"` | uniform random from the (filtered) pool | no |

Strategies that need a probe return `{"status": "error", "error": "no probe for 't': ...", ...}` until
`probe/fit` has run for the target. Returns `{status, strategy, clips: [Clip + {score?, similarity?, reason}]}`.

## Linear probe

### `POST /songspace/al/probe/fit`
Body: `{db_path, target, weak_negatives?: 1000, weak_negatives_weight?: 0.001, steps?: 300, l2?: 0.01, use_uncertain?: false, seed?: 0}`

Fits a linear (logistic) probe on the embeddings of the `"train"` labels: `yes` = 1, `no` = 0, with
each label's `weight`. `"uncertain"` clips are ignored (`use_uncertain: true` trains them toward 0.5).
`weak_negatives` random pool clips that carry no label for any target are added as negatives at
`weak_negatives_weight` each; 0 turns this off. This assumes the target is **rare** in the pool
(most random clips really are negatives), which is the usual case for a species; for a target that
fills a large part of the pool, turn it off. `l2` is the L2 penalty on the standardized weights
(larger = smoother, less confident). Training takes seconds. Scores for the whole pool are then
cached for `scores` and `suggest`, and the probe is saved in the SongSpace as the classifier
`<target>_probe` (usable with the existing `/songspace/predict`).

Returns:
```json
{
  "status": "ok", "version": 3,
  "n_yes": 24, "n_no": 31, "n_weak_negatives": 1000,
  "final_loss": 0.18,
  "score_summary": {"mean": 0.04, "n_above_0.5": 61, "histogram": {"edges": [0, 0.1, "..."], "counts": [4400, 80, "..."]}}
}
```
Errors if there are fewer than one `yes` and one `no` label.

### `POST /songspace/al/scores`
Body: `{db_path, target, clip_ids?: [int], filters?: Filters}` (needs a fitted probe). Returns
`{status, version, clip_id: [...], score: [...]}` (columnar; all pool clips unless `clip_ids`
or `filters` are given). Color the map with this after every `probe/fit`; `version` increases with each fit.

### `POST /songspace/al/probe/cv-scores`   (label cleaning; the mock-up's `looScores`)
Body: `{db_path, target, folds?: 10, seed?: 0}`

Each yes/no training label gets the score of a probe that did not see it (k-fold).
Returns `{status, labels: [Clip + {label, cv_score, disagrees, nearest_labelled}]}` sorted by how
strongly the label disagrees with the held-out probe (`disagrees`: a `yes` scored < 0.5 or a `no`
scored >= 0.5). `nearest_labelled` is the most similar other yes/no label
(`{clip_id, similarity, label}`), which usually explains the disagreement. Needs at least 2 `yes` and
2 `no` training labels; `folds` is reduced to fit them. Uses the settings of the latest `probe/fit`.

### `POST /songspace/al/probe/evaluate`   (the mock-up's `evalScores`)
Body: `{db_path, target, threshold?: 0.5}`

Evaluates the current probe on the `"val"` labels (`split: "val"`). If there are none, falls back
to the cross-validated scores of the training labels and says so (`"source": "cv"`).
Returns `{status, source: "val"|"cv", n_yes, n_no, average_precision, roc_auc, precision, recall, threshold, pr_curve: {precision: [...], recall: [...], thresholds: [...]}}`.

## Typical loop

1. `pool/summary`, `map` → show the pool.
2. Seed: user picks a clip (or gives a reference file) → `similar` → user labels the results (`labels/set`).
3. After ~10 labels of each kind: `probe/fit` → `scores` (recolor map) → `suggest` with `uncertain` / `top` / `diverse`.
4. Label, `probe/fit` again. Check `probe/cv-scores` for label mistakes, `probe/evaluate` for progress.

## Not (yet) included

- Starting an embedding job over HTTP (use the CLI above; `ingest.status` can be polled).
  `pool/summary` shows new clips after the next call once ingest has finished.
- Multi-class probes: one probe per `target`.
- Writing the reviewed clips into a project's annotation database.
