#!/usr/bin/env python3
"""
Active learning on a SongSpace.

A SongSpace (opensoundscape) couples a feature extractor (e.g. Perch2) with a hoplite/usearch
vector database of clip embeddings. This module:

- ingests an audio folder into a SongSpace (`ingest_folder`, CLI `ingest`; resumable, writes
  a status file),
- loads the embeddings of the whole pool into memory,
- finds clips to review: similarity search (usearch, re-ranked by cosine), probe-score
  based suggestions (top / uncertain / boundary), diverse and random sampling,
- stores the reviewer's labels per target class,
- fits a linear probe on the labelled embeddings, with cross-validated scores of the labels
  (label cleaning) and evaluation on a validation split,
- projects the pool to 2-D for a map view.

The API functions below (everything in `API`) take `db_path` (the SongSpace folder) plus
JSON-serializable arguments and return JSON-serializable dicts. They are called by the
SongSpace worker (`songspace_worker.py`, which serves the `/songspace/al/*` HTTP endpoints)
and by the CLI (`call`). See docs/ACTIVE_LEARNING_API.md.

Run with the ML environment's Python.
"""

import argparse
import datetime as dt
import functools
import json
import re
import time
import traceback
from pathlib import Path

import numpy as np
import pandas as pd

from file_selection import AUDIO_EXTENSIONS
from filepath_grouping import GROUPING_FUNCS, group_name, parse_recording_datetime

LABEL_VALUES = ("yes", "no", "uncertain")
SPLITS = ("train", "val")
FILTER_KEYS = ("deployments", "date_range", "time_of_day", "files", "clip_ids")
STRATEGIES = ("top", "uncertain", "boundary", "similar", "diverse", "random")
MAP_METHODS = ("pca", "tsne")
TARGET_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")

# Numerical guard against dividing by a zero standard deviation / norm
_EPS = 1e-8
# Embedding rows fetched from the database per call while loading the pool
_EMBEDDING_BATCH = 2000
# usearch candidates fetched per requested result, to leave room for filtering and re-ranking:
# on the PNRE Perch2 pool, 4 recovers 95% of the exact cosine top-10, 10 recovers 99%
_ANN_OVERFETCH = 10
# ... and at least this many candidates per query
_ANN_MIN_FETCH = 50
# Probe-score band sampled by the "boundary" strategy when no score_range is given
BOUNDARY_RANGE = (0.2, 0.8)


# --------------------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------------------


def _jsonable(value):
    """Convert numpy / pandas scalars (and NaN) to JSON-native values."""
    if value is None:
        return None
    if isinstance(value, np.bool_):
        return bool(value)
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating, float)):
        return None if np.isnan(value) else float(value)
    if isinstance(value, (pd.Timestamp, dt.datetime)):
        return value.isoformat()
    if value is pd.NaT:
        return None
    return value


def _check_target(target):
    if not isinstance(target, str) or not TARGET_PATTERN.match(target):
        raise ValueError(
            f"target must be a name of letters, digits, '_', '-' or '.', got {target!r}"
        )


def _check_choice(name, value, options):
    if value not in options:
        raise ValueError(f"{name} must be one of {list(options)}, got {value!r}")


def _al_dir(db_path):
    path = Path(db_path) / "active_learning"
    path.mkdir(exist_ok=True)
    return path


# --------------------------------------------------------------------------------------
# Labels
# --------------------------------------------------------------------------------------


class LabelStore:
    """The reviewer's labels for one target, persisted as a CSV in the SongSpace folder."""

    COLUMNS = ["label", "weight", "split", "labelled_at"]

    def __init__(self, db_path, target):
        _check_target(target)
        self.path = _al_dir(db_path) / f"{target}_labels.csv"
        if self.path.exists():
            self.df = pd.read_csv(self.path, index_col="clip_id")
        else:
            self.df = pd.DataFrame(columns=self.COLUMNS, index=pd.Index([], name="clip_id"))
            self.df.index = self.df.index.astype(int)

    def set(self, labels, valid_clip_ids):
        for entry in labels:
            clip_id = int(entry["clip_id"])
            if clip_id not in valid_clip_ids:
                raise ValueError(f"clip_id {clip_id} is not in the pool")
            label = entry["label"]
            if label is None:
                self.df = self.df.drop(index=clip_id, errors="ignore")
                continue
            _check_choice("label", label, LABEL_VALUES)
            existing = self.df.loc[clip_id] if clip_id in self.df.index else None
            # a relabel keeps the clip's weight and split unless the entry changes them
            weight = entry.get("weight", None if existing is None else existing["weight"])
            split = entry.get("split", None if existing is None else existing["split"])
            split = "train" if split is None else split
            _check_choice("split", split, SPLITS)
            self.df.loc[clip_id, self.COLUMNS] = [
                label,
                1.0 if weight is None else float(weight),
                split,
                dt.datetime.now().isoformat(timespec="seconds"),
            ]
        self.df.to_csv(self.path)

    def counts(self):
        df = self.df
        return {
            "yes": int((df["label"] == "yes").sum()),
            "no": int((df["label"] == "no").sum()),
            "uncertain": int((df["label"] == "uncertain").sum()),
            "train": int((df["split"] == "train").sum()),
            "val": int((df["split"] == "val").sum()),
        }

    def ids(self, label=None, split=None):
        df = self.df
        if label is not None:
            df = df[df["label"] == label]
        if split is not None:
            df = df[df["split"] == split]
        return df.index.to_numpy(dtype=int)


# --------------------------------------------------------------------------------------
# Linear probe
# --------------------------------------------------------------------------------------


class Probe:
    """A fitted linear probe: scores = sigmoid(raw_embedding @ weight + bias)."""

    def __init__(self, version, weight, bias, scores, params, classifier):
        self.version = version
        self.weight = weight
        self.bias = bias
        self.scores = scores  # score of every pool clip, in pool order
        self.params = params  # the fit arguments, reused by cross-validation
        self.classifier = classifier  # opensoundscape MLPClassifier, registered in the SongSpace


def _sigmoid(z):
    return 1.0 / (1.0 + np.exp(-z))


def _fit_linear(features, labels, weights, mean, std, l2, steps):
    """Weighted, L2-regularized logistic regression on standardized features.

    Returns (weight, bias) that apply to the *raw* features, so the probe can be used as an
    ordinary SongSpace classifier.
    """
    import torch

    x = torch.from_numpy(((features - mean) / std).astype(np.float32))
    y = torch.from_numpy(labels.astype(np.float32))
    w = torch.from_numpy(weights.astype(np.float32))
    linear = torch.nn.Linear(x.shape[1], 1)
    torch.nn.init.zeros_(linear.weight)
    torch.nn.init.zeros_(linear.bias)
    optimizer = torch.optim.LBFGS(
        linear.parameters(), lr=1.0, max_iter=steps, line_search_fn="strong_wolfe"
    )
    bce = torch.nn.BCEWithLogitsLoss(reduction="none")

    def loss_fn():
        loss = (w * bce(linear(x).squeeze(1), y)).sum() / w.sum()
        return loss + l2 * (linear.weight**2).sum()

    def closure():
        optimizer.zero_grad()
        loss = loss_fn()
        loss.backward()
        return loss

    optimizer.step(closure)
    with torch.no_grad():
        final_loss = float(loss_fn())
        weight = linear.weight.squeeze(0).numpy() / std
        bias = float(linear.bias.item() - (weight * mean).sum())
    return weight.astype(np.float32), bias, final_loss


# --------------------------------------------------------------------------------------
# The pool and the per-SongSpace state
# --------------------------------------------------------------------------------------


class ActiveLearningSpace:
    """Active learning state for one open SongSpace (pool in memory, labels, probes)."""

    def __init__(self, songspace, db_path):
        self.ss = songspace
        self.db_path = str(Path(db_path).resolve())
        self.probes = {}
        self.probe_versions = {}
        self._labels = {}
        self._pool_size = None

    # ---- pool --------------------------------------------------------------------

    def _ensure_pool(self):
        """(Re)load the pool if the database changed since it was last loaded."""
        db = self.ss.database
        if self._pool_size == db.count_embeddings():
            return
        windows = db.get_all_windows(include_embedding=False)
        recordings = {r.id: r for r in db.get_all_recordings()}
        deployments = {d.id: d for d in db.get_all_deployments()}

        self.clip_ids = np.array([w.id for w in windows], dtype=np.int64)
        recording_ids = [w.recording_id for w in windows]
        rows = []
        for w in windows:
            rec = recordings[w.recording_id]
            dep = deployments.get(rec.deployment_id)
            rows.append(
                (
                    rec.filename,
                    float(w.offsets[0]),
                    float(w.offsets[1]),
                    None if dep is None else dep.name,
                    rec.datetime,
                )
            )
        meta = pd.DataFrame(
            rows,
            columns=["file", "start_time", "end_time", "deployment", "recording_datetime"],
        )
        meta.insert(0, "clip_id", self.clip_ids)
        meta["recording_id"] = recording_ids
        # clip time = recording start + offset; None when the recording has no timestamp
        meta["recording_datetime"] = pd.to_datetime(meta["recording_datetime"], utc=True)
        meta["clip_datetime"] = meta["recording_datetime"] + pd.to_timedelta(
            meta["start_time"], unit="s"
        )
        self.meta = meta
        self.row_of = {cid: i for i, cid in enumerate(self.clip_ids)}

        embeddings = np.concatenate(
            [
                db.get_embeddings_batch(self.clip_ids[i : i + _EMBEDDING_BATCH]).astype(
                    np.float32
                )
                for i in range(0, len(self.clip_ids), _EMBEDDING_BATCH)
            ]
        )
        self.embeddings = embeddings
        norms = np.linalg.norm(embeddings, axis=1, keepdims=True)
        self.unit = embeddings / np.maximum(norms, _EPS)
        self.mean = embeddings.mean(axis=0)
        self.std = np.maximum(embeddings.std(axis=0), _EPS)
        self._pool_size = db.count_embeddings()
        self.probes.clear()  # scores cover the old pool

    @property
    def n_clips(self):
        self._ensure_pool()
        return len(self.clip_ids)

    def rows(self, clip_ids):
        self._ensure_pool()
        missing = [int(c) for c in clip_ids if int(c) not in self.row_of]
        if missing:
            raise ValueError(f"clip_ids not in the pool: {missing[:10]}")
        return np.array([self.row_of[int(c)] for c in clip_ids], dtype=int)

    def clips(self, rows, **extra):
        """Clip objects for pool `rows`; `extra` maps field name -> per-row values."""
        out = []
        for j, i in enumerate(rows):
            m = self.meta.iloc[i]
            clip_time = m["clip_datetime"]
            clip = {
                "clip_id": int(m["clip_id"]),
                "file": m["file"],
                "start_time": float(m["start_time"]),
                "end_time": float(m["end_time"]),
                "deployment": m["deployment"],
                "recording_id": int(m["recording_id"]),
                "recording_datetime": _jsonable(
                    None if pd.isna(m["recording_datetime"]) else m["recording_datetime"]
                ),
                "date": None if pd.isna(clip_time) else clip_time.date().isoformat(),
            }
            for name, values in extra.items():
                clip[name] = _jsonable(values[j])
            out.append(clip)
        return out

    def mask(self, filters):
        """Boolean mask over the pool for `filters` (see FILTER_KEYS)."""
        self._ensure_pool()
        mask = np.ones(len(self.clip_ids), dtype=bool)
        if not filters:
            return mask
        unknown = set(filters) - set(FILTER_KEYS)
        if unknown:
            raise ValueError(f"unknown filters {sorted(unknown)}; options: {list(FILTER_KEYS)}")
        if filters.get("deployments") is not None:
            mask &= self.meta["deployment"].isin(filters["deployments"]).to_numpy()
        if filters.get("clip_ids") is not None:
            mask &= np.isin(self.clip_ids, np.asarray(filters["clip_ids"], dtype=np.int64))
        if filters.get("files") is not None:
            mask &= self.meta["file"].isin(filters["files"]).to_numpy()
        clip_time = self.meta["clip_datetime"]
        has_time = clip_time.notna().to_numpy()
        if filters.get("date_range") is not None:
            lo, hi = filters["date_range"]
            dates = clip_time.dt.strftime("%Y-%m-%d").fillna("")
            if lo is not None:
                mask &= has_time & (dates >= dt.date.fromisoformat(lo).isoformat()).to_numpy()
            if hi is not None:
                mask &= has_time & (dates <= dt.date.fromisoformat(hi).isoformat()).to_numpy()
        if filters.get("time_of_day") is not None:
            lo, hi = (dt.time.fromisoformat(t).strftime("%H:%M:%S") for t in filters["time_of_day"])
            tod = clip_time.dt.strftime("%H:%M:%S").fillna("")
            if lo <= hi:
                in_range = ((tod >= lo) & (tod <= hi)).to_numpy()
            else:  # window crossing midnight
                in_range = ((tod >= lo) | (tod <= hi)).to_numpy()
            mask &= has_time & in_range
        return mask

    # ---- labels ------------------------------------------------------------------

    def labels(self, target):
        if target not in self._labels:
            self._labels[target] = LabelStore(self.db_path, target)
        return self._labels[target]

    def labeled_mask(self, target):
        mask = np.zeros(self.n_clips, dtype=bool)
        ids = self.labels(target).ids()
        if len(ids):
            mask[self.rows(ids)] = True
        return mask

    # ---- probe -------------------------------------------------------------------

    def fit_probe(
        self, target, weak_negatives, weak_negatives_weight, steps, l2, use_uncertain, seed
    ):
        self._ensure_pool()
        store = self.labels(target)
        train = store.df[store.df["split"] == "train"]
        positive = train[train["label"] == "yes"]
        negative = train[train["label"] == "no"]
        if len(positive) < 1 or len(negative) < 1:
            raise ValueError(
                f"need at least one 'yes' and one 'no' training label for '{target}' "
                f"(have {len(positive)} yes, {len(negative)} no)"
            )
        params = dict(
            weak_negatives=weak_negatives,
            weak_negatives_weight=weak_negatives_weight,
            steps=steps,
            l2=l2,
            use_uncertain=use_uncertain,
            seed=seed,
        )
        weight, bias, final_loss, n_weak = self._fit_on(train, params)
        scores = _sigmoid(self.embeddings @ weight + bias).astype(np.float32)

        from opensoundscape.ml.shallow_classifier import MLPClassifier
        import torch

        linear = torch.nn.Linear(len(weight), 1)
        linear.weight.data.copy_(torch.from_numpy(weight).unsqueeze(0))
        linear.bias.data.fill_(bias)
        classifier = MLPClassifier.from_torch_linear(linear, classes=[target])

        version = self.probe_versions.get(target, 0) + 1
        self.probe_versions[target] = version
        self.probes[target] = Probe(version, weight, bias, scores, params, classifier)
        self._register_classifier(target, classifier)

        edges = np.linspace(0, 1, 11)
        counts, _ = np.histogram(scores, bins=edges)
        return {
            "version": version,
            "n_yes": int(len(positive)),
            "n_no": int(len(negative)),
            "n_weak_negatives": int(n_weak),
            "final_loss": final_loss,
            "score_summary": {
                "mean": float(scores.mean()),
                "n_above_0.5": int((scores > 0.5).sum()),
                "histogram": {"edges": edges.tolist(), "counts": counts.tolist()},
            },
        }

    def _fit_on(self, train_labels, params):
        """Fit on `train_labels` (+ weak negatives per `params`); returns weight, bias, loss, n_weak."""
        ids = train_labels.index.to_numpy(dtype=int)
        values = train_labels["label"].to_numpy()
        keep = values != "uncertain" if not params["use_uncertain"] else np.ones(len(ids), bool)
        ids, values = ids[keep], values[keep]
        weights = train_labels["weight"].to_numpy(dtype=float)[keep]
        targets = np.where(values == "yes", 1.0, np.where(values == "no", 0.0, 0.5))
        features = self.embeddings[self.rows(ids)]

        n_weak = 0
        if params["weak_negatives"] > 0:
            rng = np.random.default_rng(params["seed"])
            candidates = np.flatnonzero(~self._all_labeled_mask())
            n_weak = min(params["weak_negatives"], len(candidates))
            weak = rng.choice(candidates, size=n_weak, replace=False)
            features = np.concatenate([features, self.embeddings[weak]])
            targets = np.concatenate([targets, np.zeros(n_weak)])
            weights = np.concatenate(
                [weights, np.full(n_weak, params["weak_negatives_weight"])]
            )
        weight, bias, final_loss = _fit_linear(
            features, targets, weights, self.mean, self.std, params["l2"], params["steps"]
        )
        return weight, bias, final_loss, n_weak

    def _all_labeled_mask(self):
        """Clips with any label for any target (never used as weak negatives)."""
        mask = np.zeros(self.n_clips, dtype=bool)
        for path in _al_dir(self.db_path).glob("*_labels.csv"):
            target = path.name[: -len("_labels.csv")]
            ids = self.labels(target).ids()
            if len(ids):
                mask[self.rows(ids)] = True
        return mask

    def _register_classifier(self, target, classifier):
        name = f"{target}_probe"
        if name in self.ss.classifiers:
            self.ss.remove_classifier(name)
        self.ss.add_classifier(name, classifier)
        self.ss.save()

    def probe(self, target):
        if target not in self.probes:
            raise ValueError(f"no probe for '{target}': call probe/fit first")
        return self.probes[target]

    def cv_scores(self, target, folds, seed):
        """Score every yes/no training label with a probe that did not see it (k-fold)."""
        from sklearn.model_selection import StratifiedKFold

        probe = self.probe(target)
        store = self.labels(target)
        train = store.df[(store.df["split"] == "train") & store.df["label"].isin(["yes", "no"])]
        y = (train["label"] == "yes").to_numpy()
        n_splits = min(folds, int(y.sum()), int((~y).sum()))
        if n_splits < 2:
            raise ValueError(
                "cross-validation needs at least 2 'yes' and 2 'no' training labels "
                f"(have {int(y.sum())} yes, {int((~y).sum())} no)"
            )
        held_out = np.zeros(len(train))
        for fit_idx, test_idx in StratifiedKFold(
            n_splits=n_splits, shuffle=True, random_state=seed
        ).split(np.zeros(len(train)), y):
            weight, bias, _, _ = self._fit_on(train.iloc[fit_idx], probe.params)
            rows = self.rows(train.index[test_idx])
            held_out[test_idx] = _sigmoid(self.embeddings[rows] @ weight + bias)
        return train, held_out


# --------------------------------------------------------------------------------------
# Registry of open spaces
# --------------------------------------------------------------------------------------

_spaces = {}


def _space(db_path):
    """The ActiveLearningSpace for `db_path`; opens the SongSpace on first use."""
    import songspace_utils as su

    key = str(Path(db_path).resolve())
    try:
        ss = su._ss(key)
    except KeyError:
        opened = su.open_songspace(key)
        if opened["status"] != "ok":
            raise RuntimeError(f"could not open SongSpace {key}: {opened['error']}")
        ss = su._ss(key)
    if key not in _spaces or _spaces[key].ss is not ss:
        _spaces[key] = ActiveLearningSpace(ss, key)
    _spaces[key]._ensure_pool()
    return _spaces[key]


def endpoint(fn):
    """Turn exceptions into the error dicts all /songspace endpoints return."""

    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return {"status": "ok", **fn(*args, **kwargs)}
        except Exception as e:
            return {"status": "error", "error": str(e), "traceback": traceback.format_exc()}

    return wrapper


# --------------------------------------------------------------------------------------
# API: pool
# --------------------------------------------------------------------------------------


@endpoint
def pool_summary(db_path):
    space = _space(db_path)
    meta = space.meta
    deployments = {d.name: d for d in space.ss.database.get_all_deployments()}
    by_deployment = []
    for name, group in meta.groupby("deployment", dropna=False):
        dep = deployments.get(name)
        by_deployment.append(
            {
                "name": name,
                "n_clips": int(len(group)),
                "n_recordings": int(group["recording_id"].nunique()),
                "latitude": None if dep is None else _jsonable(dep.latitude),
                "longitude": None if dep is None else _jsonable(dep.longitude),
            }
        )
    dates = meta["clip_datetime"].dropna()
    targets = sorted(
        p.name[: -len("_labels.csv")] for p in _al_dir(db_path).glob("*_labels.csv")
    )
    return {
        "n_clips": space.n_clips,
        "clip_duration": float(space.ss.sample_duration),
        "embedding_dim": int(space.embeddings.shape[1]),
        "feature_extractor": space.ss.feature_extractor_info["key"],
        "n_recordings": int(meta["recording_id"].nunique()),
        "date_range": (
            None
            if dates.empty
            else [dates.min().date().isoformat(), dates.max().date().isoformat()]
        ),
        "deployments": by_deployment,
        "targets": targets,
    }


@endpoint
def pool_clips(db_path, clip_ids=None, filters=None, offset=0, limit=100, sort="time", seed=0):
    _check_choice("sort", sort, ("time", "random"))
    space = _space(db_path)
    if clip_ids is not None:
        rows = space.rows(clip_ids)
        return {"total": len(rows), "clips": space.clips(rows)}
    rows = np.flatnonzero(space.mask(filters))
    if sort == "random":
        rows = np.random.default_rng(seed).permutation(rows)
    # "time" is the pool order: recording by recording, then clip start
    return {"total": len(rows), "clips": space.clips(rows[offset : offset + limit])}


# --------------------------------------------------------------------------------------
# API: map
# --------------------------------------------------------------------------------------


@endpoint
def map_pool(db_path, projection="tsne", max_points=20000, seed=0, filters=None):
    _check_choice("projection", projection, MAP_METHODS)
    space = _space(db_path)
    cache = _al_dir(db_path) / f"map_{projection}_{seed}_{max_points}.npz"
    pool_rows = np.arange(space.n_clips)
    rows = xy = None
    if cache.exists():
        cached = np.load(cache)
        if int(cached["pool_size"]) == space.n_clips and np.array_equal(
            cached["clip_id"], space.clip_ids[cached["rows"]]
        ):
            rows, xy = cached["rows"], cached["xy"]
    sampled = space.n_clips > max_points
    if rows is None:
        rows = pool_rows
        if sampled:
            rows = np.sort(np.random.default_rng(seed).choice(rows, max_points, replace=False))
        xy = _project(space.unit[rows], projection, seed)
        np.savez(
            cache,
            rows=rows,
            xy=xy,
            clip_id=space.clip_ids[rows],
            pool_size=space.n_clips,
        )
    keep = space.mask(filters)[rows]
    rows, xy = rows[keep], xy[keep]
    meta = space.meta.iloc[rows]
    return {
        "projection": projection,
        "n_clips": int(len(rows)),
        "sampled": bool(sampled),
        "clip_id": space.clip_ids[rows].tolist(),
        "x": xy[:, 0].tolist(),
        "y": xy[:, 1].tolist(),
        "deployment": meta["deployment"].tolist(),
        "date": [
            None if pd.isna(t) else t.date().isoformat() for t in meta["clip_datetime"]
        ],
        "start_time": meta["start_time"].tolist(),
    }


def _project(unit_embeddings, projection, seed):
    """2-D coordinates scaled to 0..1."""
    from sklearn.decomposition import PCA

    if projection == "pca":
        xy = PCA(n_components=2, random_state=seed).fit_transform(unit_embeddings)
    else:
        from sklearn.manifold import TSNE

        n_components = min(50, unit_embeddings.shape[0], unit_embeddings.shape[1])
        reduced = PCA(n_components=n_components, random_state=seed).fit_transform(
            unit_embeddings
        )
        perplexity = min(30.0, max(2.0, (len(reduced) - 1) / 3))
        xy = TSNE(
            n_components=2, perplexity=perplexity, init="pca", random_state=seed
        ).fit_transform(reduced)
    lo, hi = xy.min(axis=0), xy.max(axis=0)
    return ((xy - lo) / np.maximum(hi - lo, _EPS)).astype(np.float32)


# --------------------------------------------------------------------------------------
# API: labels
# --------------------------------------------------------------------------------------


@endpoint
def labels_set(db_path, target, labels):
    space = _space(db_path)
    store = space.labels(target)
    store.set(labels, valid_clip_ids=space.row_of)
    return {"counts": store.counts()}


@endpoint
def labels_get(db_path, target):
    space = _space(db_path)
    store = space.labels(target)
    ids = store.ids()
    df = store.df.loc[ids]
    clips = space.clips(
        space.rows(ids),
        label=df["label"].to_numpy(),
        weight=df["weight"].to_numpy(),
        split=df["split"].to_numpy(),
        labelled_at=df["labelled_at"].to_numpy(),
    )
    return {"counts": store.counts(), "labels": clips}


# --------------------------------------------------------------------------------------
# API: finding clips
# --------------------------------------------------------------------------------------


def _embed_audio_queries(space, query_audio):
    """Unit embeddings of arbitrary audio clips, [{file, start_time, end_time}]."""
    samples = pd.DataFrame(query_audio).set_index(["file", "start_time", "end_time"])
    samples = samples.iloc[:, :0] if samples.shape[1] else samples
    embeddings = np.asarray(space.ss.feature_extractor.embed(samples), dtype=np.float32)
    return embeddings


def _similar_rows(space, queries_raw, queries_unit, mask, k, exact, min_similarity):
    """Top-k pool rows (within `mask`) by max cosine similarity to any query.

    The approximate search asks usearch for candidates (by inner product on the raw
    embeddings) and re-ranks them by cosine similarity; `exact` scores every clip in `mask`
    (the approximate search falls back to this when the filter leaves fewer than k candidates).
    Returns rows, similarity and the index of the nearest query of each row.
    """
    if not exact:
        db = space.ss.database
        found = set()
        for query in queries_raw:
            matches = db.ui.search(
                query.astype(db.get_embedding_dtype()),
                count=min(max(_ANN_OVERFETCH * k, _ANN_MIN_FETCH), space.n_clips),
            )
            found.update(int(key) for key in matches.keys)
        candidates = space.rows(sorted(found))
        candidates = candidates[mask[candidates]]
        # a restrictive filter leaves few of the index's candidates: the index cannot list
        # more than its search list, so score the filtered clips exactly instead
        exact = len(candidates) < k
    if exact:
        candidates = np.flatnonzero(mask)
    sims = space.unit[candidates] @ queries_unit.T
    best, nearest = sims.max(axis=1), sims.argmax(axis=1)
    if min_similarity is not None:
        keep = best >= min_similarity
        best, nearest, candidates = best[keep], nearest[keep], candidates[keep]
    order = np.argsort(-best)[:k]
    return candidates[order], best[order], nearest[order]


@endpoint
def similar(
    db_path,
    target=None,
    query_clip_ids=None,
    query_audio=None,
    k=50,
    exclude_labeled=True,
    filters=None,
    exact=False,
    min_similarity=None,
):
    space = _space(db_path)
    query_clip_ids = list(query_clip_ids or [])
    query_audio = list(query_audio or [])
    if not query_clip_ids and not query_audio:
        if target is None:
            raise ValueError("give query_clip_ids, query_audio or a target with 'yes' labels")
        query_clip_ids = space.labels(target).ids(label="yes").tolist()
        if not query_clip_ids:
            raise ValueError(f"target '{target}' has no 'yes' labels to search from")

    query_rows = space.rows(query_clip_ids)
    raw = [space.embeddings[query_rows]]
    names = [int(c) for c in query_clip_ids]
    if query_audio:
        embedded = _embed_audio_queries(space, query_audio)
        raw.append(embedded)
        names += [f"audio:{i}" for i in range(len(query_audio))]
    queries_raw = np.concatenate(raw)
    queries_unit = queries_raw / np.maximum(
        np.linalg.norm(queries_raw, axis=1, keepdims=True), _EPS
    )

    mask = space.mask(filters)
    mask[query_rows] = False  # a query is not its own result
    if exclude_labeled and target is not None:
        mask &= ~space.labeled_mask(target)
    rows, sims, nearest = _similar_rows(
        space, queries_raw, queries_unit, mask, k, exact, min_similarity
    )
    return {
        "clips": space.clips(
            rows, similarity=sims, nearest_query=[names[i] for i in nearest]
        )
    }


@endpoint
def suggest(
    db_path,
    target,
    strategy,
    k=20,
    exclude_labeled=True,
    filters=None,
    score_range=None,
    seed=None,
):
    _check_choice("strategy", strategy, STRATEGIES)
    space = _space(db_path)
    rng = np.random.default_rng(seed)
    mask = space.mask(filters)
    if exclude_labeled:
        mask &= ~space.labeled_mask(target)

    if strategy == "similar":
        positives = space.labels(target).ids(label="yes")
        if not len(positives):
            raise ValueError(f"target '{target}' has no 'yes' labels to search from")
        rows = space.rows(positives)
        mask[rows] = False
        found, sims, _ = _similar_rows(
            space, space.embeddings[rows], space.unit[rows], mask, k, False, None
        )
        return {
            "strategy": strategy,
            "clips": space.clips(found, similarity=sims, reason=["similar to a 'yes' clip"] * len(found)),
        }

    if strategy in ("top", "uncertain", "boundary"):
        scores = space.probe(target).scores
        if score_range is not None:
            lo, hi = score_range
            mask &= (scores >= lo) & (scores <= hi)
        candidates = np.flatnonzero(mask)
        if strategy == "top":
            rows = candidates[np.argsort(-scores[candidates])[:k]]
            reason = "high probe score"
        elif strategy == "uncertain":
            rows = candidates[np.argsort(np.abs(scores[candidates] - 0.5))[:k]]
            reason = "probe score near 0.5"
        else:  # boundary: random clips between the confident extremes
            if score_range is None:
                mask &= (scores >= BOUNDARY_RANGE[0]) & (scores <= BOUNDARY_RANGE[1])
                candidates = np.flatnonzero(mask)
            rows = rng.permutation(candidates)[:k]
            reason = "probe score in the uncertain band"
        return {
            "strategy": strategy,
            "clips": space.clips(rows, score=scores[rows], reason=[reason] * len(rows)),
        }

    candidates = np.flatnonzero(mask)
    probe_scores = space.probes[target].scores if target in space.probes else None
    if strategy == "random":
        rows = rng.permutation(candidates)[:k]
        reason = "random"
    else:  # diverse: the clip nearest each k-means center
        from sklearn.cluster import KMeans

        if len(candidates) <= k:
            rows = candidates
        else:
            km = KMeans(
                n_clusters=k, n_init=1, random_state=None if seed is None else int(seed)
            ).fit(space.unit[candidates])
            picked = []
            for c in range(k):
                members = np.flatnonzero(km.labels_ == c)
                dist = np.linalg.norm(space.unit[candidates[members]] - km.cluster_centers_[c], axis=1)
                picked.append(candidates[members[np.argmin(dist)]])
            rows = np.array(picked)
        reason = "covers a region of the embedding space"
    extra = {"reason": [reason] * len(rows)}
    if probe_scores is not None:
        extra["score"] = probe_scores[rows]
    return {"strategy": strategy, "clips": space.clips(rows, **extra)}


# --------------------------------------------------------------------------------------
# API: probe
# --------------------------------------------------------------------------------------


@endpoint
def probe_fit(
    db_path,
    target,
    weak_negatives=1000,
    weak_negatives_weight=0.001,
    steps=300,
    l2=1e-2,
    use_uncertain=False,
    seed=0,
):
    space = _space(db_path)
    return space.fit_probe(
        target, weak_negatives, weak_negatives_weight, steps, l2, use_uncertain, seed
    )


@endpoint
def scores(db_path, target, clip_ids=None, filters=None):
    space = _space(db_path)
    probe = space.probe(target)
    if clip_ids is not None:
        rows = space.rows(clip_ids)
    else:
        rows = np.flatnonzero(space.mask(filters))
    return {
        "version": probe.version,
        "clip_id": space.clip_ids[rows].tolist(),
        "score": probe.scores[rows].tolist(),
    }


@endpoint
def probe_cv_scores(db_path, target, folds=10, seed=0):
    space = _space(db_path)
    train, held_out = space.cv_scores(target, folds, seed)
    labelled_rows = space.rows(train.index)
    is_yes = (train["label"] == "yes").to_numpy()
    disagrees = np.where(is_yes, held_out < 0.5, held_out >= 0.5)

    # closest other yes/no label, to explain a disagreement
    similarity = space.unit[labelled_rows] @ space.unit[labelled_rows].T
    np.fill_diagonal(similarity, -np.inf)
    nearest = similarity.argmax(axis=1)
    nearest_info = [
        {
            "clip_id": int(train.index[j]),
            "similarity": float(similarity[i, j]),
            "label": train["label"].iloc[j],
        }
        for i, j in enumerate(nearest)
    ]
    order = np.argsort(-np.where(is_yes, 0.5 - held_out, held_out - 0.5))
    clips = space.clips(
        labelled_rows[order],
        label=train["label"].to_numpy()[order],
        cv_score=held_out[order],
        disagrees=disagrees[order],
        nearest_labelled=[nearest_info[i] for i in order],
    )
    return {"labels": clips}


@endpoint
def probe_evaluate(db_path, target, threshold=0.5):
    from sklearn.metrics import average_precision_score, precision_recall_curve, roc_auc_score

    space = _space(db_path)
    probe = space.probe(target)
    store = space.labels(target)
    val = store.df[(store.df["split"] == "val") & store.df["label"].isin(["yes", "no"])]
    if len(val):
        source = "val"
        y = (val["label"] == "yes").to_numpy()
        pred = probe.scores[space.rows(val.index)]
    else:
        source = "cv"
        train, pred = space.cv_scores(target, folds=10, seed=probe.params["seed"])
        y = (train["label"] == "yes").to_numpy()
    if y.all() or not y.any():
        raise ValueError(f"evaluation needs both 'yes' and 'no' labels (source: {source})")
    precision, recall, thresholds = precision_recall_curve(y, pred)
    called = pred >= threshold
    true_pos = int((called & y).sum())
    return {
        "source": source,
        "n_yes": int(y.sum()),
        "n_no": int((~y).sum()),
        "average_precision": float(average_precision_score(y, pred)),
        "roc_auc": float(roc_auc_score(y, pred)),
        "threshold": threshold,
        "precision": None if not called.any() else true_pos / int(called.sum()),
        "recall": true_pos / int(y.sum()),
        "pr_curve": {
            "precision": precision.tolist(),
            "recall": recall.tolist(),
            "thresholds": thresholds.tolist(),
        },
    }


# Name -> function for the worker (`al_<name>`) and the CLI `call` command
API = {
    "pool_summary": pool_summary,
    "pool_clips": pool_clips,
    "map": map_pool,
    "labels_set": labels_set,
    "labels_get": labels_get,
    "similar": similar,
    "suggest": suggest,
    "probe_fit": probe_fit,
    "scores": scores,
    "probe_cv_scores": probe_cv_scores,
    "probe_evaluate": probe_evaluate,
}


# --------------------------------------------------------------------------------------
# Ingest (CLI)
# --------------------------------------------------------------------------------------


def _write_status(path, **fields):
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps({"timestamp": time.time(), **fields}), encoding="utf-8")
    tmp.replace(path)


def ingest_folder(
    db_path,
    audio_dir,
    dataset_name,
    feature_extractor,
    deployment_grouping,
    timestamps,
    chunk_files,
):
    """Embed every audio file under `audio_dir` into the SongSpace at `db_path`.

    Resumable: clips that are already embedded are skipped. Writes <db_path>/ingest.status.
    """
    from opensoundscape.ml.song_space import SongSpace

    _check_choice("deployment_grouping", deployment_grouping, tuple(GROUPING_FUNCS))
    _check_choice("timestamps", timestamps, ("none", "filename"))
    files = sorted(
        str(p)
        for p in Path(audio_dir).resolve().rglob("*")
        if p.suffix.lower() in AUDIO_EXTENSIONS and not p.name.startswith(".")
    )
    if not files:
        raise ValueError(f"no audio files found under {audio_dir}")

    status_path = Path(db_path) / "ingest.status"
    Path(db_path).mkdir(parents=True, exist_ok=True)
    started = time.time()
    _write_status(status_path, status="starting", progress=0, message="Loading the model")

    songspace_json = Path(db_path) / "songspace.json"
    ss = SongSpace.open(db_path) if songspace_json.exists() else SongSpace(
        db_path, feature_extractor=feature_extractor
    )
    file_to_datetime = parse_recording_datetime if timestamps == "filename" else None
    file_to_deployment = functools.partial(group_name, grouping=deployment_grouping)

    try:
        for done in range(0, len(files), chunk_files):
            chunk = files[done : done + chunk_files]
            ss.ingest_audio(
                chunk,
                dataset_name=dataset_name,
                file_to_deployment=file_to_deployment,
                file_to_datetime=file_to_datetime,
            )
            ss.save()
            files_done = done + len(chunk)
            elapsed = time.time() - started
            _write_status(
                status_path,
                status="running",
                progress=round(100 * files_done / len(files), 1),
                message=f"Embedded {files_done} of {len(files)} files",
                files_done=files_done,
                files_total=len(files),
                elapsed_s=elapsed,
                eta_s=elapsed / files_done * (len(files) - files_done),
            )
    except Exception as e:
        _write_status(status_path, status="failed", message=str(e))
        raise
    n_embeddings = ss.database.count_embeddings()
    _write_status(
        status_path,
        status="completed",
        progress=100,
        message=f"{n_embeddings} clips embedded from {len(files)} files",
        files_done=len(files),
        files_total=len(files),
        clips_total=n_embeddings,
        elapsed_s=time.time() - started,
    )
    return n_embeddings


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)

    ingest = commands.add_parser("ingest", help="embed an audio folder into a SongSpace")
    ingest.add_argument("--db-path", required=True, help="SongSpace folder (created if missing)")
    ingest.add_argument("--audio-dir", required=True)
    ingest.add_argument("--dataset-name", required=True)
    ingest.add_argument("--feature-extractor", required=True, help="e.g. perch2")
    ingest.add_argument(
        "--deployment-grouping",
        required=True,
        choices=sorted(GROUPING_FUNCS),
        help="how a file's deployment (site) name is taken from its path",
    )
    ingest.add_argument(
        "--timestamps",
        required=True,
        choices=["none", "filename"],
        help="'filename' parses recording start times from file names; 'none' stores none "
        "(use it when file names carry no real timestamp)",
    )
    ingest.add_argument(
        "--chunk-files", type=int, required=True, help="files embedded between status updates"
    )

    call = commands.add_parser(
        "call", help="call an API function (as the /songspace/al/* endpoints do) and print JSON"
    )
    call.add_argument("function", choices=sorted(API))
    call.add_argument("--db-path", required=True)
    call.add_argument("--params", default="{}", help="JSON object of the function's arguments")

    args = parser.parse_args()
    if args.command == "ingest":
        n = ingest_folder(
            args.db_path,
            args.audio_dir,
            args.dataset_name,
            args.feature_extractor,
            args.deployment_grouping,
            args.timestamps,
            args.chunk_files,
        )
        print(f"{n} clips in {args.db_path}")
    else:
        result = API[args.function](db_path=args.db_path, **json.loads(args.params))
        print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
