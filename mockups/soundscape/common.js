// Shared mock data, spectrogram synthesis and audio for the soundscape SED mockups.
// Nothing here talks to a backend: the recording, detections and audio are all synthesised.
(function () {
  const DURATION = 90;      // seconds
  const FMAX = 11025;       // Hz (22.05 kHz sample rate)

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const SPECIES = [
    { code: 'AMRO', name: 'American Robin', sci: 'Turdus migratorius', color: '#e4572e', shape: 'warble', n: 7 },
    { code: 'BCCH', name: 'Black-capped Chickadee', sci: 'Poecile atricapillus', color: '#3a86ff', shape: 'feebee', n: 5 },
    { code: 'OVEN', name: 'Ovenbird', sci: 'Seiurus aurocapilla', color: '#f4a300', shape: 'teacher', n: 5 },
    { code: 'WOTH', name: 'Wood Thrush', sci: 'Hylocichla mustelina', color: '#9b5de5', shape: 'flute', n: 3 },
    { code: 'REVI', name: 'Red-eyed Vireo', sci: 'Vireo olivaceus', color: '#00a896', shape: 'phrase', n: 6 },
    { code: 'BAOW', name: 'Barred Owl', sci: 'Strix varia', color: '#8d6e63', shape: 'hoot', n: 2 },
    { code: 'SPPE', name: 'Spring Peeper', sci: 'Pseudacris crucifer', color: '#6a994e', shape: 'peep', n: 7 },
    { code: 'BTNW', name: 'Black-throated Green Warbler', sci: 'Setophaga virens', color: '#f15bb5', shape: 'buzz', n: 4 },
  ];
  const SP = Object.fromEntries(SPECIES.map(s => [s.code, s]));

  const STATUSES = [
    { v: 'accept', label: 'Accept', key: 'a', glyph: '✓', color: '#91b487' },
    { v: 'reject', label: 'Reject', key: 's', glyph: '✕', color: '#cf7a6b' },
    { v: 'uncertain', label: 'Uncertain', key: 'd', glyph: '?', color: '#e3cf8c' },
    { v: 'unlabeled', label: 'Unlabeled', key: 'f', glyph: '·', color: '#c9c9c9' },
  ];
  const STATUS = Object.fromEntries(STATUSES.map(s => [s.v, s]));

  // ---- Vocalisation "syllables": each syllable is a frequency glide with optional harmonics / bandwidth.
  function makeSyllables(shape, rng) {
    const S = []; let t = 0;
    const add = (d, fa, fb, o = {}) => {
      S.push({ s: t, e: t + d, fa, fb, bump: o.bump || 0, h2: o.h2 || 0, h3: o.h3 || 0, bw: o.bw || 0, amp: o.amp ?? 1 });
      t += d + (o.gap ?? 0.08);
    };
    const n = k => k + Math.floor(rng() * 3);
    switch (shape) {
      case 'warble': for (let i = 0, N = n(3); i < N; i++) add(0.2 + rng() * 0.1, 2000 + rng() * 1000, 2100 + rng() * 1100, { bump: 350 * (rng() - 0.3), h2: 0.22, gap: 0.12 + rng() * 0.1 }); break;
      case 'feebee': add(0.42, 3950, 3880, { gap: 0.08 }); add(0.48, 3350, 3280, { gap: 0 }); break;
      case 'teacher': for (let i = 0, N = n(4); i < N; i++) { const a = 0.45 + 0.55 * i / N; add(0.09, 4300, 4900, { amp: a, gap: 0.03 }); add(0.13, 5700, 3500, { amp: a, gap: 0.12 }); } break;
      case 'flute':
        add(0.14, 1750, 1820, { h2: 0.3, gap: 0.06 }); add(0.14, 2250, 2150, { h2: 0.3, gap: 0.06 }); add(0.2, 1600, 1680, { h2: 0.3, gap: 0.08 });
        for (let i = 0; i < 9; i++) add(0.035, i % 2 ? 5300 : 4100, i % 2 ? 4200 : 5200, { amp: 0.6, gap: 0.012 });
        break;
      case 'phrase': for (let i = 0, N = n(2); i < N; i++) { const up = rng() < 0.5; add(0.28, up ? 2500 : 4000, up ? 3900 : 2600, { bump: 400, h2: 0.15, gap: 0.22 }); } break;
      case 'hoot': for (let i = 0, N = n(4); i < N; i++) add(0.3, 420 + rng() * 60, 520 + rng() * 60, { bump: 60, h2: 0.6, h3: 0.3, gap: 0.18 }); add(0.6, 560, 380, { h2: 0.6, h3: 0.3, gap: 0 }); break;
      case 'peep': for (let i = 0, N = n(4); i < N; i++) add(0.14, 2650, 3150, { h2: 0.1, gap: 0.45 + rng() * 0.1 }); break;
      case 'buzz': add(0.3, 4800, 4900, { bw: 700, gap: 0.1 }); add(0.3, 4800, 4900, { bw: 700, gap: 0.1 }); add(0.35, 4200, 4000, { bw: 600, gap: 0.12 }); add(0.25, 5200, 5300, { bw: 700, gap: 0 }); break;
      default: throw new Error('unknown shape ' + shape);
    }
    return S;
  }
  const sylFreq = (syl, p) => syl.fa + (syl.fb - syl.fa) * p + syl.bump * Math.sin(Math.PI * p);

  function soundExtent(syls) {
    let lo = Infinity, hi = -Infinity;
    for (const s of syls) for (let k = 0; k <= 10; k++) {
      const f = sylFreq(s, k / 10);
      lo = Math.min(lo, f - s.bw / 2);
      hi = Math.max(hi, (s.h2 >= 0.3 ? 2 * f : f) + s.bw / 2);
    }
    return [lo, hi];
  }

  // ---- Build the fake recording + detections
  function buildEvents() {
    const rng = mulberry32(20250612);
    const out = [];
    for (const sp of SPECIES) {
      const placed = [];
      for (let i = 0; i < sp.n; i++) {
        const syl = makeSyllables(sp.shape, rng);
        const dur = syl[syl.length - 1].e;
        const [lo, hiT] = sp.shape === 'peep' ? [52, 88] : [0.5, DURATION - 0.5];
        let st0 = null;
        for (let tries = 0; tries < 200 && st0 == null; tries++) {
          const c = lo + rng() * (hiT - lo - dur);
          if (placed.every(([a, b]) => c > b + 1.2 || c + dur < a - 1.2)) st0 = c;
        }
        if (st0 == null) continue;
        placed.push([st0, st0 + dur]);
        const loud = 0.35 + 0.65 * rng();
        const [sf0, sf1] = soundExtent(syl);
        out.push({
          sp: sp.code, model_sp: sp.code, real: true, loud, syl, st0, st1: st0 + dur,
          t0: clamp(st0 - 0.05 - rng() * 0.3, 0, DURATION), t1: clamp(st0 + dur + rng() * 0.35 - 0.1, 0, DURATION),
          f0: clamp(sf0 - 150 - rng() * 300, 0, FMAX), f1: clamp(sf1 + 150 + rng() * 300, 0, FMAX),
          conf: clamp(0.3 + 0.62 * loud + (rng() - 0.5) * 0.18, 0.05, 0.995),
        });
      }
    }
    // Confusions: a second (wrong) class predicted on top of an existing sound.
    const confuse = [['REVI', 'AMRO'], ['WOTH', 'AMRO'], ['OVEN', 'BTNW']];
    for (const [src, dst] of confuse) {
      const base = out.find(e => e.sp === src && e.real);
      out.push({ ...base, sp: dst, model_sp: dst, real: false, conf: 0.25 + rng() * 0.3 });
    }
    // False positives: nothing there (or only noise).
    for (const [sp, t, f0, f1] of [['BAOW', 33, 150, 900], ['BCCH', 12, 6900, 7700], ['SPPE', 40, 6800, 7600], ['OVEN', 71, 3200, 5600]]) {
      out.push({ sp, model_sp: sp, real: false, t0: t, t1: t + 1.4 + rng(), f0, f1, conf: 0.12 + rng() * 0.33 });
    }
    out.sort((a, b) => a.t0 - b.t0);
    out.forEach((e, i) => { e.id = 'e' + (i + 1); e.status = 'unlabeled'; e.comment = ''; });
    // A few pre-reviewed events so the UI shows variety.
    const preset = { 1: 'accept', 2: 'accept', 3: 'reject', 5: 'uncertain', 6: 'accept', 9: 'accept' };
    for (const [i, st] of Object.entries(preset)) out[i].status = st;
    out[5].comment = 'Faint — possibly a distant second individual.';
    return out;
  }
  const EVENTS = buildEvents();

  // ---- Spectrogram synthesis (rendered once to an offscreen canvas; views crop from it)
  const CMAPS = {
    magma: ['#000004', '#221150', '#5f187f', '#982d80', '#d3436e', '#f8765c', '#febb81', '#fcfdbf'],
    gray: ['#ffffff', '#d4d7db', '#9aa0a8', '#5b6470', '#262b31', '#000000'],
    paper: ['#f8f4ea', '#e3dccb', '#a9a497', '#5e6670', '#28323f', '#0e1622'],
    ice: ['#070b16', '#0f2340', '#1b4f72', '#2a8c9e', '#6fd3c1', '#eafff6'],
  };
  function lut(stops) {
    const rgb = stops.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
    const L = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
      const x = i / 255 * (rgb.length - 1), k = Math.min(rgb.length - 2, Math.floor(x)), f = x - k;
      for (let c = 0; c < 3; c++) L[i * 3 + c] = rgb[k][c] + (rgb[k + 1][c] - rgb[k][c]) * f;
    }
    return L;
  }

  function renderSpectrogram({ pps, height, cmap }) {
    const W = Math.round(DURATION * pps), H = height, v = new Float32Array(W * H);
    const rng = mulberry32(7);
    for (let x = 0; x < W; x++) {
      const t = x / pps;
      const wind = 0.5 + 0.5 * Math.sin(t * 0.31) * Math.sin(t * 0.07 + 1);
      const plane = t > 28 && t < 52 ? Math.sin(Math.PI * (t - 28) / 24) ** 2 : 0;
      const cricket = t > 8 && t < 58 ? 0.6 + 0.4 * Math.sin(t * 1.3) : 0;
      for (let y = 0; y < H; y++) {
        const f = (1 - (y + 0.5) / H) * FMAX;
        let a = 0.05 + 0.07 * rng();
        a += 0.45 * wind * Math.exp(-f / 300) * (0.5 + rng());
        a += 0.22 * plane * Math.exp(-f / 900) * (0.7 + 0.3 * rng());
        const dc = (f - 7300) / 140; a += 0.13 * cricket * Math.exp(-dc * dc) * (0.6 + 0.8 * rng());
        v[y * W + x] = a;
      }
    }
    const binHz = FMAX / H;
    const paint = (x, f, a, bw) => {
      if (f <= 0 || f >= FMAX) return;
      const yc = (1 - f / FMAX) * H, sig = Math.max(0.8, bw / 2 / binHz), r = Math.ceil(sig * 3);
      for (let y = Math.round(yc) - r; y <= Math.round(yc) + r; y++) {
        if (y < 0 || y >= H) continue;
        const g = Math.exp(-((y - yc) ** 2) / (2 * sig * sig));
        v[y * W + x] += a * g * (bw ? 0.4 + 0.8 * rng() : 1) / 3;
      }
    };
    for (const ev of EVENTS) if (ev.real && ev.model_sp === ev.sp) for (const syl of ev.syl) {
      const x0 = Math.floor((ev.st0 + syl.s) * pps), x1 = Math.ceil((ev.st0 + syl.e) * pps);
      for (let x = x0; x <= x1; x++) for (let sub = 0; sub < 3; sub++) {
        const p = ((x + sub / 3) / pps - ev.st0 - syl.s) / (syl.e - syl.s);
        if (p < 0 || p > 1 || x >= W) continue;
        const f = sylFreq(syl, p), a = 1.1 * ev.loud * syl.amp * Math.pow(Math.sin(Math.PI * p), 0.5);
        paint(x, f, a, syl.bw);
        if (syl.h2) paint(x, 2 * f, a * syl.h2, syl.bw * 2);
        if (syl.h3) paint(x, 3 * f, a * syl.h3, syl.bw * 3);
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext('2d'), img = g.createImageData(W, H), L = lut(CMAPS[cmap]);
    for (let i = 0; i < W * H; i++) {
      const k = Math.round(255 * (1 - Math.exp(-2.4 * v[i]))) * 3;
      img.data[i * 4] = L[k]; img.data[i * 4 + 1] = L[k + 1]; img.data[i * 4 + 2] = L[k + 2]; img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return { canvas, pps, height: H, duration: DURATION, fmax: FMAX };
  }

  // Draw the [t0,t1] x [f0,f1] region of a rendered spectrogram M into a destination rect (clipped to the recording).
  // M = { canvas, pps, height, duration, fmax }.
  function drawCrop(g, M, t0, t1, dx, dy, dw, dh, f0 = 0, f1 = M.fmax) {
    const a = Math.max(0, t0), b = Math.min(M.duration, t1);
    if (b <= a) return;
    const X0 = dx + (a - t0) / (t1 - t0) * dw, X1 = dx + (b - t0) / (t1 - t0) * dw;
    g.drawImage(M.canvas, a * M.pps, (1 - f1 / M.fmax) * M.height, (b - a) * M.pps, (f1 - f0) / M.fmax * M.height, X0, dy, X1 - X0, dh);
  }

  // Size a canvas's backing store to its CSS box; returns CSS width/height.
  function fitCanvas(c) {
    const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return { w: r.width, h: r.height, dpr };
  }

  // ---- Audio player. buildBuffer(ctx) creates the AudioBuffer for the whole recording on first use.
  function makePlayer(buildBuffer) {
    return {
    ctx: null, buf: null, src: null, raf: 0, onEnd: null, playing: false,
    ensure() {
      if (!this.ctx) this.ctx = new AudioContext();
      if (!this.buf) this.buf = buildBuffer(this.ctx);
    },
    play(t0, t1, onTick, onEnd) {
      this.stop();
      this.ensure();
      this.ctx.resume();
      const dur = this.buf.duration;
      t0 = clamp(t0, 0, dur); t1 = clamp(t1, t0 + 0.05, dur);
      const src = this.ctx.createBufferSource();
      src.buffer = this.buf; src.connect(this.ctx.destination);
      const at = this.ctx.currentTime + 0.03;
      src.start(at, t0, t1 - t0);
      this.src = src; this.playing = true; this.onEnd = onEnd;
      const tick = () => {
        if (this.src !== src) return;
        onTick(Math.min(t1, t0 + Math.max(0, this.ctx.currentTime - at)));
        this.raf = requestAnimationFrame(tick);
      };
      src.onended = () => { if (this.src === src) this.stop(); };
      tick();
    },
    stop() {
      const s = this.src, cb = this.onEnd;
      this.src = null; this.onEnd = null; this.playing = false;
      cancelAnimationFrame(this.raf);
      if (s) { try { s.stop(); } catch (_) { /* already stopped */ } }
      if (cb) cb();
    },
    };
  }

  // ---- Synthetic audio: additive synthesis of the same syllables that are drawn on the spectrogram
  const Player = makePlayer(ctx => {
      const sr = 22050, N = DURATION * sr, out = new Float32Array(N), rng = mulberry32(99);
      let lp = 0;
      for (let i = 0; i < N; i++) { lp += (rng() * 2 - 1 - lp) * 0.04; out[i] = lp * 0.08 + (rng() * 2 - 1) * 0.004; }
      for (const ev of EVENTS) if (ev.real && ev.model_sp === ev.sp) for (const syl of ev.syl) {
        const i0 = Math.floor((ev.st0 + syl.s) * sr), i1 = Math.floor((ev.st0 + syl.e) * sr);
        let p1 = 0, p2 = 0, p3 = 0;
        for (let i = i0; i < i1 && i < N; i++) {
          const p = (i - i0) / (i1 - i0);
          let f = sylFreq(syl, p);
          if (syl.bw) f += syl.bw * 0.7 * (rng() * 2 - 1);
          const a = 0.16 * ev.loud * syl.amp * Math.pow(Math.sin(Math.PI * p), 0.5);
          p1 += 2 * Math.PI * f / sr; p2 += 4 * Math.PI * f / sr; p3 += 6 * Math.PI * f / sr;
          let s = a * Math.sin(p1);
          if (syl.h2 && 2 * f < sr / 2) s += a * syl.h2 * Math.sin(p2);
          if (syl.h3 && 3 * f < sr / 2) s += a * syl.h3 * Math.sin(p3);
          out[i] += s;
        }
      }
      let peak = 0; for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(out[i]));
      for (let i = 0; i < N; i++) out[i] *= 0.8 / peak;
      const buf = ctx.createBuffer(1, N, sr);
      buf.copyToChannel(out, 0);
      return buf;
  });

  // ---- Tiny observable store shared by the variants
  let added = 0;
  function createStore(events = EVENTS) {
    const evs = events.map(e => ({ ...e }));
    const subs = new Set();
    const s = {
      events: evs, activeId: null,
      on(fn) { subs.add(fn); return () => subs.delete(fn); },
      emit(reason) { subs.forEach(f => f(reason)); },
      get(id) { return evs.find(e => e.id === id) || null; },
      get active() { return s.get(s.activeId); },
      select(id) { s.activeId = id; s.emit('select'); },
      update(id, patch, reason = 'update') { Object.assign(s.get(id), patch); s.emit(reason); },
      byTime() { return [...evs].sort((a, b) => a.t0 - b.t0); },
      step(dir, list = s.byTime()) {
        if (!list.length) return;
        const i = list.findIndex(e => e.id === s.activeId);
        const j = i < 0 ? (dir > 0 ? 0 : list.length - 1) : clamp(i + dir, 0, list.length - 1);
        s.select(list[j].id);
      },
      best(sp) { return evs.filter(e => e.sp === sp).reduce((m, e) => (!m || (e.conf ?? 1) > (m.conf ?? 1) ? e : m), null); },
      remove(id) {
        const list = s.byTime(), i = list.findIndex(e => e.id === id);
        const removed = evs.splice(evs.findIndex(e => e.id === id), 1)[0];
        if (s.activeId === id) { const nb = list[i + 1] || list[i - 1]; s.activeId = nb && nb.id !== id ? nb.id : null; }
        s.emit('remove');
        return removed;
      },
      add(ev) {
        if (!ev.id) ev.id = 'n' + (++added);
        evs.push(ev); s.activeId = ev.id; s.emit('add');
        return ev;
      },
      counts() {
        const c = { accept: 0, reject: 0, uncertain: 0, unlabeled: 0 };
        evs.forEach(e => c[e.status]++);
        return c;
      },
    };
    return s;
  }

  const fmt = t => { const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, '0')}`; };
  const fmtHz = f => (f >= 1000 ? (f / 1000).toFixed(1) + ' kHz' : Math.round(f) + ' Hz');
  const confTxt = e => (e.conf == null ? 'manual' : e.conf.toFixed(2));
  const hexA = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
  const isTyping = e => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'range';

  // Generic pointer drag: calls onMove(dxPx, dyPx, ev) until mouseup, then onUp(moved).
  function drag(downEvent, onMove, onUp) {
    const x0 = downEvent.clientX, y0 = downEvent.clientY;
    let moved = false;
    const mv = ev => { if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) > 3) moved = true; if (moved) onMove(ev.clientX - x0, ev.clientY - y0, ev); };
    const up = ev => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); if (onUp) onUp(moved, ev); };
    window.addEventListener('mousemove', mv);
    window.addEventListener('mouseup', up);
  }

  window.SED = {
    DURATION, FMAX, SPECIES, SP, STATUSES, STATUS, EVENTS,
    renderSpectrogram, drawCrop, fitCanvas, Player, makePlayer, createStore, CMAPS, lut, mulberry32, makeSyllables, sylFreq,
    fmt, fmtHz, confTxt, hexA, clamp, isTyping, drag,
  };
})();
