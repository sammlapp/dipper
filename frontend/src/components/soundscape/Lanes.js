import { useEffect, useRef } from 'react';
import { snapshotEvent } from '../../hooks/useRecordingEvents';
import {
  clamp, drag, fmtScore, fmtTime, hexA, statusOf, tickStep,
} from './shared';
import { useDisplayName } from '../../hooks/useClassNames';

const MIN_EVENT_SECONDS = 0.1;
const PULSE_MS = 900;

function regionLabel(event, width, name) {
  const glyph = event.label !== '' ? `${statusOf(event.label).glyph} ` : '';
  const score = fmtScore(event);
  if (width >= name.length * 6.2 + 44) return `${glyph}${name} ${score}`;
  if (width >= 74) return `${glyph}${name.slice(0, 12)} ${score}`;
  if (width >= 38) return `${glyph}${name.slice(0, 5)}`;
  return '';
}

/**
 * One row per class with its events as regions, on the same time scale as the spectrogram (the
 * lanes are narrower and simply end where the sheet ends). The selected event can be moved by
 * its body and retimed by its edges.
 */
export default function Lanes({
  wrapRef, size, specWidth, recording, view, scale, groups, colors, passes, scoreNorm, focusCls, activeKey, hoverKey, pulse,
  cursorT, onSelect, onCursor, onHover, onPreview, onEditEnd, onViewTime, onZoom, children,
}) {
  const displayName = useDisplayName();
  const scrollRef = useRef(null);
  const latest = useRef({});
  latest.current = { view, size, specWidth, groups };
  const { tx, xToT } = scale;
  const span = specWidth ? (view.len * size.width) / specWidth : view.len;

  useEffect(() => {
    const element = wrapRef.current;
    const onWheel = (e) => {
      const { view: v, specWidth: w } = latest.current;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const x = e.clientX - element.getBoundingClientRect().left;
        onZoom(v.t + (x / w) * v.len, x / w, Math.exp(e.deltaY * 0.01));
        return;
      }
      const sideways = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
      const scrollable = scrollRef.current.scrollHeight > scrollRef.current.clientHeight;
      if (!sideways && scrollable) return; // native vertical scroll of the rows
      e.preventDefault();
      onViewTime(v.t + (((sideways ? (e.deltaX || e.deltaY) : e.deltaY)) / w) * v.len);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [wrapRef, onZoom, onViewTime]);

  const onMouseDown = (e) => {
    const region = e.target.closest('.sc-reg');
    const { view: v, specWidth: w } = latest.current;
    const timeAt = (clientX) => xToT(clientX - scrollRef.current.getBoundingClientRect().left);
    if (!region) { onCursor(timeAt(e.clientX)); return; }
    const key = region.dataset.key;
    if (activeKey !== key) { onSelect(key); return; }
    e.preventDefault();
    const event = latest.current.groups.flatMap(g => g.events).find(x => x.key === key);
    const before = snapshotEvent(event), edge = e.target.dataset.edge;
    if (edge) {
      const original = event[edge];
      drag(e, (dx) => {
        let t = clamp(original + (dx / w) * v.len, 0, recording.duration);
        t = edge === 't0' ? Math.min(t, event.t1 - MIN_EVENT_SECONDS) : Math.max(t, event.t0 + MIN_EVENT_SECONDS);
        onPreview(key, { [edge]: t });
      }, (moved) => { if (moved) onEditEnd(key, before); });
    } else {
      drag(e, (dx) => {
        const d = clamp((dx / w) * v.len, -event.t0, recording.duration - event.t1);
        onPreview(key, { t0: event.t0 + d, t1: event.t1 + d });
      }, (moved) => { if (moved) onEditEnd(key, before); });
    }
  };

  const step = tickStep(view.len);
  const gridLines = [];
  for (let t = Math.ceil(view.t / step) * step; t <= Math.min(recording.duration, view.t + span); t += step) gridLines.push(t);
  const now = performance.now();

  return (
    <div ref={wrapRef} className="sc-lanesWrap">
      <div className="sc-lgrid">{gridLines.map(t => <i key={t} style={{ left: tx(t) }} />)}</div>
      <div ref={scrollRef} className="sc-lanes" onMouseDown={onMouseDown}
        onMouseMove={(e) => { const r = e.target.closest('.sc-reg'); onHover(r ? r.dataset.key : null); }}
        onMouseLeave={() => onHover(null)}>
        {groups.map(({ cls, events }) => (
          <div key={cls} className={`sc-lrow${focusCls && focusCls !== cls ? ' sc-unfocused' : ''}`} style={{ '--c': colors[cls] }}>
            <span className="sc-rname">{displayName(cls)}</span>
            {events.filter(e => e.t1 > view.t && e.t0 < view.t + span).map(event => {
              const color = colors[event.cls], x0 = tx(event.t0), width = tx(event.t1) - x0, status = statusOf(event.label);
              const below = !passes(event), active = event.key === activeKey;
              const fill = event.label === '' ? hexA(color, 0.06 + 0.24 * (event.score === null ? 1 : scoreNorm(event.score)))
                : event.label === 'uncertain' ? hexA(color, 0.22) : 'none';
              const pulseAge = event.key === pulse.key ? now - pulse.at : Infinity;
              return (
                <div key={event.key} data-key={event.key}
                  className={`sc-reg sc-st-${status.name}${below ? ' sc-below' : ''}${active ? ' sc-active' : ''}${event.key === hoverKey ? ' sc-hover' : ''}${pulseAge < PULSE_MS ? ' sc-pulse' : ''}`}
                  title={`${displayName(event.cls)} · ${fmtScore(event)} · ${fmtTime(event.t0)}–${fmtTime(event.t1)}${below ? ' · below threshold' : ''}`}
                  style={{ '--c': color, left: x0, width, background: fill, ...(pulseAge < PULSE_MS ? { animationDelay: `-${pulseAge}ms` } : {}) }}>
                  <span>{regionLabel(event, width, displayName(event.cls))}</span>
                  {active && <><i className="sc-lh sc-l" data-edge="t0" /><i className="sc-lh sc-r" data-edge="t1" /></>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {tx(cursorT) >= 0 && tx(cursorT) <= size.width && <div className="sc-vline sc-cur" style={{ display: 'block', left: tx(cursorT) }} />}
      {children}
    </div>
  );
}
