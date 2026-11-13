import { useEffect, useRef } from 'react';
import { COLORMAP_LABELS } from '../../utils/spectrogramTiles';
import { DEFAULT_REVIEW_SETTINGS } from '../../utils/reviewSettings';

export const WINDOW_SIZES = [256, 512, 1024, 2048];
// The range the grid view's dB slider offers, so both views can show the same settings
const DB_LIMITS = [-120, 0];
const MIN_DB_SPAN = 5;

/** Window size, dB range and colormap: the settings of the grid view, shared with it. */
export default function SpectrogramSettings({ settings, sampleRate, anchor, onChange, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const onDown = (e) => { if (!ref.current.contains(e.target) && !anchor.contains(e.target)) onClose(); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [anchor, onClose]);

  const { windowSize, dbRange: [lo, hi], colormap } = settings;
  const rect = anchor.getBoundingClientRect();
  const binHz = sampleRate / windowSize, frameMs = (windowSize / sampleRate) * 1000;
  const [MIN, MAX] = DB_LIMITS;
  // Each slider pushes the other along to keep the range at least MIN_DB_SPAN wide
  const setFloor = (v) => {
    const floor = Math.min(v, MAX - MIN_DB_SPAN);
    onChange({ ...settings, dbRange: [floor, Math.max(hi, floor + MIN_DB_SPAN)] });
  };
  const setCeiling = (v) => {
    const ceiling = Math.max(v, MIN + MIN_DB_SPAN);
    onChange({ ...settings, dbRange: [Math.min(lo, ceiling - MIN_DB_SPAN), ceiling] });
  };

  return (
    <div ref={ref} className="sc-pop sc-open sc-specset" style={{ left: Math.max(8, Math.min(rect.left, window.innerWidth - 336)), top: rect.bottom + 6 }}>
      <h4>Spectrogram <button className="sc-x" onClick={onClose}>✕</button></h4>
      <div className="sc-srow"><span>Window size</span>
        <span className="sc-segctl">{WINDOW_SIZES.map(n => (
          <button key={n} className={n === windowSize ? 'sc-on' : ''} onClick={() => onChange({ ...settings, windowSize: n })}>{n}</button>
        ))}</span>
      </div>
      <div className="sc-hint">{windowSize} samples = {frameMs.toFixed(1)} ms per frame, {binHz.toFixed(1)} Hz per frequency bin at {(sampleRate / 1000).toFixed(sampleRate % 1000 ? 2 : 0)} kHz.
        Smaller windows sharpen timing; larger windows sharpen pitch.</div>
      <div className="sc-srow"><span>Colormap</span>
        <select value={colormap} onChange={(e) => onChange({ ...settings, colormap: e.target.value })}>
          {Object.entries(COLORMAP_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <div className="sc-srow"><span>dB range</span></div>
      <label className="sc-slider"><span>Floor</span>
        <input type="range" min={MIN} max={MAX} step="1" value={lo} onChange={(e) => setFloor(+e.target.value)} />
        <b className="sc-mono">{lo} dB</b></label>
      <label className="sc-slider"><span>Ceiling</span>
        <input type="range" min={MIN} max={MAX} step="1" value={hi} onChange={(e) => setCeiling(+e.target.value)} />
        <b className="sc-mono">{hi} dB</b></label>
      <div className="sc-hint">Levels at or below the floor take the first color of the map, at or above the ceiling the last.
        Lowering both brightens quiet sounds; a narrower range increases contrast.</div>
      <button onClick={() => onChange({
        windowSize: DEFAULT_REVIEW_SETTINGS.spec_window_size,
        dbRange: [...DEFAULT_REVIEW_SETTINGS.dB_range],
        colormap: DEFAULT_REVIEW_SETTINGS.spectrogram_colormap,
      })}>Reset to defaults ({DEFAULT_REVIEW_SETTINGS.spec_window_size}, {DEFAULT_REVIEW_SETTINGS.dB_range.join(' to ')} dB)</button>
    </div>
  );
}
