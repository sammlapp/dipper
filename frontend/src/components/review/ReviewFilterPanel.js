import { useState, useMemo } from 'react';
import { FormControl, Select, MenuItem, Slider, Switch } from '@mui/material';
import { SettingsSection } from './SettingControls';

const INTERNAL = new Set(['id', 'spectrogram_base64', 'audio_base64', 'clip_id', 'frequency_range', 'time_range']);
const LABELS = ['yes', 'no', 'uncertain', 'unlabeled'];
const EMPTY_FILTERS = {
  annotation: { enabled: false, values: [] },
  numeric_range: { enabled: false, column: null, min: null, max: null },
  categorical: { enabled: false, column: null, values: [] },
};
export const EMPTY_SORT = { column: null, direction: 'desc', random: false, order: null };

const labelOf = (clip, annotationColumn) => clip[annotationColumn] || 'unlabeled';
function isActive(f) {
  return (f.annotation.enabled && f.annotation.values.length > 0)
    || (f.numeric_range.enabled && f.numeric_range.column !== null)
    || (f.categorical.enabled && f.categorical.column !== null && f.categorical.values.length > 0);
}

function matches(clip, f, annotationColumn) {
  if (f.annotation.enabled && f.annotation.values.length > 0 && !f.annotation.values.includes(labelOf(clip, annotationColumn))) return false;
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

  const select = (props, children) => <FormControl size="small" className="rv-select"><Select {...props}>{children}</Select></FormControl>;
  const colOptions = (cols) => [<MenuItem key="" value=""><em>Select column</em></MenuItem>, ...cols.map(col => <MenuItem key={col} value={col}>{col}</MenuItem>)];

  return (
    <div className="rv-settings">
      <SettingsSection title="Filter">
        <div className="rv-row">
          <div className="rv-row-head">
            <span className="rv-row-label">By annotation</span>
            <Switch size="small" checked={filters.annotation.enabled} onChange={(e) => patch('annotation', { enabled: e.target.checked })} />
          </div>
          {filters.annotation.enabled && (
            <div className="rv-row-body">
              {select({ multiple: true, displayEmpty: true, value: filters.annotation.values, onChange: (e) => patch('annotation', { values: e.target.value }),
                renderValue: (v) => (v.length ? v.join(', ') : 'Any label') }, LABELS.map(l => <MenuItem key={l} value={l}>{l}</MenuItem>))}
            </div>
          )}
        </div>

        {numericColumns.length > 0 && (
          <div className="rv-row">
            <div className="rv-row-head">
              <span className="rv-row-label">By numeric range</span>
              <Switch size="small" checked={filters.numeric_range.enabled} onChange={(e) => patch('numeric_range', { enabled: e.target.checked })} />
            </div>
            {filters.numeric_range.enabled && (
              <div className="rv-row-body">
                {select({ value: numCol || '', displayEmpty: true, onChange: (e) => patch('numeric_range', { column: e.target.value || null, min: null, max: null }) }, colOptions(numericColumns))}
                {numCol && (
                  <>
                    <Histogram clips={clips} column={numCol} annotationColumn={annotationColumn} min={bounds.min} max={bounds.max} range={range} />
                    <Slider size="small" className="rv-slider" min={bounds.min} max={bounds.max} step={(bounds.max - bounds.min) / 200 || 0.01} value={range} disableSwap
                      onChange={(_, v) => patch('numeric_range', { min: v[0], max: v[1] })} />
                    <div className="rv-hint">{range[0].toFixed(3)} to {range[1].toFixed(3)}</div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <div className="rv-row">
          <div className="rv-row-head">
            <span className="rv-row-label">By column values</span>
            <Switch size="small" checked={filters.categorical.enabled} onChange={(e) => patch('categorical', { enabled: e.target.checked })} />
          </div>
          {filters.categorical.enabled && (
            <div className="rv-row-body">
              {select({ value: catCol || '', displayEmpty: true, onChange: (e) => patch('categorical', { column: e.target.value || null, values: [] }) }, colOptions(columns))}
              {catCol && select({ multiple: true, displayEmpty: true, value: filters.categorical.values, onChange: (e) => patch('categorical', { values: e.target.value }),
                renderValue: (v) => (v.length ? v.join(', ') : 'Any value') }, catValues.map(v => <MenuItem key={v} value={v}>{v === '' ? '(empty)' : v}</MenuItem>))}
            </div>
          )}
        </div>

        <div className="rv-row">
          <div className="rv-row-head">
            <span className="rv-count">Showing {visibleCount} of {clips.length} clips</span>
            <span className="rv-actions">
              <button type="button" onClick={clear}>Clear all</button>
              <button type="button" className="rv-primary" onClick={apply}>{filterActive ? 'Refresh filters' : 'Apply filters'}</button>
            </span>
          </div>
          <div className="rv-hint">Filtering keeps the matching clips visible while their labels change, until you refresh.</div>
        </div>
      </SettingsSection>

      {!taskMode && (
        <SettingsSection title="Sort">
          <div className="rv-row">
            <div className="rv-row-head">
              <span className="rv-row-label">Order by</span>
              {select({ value: draftSort.random ? '__random__' : (draftSort.column || ''), displayEmpty: true,
                onChange: (e) => setDraftSort(e.target.value === '__random__' ? { ...EMPTY_SORT, random: true } : { ...draftSort, random: false, column: e.target.value || null }) }, [
                <MenuItem key="" value=""><em>File order</em></MenuItem>,
                <MenuItem key="__random__" value="__random__">Random</MenuItem>,
                ...columns.map(col => <MenuItem key={col} value={col}>{col}</MenuItem>),
              ])}
            </div>
          </div>
          {draftSort.column && (
            <div className="rv-row">
              <div className="rv-row-head">
                <span className="rv-row-label">Direction</span>
                {select({ value: draftSort.direction, onChange: (e) => setDraftSort({ ...draftSort, direction: e.target.value }) }, [
                  <MenuItem key="desc" value="desc">Descending</MenuItem>,
                  <MenuItem key="asc" value="asc">Ascending</MenuItem>,
                ])}
              </div>
            </div>
          )}
          <div className="rv-row">
            <div className="rv-row-head">
              <span />
              <button type="button" className="rv-primary" onClick={() => onApplySort(draftSort)}>Apply sort</button>
            </div>
          </div>
        </SettingsSection>
      )}
    </div>
  );
}

export default ReviewFilterPanel;
