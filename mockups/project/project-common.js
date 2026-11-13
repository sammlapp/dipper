// Mock project shared by the Project-panel mockups. Nothing is connected to the backend.
// Shapes follow what Project.dashboard() returns today (deployments, annotations, tasks), plus
// the things the new panel would need: per-class summaries, deployment coordinates, a description.
(function () {
  const rng = (seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; })(7);
  const WEEKS = ['Apr 15', 'Apr 22', 'Apr 29', 'May 6', 'May 13', 'May 20', 'May 27', 'Jun 3', 'Jun 10', 'Jun 17', 'Jun 24', 'Jul 1', 'Jul 8', 'Jul 15'];

  const SITES = [
    { id: 'D01', name: 'Ridge North', habitat: 'hardwood', lat: 43.968, lon: -74.352 },
    { id: 'D02', name: 'Ridge South', habitat: 'hardwood', lat: 43.941, lon: -74.338 },
    { id: 'D03', name: 'Hemlock Ravine', habitat: 'hemlock', lat: 43.957, lon: -74.294 },
    { id: 'D04', name: 'Beaver Meadow', habitat: 'wetland', lat: 43.921, lon: -74.301 },
    { id: 'D05', name: 'Clearcut A', habitat: 'clearcut', lat: 43.994, lon: -74.262 },
    { id: 'D06', name: 'Clearcut B', habitat: 'clearcut', lat: 43.982, lon: -74.236 },
    { id: 'D07', name: 'Mill Creek', habitat: 'riparian', lat: 43.936, lon: -74.253 },
    { id: 'D08', name: 'Pine Plantation', habitat: 'pine', lat: 43.902, lon: -74.232 },
    { id: 'D09', name: 'Lake Edge', habitat: 'edge', lat: 43.911, lon: -74.352 },
    { id: 'D10', name: 'Old Orchard', habitat: 'edge', lat: 43.873, lon: -74.296 },
    { id: 'D11', name: 'East Hardwoods', habitat: 'hardwood', lat: 43.957, lon: -74.186 },
    { id: 'D12', name: 'East Bog', habitat: 'wetland', lat: 43.915, lon: -74.168 },
  ].map((s, i) => ({ ...s, index: i, recorders: 1 + Math.floor(rng() * 3), recordings: 400 + Math.floor(rng() * 900), first: '2026-04-2' + (i % 8), last: '2026-07-1' + (i % 6) }));
  SITES.forEach(s => { s.clips = s.recordings * 20; });

  // habitat affinities: where a species is likely to occur
  const H = (...h) => new Set(h);
  const SPECIES = [
    { slug: 'ovenbird', name: 'Ovenbird', p: .92, peak: 5, hab: H('hardwood', 'hemlock', 'pine') },
    { slug: 'red-eyed-vireo', name: 'Red-eyed Vireo', p: .92, peak: 6, hab: H('hardwood', 'hemlock', 'riparian', 'edge') },
    { slug: 'black-capped-chickadee', name: 'Black-capped Chickadee', p: .9, peak: 2, hab: H('hardwood', 'hemlock', 'pine', 'edge', 'clearcut') },
    { slug: 'wood-thrush', name: 'Wood Thrush', p: .75, peak: 6, hab: H('hardwood', 'riparian') },
    { slug: 'hermit-thrush', name: 'Hermit Thrush', p: .7, peak: 5, hab: H('hemlock', 'pine', 'wetland') },
    { slug: 'black-throated-green-warbler', name: 'Black-throated Green Warbler', p: .8, peak: 5, hab: H('hemlock', 'pine') },
    { slug: 'american-robin', name: 'American Robin', p: .85, peak: 3, hab: H('edge', 'clearcut', 'hardwood', 'riparian') },
    { slug: 'scarlet-tanager', name: 'Scarlet Tanager', p: .6, peak: 6, hab: H('hardwood') },
    { slug: 'eastern-wood-pewee', name: 'Eastern Wood-Pewee', p: .6, peak: 7, hab: H('hardwood', 'edge', 'riparian') },
    { slug: 'blue-jay', name: 'Blue Jay', p: .8, peak: 3, hab: H('hardwood', 'edge', 'pine') },
    { slug: 'louisiana-waterthrush', name: 'Louisiana Waterthrush', p: .8, peak: 4, hab: H('riparian') },
    { slug: 'barred-owl', name: 'Barred Owl', p: .55, peak: 2, hab: H('hemlock', 'wetland', 'hardwood') },
    { slug: 'golden-winged-warbler', name: 'Golden-winged Warbler', p: .8, peak: 6, hab: H('clearcut') },
    { slug: 'cerulean-warbler', name: 'Cerulean Warbler', p: .5, peak: 6, hab: H('hardwood') },
    // classes with no detections yet
    { slug: 'kirtlands-warbler', name: "Kirtland's Warbler", p: 0, peak: 6, hab: H() },
    { slug: null, name: 'Northern Saw-whet Owl', p: 0, peak: 2, hab: H() },
    { slug: 'black-rail', name: 'Black Rail', p: 0, peak: 6, hab: H() },
  ];

  const bump = (peak, width, amp) => WEEKS.map((_, w) => Math.round(amp * Math.exp(-((w - peak) ** 2) / (2 * width * width)) * (.75 + .5 * rng())));

  SPECIES.forEach((sp, i) => {
    sp.index = i;
    sp.cells = SITES.map(site => {
      const affinity = sp.hab.has(site.habitat) ? 1 : .15;
      const occupied = rng() < sp.p * affinity;
      const rare = sp.p < .6 && sp.p > 0 && !occupied && rng() < .5;     // a few false positives
      const clips = occupied ? Math.round(300 + 6000 * rng() * (sp.p + .2)) : (sp.p > 0 && rng() < .55 ? Math.round(2 + 40 * rng()) : 0);
      // occupancy-screen status: confirmed / absent / unreviewed / none
      let status = 'none';
      if (clips > 0) status = occupied ? 'confirmed' : 'absent';
      if (sp.slug === 'cerulean-warbler' && clips > 0 && site.index > 8) status = 'unreviewed';
      return { site: site.id, occupied: status === 'confirmed', clips, status, topScore: clips ? +(occupied ? .82 + .17 * rng() : .35 + .35 * rng()).toFixed(2) : 0, rare };
    });
    sp.sitesConfirmed = sp.cells.filter(c => c.status === 'confirmed').length;
    sp.sitesCandidate = sp.cells.filter(c => c.clips > 0).length;
    sp.clips = sp.cells.reduce((a, c) => a + c.clips, 0);
    sp.topScore = Math.max(0, ...sp.cells.map(c => c.topScore));
    sp.state = sp.sitesConfirmed ? 'confirmed' : sp.sitesCandidate ? 'candidate' : 'none';
    sp.weekly = sp.sitesCandidate ? bump(sp.peak, 2.4, Math.max(8, sp.clips / 22)) : WEEKS.map(() => 0);
    // annotated precision per score bin (10 bins): rises with score
    sp.bins = Array.from({ length: 10 }, (_, b) => {
      const n = Math.round(sp.clips / Math.pow(1.6, b + 1) * (b > 7 ? 1.4 : 1));
      const annotated = sp.sitesCandidate ? Math.min(n, 12 + Math.floor(rng() * 14)) : 0;
      const prec = Math.min(.99, Math.max(.02, .04 + .1 * b ** 1.25 / 4 * (.7 + .5 * sp.p) + .06 * rng()));
      return { lo: b / 10, n, annotated, yes: Math.round(annotated * prec) };
    });
  });

  // annotation tasks: [occupancy screen: complete] [score calibration: in progress] [rare-species vetting]
  const detected = SPECIES.filter(s => s.sitesCandidate);
  const TASKS = [
    { id: 't1', name: 'Occupancy screen: top 20 per site × period', kind: 'occupancy', status: 'complete', by: 'sam, kelsey', date: '2026-08-02' },
    { id: 't2', name: 'Score calibration: 10 bins × 6 thrushes/warblers', kind: 'calibration', status: 'in_progress', by: 'sam', date: '2026-08-19' },
    { id: 't3', name: 'Rare-species vetting (GWWA, CERW)', kind: 'vetting', status: 'in_progress', by: 'kelsey', date: '2026-09-04' },
  ];
  TASKS[0].total = detected.length * SITES.length * 2 * 20;
  TASKS[0].annotated = TASKS[0].total;
  TASKS[0].yes = Math.round(TASKS[0].total * .41); TASKS[0].no = Math.round(TASKS[0].total * .52); TASKS[0].uncertain = TASKS[0].total - TASKS[0].yes - TASKS[0].no;
  TASKS[1].total = 600; TASKS[1].annotated = 372; TASKS[1].yes = 151; TASKS[1].no = 198; TASKS[1].uncertain = 23;
  TASKS[2].total = 160; TASKS[2].annotated = 64; TASKS[2].yes = 31; TASKS[2].no = 28; TASKS[2].uncertain = 5;

  const totalAnn = TASKS.reduce((a, t) => a + t.annotated, 0);
  const DATA = {
    project: {
      name: 'Adirondack Forest Bird Survey 2026',
      folder: '/Users/sam/projects/adk-forest-birds-2026',
      model: 'Perch 2.0', nClasses: 38, created: '2026-04-11',
    },
    description: 'Passive acoustic survey of breeding forest birds across 12 recorder sites on the Ridge, Mill Creek and East Bog blocks. AudioMoths set to record 1 min of every 10 from 04:30 to 09:30, mid-April to mid-July.\n\nGoals: (1) naive and model-based occupancy for the 14 target species, (2) check Golden-winged / Cerulean Warbler detections before the report goes to the state agency.\n\nNotes: D06 recorder was swapped on May 28 (gap in effort). Annotation threshold for presence = one confirmed clip in the top 20 of a site × period.',
    sites: SITES, species: SPECIES, weeks: WEEKS, tasks: TASKS,
    totals: { deployments: SITES.length, recordings: SITES.reduce((a, s) => a + s.recordings, 0), clips: SITES.reduce((a, s) => a + s.clips, 0) },
    annotations: { total: totalAnn, yes: TASKS.reduce((a, t) => a + t.yes, 0), no: TASKS.reduce((a, t) => a + t.no, 0), uncertain: TASKS.reduce((a, t) => a + t.uncertain, 0) },
    detected: detected.length, confirmed: SPECIES.filter(s => s.state === 'confirmed').length,
    richness: SITES.map(s => SPECIES.filter(sp => sp.cells[s.index].status === 'confirmed').length),
  };
  window.DATA = DATA;
  window.META = true; // deployment metadata (coordinates) ingested?

  // ---------- helpers
  const nf = n => n.toLocaleString('en-US');
  const hs = (sp, cls = '') => sp.slug ? `<img class="hs ${cls}" src="../headshots/birds/${sp.slug}.jpg" alt="" onerror="this.outerHTML='<div class=&quot;hs none ${cls}&quot;>no<br>photo</div>'">` : `<div class="hs none ${cls}">no<br>photo</div>`;
  const stateChip = s => `<span class="chip ${s}">${{ confirmed: 'confirmed', candidate: 'candidates only', none: 'no detections' }[s]}</span>`;
  const statusChip = s => `<span class="chip ${s}">${{ complete: 'Complete', in_progress: 'In progress', unstarted: 'Unstarted' }[s]}</span>`;
  const sbar = (a, b, c, total) => `<div class="sbar" title="${a} yes · ${b} no · ${c} uncertain"><i class="y" style="width:${100 * a / total}%"></i><i class="n" style="width:${100 * b / total}%"></i><i class="u" style="width:${100 * c / total}%"></i></div>`;

  function sparkline(vals, w = 120, h = 28, color = '#4f5d75') {
    const max = Math.max(1, ...vals), bw = w / vals.length;
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${vals.map((v, i) => `<rect x="${i * bw + 1}" y="${h - 1 - (h - 2) * v / max}" width="${bw - 2}" height="${(h - 2) * v / max + 1}" rx="1.5" fill="${color}" opacity=".85"/>`).join('')}</svg>`;
  }

  function dots(sp) { return `<span style="display:inline-flex;gap:3px;align-items:center">${sp.cells.map(c => `<i class="dot ${c.status}" title="${SITES.find(s => s.id === c.site).name}: ${c.status}"></i>`).join('')}</span>`; }

  // ---------- stylised site map (no tiles offline: terrain is faked; real app would use a tile layer)
  const B = { lat0: 43.85, lat1: 44.02, lon0: -74.40, lon1: -74.13, W: 720, H: 470 };
  const px = s => [(s.lon - B.lon0) / (B.lon1 - B.lon0) * B.W, (B.lat1 - s.lat) / (B.lat1 - B.lat0) * B.H];
  const TERRAIN = `
    <defs><filter id="bl"><feGaussianBlur stdDeviation="22"/></filter><filter id="bl2"><feGaussianBlur stdDeviation="9"/></filter></defs>
    <rect width="${B.W}" height="${B.H}" fill="#e8eee1"/>
    <g filter="url(#bl)"><ellipse cx="170" cy="130" rx="150" ry="90" fill="#b9cda7"/><ellipse cx="520" cy="110" rx="140" ry="80" fill="#c4d4b0"/><ellipse cx="560" cy="360" rx="150" ry="85" fill="#aec59d"/><ellipse cx="190" cy="350" rx="130" ry="70" fill="#cddabb"/></g>
    <g fill="none" stroke="#9fb48d" stroke-width="1" opacity=".55"><ellipse cx="170" cy="130" rx="95" ry="52"/><ellipse cx="170" cy="130" rx="55" ry="28"/><ellipse cx="560" cy="360" rx="100" ry="50"/><ellipse cx="560" cy="360" rx="52" ry="24"/></g>
    <g filter="url(#bl2)"><path d="M60 330 C120 300 190 340 250 380 C300 420 250 450 150 440 C80 430 30 380 60 330Z" fill="#a9c8de"/></g>
    <path d="M270 40 C300 120 330 170 372 238 C410 300 470 320 520 450" fill="none" stroke="#a4c3da" stroke-width="5" stroke-linecap="round"/>
    <path d="M0 292 C140 280 260 250 372 238" fill="none" stroke="#d8d2c0" stroke-width="2.4" stroke-dasharray="1 0"/>
    <g font-size="10" fill="#6c7a6a"><text x="10" y="460">${B.lat0.toFixed(2)}°N</text><text x="10" y="14">${B.lat1.toFixed(2)}°N</text><text x="${B.W - 70}" y="460">${B.lon1.toFixed(2)}°</text></g>
    <g><line x1="14" y1="${B.H - 30}" x2="94" y2="${B.H - 30}" stroke="#3a4a46" stroke-width="2"/><text x="14" y="${B.H - 36}" font-size="10" fill="#3a4a46">5 km</text></g>
    <g transform="translate(${B.W - 34},34)"><path d="M0 -16 L6 6 L0 2 L-6 6Z" fill="#3a4a46"/><text y="20" text-anchor="middle" font-size="10" fill="#3a4a46">N</text></g>`;

  // points: [{site, fill, r, stroke, label, opacity, dim}]
  window.renderMap = function (container, { points, onClick, selected, labels = true, emptyHint }) {
    if (!window.META) {
      container.innerHTML = `<div class="nometa"><div><div style="font-size:30px">🗺️</div><h3>No deployment locations yet</h3><p>${emptyHint || 'Import a deployment metadata file (CSV with deployment name, latitude, longitude, and optionally habitat, recorder, install date) to see recorders, effort and results on a map.'}</p><button class="primary">Import deployment metadata…</button> <button>Enter coordinates manually</button></div></div>`;
      return;
    }
    const pts = points.map(p => {
      const s = SITES.find(x => x.id === p.site), [x, y] = px(s);
      const sel = selected === s.id;
      return `<g data-site="${s.id}"><circle class="pt" cx="${x}" cy="${y}" r="${(p.r || 9) + (sel ? 3 : 0)}" fill="${p.fill}" stroke="${sel ? '#2b3b3a' : p.stroke || '#fff'}" stroke-width="${sel ? 3 : 2}" opacity="${p.opacity ?? 1}"/>${p.inner ? `<text x="${x}" y="${y + 3.5}" text-anchor="middle" font-size="10" font-weight="700" fill="#fff" pointer-events="none">${p.inner}</text>` : ''}${labels ? `<text class="maplabel" x="${x + (p.r || 9) + 5}" y="${y + 3.5}">${p.label ?? s.name}</text>` : ''}<title>${s.name}</title></g>`;
    }).join('');
    container.innerHTML = `<svg viewBox="0 0 ${B.W} ${B.H}">${TERRAIN}${pts}</svg>`;
    if (onClick) container.querySelectorAll('[data-site]').forEach(g => g.addEventListener('click', () => onClick(g.dataset.site)));
  };

  // editable free-form description with autosave indicator
  window.mountDescription = function (container, rows) {
    container.innerHTML = `<textarea class="desc" ${rows ? `rows="${rows}"` : ''} spellcheck="true" placeholder="Describe the project: study design, goals, equipment, notes for collaborators…"></textarea><div class="saved" style="margin-top:4px">Saved to project.dipper</div>`;
    const ta = container.querySelector('textarea'), st = container.querySelector('.saved');
    ta.value = DATA.description;
    const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 4 + 'px'; };
    grow();
    let t;
    ta.addEventListener('input', () => { grow(); DATA.description = ta.value; st.textContent = 'Saving…'; clearTimeout(t); t = setTimeout(() => { st.textContent = 'Saved to project.dipper'; }, 700); });
  };

  window.mockBar = function (rerender) {
    const bar = document.createElement('div');
    bar.id = 'mockbar';
    bar.innerHTML = `<label><input type="checkbox" checked> deployment metadata imported</label><a href="index.html">all variants</a>`;
    bar.querySelector('input').addEventListener('change', e => { window.META = e.target.checked; rerender(); });
    document.body.appendChild(bar);
  };

  Object.assign(window, { nf, hs, stateChip, statusChip, sbar, sparkline, dots, SITES, SPECIES, TASKS, WEEKS });
})();
