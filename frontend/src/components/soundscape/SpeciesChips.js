import { useEffect, useRef, useState } from 'react';
import { clamp } from './shared';
import { useDisplayName } from '../../hooks/useClassNames';

const HISTOGRAM_BINS = 20;

/** One chip per class in the recording: click the name for its threshold, ◎ to focus on the class. */
export function SpeciesChips({ groups, colors, passes, thresholdOf, formatScore, focusCls, onName, onFocus }) {
  const displayName = useDisplayName();
  const clickTimer = useRef(0);
  return (
    <div className="sc-chips">
      {groups.map(({ cls, events }) => {
        const above = events.filter(passes), done = above.filter(e => e.label !== '').length;
        const focused = focusCls === cls;
        return (
          <span key={cls} className={`sc-chip${focused ? ' sc-focused' : ''}${focusCls && !focused ? ' sc-unfocused' : ''}`}
            style={{ '--fc': colors[cls] }} title={`${displayName(cls)} · ${done}/${above.length} reviewed above threshold`}>
            <i className="sc-dot" style={{ background: colors[cls] }} />
            <span className="sc-nm" onClick={(e) => {
              const anchor = e.currentTarget;
              clearTimeout(clickTimer.current);
              clickTimer.current = setTimeout(() => onName(cls, anchor), 220); // a double click focuses instead
            }} onDoubleClick={() => { clearTimeout(clickTimer.current); onFocus(cls); }}>{displayName(cls)}</span>
            <span className="sc-thr sc-mono">≥{formatScore(thresholdOf(cls))}</span>
            <button className="sc-fbtn" title={`Focus on ${displayName(cls)}`} onClick={() => onFocus(cls)}>{focused ? '◉' : '◎'}</button>
          </span>
        );
      })}
    </div>
  );
}

/** Threshold of one class: histogram of its clips' scores, slider, jump to the best one, focus. */
export function ThresholdPopover({
  cls, anchor, color, events, range: [lo, hi], threshold, focused, formatScore,
  onThreshold, onJumpToTop, onToggleFocus, onClose,
}) {
  const displayName = useDisplayName();
  const ref = useRef(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  useEffect(() => {
    const rect = anchor.getBoundingClientRect();
    setPosition({
      left: clamp(rect.left - 20, 8, window.innerWidth - 290),
      top: Math.max(8, rect.top - ref.current.offsetHeight - 10),
    });
  }, [anchor]);
  useEffect(() => {
    const onDown = (e) => { if (!ref.current.contains(e.target) && !e.target.closest('.sc-nm')) onClose(); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  const scored = events.filter(e => e.score !== null);
  const norm = (v) => clamp((v - lo) / (hi - lo), 0, 1);
  const bins = Array(HISTOGRAM_BINS).fill(0);
  scored.forEach(e => { bins[Math.min(HISTOGRAM_BINS - 1, Math.floor(norm(e.score) * HISTOGRAM_BINS))]++; });
  const tallest = Math.max(1, ...bins);
  const above = scored.filter(e => e.score >= threshold), reviewed = above.filter(e => e.label !== '').length;

  return (
    <div ref={ref} className="sc-pop sc-open" style={{ ...position, '--fc': color }}>
      <div className="sc-ph"><i className="sc-dot" style={{ background: color }} /><div><b>{displayName(cls)}</b></div>
        <button className="sc-x" onClick={onClose}>✕</button></div>
      <div className="sc-hist">
        {bins.map((n, i) => (
          <i key={i} style={{ height: `${(n / tallest) * 100}%`, background: (i + 0.5) / HISTOGRAM_BINS >= norm(threshold) ? color : '#d5dbe2' }} />
        ))}
        <span className="sc-tline" data-v={formatScore(threshold)} style={{ left: `calc(${norm(threshold) * 100}% - 1px)` }} />
      </div>
      <input type="range" min={lo} max={hi} step={(hi - lo) / 100} value={threshold} onChange={(e) => onThreshold(+e.target.value)} />
      <div className="sc-axis sc-mono"><span>{formatScore(lo)}</span><span>score</span><span>{formatScore(hi)}</span></div>
      <div className="sc-summary">
        <b>{above.length}</b> of {scored.length} clips above threshold · {reviewed} reviewed<br />
        <span className="sc-muted">{scored.length - above.length} hidden from review and navigation</span>
      </div>
      <div className="sc-pbtns">
        <button onClick={onJumpToTop} disabled={!scored.length}>Jump to top hit</button>
        <button className={focused ? 'sc-on' : ''} onClick={onToggleFocus}>{focused ? '◉ Focused' : '◎ Focus class'}</button>
      </div>
    </div>
  );
}
