import { useState, useMemo } from 'react';
import { FormControl, Select, MenuItem, Slider } from '@mui/material';

const INTERNAL = new Set(['id', 'spectrogram_base64', 'audio_base64', 'clip_id', 'frequency_range', 'time_range']);
const LABELS = ['yes', 'no', 'uncertain', 'unlabeled'];
const EMPTY_FILTERS = {
  annotation: { enabled: false, values: [] },
  bounding_box: { enabled: false, value: 'has' },
  numeric_range: { enabled: false, column: null, min: null, max: null },
  categorical: { enabled: false, column: null, values: [] },
};
export const EMPTY_SORT = { column: null, direction: 'desc', random: false, order: null };

const labelOf = (clip, annotationColumn) => clip[annotationColumn] || 'unlabeled';
const hasBox = (clip, annotationColumn) => {
  const v = clip[`${annotationColumn}_start_time`];
  return v !== null && v !== undefined && !Number.isNaN(parseFloat(v));
};

function isActive(f) {
  return (f.annotation.enabled && f.annotation.values.length > 0) || f.bounding_box.enabled
    || (f.numeric_range.enabled && f.numeric_range.column !== null)
    || (f.categorical.enabled && f.categorical.column !== null && f.categorical.values.length > 0);
}

function matches(clip, f, annotationColumn) {
  if (f.annotation.enabled && f.annotation.values.length > 0 && !f.annotation.values.includes(labelOf(clip, annotationColumn))) return false;
  if (f.bounding_box.enabled && hasBox(clip, annotationColumn) !== (f.bounding_box.value === 'has')) return false;
  if (f.numeric_range.enabled && f.numeric_range.column) {
    const v = parseFloat(clip[f.numeric_range.column]);
    if (Number.isNaN(v)) return false;
    if (f.numeric_range.min !== null && v < f.numeric_range.min) return false;
    if (f.numeric_range.max !== null && v > f.numeric_range.max) return false;
  }
  if (f.categorical.enabled && f.categorical.column && f.categorical.values.length > 0) {
    const v = clip[f.categorical.column];
    if (!f.categorical.values.includes(v === null || v === undefined ? '' : String(v))) return false;
  }
  return true;
}

function Histogram({ clips, column, annotationColumn, min, max, range }) {
  const NUM_BINS = 40, W = 214, H = 52;
  const colors = { yes: 'var(--yes)', no: 'var(--no)', uncertain: 'var(--uncertain)', unlabeled: 'var(--unlabeled)' };
  const bins = Array.from({ length: NUM_BINS }, () => ({ yes: 0, no: 0, uncertain: 0, unlabeled: 0 }));
  clips.forEach(clip => {
    const v = parseFloat(clip[column]);
    if (Number.isNaN(v) || max === min) return;
    bins[Math.min(Math.floor(((v - min) / (max - min)) * NUM_BINS), NUM_BINS - 1)][labelOf(clip, annotationColumn)]++;
  });
  const tallest = Math.max(1, ...bins.map(b => LABELS.reduce((n, l) => n + b[l], 0)));
  const toX = (v) => ((v - min) / (max - min || 1)) * W;
  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: 'block' }}>
      {bins.map((bin, i) => {
        let y = H;
        const binMin = min + (i / NUM_BINS) * (max - min), binMax = min + ((i + 1) / NUM_BINS) * (max - min);
        const inRange = binMax >= range[0] && binMin <= range[1];
        return ['unlabeled', 'uncertain', 'no', 'yes'].map(label => {
          const h = (bin[label] / tallest) * H;
          if (h === 0) return null;
          y -= h;
          return <rect key={`${i}-${label}`} x={(i * W) / NUM_BINS} y={y} width={W / NUM_BINS - 0.5} height={h} fill={colors[label]} opacity={inRange ? 1 : 0.25} />;
        });
      })}
      <line x1={toX(range[0])} x2={toX(range[0])} y1={0} y2={H} stroke="rgba(60,120,255,.85)" strokeWidth={1.5} />
      <line x1={toX(range[1])} x2={toX(range[1])} y1={0} y2={H} stroke="rgba(60,120,255,.85)" strokeWidth={1.5} />
    </svg>
  );
}

/**
 * Filter and sort controls. Filtering snapshots the matching clip ids when Apply is pressed (clips
 * stay visible while their labels change); sorting orders the unstratified (plain CSV) view.
 */
function ReviewFilterPanel({ clips, annotationColumn, taskMode, visibleCount, filterActive, onApplyFilters, onClearFilters, sort, onApplySort }) {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [draftSort, setDraftSort] = useState(sort);
  const patch = (key, value) => setFilters(prev => ({ ...prev, [key]: { ...prev[key], ...value } }));

  const columns = useMemo(() => {
    const cols = new Set();
    clips.forEach(clip => Object.keys(clip).forEach(k => { if (!INTERNAL.has(k)) cols.add(k); }));
    return [...cols].sort();
  }, [clips]);
  const numericColumns = useMemo(() => columns.filter(col => {
    const sample = clips.slice(0, 10);
    return sample.filter(c => c[col] !== null && c[col] !== undefined && !Number.isNaN(parseFloat(c[col]))).length > sample.length / 2;
  }), [columns, clips]);
  const bboxPresent = clips.length > 0 && `${annotationColumn}_start_time` in clips[0];

  const numCol = filters.numeric_range.column;
  const bounds = useMemo(() => {
    if (!numCol) return { min: 0, max: 1 };
    const values = clips.map(c => parseFloat(c[numCol])).filter(v => !Number.isNaN(v));
    return values.length ? { min: Math.min(...values), max: Math.max(...values) } : { min: 0, max: 1 };
  }, [numCol, clips]);
  const catCol = filters.categorical.column;
  const catValues = useMemo(() => (catCol ? [...new Set(clips.map(c => String(c[catCol] ?? '')))].sort() : []), [catCol, clips]);
  const range = [filters.numeric_range.min ?? bounds.min, filters.numeric_range.max ?? bounds.max];

  const apply = () => onApplyFilters(isActive(filters) ? new Set(clips.filter(c => matches(c, filters, annotationColumn)).map(c => c.id)) : null);
  const clear = () => { setFilters(EMPTY_FILTERS); onClearFilters(); };

  return (
    <div className="tray-section">
      <div className="filter-group">
        <label className="filter-checkbox">
          <input type="checkbox" checked={filters.annotation.enabled} onChange={(e) => patch('annotation', { enabled: e.target.checked })} />
          Filter by annotation
        </label>
        {filters.annotation.enabled && (
          <FormControl size="small" sx={{ minWidth: 150 }}>
            <Select multiple value={filters.annotation.values} onChange={(e) => patch('annotation', { values: e.target.value })} renderValue={(v) => v.join(', ')}>
              {LABELS.map(l => <MenuItem key={l} value={l}>{l}</MenuItem>)}
            </Select>
          </FormControl>
        )}
      </div>

      {bboxPresent && (
        <div className="filter-group">
          <label className="filter-checkbox">
            <input type="checkbox" checked={filters.bounding_box.enabled} onChange={(e) => patch('bounding_box', { enabled: e.target.checked })} />
            Filter by bounding box
          </label>
          {filters.bounding_box.enabled && (
            <FormControl size="small" sx={{ minWidth: 150 }}>
              <Select value={filters.bounding_box.value} onChange={(e) => patch('bounding_box', { value: e.target.value })}>
                <MenuItem value="has">Has bounding box</MenuItem>
                <MenuItem value="does_not_have">No bounding box</MenuItem>
              </Select>
            </FormControl>
          )}
        </div>
      )}

      {numericColumns.length > 0 && (
        <div className="filter-group">
          <label className="filter-checkbox">
            <input type="checkbox" checked={filters.numeric_range.enabled} onChange={(e) => patch('numeric_range', { enabled: e.target.checked })} />
            Filter by numeric range
          </label>
          {filters.numeric_range.enabled && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <FormControl size="small" sx={{ minWidth: 150 }}>
                <Select value={numCol || ''} displayEmpty onChange={(e) => patch('numeric_range', { column: e.target.value || null, min: null, max: null })}>
                  <MenuItem value=""><em>Select column</em></MenuItem>
                  {numericColumns.map(col => <MenuItem key={col} value={col}>{col}</MenuItem>)}
                </Select>
              </FormControl>
              {numCol && (
                <>
                  <Histogram clips={clips} column={numCol} annotationColumn={annotationColumn} min={bounds.min} max={bounds.max} range={range} />
                  <Slider size="small" min={bounds.min} max={bounds.max} step={(bounds.max - bounds.min) / 200 || 0.01} value={range} disableSwap sx={{ mx: 0.5, width: 'calc(100% - 8px)' }}
                    onChange={(_, v) => patch('numeric_range', { min: v[0], max: v[1] })} />
                  <small>{range[0].toFixed(3)} – {range[1].toFixed(3)}</small>
                </>
              )}
            </div>
          )}
        </div>
      )}

      <div className="filter-group">
        <label className="filter-checkbox">
          <input type="checkbox" checked={filters.categorical.enabled} onChange={(e) => patch('categorical', { enabled: e.target.checked })} />
          Filter by column values
        </label>
        {filters.categorical.enabled && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <FormControl size="small" sx={{ minWidth: 150 }}>
              <Select value={catCol || ''} displayEmpty onChange={(e) => patch('categorical', { column: e.target.value || null, values: [] })}>
                <MenuItem value=""><em>Select column</em></MenuItem>
                {columns.map(col => <MenuItem key={col} value={col}>{col}</MenuItem>)}
              </Select>
            </FormControl>
            {catCol && (
              <FormControl size="small" sx={{ minWidth: 150 }}>
                <Select multiple value={filters.categorical.values} displayEmpty renderValue={(v) => v.join(', ')} onChange={(e) => patch('categorical', { values: e.target.value })}>
                  {catValues.map(v => <MenuItem key={v} value={v}>{v === '' ? '(empty)' : v}</MenuItem>)}
                </Select>
              </FormControl>
            )}
          </div>
        )}
      </div>

      <div className="filter-actions">
        <button onClick={apply} className="apply-filters-button">{filterActive ? 'Refresh filters' : 'Apply filters'}</button>
        <button onClick={clear} className="clear-filters-button">Clear all</button>
      </div>
      <div className="filter-status"><small>Showing {visibleCount} of {clips.length} clips</small></div>

      {!taskMode && (
        <div className="filter-group" style={{ marginTop: 24 }}>
          <label className="filter-checkbox"><b>Sort clips</b></label>
          <FormControl size="small" sx={{ minWidth: 150 }}>
            <Select value={draftSort.random ? '__random__' : (draftSort.column || '')} displayEmpty
              onChange={(e) => setDraftSort(e.target.value === '__random__' ? { ...EMPTY_SORT, random: true } : { ...draftSort, random: false, column: e.target.value || null })}>
              <MenuItem value=""><em>File order</em></MenuItem>
              <MenuItem value="__random__">Random</MenuItem>
              {columns.map(col => <MenuItem key={col} value={col}>{col}</MenuItem>)}
            </Select>
          </FormControl>
          {draftSort.column && (
            <FormControl size="small" sx={{ minWidth: 150, ml: 1 }}>
              <Select value={draftSort.direction} onChange={(e) => setDraftSort({ ...draftSort, direction: e.target.value })}>
                <MenuItem value="desc">Descending</MenuItem>
                <MenuItem value="asc">Ascending</MenuItem>
              </Select>
            </FormControl>
          )}
          <div className="filter-actions"><button onClick={() => onApplySort(draftSort)} className="apply-filters-button">Apply sort</button></div>
        </div>
      )}
    </div>
  );
}

export default ReviewFilterPanel;
