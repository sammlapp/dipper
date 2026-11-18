/* Client for the SongSpace active-learning backend (docs/ACTIVE_LEARNING_API.md) with per-call timing.
 *
 * Page settings come from the URL: ?api=http://localhost:18765&db=/path/to/songspace
 * Every call is recorded in ALAPI.log, ALAPI.stats() summarizes them per operation, and
 * ALAPI.onCall(fn) is told about each one (the pages show it in an "Ops" panel).
 */
(function () {
  const A = (window.ALAPI = {});
  const q = new URLSearchParams(location.search);
  A.base = q.get('api') || 'http://localhost:18765';
  A.db = q.get('db') || '/Users/sala6791/dipper_songspaces/pnre';
  A.log = [];
  const listeners = [];
  A.onCall = (fn) => listeners.push(fn);

  function record(op, ms, bytes, note, wait) {
    const e = { op, ms, bytes, note: note || '', wait: wait || 0, t: Date.now() };
    A.log.push(e); if (A.log.length > 5000) A.log.shift();
    listeners.forEach((f) => f(e));
  }

  /* SongSpace calls go through one queue: the backend serves a SongSpace from a single worker process,
   * and concurrent calls to it can interleave (see the note to the backend owner). The timing logged for a
   * call excludes the time it waited in the queue; that wait is logged as `wait`. */
  let chain = Promise.resolve();
  async function send(op, body, note, queuedAt) {
    const t0 = performance.now();
    const response = await fetch(`${A.base}/songspace/al/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ db_path: A.db, ...body }) });
    const text = await response.text(), ms = performance.now() - t0;
    record(op, ms, text.length, note, t0 - queuedAt);
    const data = JSON.parse(text);
    if (data.status !== 'ok') { const err = new Error(`${op}: ${data.error}`); err.backend = data; throw err; }
    return data;
  }
  A.call = function (op, body, note) {
    const queuedAt = performance.now(), run = () => send(op, body, note, queuedAt), p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  };

  /* ---- endpoint wrappers (argument names are the backend's) */
  A.summary = () => A.call('pool/summary', {});
  A.map = (projection = 'tsne') => A.call('map', { projection });
  A.clips = (extra) => A.call('pool/clips', extra);
  A.labelsGet = (target) => A.call('labels/get', { target });
  A.labelsSet = (target, labels) => A.call('labels/set', { target, labels });
  A.fit = (target, params = {}) => A.call('probe/fit', { target, ...params });
  A.scores = (target) => A.call('scores', { target });
  A.cv = (target) => A.call('probe/cv-scores', { target });
  A.evaluate = (target) => A.call('probe/evaluate', { target });
  A.suggest = (target, strategy, k, extra = {}, note) => A.call('suggest', { target, strategy, k, ...extra }, note);
  A.similar = (target, extra) => A.call('similar', { target, ...extra });

  /* ---- clip media through the existing GET /clip. Thumbnails skip the WAV (include_audio=false);
   *      audio is fetched on demand for the Play button. */
  const specs = new Map(), audios = new Map();
  const clipUrl = (clip, withAudio, big) => `${A.base}/clip?` + new URLSearchParams({ file_path: clip.file, start_time: clip.start_time, end_time: clip.end_time, spectrogram_colormap: 'viridis', image_width: big ? 960 : 360, image_height: big ? 320 : 144, use_bandpass: 'true', bandpass_range: '[500, 10000]', dB_range: '[-110, -30]', include_audio: withAudio });
  async function fetchClip(clip, withAudio, big) {
    const t0 = performance.now(), text = await (await fetch(clipUrl(clip, withAudio, big))).text();
    record('GET /clip', performance.now() - t0, text.length, withAudio ? 'with audio' : 'spectrogram only');
    const d = JSON.parse(text); if (d.status !== 'success') throw new Error(d.error || 'clip failed'); return d;
  }
  // `big` asks for the larger image used for the focused clip; it is cached separately from the thumbnail
  A.clipSpec = (clip, big) => { const key = clip.clip_id + (big ? ':big' : ''); if (!specs.has(key)) specs.set(key, fetchClip(clip, false, big).then((d) => 'data:image/png;base64,' + d.spectrogram_base64)); return specs.get(key); };
  A.clipAudio = (clip) => { if (!audios.has(clip.clip_id)) audios.set(clip.clip_id, fetchClip(clip, true).then((d) => 'data:audio/wav;base64,' + d.audio_base64)); return audios.get(clip.clip_id); };

  A.stats = function () {
    const by = {};
    A.log.forEach((e) => (by[e.op] = by[e.op] || []).push(e));
    return Object.entries(by).map(([op, es]) => {
      const ms = es.map((e) => e.ms).sort((a, b) => a - b);
      return { op, n: es.length, median: ms[Math.floor(ms.length / 2)], p95: ms[Math.min(ms.length - 1, Math.floor(ms.length * 0.95))], last: es[es.length - 1].ms, kb: es.reduce((s, e) => s + e.bytes, 0) / es.length / 1024 };
    }).sort((a, b) => b.n * b.median - a.n * a.median);
  };

  /* ---- ground truth (PNRE expert annotations mapped to clip ids by pnre_truth.py) */
  A.loadTruth = async () => {
    const r = await fetch('data/pnre_truth.json'); if (!r.ok) throw new Error('data/pnre_truth.json missing: run pnre_truth.py');
    const t = await r.json(); t.byCode = Object.fromEntries(t.species.map((s) => [s.code, { ...s, set: new Set(s.clip_ids) }])); return t;
  };

  /* average precision of `score` (parallel to `ids`) against a Set of positive clip ids, optionally ignoring some ids */
  A.averagePrecision = function (ids, score, positives, skip) {
    const idx = []; for (let i = 0; i < ids.length; i++) if (!skip || !skip.has(ids[i])) idx.push(i);
    idx.sort((a, b) => score[b] - score[a]);
    let tp = 0, ap = 0; const totalPos = idx.reduce((s, i) => s + (positives.has(ids[i]) ? 1 : 0), 0);
    idx.forEach((i, r) => { if (positives.has(ids[i])) { tp++; ap += tp / (r + 1); } });
    return totalPos ? ap / totalPos : 0;
  };

  A.rng = function (seed) { return function () { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
})();
