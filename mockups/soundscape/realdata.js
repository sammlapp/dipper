// Build a review dataset from a real recording (WAV) and an SED labels CSV.
// Produces the same shape the mockup pages use with the synthetic data:
// { DURATION, FMAX, SPECIES, SP, M, Player, store, scoreRange, hasFreq, audioName, model }.
(function () {
  const { clamp, makePlayer, createStore, CMAPS, lut } = SED;

  const PALETTE = ['#e4572e', '#3a86ff', '#f4a300', '#9b5de5', '#00a896', '#8d6e63', '#6a994e', '#f15bb5',
    '#ff7f11', '#0077b6', '#c1121f', '#5e60ce', '#2b9348', '#b5179e', '#606c38', '#bc6c25'];

  // ---- WAV (PCM 16/24/32-bit int or 32-bit float), mixed down to mono
  function parseWav(ab) {
    const dv = new DataView(ab);
    const tag = o => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
    if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF/WAVE file');
    let fmt = null, data = null;
    for (let o = 12; o + 8 <= dv.byteLength;) {
      const id = tag(o), size = dv.getUint32(o + 4, true);
      if (id === 'fmt ') {
        fmt = { format: dv.getUint16(o + 8, true), channels: dv.getUint16(o + 10, true), sampleRate: dv.getUint32(o + 12, true), bits: dv.getUint16(o + 22, true) };
        // WAVE_FORMAT_EXTENSIBLE: the real format code is the first two bytes of the SubFormat GUID
        if (fmt.format === 0xfffe && size >= 40) fmt.format = dv.getUint16(o + 8 + 24, true);
      }
      else if (id === 'data') data = { offset: o + 8, size: Math.min(size, dv.byteLength - o - 8) };
      o += 8 + size + (size & 1);
    }
    if (!fmt || !data) throw new Error('WAV is missing its fmt or data chunk');
    const { format, channels, sampleRate, bits } = fmt;
    if (format !== 1 && format !== 3) throw new Error(`Unsupported WAV format code ${format} (PCM or IEEE float only)`);
    const isFloat = format === 3;
    const bps = bits / 8, frames = Math.floor(data.size / (bps * channels)), out = new Float32Array(frames);
    const read = {
      16: o => dv.getInt16(o, true) / 32768,
      24: o => ((dv.getUint8(o) | dv.getUint8(o + 1) << 8 | dv.getInt8(o + 2) << 16)) / 8388608,
      32: o => isFloat ? dv.getFloat32(o, true) : dv.getInt32(o, true) / 2147483648,
    }[bits];
    if (!read) throw new Error(`Unsupported bit depth ${bits}`);
    for (let i = 0; i < frames; i++) {
      let v = 0;
      for (let c = 0; c < channels; c++) v += read(data.offset + (i * channels + c) * bps);
      out[i] = v / channels;
    }
    return { samples: out, sampleRate };
  }

  // ---- CSV with optional quoted fields
  function parseCsv(text) {
    const rows = []; let row = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); field = ''; if (row.some(f => f !== '')) rows.push(row); row = []; }
      else field += c;
    }
    row.push(field); if (row.some(f => f !== '')) rows.push(row);
    const header = rows.shift().map(h => h.trim().toLowerCase());
    return rows.map(r => Object.fromEntries(header.map((h, i) => [h, r[i]])));
  }

  // Four-letter alpha codes following the AOU rules (Red-eyed Vireo -> REVI, Black-and-white Warbler -> BAWW).
  function alphaCode(name) {
    const w = name.toUpperCase().replace(/[^A-Z\s-]/g, '').split(/[\s-]+/).filter(Boolean);
    if (w.length === 1) return w[0].slice(0, 4);
    if (w.length === 2) return w[0].slice(0, 2) + w[1].slice(0, 2);
    if (w.length === 3) return w[0][0] + w[1][0] + w[2].slice(0, 2);
    return w.slice(0, 4).map(x => x[0]).join('');
  }

  // ---- STFT spectrogram -> canvas
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
  }
  // Periodic Tukey window (scipy.signal.get_window(('tukey', alpha), n), the scipy.signal.spectrogram default)
  function tukeyWindow(n, alpha) {
    return Float32Array.from({ length: n }, (_, i) => {
      const x = i / n;   // periodic: a symmetric window of n + 1 points without its last point
      if (x < alpha / 2) return 0.5 * (1 + Math.cos(2 * Math.PI / alpha * (x - alpha / 2)));
      if (x > 1 - alpha / 2) return 0.5 * (1 + Math.cos(2 * Math.PI / alpha * (x - 1 + alpha / 2)));
      return 1;
    });
  }

  // Power spectrogram in dB, computed like the Dipper backend's /clip endpoint (scipy.signal.spectrogram
  // defaults: Tukey(0.25) window, per-frame mean removal, one-sided PSD density scaling; 50% overlap),
  // so the same dB range looks the same in both. Long recordings use a larger hop so the image stays
  // within maxWidth columns (browsers cap canvas width at ~65k px; a 5-minute 32 kHz file at hop 256 is 37k).
  // Rows run from the highest frequency bin (top) down to the first bin above DC.
  function stft(samples, sampleRate, { nfft, maxWidth }) {
    const hop = Math.max(nfft / 2, Math.ceil((samples.length - nfft) / (maxWidth - 1)));
    const H = nfft / 2, W = Math.max(1, Math.floor((samples.length - nfft) / hop) + 1);
    const win = tukeyWindow(nfft, 0.25);
    const scale = 1 / (sampleRate * win.reduce((a, w) => a + w * w, 0));
    const db = new Float32Array(W * H), re = new Float32Array(nfft), im = new Float32Array(nfft);
    for (let x = 0; x < W; x++) {
      const o = x * hop;
      let mean = 0;
      for (let i = 0; i < nfft; i++) mean += samples[o + i];
      mean /= nfft;
      for (let i = 0; i < nfft; i++) { re[i] = (samples[o + i] - mean) * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 1; k <= H; k++) {
        const onesided = k < H ? 2 : 1;   // the Nyquist bin has no negative-frequency twin
        db[(H - k) * W + x] = 10 * Math.log10(onesided * scale * (re[k] ** 2 + im[k] ** 2) + 1e-30);
      }
    }
    return { db, W, H, pps: sampleRate / hop };
  }

  // dB values -> greyscale image, with dbRange = [lo, hi] mapped to the ends of the colormap
  function colorize({ db, W, H }, [lo, hi], canvas) {
    const L = lut(CMAPS.gray);
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext('2d'), img = g.createImageData(W, H), px = img.data;
    for (let i = 0; i < W * H; i++) {
      const k = Math.round(255 * clamp((db[i] - lo) / (hi - lo), 0, 1)) * 3;
      px[i * 4] = L[k]; px[i * 4 + 1] = L[k + 1]; px[i * 4 + 2] = L[k + 2]; px[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }

  // ---- Labels CSV -> one entry per recording (the `file` column). Parsed once; each recording keeps
  // its own event store so review work survives moving between files.
  function parseLabels(csvText) {
    const rows = parseCsv(csvText);
    if (!rows.length) throw new Error('The labels CSV has no rows');
    const cols = Object.keys(rows[0]);
    for (const c of ['file', 'start_time', 'end_time'])
      if (!cols.includes(c)) throw new Error(`Labels CSV has no "${c}" column (columns: ${cols.join(', ')})`);
    const speciesCol = ['species', 'class', 'label'].find(c => cols.includes(c));
    if (!speciesCol) throw new Error(`Labels CSV needs a species/class/label column (columns: ${cols.join(', ')})`);
    const scoreCol = ['score', 'confidence', 'conf'].find(c => cols.includes(c)) ?? null;
    const freqCols = ['low_f', 'high_f'].every(c => cols.includes(c)) ? ['low_f', 'high_f']
      : ['low_freq', 'high_freq'].every(c => cols.includes(c)) ? ['low_freq', 'high_freq'] : null;

    // One species catalogue for the whole CSV, so codes and thresholds carry across recordings.
    const SPECIES = [], SP = {}, codeOf = {};
    for (const name of [...new Set(rows.map(r => r[speciesCol]))].sort()) {
      let code = alphaCode(name);
      for (let n = 2; SP[code]; n++) code = code.slice(0, 3) + n;
      const sp = { code, name, sci: '', color: PALETTE[0] };
      SPECIES.push(sp); SP[code] = sp; codeOf[name] = code;
    }

    const byFile = new Map();
    rows.forEach((r, i) => {
      if (!byFile.has(r.file)) byFile.set(r.file, []);
      byFile.get(r.file).push({
        id: 'r' + (i + 1), sp: codeOf[r[speciesCol]], model_sp: codeOf[r[speciesCol]],
        t0: +r.start_time, t1: +r.end_time,
        f0: freqCols ? +r[freqCols[0]] : null, f1: freqCols ? +r[freqCols[1]] : null,
        conf: scoreCol ? +r[scoreCol] : null, status: 'unlabeled', comment: '',
      });
    });
    const paths = [...byFile.keys()].sort();
    // Display names: the part of each path after the directory shared by all of them
    // (recordings are often all called e.g. 20200425_114000_0s-300s.wav in different folders).
    const dirs = paths.map(p => p.split(/[\\/]/).slice(0, -1));
    let common = 0;
    while (dirs.every(d => d.length > common && d[common] === dirs[0][common])) common++;
    const files = paths.map(path => ({
      path, name: path.split(/[\\/]/).slice(common).join('/'), store: createStore(byFile.get(path)),
    }));

    // Scores may be probabilities (0–1) or raw logits; the UI scales bars/thresholds to the observed range.
    // (reduce, not Math.min(...scores): a CSV can hold more rows than a call can take arguments)
    const scores = scoreCol ? rows.map(r => +r[scoreCol]) : [];
    const scoreRange = scores.length
      ? [scores.reduce((m, v) => Math.min(m, v), 0), Math.ceil(scores.reduce((m, v) => Math.max(m, v), 1))] : [0, 1];
    return {
      files, SPECIES, SP, scoreRange, hasFreq: !!freqCols,
      model: cols.includes('model') ? rows[0].model : null,
    };
  }

  // ---- One recording of a parsed labels CSV, ready for the review UI
  // specSettings: { windowSize, dbRange } (see setSpectrogram below)
  function buildRecording(labels, entry, wav, specSettings) {
    const { samples, sampleRate } = parseWav(wav);
    // M is what the UI draws from (common.js drawCrop). setSpectrogram updates it in place: a new window
    // size recomputes the STFT, a new dB range only recolours the cached dB values.
    const M = { canvas: document.createElement('canvas'), pps: 0, height: 0, duration: samples.length / sampleRate, fmax: sampleRate / 2 };
    let spec = null, windowSize = null;
    function setSpectrogram({ windowSize: n, dbRange }) {
      if (n !== windowSize) { spec = stft(samples, sampleRate, { nfft: n, maxWidth: 32768 }); windowSize = n; }
      colorize(spec, dbRange, M.canvas);
      M.pps = spec.pps; M.height = spec.H;
    }
    setSpectrogram(specSettings);
    // Colours are reassigned per recording (in order of first detection) so the species
    // present in this file stay distinguishable, whatever their number across the whole CSV.
    const present = [...new Set(entry.store.byTime().map(e => e.sp))];
    present.forEach((code, i) => { labels.SP[code].color = PALETTE[i % PALETTE.length]; });

    const Player = makePlayer(ctx => {
      const buf = ctx.createBuffer(1, samples.length, sampleRate);
      buf.copyToChannel(samples, 0);
      return buf;
    });
    return {
      DURATION: M.duration, FMAX: M.fmax, SPECIES: labels.SPECIES, SP: labels.SP, M, setSpectrogram, Player, store: entry.store,
      scoreRange: labels.scoreRange, hasFreq: labels.hasFreq, audioName: entry.name, sampleRate, model: labels.model,
    };
  }

  window.REAL = { parseLabels, buildRecording, alphaCode };
})();
