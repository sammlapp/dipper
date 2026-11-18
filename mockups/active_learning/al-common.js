/* Shared fake data + toy "shallow classifier" for the active-learning mock-ups.
 *
 * The pool is 600 three-second clips with a 2-D stand-in for the embedding
 * (x, y in 0..1). Clusters: two target-call types, a confusable species that
 * overlaps the target, and non-target sound. The hidden `truth` is only used to
 * simulate evaluation numbers and the "Truth (demo)" colouring.
 *
 * AL.fit() is a kernel classifier over labelled points: every label pulls the
 * score of nearby clips toward its class, so labelling visibly re-ranks the pool.
 * A real implementation would fit logistic regression / a small MLP on the
 * embeddings; the interface (labels -> scores for every clip) is the same.
 */
(function () {
  const AL = (window.AL = {});

  AL.rng = function (seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  AL.TARGET = 'Ovenbird · song';
  AL.SITES = ['A03', 'B11', 'C07', 'D02'];
  AL.SITE_COLORS = ['#0f766e', '#7c3aed', '#c2410c', '#2563eb'];
  AL.COLORS = { pos: '#15803d', neg: '#b91c1c', unc: '#b45309' };

  const CLUSTERS = [
    { key: 'song', name: 'Ovenbird song', cx: 0.27, cy: 0.62, sx: 0.06, sy: 0.055, n: 70, truth: 1, color: '#0f766e' },
    { key: 'call', name: 'Ovenbird chip call', cx: 0.17, cy: 0.33, sx: 0.04, sy: 0.04, n: 36, truth: 1, color: '#0891b2' },
    { key: 'confuser', name: 'Louisiana Waterthrush', cx: 0.40, cy: 0.52, sx: 0.05, sy: 0.055, n: 64, truth: 0, color: '#b45309' },
    { key: 'insect', name: 'Insects', cx: 0.77, cy: 0.76, sx: 0.07, sy: 0.06, n: 90, truth: 0, color: '#7c3aed' },
    { key: 'rain', name: 'Rain', cx: 0.80, cy: 0.24, sx: 0.07, sy: 0.07, n: 90, truth: 0, color: '#2563eb' },
    { key: 'wind', name: 'Wind', cx: 0.52, cy: 0.12, sx: 0.08, sy: 0.04, n: 60, truth: 0, color: '#64748b' },
    { key: 'other', name: 'Other birds', cx: 0.60, cy: 0.52, sx: 0.12, sy: 0.14, n: 120, truth: 0, color: '#be185d' },
  ];
  AL.CLUSTERS = CLUSTERS;

  AL.fmtTime = (t) => String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');

  AL.makePool = function () {
    const R = AL.rng(7);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - R())) * Math.cos(2 * Math.PI * R());
    const clamp = (v) => Math.min(0.97, Math.max(0.03, v));
    const items = [];
    CLUSTERS.forEach((c) => {
      for (let i = 0; i < c.n; i++) {
        items.push({
          cl: c.key, truth: c.truth,
          x: clamp(c.cx + gauss() * c.sx), y: clamp(c.cy + gauss() * c.sy),
          site: AL.SITES[Math.floor(R() * 4)], t: Math.floor(R() * 1200) * 3,
          day: 3 + Math.floor(R() * 20),
        });
      }
    });
    for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
    items.forEach((c, i) => { c.id = i; });
    return items;
  };

  AL.pickSeed = function (pool) {
    const c = CLUSTERS[0];
    let best = null, bd = 9;
    pool.forEach((p) => { if (p.cl === 'song') { const d = (p.x - c.cx) ** 2 + (p.y - c.cy) ** 2; if (d < bd) { bd = d; best = p; } } });
    return best;
  };

  AL.dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  // displayed as "similarity"; stands in for cosine similarity of embeddings
  AL.sim = (a, b) => Math.exp(-(AL.dist(a, b) ** 2) / (2 * 0.13 * 0.13));

  AL.nearest = function (pool, c, k, filter) {
    return pool.filter((p) => p.id !== c.id && (!filter || filter(p)))
      .map((p) => [p, AL.dist(p, c)]).sort((a, b) => a[1] - b[1]).slice(0, k).map((e) => e[0]);
  };

  /* labels: Map id -> {v: 1|0|0.5, w: weight}. v = 0.5 (unsure) is ignored by the fit. */
  AL.PROBE = { SIG: 0.04, PRIOR: 0.12 };
  AL.fit = function (pool, labels) {
    const { SIG, PRIOR } = AL.PROBE, s2 = 2 * SIG * SIG;
    const pos = [], neg = [];
    labels.forEach((l, id) => { if (l.v === 1) pos.push([pool[id], l.w]); else if (l.v === 0) neg.push([pool[id], l.w]); });
    const out = new Float32Array(pool.length);
    pool.forEach((c, i) => {
      let P = 0, N = 0;
      for (const [p, w] of pos) P += w * Math.exp(-((p.x - c.x) ** 2 + (p.y - c.y) ** 2) / s2);
      for (const [n, w] of neg) N += w * Math.exp(-((n.x - c.x) ** 2 + (n.y - c.y) ** 2) / s2);
      out[i] = P / (P + N + PRIOR);
    });
    return out;
  };

  /* Leave-one-out score of every yes/no label: what a probe that never saw that label predicts.
   * `evidence` is the kernel mass of the other labels nearby; with little evidence a disagreement means nothing. */
  AL.looScores = function (pool, labels) {
    const { SIG, PRIOR } = AL.PROBE, s2 = 2 * SIG * SIG, out = new Map();
    labels.forEach((l, id) => {
      if (l.v !== 0 && l.v !== 1) return;
      const c = pool[id]; let P = 0, N = 0;
      labels.forEach((m, mid) => {
        if (mid === id || (m.v !== 0 && m.v !== 1)) return;
        const k = m.w * Math.exp(-((pool[mid].x - c.x) ** 2 + (pool[mid].y - c.y) ** 2) / s2);
        if (m.v === 1) P += k; else N += k;
      });
      out.set(id, { score: P / (P + N + PRIOR), evidence: P + N });
    });
    return out;
  };

  /* Evaluation against hidden truth (a real app would use a held-out validation set). */
  AL.evalScores = function (pool, scores) {
    const idx = pool.map((_, i) => i).sort((a, b) => scores[b] - scores[a]);
    const totalPos = pool.filter((p) => p.truth).length;
    let tp = 0, ap = 0;
    idx.forEach((i, r) => { if (pool[i].truth) { tp++; ap += tp / (r + 1); } });
    ap /= totalPos;
    let ptp = 0, pfp = 0;
    pool.forEach((p, i) => { if (scores[i] >= 0.5) { if (p.truth) ptp++; else pfp++; } });
    const top = idx.slice(0, 50).filter((i) => pool[i].truth).length;
    return { ap, precision: ptp + pfp ? ptp / (ptp + pfp) : 0, recall: ptp / totalPos, p50: top / 50, aboveHalf: ptp + pfp };
  };

  AL.scoreColor = function (p) {
    const stops = [[213, 220, 228], [92, 160, 200], [200, 40, 90]];
    const t = Math.min(1, Math.max(0, p)) * 2, i = Math.min(1, Math.floor(t)), f = t - i;
    const a = stops[i], b = stops[i + 1];
    return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(',')})`;
  };

  /* ---------------------------------------------------------------- spectrograms */
  const LUT = (() => {
    const stops = [[8, 10, 40], [44, 30, 112], [30, 120, 140], [96, 200, 120], [250, 240, 90]];
    const out = [];
    for (let i = 0; i < 256; i++) {
      const t = (i / 255) * (stops.length - 1), j = Math.min(stops.length - 2, Math.floor(t)), f = t - j;
      out.push(stops[j].map((v, k) => Math.round(v + (stops[j + 1][k] - v) * f)));
    }
    return out;
  })();

  const cache = new Map();
  function build(c) {
    const W = 96, H = 48, R = AL.rng(c.id * 7919 + 13), I = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) I[y * W + x] = 0.05 + 0.1 * R() + 0.1 * (1 - y / H) * R();
    const stamp = (px, py, th, amp) => {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -3; dx <= 3; dx++) {
        const x = Math.round(px + dx), y = Math.round(py + dy);
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        I[y * W + x] += amp * Math.exp(-(dx * dx / (th * th * 1.5) + dy * dy / (th * th)));
      }
    };
    const curve = (t0, t1, f0, f1, th, amp) => {
      const steps = Math.ceil((t1 - t0) * W * 2);
      for (let s = 0; s <= steps; s++) { const u = s / steps; stamp((t0 + (t1 - t0) * u) * W, (1 - (f0 + (f1 - f0) * u)) * H, th, amp); }
    };
    if (c.cl === 'song') {
      const n = 4 + Math.floor(R() * 3); let t = 0.06 + R() * 0.1, f = 0.58 + R() * 0.12;
      for (let i = 0; i < n; i++) { curve(t, t + 0.1, f + 0.2, f - 0.05, 1.1, 0.9); curve(t, t + 0.1, (f + 0.2) * 0.5 + 0.35, f * 0.5 + 0.3, 1, 0.3); t += 0.13 + R() * 0.03; f += 0.025; }
    } else if (c.cl === 'call') {
      const t = 0.15 + R() * 0.3;
      curve(t, t + 0.07, 0.4, 0.68, 1.1, 0.95); curve(t + 0.2, t + 0.27, 0.4, 0.68, 1.1, 0.85);
    } else if (c.cl === 'confuser') {
      const n = 6 + Math.floor(R() * 3); let t = 0.05 + R() * 0.1; const f = 0.55 + R() * 0.1;
      for (let i = 0; i < n; i++) { curve(t, t + 0.05, f, f + (R() - 0.5) * 0.06, 1, 0.7); t += 0.1; }
    } else if (c.cl === 'insect') {
      const f = 0.8 + R() * 0.1;
      for (let x = 0; x < W; x++) { const a = 0.35 + 0.25 * Math.sin(x * 0.9); stamp(x, (1 - f) * H, 1.2, a * 0.5); stamp(x, (1 - f + 0.08) * H, 1, a * 0.3); }
    } else if (c.cl === 'rain') {
      for (let i = 0; i < 160; i++) stamp(R() * W, R() * H * 0.9, 0.7, 0.3 + R() * 0.3);
    } else if (c.cl === 'wind') {
      for (let x = 0; x < W; x++) stamp(x, H * (0.82 + 0.05 * Math.sin(x / 9 + R())), 3.2, 0.2 + 0.1 * R());
    } else {
      const n = 1 + Math.floor(R() * 3);
      for (let i = 0; i < n; i++) { const t = R() * 0.6; curve(t, t + 0.15 + R() * 0.2, R() * 0.5 + 0.3, R() * 0.5 + 0.3, 1.1, 0.7); }
    }
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), img = ctx.createImageData(W, H);
    for (let i = 0; i < W * H; i++) { const v = LUT[Math.min(255, Math.round(Math.min(1, I[i]) * 255))]; img.data[i * 4] = v[0]; img.data[i * 4 + 1] = v[1]; img.data[i * 4 + 2] = v[2]; img.data[i * 4 + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    return cv;
  }
  AL.specBitmap = (c) => { if (!cache.has(c.id)) cache.set(c.id, build(c)); return cache.get(c.id); };

  /* returns a <canvas> sized cssW x cssH (2x backing store) showing the clip's spectrogram */
  AL.specCanvas = function (c, cssW, cssH) {
    const cv = document.createElement('canvas');
    cv.width = cssW * 2; cv.height = cssH * 2; cv.style.width = cssW + 'px'; cv.style.height = cssH + 'px';
    cv.className = 'spec';
    const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = true;
    ctx.drawImage(AL.specBitmap(c), 0, 0, cv.width, cv.height);
    return cv;
  };

  AL.updateHeader = function (labels, ev, prevAp) {
    let p = 0, n = 0, u = 0;
    labels.forEach((l) => { if (l.v === 1) p++; else if (l.v === 0) n++; else u++; });
    const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    set('nPos', p); set('nNeg', n); set('nUnc', u); set('nAp', ev.ap.toFixed(2));
    const d = document.getElementById('nApDelta');
    if (d && prevAp != null) {
      const diff = ev.ap - prevAp;
      d.textContent = Math.abs(diff) < 0.005 ? '' : (diff > 0 ? '▲ +' : '▼ ') + diff.toFixed(2);
      d.style.color = diff > 0 ? '#86efac' : '#fca5a5';
    }
  };

  AL.wilson = function (k, n) {
    if (!n) return [0, 1];
    const z = 1.96, p = k / n, d = 1 + z * z / n;
    const c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
    return [Math.max(0, c - h), Math.min(1, c + h)];
  };
})();
