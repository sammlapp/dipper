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
  function spectrogram(samples, sampleRate, { nfft, hop }) {
    const H = nfft / 2, W = Math.max(1, Math.floor((samples.length - nfft) / hop) + 1);
    const win = Float32Array.from({ length: nfft }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (nfft - 1)));
    const db = new Float32Array(W * H), re = new Float32Array(nfft), im = new Float32Array(nfft);
    for (let x = 0; x < W; x++) {
      for (let i = 0; i < nfft; i++) { re[i] = samples[x * hop + i] * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k < H; k++) db[(H - 1 - k) * W + x] = 10 * Math.log10(re[k + 1] ** 2 + im[k + 1] ** 2 + 1e-12);
    }
    // Plain dB spectrogram: the top of the range is the 99.9th percentile, shown over a fixed dynamic range.
    const DYNAMIC_RANGE_DB = 50;
    const sorted = Float32Array.from(db).sort();
    const hi = sorted[Math.floor(sorted.length * 0.999)], lo = hi - DYNAMIC_RANGE_DB, L = lut(CMAPS.gray);
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext('2d'), img = g.createImageData(W, H);
    for (let i = 0; i < W * H; i++) {
      const k = Math.round(255 * clamp((db[i] - lo) / (hi - lo), 0, 1)) * 3;
      img.data[i * 4] = L[k]; img.data[i * 4 + 1] = L[k + 1]; img.data[i * 4 + 2] = L[k + 2]; img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return { canvas, pps: sampleRate / hop, height: H, duration: samples.length / sampleRate, fmax: sampleRate / 2 };
  }

  const basename = p => p.split(/[\\/]/).pop();

  function buildDataset({ wav, csvText, audioName }) {
    const { samples, sampleRate } = parseWav(wav);
    const rows = parseCsv(csvText);
    const cols = Object.keys(rows[0] || {});
    const need = ['start_time', 'end_time'];
    const speciesCol = ['species', 'class', 'label'].find(c => cols.includes(c));
    for (const c of need) if (!cols.includes(c)) throw new Error(`Labels CSV has no "${c}" column (columns: ${cols.join(', ')})`);
    if (!speciesCol) throw new Error(`Labels CSV needs a species/class/label column (columns: ${cols.join(', ')})`);
    const scoreCol = ['score', 'confidence', 'conf'].find(c => cols.includes(c)) ?? null;
    const freqCols = ['low_f', 'high_f'].every(c => cols.includes(c)) ? ['low_f', 'high_f']
      : ['low_freq', 'high_freq'].every(c => cols.includes(c)) ? ['low_freq', 'high_freq'] : null;
    // Keep only rows for this recording when the CSV covers several files.
    const mine = cols.includes('file') ? rows.filter(r => basename(r.file) === audioName) : rows;
    if (!mine.length) throw new Error(`No labels in the CSV refer to ${audioName}`);

    const M = spectrogram(samples, sampleRate, { nfft: 512, hop: 128 });
    const names = [...new Set(mine.map(r => r[speciesCol]))];
    const SPECIES = [], SP = {};
    names.forEach((name, i) => {
      let code = alphaCode(name);
      for (let n = 2; SP[code]; n++) code = code.slice(0, 3) + n;
      const sp = { code, name, sci: '', color: PALETTE[i % PALETTE.length] };
      SPECIES.push(sp); SP[code] = sp;
    });
    const codeOf = Object.fromEntries(SPECIES.map(s => [s.name, s.code]));
    const events = mine.map((r, i) => ({
      id: 'r' + (i + 1), sp: codeOf[r[speciesCol]], model_sp: codeOf[r[speciesCol]],
      t0: +r.start_time, t1: +r.end_time,
      f0: freqCols ? +r[freqCols[0]] : null, f1: freqCols ? +r[freqCols[1]] : null,
      conf: scoreCol ? +r[scoreCol] : null, status: 'unlabeled', comment: '',
    })).sort((a, b) => a.t0 - b.t0);
    const scores = events.map(e => e.conf).filter(v => v != null);
    // Scores may be probabilities (0–1) or raw logits; the UI scales bars/thresholds to the observed range.
    const scoreRange = scores.length ? [Math.min(0, ...scores), Math.max(1, Math.ceil(Math.max(...scores)))] : [0, 1];

    const Player = makePlayer(ctx => {
      const buf = ctx.createBuffer(1, samples.length, sampleRate);
      buf.copyToChannel(samples, 0);
      return buf;
    });
    return {
      DURATION: M.duration, FMAX: M.fmax, SPECIES, SP, M, Player, store: createStore(events),
      scoreRange, hasFreq: !!freqCols, audioName, sampleRate,
      model: cols.includes('model') ? mine[0].model : null,
    };
  }

  window.REAL = { buildDataset, alphaCode };
})();
