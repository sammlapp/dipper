"""Tests for scripts/active_learning.py (SongSpace active learning).

Needs the ML environment (opensoundscape, torch, hoplite + usearch). Run from backend/:
    <ml_env>/bin/python -m unittest tests.test_active_learning -v
(skipped in the backend environment).

The SongSpace is a stub around a real hoplite/usearch database filled with synthetic
embeddings: three well-separated clusters (the target, a confuser, and noise), so the expected
outcome of every step is known.
"""

import datetime as dt
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

try:
    import songspace_utils
    from opensoundscape.vector_database import load_or_create_hoplite_usearch_db

    import active_learning as al

    ML_ENV = True
except ImportError:
    ML_ENV = False

DIM = 32
CLIPS_PER_RECORDING = 20
N_RECORDINGS = 12
# clusters by recording: 0-1 target (rare, as in real use: weak negatives assume it), 2-5 confuser,
# 6-11 noise
TARGET, CONFUSER, NOISE = 0, 1, 2


class StubSongSpace:
    """The parts of opensoundscape's SongSpace that active_learning.py uses."""

    sample_duration = 5.0
    feature_extractor_info = {"source": "stub", "key": "stub"}

    def __init__(self, database):
        self.database = database
        self.classifiers = {}
        self.saved = 0

    def add_classifier(self, name, model):
        self.classifiers[name] = model

    def remove_classifier(self, name):
        del self.classifiers[name]

    def save(self):
        self.saved += 1


def cluster_of_recording(r):
    return TARGET if r < 2 else CONFUSER if r < 6 else NOISE


@unittest.skipUnless(ML_ENV, "needs the ML environment")
class ActiveLearningTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.db_path = cls.tmp / "space"
        rng = np.random.default_rng(0)
        centers = rng.normal(size=(3, DIM)) * 3
        db = load_or_create_hoplite_usearch_db(cls.db_path, embedding_dim=DIM)
        deployments = {
            "site1": db.insert_deployment("site1", "p"),
            "site2": db.insert_deployment("site2", "p"),
        }
        cls.clip_cluster = {}
        for r in range(N_RECORDINGS):
            site = "site1" if r % 2 == 0 else "site2"
            # only site1 has timestamps: one day per recording
            when = (
                dt.datetime(2024, 5, 1 + r, 6, 0, tzinfo=dt.timezone.utc)
                if site == "site1"
                else None
            )
            recording = db.insert_recording(
                f"/audio/{site}/rec{r:02d}.wav", when, deployments[site]
            )
            windows = [
                {"recording_id": recording, "offsets": [5.0 * i, 5.0 * i + 5.0]}
                for i in range(CLIPS_PER_RECORDING)
            ]
            embeddings = centers[cluster_of_recording(r)] + rng.normal(
                size=(CLIPS_PER_RECORDING, DIM)
            ) * 0.5
            ids = db.insert_windows_batch(windows, embeddings.astype(np.float32))
            for window_id in ids:
                cls.clip_cluster[int(window_id)] = cluster_of_recording(r)
        db.commit()
        cls.stub = StubSongSpace(db)
        songspace_utils._register(str(cls.db_path), cls.stub)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp)

    def setUp(self):
        # fresh labels / probes / map cache for every test
        al_dir = self.db_path / "active_learning"
        if al_dir.exists():
            shutil.rmtree(al_dir)
        al._spaces.clear()

    def call(self, fn, **params):
        result = al.API[fn](db_path=str(self.db_path), **params)
        self.assertEqual(result["status"], "ok", result.get("traceback", result))
        return result

    def call_error(self, fn, **params):
        result = al.API[fn](db_path=str(self.db_path), **params)
        self.assertEqual(result["status"], "error")
        return result["error"]

    def ids_of(self, cluster, n=None):
        ids = sorted(c for c, k in self.clip_cluster.items() if k == cluster)
        return ids if n is None else ids[:n]

    def label(self, target, yes, no):
        labels = [{"clip_id": c, "label": "yes"} for c in yes]
        labels += [{"clip_id": c, "label": "no"} for c in no]
        return self.call("labels_set", target=target, labels=labels)

    # ---- pool ----

    def test_pool_summary(self):
        s = self.call("pool_summary")
        self.assertEqual(s["n_clips"], N_RECORDINGS * CLIPS_PER_RECORDING)
        self.assertEqual(s["embedding_dim"], DIM)
        self.assertEqual(s["n_recordings"], N_RECORDINGS)
        self.assertEqual({d["name"] for d in s["deployments"]}, {"site1", "site2"})
        self.assertEqual(s["date_range"], ["2024-05-01", "2024-05-11"])
        self.assertEqual(s["targets"], [])

    def test_pool_clips_ids_filters_and_paging(self):
        clip_id = self.ids_of(TARGET)[0]
        (clip,) = self.call("pool_clips", clip_ids=[clip_id])["clips"]
        self.assertEqual(clip["clip_id"], clip_id)
        self.assertTrue(clip["file"].startswith("/audio/"))
        self.assertEqual(clip["end_time"] - clip["start_time"], 5.0)

        site2 = self.call("pool_clips", filters={"deployments": ["site2"]}, limit=1000)
        self.assertEqual(site2["total"], N_RECORDINGS // 2 * CLIPS_PER_RECORDING)
        self.assertTrue(all(c["date"] is None for c in site2["clips"]))

        dated = self.call(
            "pool_clips", filters={"date_range": ["2024-05-01", "2024-05-03"]}, limit=1000
        )
        self.assertEqual({c["date"] for c in dated["clips"]}, {"2024-05-01", "2024-05-03"})
        # clips from the 6:00 recording start through the 20th clip: 6:00:00 to 7:35:00
        morning = self.call(
            "pool_clips", filters={"time_of_day": ["06:00:00", "06:10:00"]}, limit=1000
        )
        self.assertTrue(0 < morning["total"] < dated["total"] * 6)
        self.assertTrue(all(c["deployment"] == "site1" for c in morning["clips"]))

        page = self.call("pool_clips", offset=10, limit=5)
        self.assertEqual(len(page["clips"]), 5)
        self.assertEqual(page["total"], N_RECORDINGS * CLIPS_PER_RECORDING)

        subset = self.ids_of(NOISE, 7)
        pinned = self.call("pool_clips", filters={"clip_ids": subset}, limit=1000)
        self.assertEqual(sorted(c["clip_id"] for c in pinned["clips"]), subset)
        found = self.call("similar", query_clip_ids=[self.ids_of(TARGET)[0]], k=50, filters={"clip_ids": subset})["clips"]
        self.assertEqual({c["clip_id"] for c in found}, set(subset))
        picked = self.call("suggest", target="t", strategy="random", k=50, filters={"clip_ids": subset})["clips"]
        self.assertEqual({c["clip_id"] for c in picked}, set(subset))

        self.assertIn("unknown filters", self.call_error("pool_clips", filters={"bogus": 1}))

    # ---- labels ----

    def test_labels_persist_and_clear(self):
        ids = self.ids_of(TARGET, 3)
        counts = self.call(
            "labels_set",
            target="t",
            labels=[
                {"clip_id": ids[0], "label": "yes"},
                {"clip_id": ids[1], "label": "no", "weight": 2.0, "split": "val"},
                {"clip_id": ids[2], "label": "uncertain"},
            ],
        )["counts"]
        self.assertEqual(counts, {"yes": 1, "no": 1, "uncertain": 1, "train": 2, "val": 1})

        al._spaces.clear()  # as after a restart
        stored = {c["clip_id"]: c for c in self.call("labels_get", target="t")["labels"]}
        self.assertEqual(stored[ids[1]]["label"], "no")
        self.assertEqual(stored[ids[1]]["weight"], 2.0)
        self.assertEqual(stored[ids[1]]["split"], "val")
        self.assertEqual(self.call("pool_summary")["targets"], ["t"])

        # relabelling keeps weight and split; null removes
        self.call("labels_set", target="t", labels=[{"clip_id": ids[1], "label": "yes"}])
        self.call("labels_set", target="t", labels=[{"clip_id": ids[0], "label": None}])
        stored = {c["clip_id"]: c for c in self.call("labels_get", target="t")["labels"]}
        self.assertEqual(set(stored), {ids[1], ids[2]})
        self.assertEqual((stored[ids[1]]["label"], stored[ids[1]]["split"]), ("yes", "val"))

    def test_label_validation(self):
        clip_id = self.ids_of(TARGET)[0]
        self.assertIn("label must be", self.call_error("labels_set", target="t", labels=[{"clip_id": clip_id, "label": "maybe"}]))
        self.assertIn("split must be", self.call_error("labels_set", target="t", labels=[{"clip_id": clip_id, "label": "yes", "split": "test"}]))
        self.assertIn("not in the pool", self.call_error("labels_set", target="t", labels=[{"clip_id": 10**6, "label": "yes"}]))
        self.assertIn("target must be", self.call_error("labels_get", target="../x"))
        self.assertEqual(self.call("labels_get", target="t")["labels"], [])

    # ---- similarity search ----

    def test_similar_finds_same_cluster(self):
        query = self.ids_of(TARGET)[0]
        for exact in (False, True):
            clips = self.call("similar", query_clip_ids=[query], k=30, exact=exact)["clips"]
            self.assertEqual(len(clips), 30)
            self.assertNotIn(query, [c["clip_id"] for c in clips])
            self.assertTrue(all(self.clip_cluster[c["clip_id"]] == TARGET for c in clips), exact)
            sims = [c["similarity"] for c in clips]
            self.assertEqual(sims, sorted(sims, reverse=True))
            self.assertTrue(all(c["nearest_query"] == query for c in clips))

    def test_similar_uses_yes_labels_and_excludes_labeled_and_filters(self):
        yes = self.ids_of(TARGET, 3)
        self.label("t", yes=yes, no=[])
        clips = self.call("similar", target="t", k=30)["clips"]
        found = {c["clip_id"] for c in clips}
        self.assertFalse(found & set(yes))
        self.assertTrue(all(self.clip_cluster[c] == TARGET for c in found))
        self.assertTrue({c["nearest_query"] for c in clips} <= set(yes))

        kept = self.call("similar", target="t", k=10, exclude_labeled=False, query_clip_ids=yes[:1])["clips"]
        self.assertTrue(set(yes[1:]) & {c["clip_id"] for c in kept})

        site1 = self.call("similar", target="t", k=15, filters={"deployments": ["site1"]})["clips"]
        self.assertTrue(all(c["deployment"] == "site1" for c in site1))

        strict = self.call("similar", target="t", k=30, min_similarity=0.999)["clips"]
        self.assertEqual(strict, [])

        self.assertIn("no 'yes' labels", self.call_error("similar", target="never_labelled"))
        self.assertIn("give query_clip_ids", self.call_error("similar"))

    # ---- probe ----

    def fit_target_probe(self, **params):
        self.label("t", yes=self.ids_of(TARGET, 6), no=self.ids_of(CONFUSER, 4) + self.ids_of(NOISE, 4))
        return self.call("probe_fit", target="t", **params)

    def test_probe_separates_clusters_and_registers_classifier(self):
        fit = self.fit_target_probe()
        self.assertEqual((fit["version"], fit["n_yes"], fit["n_no"]), (1, 6, 8))
        self.assertGreater(fit["n_weak_negatives"], 0)

        scores = self.call("scores", target="t")
        by_cluster = {k: [] for k in (TARGET, CONFUSER, NOISE)}
        for clip_id, score in zip(scores["clip_id"], scores["score"]):
            by_cluster[self.clip_cluster[clip_id]].append(score)
        self.assertGreater(np.mean(by_cluster[TARGET]), 0.9)
        self.assertLess(np.mean(by_cluster[CONFUSER]), 0.1)
        self.assertLess(np.mean(by_cluster[NOISE]), 0.1)

        # the classifier registered in the SongSpace gives the same scores on raw embeddings
        import torch

        clf = self.stub.classifiers["t_probe"]
        clip_id = scores["clip_id"][0]
        raw = torch.from_numpy(self.stub.database.get_embeddings_batch([clip_id]).astype(np.float32))
        with torch.no_grad():
            self.assertAlmostEqual(float(torch.sigmoid(clf(raw))[0, 0]), scores["score"][0], places=4)
        self.assertGreater(self.stub.saved, 0)

        self.assertEqual(self.call("probe_fit", target="t")["version"], 2)
        subset = self.call("scores", target="t", clip_ids=scores["clip_id"][:3])
        self.assertEqual(subset["clip_id"], scores["clip_id"][:3])
        self.assertEqual(subset["version"], 2)

    def test_probe_errors(self):
        self.assertIn("at least one 'yes'", self.call_error("probe_fit", target="t"))
        self.assertIn("no probe", self.call_error("scores", target="t"))
        self.assertIn("no probe", self.call_error("suggest", target="t", strategy="top"))
        self.assertIn("strategy must be", self.call_error("suggest", target="t", strategy="best"))

    # ---- suggestions ----

    def test_suggest_strategies(self):
        labelled = set(self.ids_of(TARGET, 6) + self.ids_of(CONFUSER, 4) + self.ids_of(NOISE, 4))
        self.fit_target_probe()

        top = self.call("suggest", target="t", strategy="top", k=20)["clips"]
        self.assertEqual(len(top), 20)
        self.assertTrue(all(self.clip_cluster[c["clip_id"]] == TARGET for c in top))
        self.assertFalse({c["clip_id"] for c in top} & labelled)
        scores = [c["score"] for c in top]
        self.assertEqual(scores, sorted(scores, reverse=True))

        unc = self.call("suggest", target="t", strategy="uncertain", k=10)["clips"]
        distances = [abs(c["score"] - 0.5) for c in unc]
        self.assertEqual(distances, sorted(distances))

        boundary = self.call("suggest", target="t", strategy="boundary", k=5, score_range=[0.0, 1.0], seed=1)["clips"]
        again = self.call("suggest", target="t", strategy="boundary", k=5, score_range=[0.0, 1.0], seed=1)["clips"]
        self.assertEqual(boundary, again)

        diverse = self.call("suggest", target="t", strategy="diverse", k=9, seed=0)["clips"]
        self.assertEqual(len({c["clip_id"] for c in diverse}), 9)
        self.assertEqual({self.clip_cluster[c["clip_id"]] for c in diverse}, {TARGET, CONFUSER, NOISE})

        rnd = self.call("suggest", target="t", strategy="random", k=10, seed=3)["clips"]
        self.assertEqual(rnd, self.call("suggest", target="t", strategy="random", k=10, seed=3)["clips"])
        self.assertFalse({c["clip_id"] for c in rnd} & labelled)

        similar = self.call("suggest", target="t", strategy="similar", k=10)["clips"]
        self.assertTrue(all(self.clip_cluster[c["clip_id"]] == TARGET for c in similar))

        in_site = self.call("suggest", target="t", strategy="random", k=10, filters={"deployments": ["site2"]})["clips"]
        self.assertTrue(all(c["deployment"] == "site2" for c in in_site))

    def test_suggest_without_probe_for_probe_free_strategies(self):
        # random and diverse need no probe (and so no score field)
        clips = self.call("suggest", target="t", strategy="random", k=5)["clips"]
        self.assertEqual(len(clips), 5)
        self.assertNotIn("score", clips[0])

    # ---- cleaning and evaluation ----

    def test_cv_scores_flag_a_wrong_label(self):
        wrong = self.ids_of(TARGET)[10]
        self.label("t", yes=self.ids_of(TARGET, 8), no=self.ids_of(CONFUSER, 6) + self.ids_of(NOISE, 6) + [wrong])
        self.call("probe_fit", target="t")
        labels = self.call("probe_cv_scores", target="t")["labels"]
        self.assertEqual(len(labels), 8 + 13)
        self.assertEqual(labels[0]["clip_id"], wrong)
        self.assertTrue(labels[0]["disagrees"])
        self.assertGreater(labels[0]["cv_score"], 0.5)
        self.assertEqual(labels[0]["nearest_labelled"]["label"], "yes")
        self.assertEqual([c["clip_id"] for c in labels if c["disagrees"]], [wrong])

    def test_evaluate_on_validation_split_and_cv_fallback(self):
        self.fit_target_probe()
        cv = self.call("probe_evaluate", target="t")
        self.assertEqual(cv["source"], "cv")
        self.assertAlmostEqual(cv["average_precision"], 1.0, places=2)

        val_yes, val_no = self.ids_of(TARGET)[10:15], self.ids_of(CONFUSER)[10:15]
        self.call(
            "labels_set",
            target="t",
            labels=[{"clip_id": c, "label": "yes", "split": "val"} for c in val_yes]
            + [{"clip_id": c, "label": "no", "split": "val"} for c in val_no],
        )
        self.call("probe_fit", target="t")
        val = self.call("probe_evaluate", target="t", threshold=0.5)
        self.assertEqual((val["source"], val["n_yes"], val["n_no"]), ("val", 5, 5))
        self.assertAlmostEqual(val["roc_auc"], 1.0)
        self.assertEqual((val["precision"], val["recall"]), (1.0, 1.0))
        self.assertEqual(len(val["pr_curve"]["precision"]), len(val["pr_curve"]["recall"]))
        # validation clips are not used for fitting
        self.assertEqual(self.call("probe_fit", target="t")["n_yes"], 6)

    # ---- map ----

    def test_map(self):
        n = N_RECORDINGS * CLIPS_PER_RECORDING
        m = self.call("map", projection="pca")
        self.assertEqual((m["n_clips"], m["sampled"]), (n, False))
        for key in ("clip_id", "x", "y", "deployment", "date", "start_time"):
            self.assertEqual(len(m[key]), n)
        self.assertTrue(0 <= min(m["x"]) and max(m["x"]) <= 1 and 0 <= min(m["y"]) and max(m["y"]) <= 1)
        # clusters are separated on the map: nearest neighbours on the map share a cluster
        xy = np.column_stack([m["x"], m["y"]])
        clusters = np.array([self.clip_cluster[c] for c in m["clip_id"]])
        d = np.linalg.norm(xy[:, None] - xy[None], axis=2)
        np.fill_diagonal(d, np.inf)
        self.assertGreater((clusters[d.argmin(axis=1)] == clusters).mean(), 0.95)

        self.assertEqual(self.call("map", projection="pca")["x"], m["x"])  # cached
        self.assertTrue(any((self.db_path / "active_learning").glob("map_pca_*.npz")))

        sampled = self.call("map", projection="pca", max_points=50)
        self.assertEqual((sampled["n_clips"], sampled["sampled"]), (50, True))

        filtered = self.call("map", projection="pca", filters={"deployments": ["site1"]})
        self.assertEqual(set(filtered["deployment"]), {"site1"})

        tsne = self.call("map", projection="tsne")
        self.assertEqual(tsne["n_clips"], n)

        self.assertIn("projection must be", self.call_error("map", projection="umap"))

    def test_results_are_json_serializable(self):
        self.fit_target_probe()
        for result in (
            self.call("pool_summary"),
            self.call("suggest", target="t", strategy="top", k=3),
            self.call("probe_cv_scores", target="t"),
            self.call("probe_evaluate", target="t"),
            self.call("map", projection="pca"),
        ):
            json.dumps(result, allow_nan=False)


if __name__ == "__main__":
    unittest.main()
