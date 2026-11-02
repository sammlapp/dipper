// Shared mock project + review logic for the community-occupancy mockups.
// A project = groups (strata from the annotation task file) x species (project list).
// Each (group, species) cell has candidate detections ranked by score; reviewers confirm presence by
// accepting one, or establish absence by rejecting all of the top N.
(function () {
  const { mulberry32, clamp, lut, CMAPS, makeSyllables, sylFreq, fmt } = SED;

  // ---- project definition
  const SPECIES = [
    { code: 'OVEN', name: 'Ovenbird', shape: 'teacher', fmul: 1, p: 0.85, color: '#f4a300' },
    { code: 'REVI', name: 'Red-eyed Vireo', shape: 'phrase', fmul: 1, p: 0.9, color: '#00a896' },
    { code: 'WOTH', name: 'Wood Thrush', shape: 'flute', fmul: 1, p: 0.55, color: '#9b5de5' },
    { code: 'BTNW', name: 'Black-throated Green Warbler', shape: 'buzz', fmul: 1, p: 0.5, color: '#f15bb5' },
    { code: 'BCCH', name: 'Black-capped Chickadee', shape: 'feebee', fmul: 1, p: 0.75, color: '#3a86ff' },
    { code: 'AMRO', name: 'American Robin', shape: 'warble', fmul: 1, p: 0.6, color: '#e4572e' },
    { code: 'SCTA', name: 'Scarlet Tanager', shape: 'warble', fmul: 1.25, p: 0.4, color: '#c1121f' },
    { code: 'EAWP', name: 'Eastern Wood-Pewee', shape: 'feebee', fmul: 0.95, p: 0.55, color: '#606c38' },
    { code: 'BLJA', name: 'Blue Jay', shape: 'buzz', fmul: 0.55, p: 0.7, color: '#0077b6' },
    { code: 'BAOW', name: 'Barred Owl', shape: 'hoot', fmul: 1, p: 0.3, color: '#8d6e63' },
  ];
  const SP = Object.fromEntries(SPECIES.map(s => [s.code, s]));

  const SITES = [
    { id: 'N1', habitat: 'Mature hardwood' }, { id: 'N2', habitat: 'Mixed hardwood' }, { id: 'N3', habitat: 'Hemlock ravine' }, { id: 'N4', habitat: 'Regenerating clearcut' },
    { id: 'S1', habitat: 'Oak–hickory' }, { id: 'S2', habitat: 'Riparian' }, { id: 'S3', habitat: 'Pine plantation' }, { id: 'S4', habitat: 'Forest edge' },
  ];
  const PERIODS = [{ id: 'may', label: 'May 1–14', date: '202605' }, { id: 'jun', label: 'Jun 1–14', date: '202606' }];
  const GROUPS = [];
  for (const site of SITES) for (const per of PERIODS) {
    GROUPS.push({ id: `${site.id}-${per.id}`, site: site.id, period: per.id, name: `${site.id} · ${per.label}`, habitat: site.habitat, date: per.date });
  }
  const GP = Object.fromEntries(GROUPS.map(g => [g.id, g]));
  const TASK_FILE = 'occupancy_task_2026.csv';

  // ---- synthetic detections
  const rng = mulberry32(4242);
  const CLIPS = [], byCell = {};
  const siteOcc = {};   // site-level truth so both periods of a site are correlated
  for (const s of SITES) for (const sp of SPECIES) siteOcc[s.id + sp.code] = rng() < sp.p;
  let nid = 0;
  for (const g of GROUPS) {
    byCell[g.id] = {};
    for (const sp of SPECIES) {
      const present = siteOcc[g.site + sp.code] && rng() < 0.85;
      const n = present ? 3 + Math.floor(rng() * 10) : (rng() < 0.35 ? 0 : 1 + Math.floor(rng() * 7));
      const nReal = present ? 1 + Math.floor(rng() * Math.min(4, n)) : 0;
      const list = [];
      for (let i = 0; i < n; i++) {
        const real = i < nReal;
        const others = SPECIES.filter(x => x.code !== sp.code);
        const day = 1 + Math.floor(rng() * 14), hh = 5 + Math.floor(rng() * 3), mm = Math.floor(rng() * 6) * 10;
        list.push({
          id: 'c' + (++nid), g: g.id, sp: sp.code, real,
          score: real ? 0.5 + rng() * 0.49 : 0.06 + rng() * 0.68,
          confuser: !real && rng() < 0.55 ? others[Math.floor(rng() * others.length)].code : null,
          file: `${g.site}_${g.date}${String(day).padStart(2, '0')}_${String(hh).padStart(2, '0')}${String(mm).padStart(2, '0')}00.wav`,
          start: Math.floor(rng() * 19) * 3,
          seed: Math.floor(rng() * 1e9), loud: 0.45 + rng() * 0.55, onset: 0.25 + rng() * 0.7,
          status: 'unlabeled', markedAt: 0,
        });
      }
      list.sort((a, b) => b.score - a.score).forEach((c, i) => { c.rank = i + 1; CLIPS.push(c); });
      byCell[g.id][sp.code] = list;
    }
  }
  const CLIP = Object.fromEntries(CLIPS.map(c => [c.id, c]));

  // A few cells already reviewed, so progress isn't all zero.
  let clock = 1;
  const simulate = (gid, sp, uncertainFirst) => {
    for (const c of byCell[gid][sp].slice(0, 6)) {
      c.markedAt = clock++;
      if (uncertainFirst) { c.status = 'uncertain'; uncertainFirst = false; continue; }
      c.status = c.real ? 'accept' : 'reject';
      if (c.real) break;
    }
  };
  [['N1-may', 'OVEN'], ['N1-may', 'REVI'], ['N1-may', 'BLJA'], ['N2-may', 'OVEN'], ['N2-may', 'REVI'], ['N1-jun', 'OVEN'], ['S1-may', 'WOTH'], ['N1-may', 'SCTA']]
    .forEach(([g, s], i) => simulate(g, s, i === 6));

  // ---- review state
  const settings = { topN: 6 };
  const candidates = (g, sp) => byCell[g][sp].slice(0, settings.topN);
  // Stack order used by the one-card-per-cell views: unreviewed by score, then uncertain (oldest mark first),
  // then rejected. Marking a card Reject/Uncertain therefore sends it to the back.
  function stack(g, sp) {
    const c = candidates(g, sp);
    return [
      ...c.filter(x => x.status === 'unlabeled'),
      ...c.filter(x => x.status === 'uncertain').sort((a, b) => a.markedAt - b.markedAt),
      ...c.filter(x => x.status === 'reject').sort((a, b) => a.markedAt - b.markedAt),
    ];
  }
  // state: none (no detections) | present (one accepted) | open (unreviewed remain) |
  //        unresolved (only uncertain remain) | absent (all top N rejected)
  function cell(g, sp) {
    const c = candidates(g, sp);
    const n = { accept: 0, reject: 0, uncertain: 0, unlabeled: 0 };
    c.forEach(x => n[x.status]++);
    const accepted = c.find(x => x.status === 'accept') || null;
    const state = !c.length ? 'none' : accepted ? 'present' : n.unlabeled ? 'open' : n.uncertain ? 'unresolved' : 'absent';
    const st = stack(g, sp);
    const current = accepted || (state === 'open' || state === 'unresolved' ? st[0] : null);
    return { state, cands: c, n, accepted, current, stack: st, total: byCell[g][sp].length };
  }
  const DONE = new Set(['present', 'absent', 'none']);
  function summarize(cells) {
    const s = { present: 0, absent: 0, none: 0, open: 0, unresolved: 0, total: cells.length };
    cells.forEach(c => s[c.state]++);
    s.complete = s.present + s.absent + s.none;
    return s;
  }
  const speciesSummary = sp => summarize(GROUPS.map(g => cell(g.id, sp)));
  const groupSummary = g => summarize(SPECIES.map(s => cell(g, s.code)));
  const overall = () => summarize(GROUPS.flatMap(g => SPECIES.map(s => cell(g.id, s.code))));

  // ---- mutations + undo + listeners
  const subs = new Set(), undoStack = [];
  const on = fn => subs.add(fn);
  const emit = (reason, data) => subs.forEach(f => f(reason, data));
  function setStatus(clip, status) {
    undoStack.push({ clip, status: clip.status, markedAt: clip.markedAt });
    clip.status = status;
    clip.markedAt = status === 'unlabeled' ? 0 : clock++;
    emit('status', clip);
  }
  function undo() {
    const u = undoStack.pop();
    if (!u) return null;
    u.clip.status = u.status; u.clip.markedAt = u.markedAt;
    emit('undo', u.clip);
    return u.clip;
  }
  function setTopN(n) { settings.topN = n; emit('settings'); }

  // ---- clip spectrograms (3 s, 0–11 kHz), rendered once and cached
  const CLIP_DUR = 3, FMAX = 11025, PPS = 110, H = 120;
  const L = lut(CMAPS.gray), specCache = new Map();
  function soundSyllables(clip, spCode) {
    const sp = SP[spCode], r = mulberry32(clip.seed);
    return makeSyllables(sp.shape, r).map(s => ({ ...s, fa: s.fa * sp.fmul, fb: s.fb * sp.fmul, bump: s.bump * sp.fmul, bw: sp.code === 'SCTA' ? 350 : s.bw }));
  }
  function voices(clip) {
    const out = [];
    if (clip.real) out.push({ syl: soundSyllables(clip, clip.sp), t0: clip.onset, amp: clip.loud });
    if (clip.confuser) out.push({ syl: soundSyllables(clip, clip.confuser), t0: clip.onset + 0.2, amp: clip.loud * 0.8 });
    return out;
  }
  function clipSpectrogram(clip) {
    if (specCache.has(clip.id)) return specCache.get(clip.id);
    const W = CLIP_DUR * PPS, v = new Float32Array(W * H), r = mulberry32(clip.seed ^ 0x5bd1);
    const windAmt = 0.2 + r() * 0.5, insect = r() < 0.4 ? 5500 + r() * 2500 : 0;
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      const f = (1 - (y + 0.5) / H) * FMAX;
      let a = 0.05 + 0.08 * r() + windAmt * Math.exp(-f / 350) * (0.5 + r());
      if (insect) { const d = (f - insect) / 160; a += 0.12 * Math.exp(-d * d) * (0.6 + 0.8 * r()); }
      v[y * W + x] = a;
    }
    const binHz = FMAX / H;
    const paint = (x, f, a, bw) => {
      if (f <= 0 || f >= FMAX) return;
      const yc = (1 - f / FMAX) * H, sig = Math.max(0.7, bw / 2 / binHz), rr = Math.ceil(sig * 3);
      for (let y = Math.round(yc) - rr; y <= Math.round(yc) + rr; y++) if (y >= 0 && y < H) v[y * W + x] += a * Math.exp(-((y - yc) ** 2) / (2 * sig * sig)) * (bw ? 0.4 + 0.8 * r() : 1) / 3;
    };
    for (const vo of voices(clip)) for (const syl of vo.syl) {
      for (let x = Math.floor((vo.t0 + syl.s) * PPS); x <= Math.ceil((vo.t0 + syl.e) * PPS) && x < W; x++) for (let sub = 0; sub < 3; sub++) {
        const p = ((x + sub / 3) / PPS - vo.t0 - syl.s) / (syl.e - syl.s);
        if (p < 0 || p > 1) continue;
        const f = sylFreq(syl, p), a = 1.2 * vo.amp * syl.amp * Math.sqrt(Math.sin(Math.PI * p));
        paint(x, f, a, syl.bw);
        if (syl.h2) paint(x, 2 * f, a * syl.h2, syl.bw * 2);
        if (syl.h3) paint(x, 3 * f, a * syl.h3, syl.bw * 3);
      }
    }
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), img = g.createImageData(W, H);
    for (let i = 0; i < W * H; i++) {
      const k = Math.round(255 * (1 - Math.exp(-2.4 * v[i]))) * 3;
      img.data[i * 4] = L[k]; img.data[i * 4 + 1] = L[k + 1]; img.data[i * 4 + 2] = L[k + 2]; img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    specCache.set(clip.id, c);
    return c;
  }
  // Paint every <canvas data-clip="id"> inside root.
  function paintClips(root) {
    root.querySelectorAll('canvas[data-clip]').forEach(cv => {
      const src = clipSpectrogram(CLIP[cv.dataset.clip]);
      const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      cv.width = Math.max(1, Math.round(r.width * dpr)); cv.height = Math.max(1, Math.round(r.height * dpr));
      const g = cv.getContext('2d'); g.imageSmoothingEnabled = true;
      g.drawImage(src, 0, 0, cv.width, cv.height);
    });
  }

  // ---- clip audio (synthesised from the same syllables)
  const audio = { ctx: null, cache: new Map(), src: null, raf: 0, onEnd: null, clipId: null };
  function clipBuffer(clip) {
    if (audio.cache.has(clip.id)) return audio.cache.get(clip.id);
    const sr = 22050, N = CLIP_DUR * sr, out = new Float32Array(N), r = mulberry32(clip.seed ^ 0x77);
    let lp = 0;
    for (let i = 0; i < N; i++) { lp += (r() * 2 - 1 - lp) * 0.04; out[i] = lp * 0.08 + (r() * 2 - 1) * 0.004; }
    for (const vo of voices(clip)) for (const syl of vo.syl) {
      const i0 = Math.floor((vo.t0 + syl.s) * sr), i1 = Math.floor((vo.t0 + syl.e) * sr);
      let p1 = 0, p2 = 0, p3 = 0;
      for (let i = i0; i < i1 && i < N; i++) {
        const p = (i - i0) / (i1 - i0);
        let f = sylFreq(syl, p);
        if (syl.bw) f += syl.bw * 0.7 * (r() * 2 - 1);
        const a = 0.16 * vo.amp * syl.amp * Math.sqrt(Math.sin(Math.PI * p));
        p1 += 2 * Math.PI * f / sr; p2 += 4 * Math.PI * f / sr; p3 += 6 * Math.PI * f / sr;
        out[i] += a * Math.sin(p1) + (syl.h2 && 2 * f < sr / 2 ? a * syl.h2 * Math.sin(p2) : 0) + (syl.h3 && 3 * f < sr / 2 ? a * syl.h3 * Math.sin(p3) : 0);
      }
    }
    let peak = 0; for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(out[i]));
    for (let i = 0; i < N; i++) out[i] *= 0.8 / peak;
    const buf = audio.ctx.createBuffer(1, N, sr); buf.copyToChannel(out, 0);
    audio.cache.set(clip.id, buf);
    return buf;
  }
  function stop() {
    const s = audio.src, cb = audio.onEnd;
    audio.src = null; audio.onEnd = null; audio.clipId = null;
    cancelAnimationFrame(audio.raf);
    if (s) { try { s.stop(); } catch (_) { /* already stopped */ } }
    if (cb) cb();
  }
  // onTick(fraction 0..1)
  function play(clip, onTick, onEnd) {
    stop();
    if (!audio.ctx) audio.ctx = new AudioContext();
    audio.ctx.resume();
    const src = audio.ctx.createBufferSource();
    src.buffer = clipBuffer(clip); src.connect(audio.ctx.destination);
    const at = audio.ctx.currentTime + 0.03;
    src.start(at);
    audio.src = src; audio.onEnd = onEnd; audio.clipId = clip.id;
    const tick = () => { if (audio.src !== src) return; onTick(clamp((audio.ctx.currentTime - at) / CLIP_DUR, 0, 1)); audio.raf = requestAnimationFrame(tick); };
    src.onended = () => { if (audio.src === src) stop(); };
    tick();
  }
  const playing = () => audio.clipId;

  // ---- presentation helpers
  const headshotSlug = name => name.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  function shot(sp, cls = '') {
    const slug = headshotSlug(sp.name);
    return HEADSHOTS.has(slug)
      ? `<span class="shot ${cls}" style="--c:${sp.color}"><img src="../headshots/birds/${slug}.jpg" alt=""></span>`
      : `<span class="shot mono ${cls}" style="--c:${sp.color}">${sp.code}</span>`;
  }
  const STATE_LABEL = { present: 'Present', absent: 'Absent', none: 'No detections', open: 'In review', unresolved: 'Needs expert' };
  const clipTime = c => `${c.file.replace('.wav', '')} · ${fmt(c.start).replace(/\.0$/, '')}`;

  // ---- shared UI pieces
  const { STATUSES, STATUS } = SED;
  const BADGE = { accept: '✓ Accepted', reject: '✕ Rejected', uncertain: '? Uncertain', unlabeled: 'Unreviewed' };
  function clipCard(c, { sel = false, extra = '' } = {}) {
    return `<div class="clip st-${c.status}${sel ? ' sel' : ''}" data-id="${c.id}">${extra}
      <div class="cv"><canvas data-clip="${c.id}"></canvas><i class="ph"></i><span class="badge">${BADGE[c.status]}</span>
        <button class="playb" data-play="${c.id}" title="Play (Space)">${playing() === c.id ? '■' : '▶'}</button></div>
      <div class="meta"><span class="rank">#${c.rank}</span><span class="sc"><i style="width:${c.score * 100}%"></i></span><b class="mono">${c.score.toFixed(2)}</b></div>
      <div class="file mono" title="${c.file}">${clipTime(c)}</div>
      <div class="acts">${STATUSES.map(st => `<button data-st="${st.v}" title="${st.label} (${st.key.toUpperCase()})">${st.glyph}<small>${st.key.toUpperCase()}</small></button>`).join('')}</div>
    </div>`;
  }
  // One-card-per-cell "deck": the current candidate on top, the rest of the stack as layers behind it.
  function deckHTML(c, { sel = false } = {}) {
    if (c.state === 'none') return `<div class="deck flat none"><b>No detections</b><span>the model found nothing here</span></div>`;
    if (c.state === 'absent') return `<div class="deck flat absent"><b>Absent</b><span>all ${c.cands.length} candidates rejected</span></div>`;
    const behind = c.state === 'present' ? 0 : Math.min(3, c.stack.length - 1);
    const layers = Array.from({ length: behind }, (_, i) => `<i class="layer" style="--i:${behind - i}"></i>`).join('');
    const reviewed = c.cands.length - c.n.unlabeled;
    const note = c.state === 'present' ? `confirmed by #${c.accepted.rank} of ${c.cands.length}`
      : c.state === 'unresolved' ? `only uncertain left · ${c.n.uncertain} of ${c.cands.length}`
      : `${reviewed + 1} of ${c.cands.length}${c.n.reject ? ` · ${c.n.reject} rejected` : ''}${c.n.uncertain ? ` · ${c.n.uncertain} uncertain` : ''}`;
    return `<div class="deck" style="--depth:${behind}">${layers}${clipCard(c.current, { sel })}</div><div class="decknote">${note}</div>`;
  }
  function togglePlay(c) {
    if (playing() === c.id) { stop(); return; }
    const els = q => document.querySelectorAll(`.clip[data-id="${c.id}"] ${q}`);
    play(c, f => { els('.ph').forEach(e => { e.style.display = 'block'; e.style.left = f * 100 + '%'; }); els('[data-play]').forEach(b => { b.textContent = '■'; }); },
      () => { els('.ph').forEach(e => { e.style.display = 'none'; }); els('[data-play]').forEach(b => { b.textContent = '▶'; }); });
  }
  // Delegated clicks on clip cards inside root: play button, status buttons, or the card itself.
  function bindClips(root, { onSelect, onStatus }) {
    root.addEventListener('click', e => {
      const card = e.target.closest('.clip'); if (!card) return;
      const c = CLIP[card.dataset.id];
      if (e.target.closest('[data-play]')) { onSelect(c); togglePlay(c); return; }
      const b = e.target.closest('[data-st]');
      if (b) { onStatus(c, b.dataset.st); return; }
      onSelect(c);
    });
  }

  function headerHTML(variant) {
    return `<div class="brand">Dipper <span>Community occupancy review · ${variant}</span></div>
      <div class="task mono">${TASK_FILE} <span class="muted">· ${GROUPS.length} groups · ${SPECIES.length} species</span></div>
      <div class="right">
        <label title="How many top-scoring detections per group a reviewer must check before calling the species absent">Review top
          <select id="topN">${[3, 6, 9, 12].map(n => `<option ${n === settings.topN ? 'selected' : ''}>${n}</option>`).join('')}</select> per group</label>
        <div class="pbar" id="pbar"></div><span id="ptext" class="mono"></span>
        <button class="hbtn" id="helpBtn" title="Keyboard shortcuts (?)">?</button></div>`;
  }
  function renderProgress() {
    const o = overall();
    document.getElementById('pbar').innerHTML = ['present', 'absent', 'none', 'unresolved'].map(k => `<i style="width:${o[k] / o.total * 100}%;background:var(--${k === 'none' ? 'absent' : k})"></i>`).join('');
    document.getElementById('ptext').textContent = `${o.complete}/${o.total} cells resolved · ${o.present} present`;
  }
  function mountChrome(variant, helpHTML) {
    document.querySelector('header').innerHTML = headerHTML(variant);
    document.getElementById('topN').onchange = e => setTopN(+e.target.value);
    document.body.insertAdjacentHTML('beforeend', `<div class="help-bg" id="helpBg"><div class="help"><h3>How this view works <button id="helpX">✕</button></h3>${helpHTML}</div></div><div class="toast" id="toast"></div>`);
    const help = on => document.getElementById('helpBg').classList.toggle('open', on);
    document.getElementById('helpBtn').onclick = () => help(true);
    document.getElementById('helpX').onclick = () => help(false);
    document.getElementById('helpBg').onclick = e => { if (e.target.id === 'helpBg') help(false); };
    document.addEventListener('keydown', e => {
      if (e.key === '?') help(!document.getElementById('helpBg').classList.contains('open'));
      else if (e.key === 'Escape') help(false);
    });
    on(renderProgress);
    renderProgress();
  }
  let toastTimer = 0;
  function toast(html, ms = 1800) {
    const t = document.getElementById('toast');
    t.innerHTML = html; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }
  const isTyping = SED.isTyping;
  // Status keys shared by all views: A/S/D/F → status value
  const statusForKey = k => (STATUSES.find(s => s.key === k.toLowerCase()) || {}).v;

  window.OCC = {
    STATUSES, STATUS, clipCard, deckHTML, togglePlay, bindClips, mountChrome, toast, isTyping, statusForKey,
    SPECIES, SP, GROUPS, GP, SITES, PERIODS, TASK_FILE, CLIPS, CLIP, byCell, settings, DONE,
    candidates, stack, cell, speciesSummary, groupSummary, overall,
    on, emit, setStatus, undo, setTopN, paintClips, play, stop, playing,
    shot, STATE_LABEL, clipTime, CLIP_DUR,
  };
})();
