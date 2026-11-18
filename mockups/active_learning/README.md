# Active-learning mock-ups

Static HTML mock-ups of the active-learning workflow (build a shallow classifier on a fixed embedding
from one or a few examples). V1–V4 run on a simulated pool; **V5 and the benchmark run on a real
SongSpace through the backend** (`docs/ACTIVE_LEARNING_API.md`).

| File | What it is |
|---|---|
| `index.html` | Links to everything below |
| `al-v1-map.html` … `al-v4-workbench.html` | Design variants on a simulated 2-D pool (`al-common.js`) |
| `al-v5-live.html` | **V4's workbench on real data**: real clips, t-SNE map, usearch similarity, linear probe, label check (k-fold), working pool via `filters.clip_ids`, recipes, client-side checkpoints, an ⚡ panel with per-call timings |
| | *V5 layout:* **Guided review** (default, first tab) = no map: recipe / strategy bar, large focused clip and a pool of larger "up next" clips. **Map** (no strategies, never scrolls): click a point = one large spectrogram; lasso (default tool) or double-click (ring around the point, radius slider in the map toolbar) = a grid of paged candidates, sized to fit; the yes / no / oracle buttons act on the visible page only. Drag the divider to resize the map (remembered). |
| | *V5 strategies (Guided review tabs):* **Recipe** (an ordered list of steps with stop rules and checkpoints, an alternative to picking by hand) · **Similar** · **Probe** (highest / uncertain / boundary / diverse / random) · **Check labels** (all labels the k-fold probe disagrees with) · **Score range** (interactive histogram) · **Score-bin stratified** (4 probe-score bins, N random clips per bin, per-bin precision table) · **Deployment-stratified** (top-confidence N clips per deployment from the database's deployment metadata) · **By label** (all uncertain / yes / no labels). Recipe steps for Check labels and By label run until nothing is left. |
| `al-bench.html` | **Strategy benchmark**: a simulated reviewer (PNRE expert annotations) runs each strategy from the same start and plots positives found, probe AP, batch yield and time per operation |
| `al-api.js` | Client for the `/songspace/al/*` endpoints with timing |
| `pnre_truth.py` | Builds `data/pnre_truth.json` (clip ids that contain each species) from the PNRE annotations |

## Run it

1. Backend with the SongSpace open. Use **one** backend per SongSpace (two workers on one database
   overwrite each other's label files). The current dev backend is `http://localhost:18765`.
2. Ground truth (once; needs the PNRE dataset folder):
   ```bash
   python3 pnre_truth.py --annotations <pnre>/dipper_import/annotations.csv \
       --db-path ~/dipper_songspaces/pnre --api http://localhost:18765
   ```
3. Serve this folder (the pages fetch `data/pnre_truth.json`, which `file://` blocks):
   ```bash
   cd mockups/active_learning && python3 -m http.server 8123
   ```
4. Open
   - `http://localhost:8123/al-v5-live.html` (add `?oracle=OVEN` to enable the simulated reviewer for a species code),
   - `http://localhost:8123/al-bench.html`.

URL parameters: `api` (backend URL), `db` (SongSpace folder), `target` (label set name), `n` (working-pool size),
`oracle` (species code), `autopilot=1` (run the recipe with the oracle on load). The benchmark also takes
`auto=1&rounds=&batch=&init=&reps=&species=&only=a,b`.

## What gets written

Only labels and probes of targets named `mock_*` (V5: `mock_<species>` with an oracle, else `mock_manual`;
benchmark: `mock_bench_<strategy>`), under `<SongSpace>/active_learning/` and `<SongSpace>/classifiers/`.
Checkpoints are kept in the browser's localStorage (labels, working pool, scores), not in the SongSpace.
