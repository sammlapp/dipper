import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Modal, Box, IconButton, Slider } from '@mui/material';
import { Close as CloseIcon, Refresh as RefreshIcon } from '@mui/icons-material';
import AnnotationCard from './AnnotationCard';

const NUM_BINS = 40;
const SAMPLE_SIZE = 4; // one row of four, so the panel fits without scrolling
const WIDTH = 960, HEIGHT = 230;
const MARGIN = { top: 10, right: 12, bottom: 26, left: 46 };
const CHART_W = WIDTH - MARGIN.left - MARGIN.right;
const CHART_H = HEIGHT - MARGIN.top - MARGIN.bottom;

// Stacked bottom to top
const CATEGORIES = [
  { key: 'yes', label: 'Yes', color: 'var(--rv-yes)' },
  { key: 'uncertain', label: 'Uncertain', color: 'var(--rv-unc)' },
  { key: 'no', label: 'No', color: 'var(--rv-no)' },
  { key: 'unlabeled', label: 'Unlabeled', color: 'var(--rv-unl)' },
];

const categoryOf = (clip, annotationColumn) => {
  const label = clip[annotationColumn];
  return label === 'yes' || label === 'no' || label === 'uncertain' ? label : 'unlabeled';
};
const scoreOf = (clip, scoreColumn) => {
  const value = parseFloat(clip[scoreColumn]);
  return Number.isFinite(value) ? value : null;
};
const formatScore = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toFixed(3));

function niceTicks(max, count = 4) {
  if (max <= 0) return [0];
  const rough = max / count;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(m => m * magnitude).find(s => s >= rough);
  const ticks = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(v);
  return ticks;
}

/**
 * Score histogram with a clip sampler. Select a score range by clicking a bar (one bin), dragging
 * across bars (several bins) or moving the slider; a random sample of clips in that range is shown
 * below, and the refresh button draws a new sample.
 *
 * clips: the loaded clips (live, so colors follow labeling). renderClips(ids) resolves to a Map of
 * clip id -> rendered {spectrogram_base64, audio_base64, frequency_range, time_range}.
 */
function ScoreHistogram({ open, onClose, clips, dataKey, annotationColumn, scoreColumn, renderClips, onLabel, onOpenFocus, cardProps }) {
  const [range, setRange] = useState(null); // [low, high] or null for all scores
  const [drag, setDrag] = useState(null); // {from, to} bin indexes while dragging
  const [visible, setVisible] = useState({ yes: true, uncertain: true, no: true, unlabeled: true });
  const [logScale, setLogScale] = useState(false);
  const [seed, setSeed] = useState(0);
  const [sampleIds, setSampleIds] = useState([]);
  const [shown, setShown] = useState({ ids: [], data: new Map() });
  const svgRef = useRef(null);
  const clipsRef = useRef(clips);
  clipsRef.current = clips;

  const stats = useMemo(() => {
    const scores = clips.map(clip => scoreOf(clip, scoreColumn)).filter(v => v !== null);
    if (scores.length === 0) return null;
    return { min: Math.min(...scores), max: Math.max(...scores), count: scores.length };
  }, [clips, scoreColumn]);

  useEffect(() => { setRange(null); }, [dataKey, scoreColumn]);

  const [low, high] = range || (stats ? [stats.min, stats.max] : [0, 0]);
  const binWidth = stats ? (stats.max - stats.min) / NUM_BINS : 0;

  const bins = useMemo(() => {
    if (!stats) return [];
    const result = Array.from({ length: NUM_BINS }, (_, i) => ({
      start: stats.min + i * binWidth, end: stats.min + (i + 1) * binWidth, yes: 0, no: 0, uncertain: 0, unlabeled: 0,
    }));
    clips.forEach(clip => {
      const score = scoreOf(clip, scoreColumn);
      if (score === null) return;
      const index = binWidth === 0 ? 0 : Math.min(NUM_BINS - 1, Math.max(0, Math.floor((score - stats.min) / binWidth)));
      result[index][categoryOf(clip, annotationColumn)]++;
    });
    return result;
  }, [clips, stats, binWidth, scoreColumn, annotationColumn]);

  const scale = (n) => (logScale ? Math.log1p(n) : n);
  const totals = bins.map(bin => CATEGORIES.reduce((sum, c) => sum + (visible[c.key] ? bin[c.key] : 0), 0));
  const tallest = Math.max(1, ...totals.map(scale));
  const ticks = niceTicks(logScale ? Math.expm1(tallest) : tallest);
  const barW = CHART_W / NUM_BINS;
  const yOf = (n) => MARGIN.top + CHART_H - (scale(n) / tallest) * CHART_H;

  // Clips in the selected range (by label category) and their label counts
  const inRange = useMemo(() => {
    const counts = { yes: 0, no: 0, uncertain: 0, unlabeled: 0 };
    const ids = [];
    clips.forEach(clip => {
      const score = scoreOf(clip, scoreColumn);
      if (score === null || score < low || score > high) return;
      const category = categoryOf(clip, annotationColumn);
      counts[category]++;
      if (visible[category]) ids.push(clip.id);
    });
    return { counts, ids, total: counts.yes + counts.no + counts.uncertain + counts.unlabeled };
  }, [clips, scoreColumn, annotationColumn, low, high, visible]);

  // Draw a new random sample when the range, the visible labels or the refresh button change
  // (debounced so dragging the slider doesn't fetch on every step)
  const inRangeIdsRef = useRef(inRange.ids);
  inRangeIdsRef.current = inRange.ids;
  useEffect(() => {
    if (!open) return undefined;
    const timer = setTimeout(() => {
      const pool = [...inRangeIdsRef.current];
      const count = Math.min(SAMPLE_SIZE, pool.length);
      for (let i = 0; i < count; i++) { // partial Fisher-Yates
        const j = i + Math.floor(Math.random() * (pool.length - i));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      setSampleIds(pool.slice(0, count));
    }, 200);
    return () => clearTimeout(timer);
  }, [open, low, high, visible, seed, dataKey]);

  // Keep the old sample on screen until the new one has rendered
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    (async () => {
      const data = sampleIds.length > 0 ? await renderClips(sampleIds) : new Map();
      if (!cancelled) setShown({ ids: sampleIds, data });
    })();
    return () => { cancelled = true; };
  }, [open, sampleIds, renderClips]);

  const clipById = useMemo(() => new Map(clips.map(clip => [clip.id, clip])), [clips]);
  const loadingSample = shown.ids !== sampleIds;

  // ---- selecting bins by pointer
  const binAt = useCallback((event) => {
    const rect = svgRef.current.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * WIDTH - MARGIN.left;
    return Math.min(NUM_BINS - 1, Math.max(0, Math.floor(x / barW)));
  }, []);

  const onPointerDown = (event) => {
    if (!stats) return;
    svgRef.current.setPointerCapture(event.pointerId);
    const index = binAt(event);
    setDrag({ from: index, to: index });
  };
  const onPointerMove = (event) => { if (drag) setDrag({ ...drag, to: binAt(event) }); };
  const onPointerUp = () => {
    if (!drag) return;
    const first = Math.min(drag.from, drag.to), last = Math.max(drag.from, drag.to);
    setRange([bins[first].start, bins[last].end]);
    setDrag(null);
  };

  const selected = (bin, i) => {
    if (drag) return i >= Math.min(drag.from, drag.to) && i <= Math.max(drag.from, drag.to);
    return (bin.end > low && bin.start < high) || (binWidth === 0 && i === 0);
  };

  const body = !stats ? (
    <p>No numeric “{scoreColumn}” column in this review set, so there are no scores to plot.</p>
  ) : (
    <>
      <div className="rv-hist-legend">
        {CATEGORIES.map(c => (
          <label key={c.key}>
            <input type="checkbox" checked={visible[c.key]} onChange={(e) => setVisible(prev => ({ ...prev, [c.key]: e.target.checked }))} />
            <i style={{ background: c.color }} />{c.label}
          </label>
        ))}
        <label className="log"><input type="checkbox" checked={logScale} onChange={(e) => setLogScale(e.target.checked)} />Log counts</label>
      </div>

      <svg
        ref={svgRef} className="rv-hist" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`Histogram of ${scoreColumn}`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => setDrag(null)}
        onDoubleClick={() => { setDrag(null); setRange(null); }}
      >
        {ticks.map(tick => (
          <g key={tick}>
            <line x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={yOf(tick)} y2={yOf(tick)} className="grid" />
            <text x={MARGIN.left - 6} y={yOf(tick) + 3.5} textAnchor="end" className="tick">{tick}</text>
          </g>
        ))}
        {bins.map((bin, i) => {
          let y = MARGIN.top + CHART_H;
          const on = selected(bin, i);
          return (
            <g key={i} opacity={on ? 1 : 0.3}>
              <rect x={MARGIN.left + i * barW} y={MARGIN.top} width={barW} height={CHART_H} fill="transparent">
                <title>{`${formatScore(bin.start)} – ${formatScore(bin.end)}: ${totals[i]} clips`}</title>
              </rect>
              {CATEGORIES.map(c => {
                const count = visible[c.key] ? bin[c.key] : 0;
                if (count === 0) return null;
                // Stack heights share the (possibly log) scale of the bin total
                const h = totals[i] === 0 ? 0 : (scale(totals[i]) / tallest) * CHART_H * (count / totals[i]);
                y -= h;
                return <rect key={c.key} x={MARGIN.left + i * barW + 0.5} y={y} width={barW - 1} height={h} fill={c.color} pointerEvents="none" />;
              })}
            </g>
          );
        })}
        {Array.from({ length: 6 }, (_, i) => stats.min + (i / 5) * (stats.max - stats.min)).map((v, i) => (
          <text key={i} x={MARGIN.left + (i / 5) * CHART_W} y={HEIGHT - 8} textAnchor={i === 0 ? 'start' : i === 5 ? 'end' : 'middle'} className="tick">{formatScore(v)}</text>
        ))}
      </svg>

      <div className="rv-hist-slider">
        <Slider
          size="small" value={[low, high]} min={stats.min} max={stats.max} step={(stats.max - stats.min) / 500 || 0.001}
          disableSwap valueLabelDisplay="auto" valueLabelFormat={formatScore}
          onChange={(_, v) => setRange(v)}
        />
      </div>

      <div className="rv-hist-summary">
        <span><b>{inRange.total}</b> clips with {scoreColumn} {formatScore(low)} – {formatScore(high)}</span>
        <span className="counts">
          {CATEGORIES.map(c => <span key={c.key}><i style={{ background: c.color }} />{inRange.counts[c.key]} {c.label.toLowerCase()}</span>)}
        </span>
        {range && <button onClick={() => setRange(null)}>All scores</button>}
      </div>

      <div className="rv-hist-sample-head">
        <h4>Random clips in this range</h4>
        <button onClick={() => setSeed(s => s + 1)} title="Draw new random clips" disabled={inRange.ids.length === 0}><RefreshIcon fontSize="small" />Refresh</button>
        {loadingSample && <span className="muted">Loading…</span>}
      </div>
      {shown.ids.length === 0 && !loadingSample ? (
        <div className="rv-empty">No clips in this range{Object.values(visible).every(Boolean) ? '' : ' with the selected labels'}.</div>
      ) : (
        <div className="rv-popup-grid">
          {shown.ids.map(id => {
            const clip = clipById.get(id);
            if (!clip) return null;
            const data = shown.data.get(id) || {};
            return (
              <AnnotationCard
                key={id}
                clipData={{ ...clip, spectrogram_base64: data.spectrogram_base64, audio_base64: data.audio_base64, frequency_range: data.frequency_range, time_range: data.time_range }}
                annotationColumn={annotationColumn}
                score={scoreOf(clip, scoreColumn)}
                showFileName
                showBinaryControls
                onAnnotationChange={(label) => onLabel([id], label || '')}
                onOpenFocus={onOpenFocus ? () => onOpenFocus(id) : undefined}
                {...cardProps}
              />
            );
          })}
        </div>
      )}
    </>
  );

  return (
    <Modal open={open} onClose={onClose}>
      <Box className="rv-root rv-hist-panel" sx={{ outline: 'none' }}>
        <div className="rv-hist-head">
          <h3>Score histogram</h3>
          <span className="muted">Click a bar to select its range; drag across bars for several; double-click to reset.</span>
          <IconButton onClick={onClose} size="small"><CloseIcon /></IconButton>
        </div>
        {body}
      </Box>
    </Modal>
  );
}

export default ScoreHistogram;
