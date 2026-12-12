import { useEffect, useRef, useState } from 'react';
import { snapshotEvent } from '../../hooks/useRecordingEvents';
import {
  clamp, drag, fmtScore, fmtTime, statusOf, tickStep,
} from './shared';
import { useDisplayName } from '../../hooks/useClassNames';

const MIN_EVENT_SECONDS = 0.1;
const MIN_DRAWN_PIXELS = 6;
const MIN_FREQ_SPAN = 500; // Hz, the least the visible frequency range can be cropped to

/**
 * The spectrogram of the visible stretch, the frequency axis beside it and the time axis below.
 * Events are drawn over the spectrogram as boxes: only the selected one (and a faint preview of
 * the one under the mouse) in time-only mode, all of them in time-frequency mode. Events without
 * frequency bounds span the whole height.
 *
 * Mouse: drag pans, ctrl/cmd + wheel zooms, a click moves the playback cursor or selects an
 * event, dragging the selected event moves it or (by its edges) retimes it, shift + drag draws a
 * new event. The handles on the frequency axis crop the visible frequency range.
 */
export default function SpectrogramPane({
  specRef, size, recording, tiles, tilesVersion, view, scale, mode, events, activeKey, hoverKey, showTags, colors,
  isBelow, isUnfocused, cursorT, onSelect, onCursor, onViewTime, onZoom, onFreqRange, onPreview, onEditEnd, onDraw, onHover,
}) {
  const displayName = useDisplayName();
  const canvasRef = useRef(null);
  const latest = useRef({});
  latest.current = { view, scale, size, events, recording, mode };
  const [draft, setDraft] = useState(null);
  const [freqDrag, setFreqDrag] = useState(null); // {end: 'f1' | 'f0', f, y}
  const fmax = recording.sample_rate / 2;
  const { tx, xToT, fy, yToF } = scale;

  // ---------------------------------------------------------------- the spectrogram image
  useEffect(() => {
    if (tiles) tiles.prefetch(view.t, view.t + view.len);
  }, [tiles, view.t, view.len]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size.width) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.width * dpr);
    canvas.height = Math.round(size.height * dpr);
    const context = canvas.getContext('2d');
    context.fillStyle = getComputedStyle(canvas).getPropertyValue('--sc-pending').trim() || '#e9edf1';
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (tiles) tiles.draw(context, view.t, view.t + view.len, view.f0, view.f1, canvas.width, canvas.height);
  }, [tiles, tilesVersion, view, size]);

  // ---------------------------------------------------------------- wheel: zoom (ctrl/cmd) or pan
  useEffect(() => {
    const element = specRef.current;
    const onWheel = (e) => {
      e.preventDefault();
      const { view: v, size: s } = latest.current;
      if (e.ctrlKey || e.metaKey) {
        const x = e.clientX - element.getBoundingClientRect().left;
        onZoom(v.t + (x / s.width) * v.len, x / s.width, Math.exp(e.deltaY * 0.01));
      } else {
        onViewTime(v.t + ((e.deltaX || e.deltaY) / s.width) * v.len);
      }
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [specRef, onZoom, onViewTime]);

  // ---------------------------------------------------------------- mouse
  const onMouseDown = (e) => {
    const { view: v, size: s, events: list, recording: rec } = latest.current;
    const rect = specRef.current.getBoundingClientRect();
    const box = e.target.closest('.sc-box');
    const eventOf = (key) => list.find(x => x.key === key);
    const timeAt = (clientX) => v.t + ((clientX - rect.left) / s.width) * v.len;

    if (e.target.dataset.edge) {
      const event = eventOf(box.dataset.key), edge = e.target.dataset.edge;
      const before = snapshotEvent(event), original = event[edge];
      drag(e, (dx) => {
        let t = clamp(original + (dx / s.width) * v.len, 0, rec.duration);
        t = edge === 't0' ? Math.min(t, event.t1 - MIN_EVENT_SECONDS) : Math.max(t, event.t0 + MIN_EVENT_SECONDS);
        onPreview(event.key, { [edge]: t });
      }, (moved) => { if (moved) onEditEnd(event.key, before); });
      return;
    }
    if (box) {
      if (activeKey !== box.dataset.key) { onSelect(box.dataset.key); return; }
      const event = eventOf(box.dataset.key), before = snapshotEvent(event);
      drag(e, (dx) => {
        const d = clamp((dx / s.width) * v.len, -event.t0, rec.duration - event.t1);
        onPreview(event.key, { t0: event.t0 + d, t1: event.t1 + d });
      }, (moved) => { if (moved) onEditEnd(event.key, before); else onCursor(timeAt(e.clientX)); });
      return;
    }
    if (e.shiftKey) {
      const x0 = e.clientX - rect.left, y0 = latest.current.mode === 'time' ? 0 : e.clientY - rect.top;
      let current = null;
      drag(e, (dx, dy) => {
        const height = latest.current.mode === 'time' ? s.height : dy;
        current = { x0, y0, dx, dy: height };
        setDraft({ left: Math.min(x0, x0 + dx), top: Math.min(y0, y0 + height), width: Math.abs(dx), height: Math.abs(height) });
      }, (moved) => {
        setDraft(null);
        if (!moved || !current || Math.abs(current.dx) < MIN_DRAWN_PIXELS) return;
        const timeMode = latest.current.mode === 'time';
        onDraw({
          t0: xToT(Math.min(x0, x0 + current.dx)),
          t1: xToT(Math.max(x0, x0 + current.dx)),
          f0: timeMode ? null : yToF(Math.max(y0, y0 + current.dy)),
          f1: timeMode ? null : yToF(Math.min(y0, y0 + current.dy)),
        });
      });
      return;
    }
    const startT = v.t, clickX = e.clientX;
    drag(e, (dx) => {
      specRef.current.style.cursor = 'grabbing';
      onViewTime(startT - (dx / s.width) * v.len);
    }, (moved) => {
      specRef.current.style.cursor = '';
      if (!moved) onCursor(timeAt(clickX));
    });
  };

  const onMouseMove = (e) => {
    if (mode !== 'box') return;
    const box = e.target.closest('[data-key]');
    onHover(box ? box.dataset.key : null);
  };

  // ---------------------------------------------------------------- frequency range handles
  const startFreqDrag = (end) => (e) => {
    e.preventDefault();
    const rect = specRef.current.getBoundingClientRect(), { view: v, size: s } = latest.current;
    let f = v[end];
    drag(e, (dx, dy, ev) => {
      f = clamp(v.f0 + (1 - (ev.clientY - rect.top) / s.height) * (v.f1 - v.f0), 0, fmax);
      f = end === 'f1' ? Math.max(f, v.f0 + MIN_FREQ_SPAN) : Math.min(f, v.f1 - MIN_FREQ_SPAN);
      setFreqDrag({ end, f, y: clamp(fy(f), 0, s.height) });
    }, (moved) => {
      setFreqDrag(null);
      if (moved) onFreqRange(end, f);
    });
  };

  // ---------------------------------------------------------------- overlays
  const freqStep = [0.25, 0.5, 1, 2, 5].find(st => (view.f1 - view.f0) / 1000 / st <= 8) ?? 5;
  const freqTicks = [];
  for (let k = Math.ceil(view.f0 / 1000 / freqStep) * freqStep; k * 1000 <= view.f1; k += freqStep) {
    const y = fy(k * 1000);
    if (y > 18 && y < size.height - 18) freqTicks.push({ k: +k.toFixed(2), y });
  }
  const step = tickStep(view.len);
  const timeTicks = [];
  for (let t = Math.ceil(view.t / step) * step; t <= Math.min(recording.duration, view.t + view.len); t += step) timeTicks.push(t);

  const showEvent = (event) => (mode === 'time' ? event.key === activeKey || event.key === hoverKey : true);
  const cursorX = tx(cursorT);
  const endX = tx(recording.duration);

  return (
    <>
      <div className="sc-specrow">
        <div ref={specRef} className={`sc-spec sc-card${showTags ? '' : ' sc-nolabels'}`} onMouseDown={onMouseDown} onMouseMove={onMouseMove}>
          <canvas ref={canvasRef} />
          {view.t + view.len > recording.duration && endX < size.width && (
            <div className="sc-past-end" style={{ left: endX }} />
          )}
          <div className="sc-boxes">
            {events.filter(event => event.t1 >= view.t && event.t0 <= view.t + view.len && showEvent(event)).map(event => {
              const active = event.key === activeKey, status = statusOf(event.label);
              const timeOnly = mode === 'time' || event.f0 === null;
              const left = tx(event.t0), width = tx(event.t1) - left;
              const geometry = timeOnly ? { left, width } : { left, width, top: fy(event.f1), height: fy(event.f0) - fy(event.f1) };
              const classes = ['sc-box', `sc-st-${status.name}`, timeOnly ? 'sc-tonly' : '', active ? 'sc-active' : '',
                !active && event.key === hoverKey ? 'sc-preview' : '', isBelow(event) ? 'sc-below' : '',
                isUnfocused(event) && !active ? 'sc-unfocused' : ''].join(' ');
              return (
                <div key={event.key} className={classes} data-key={event.key} style={{ '--c': colors[event.cls], ...geometry }}>
                  <span className="sc-tag">{displayName(event.cls)} {fmtScore(event)}{event.label !== '' ? ` ${status.glyph}` : ''}</span>
                  {active && <><i className="sc-h sc-l" data-edge="t0" /><i className="sc-h sc-r" data-edge="t1" /></>}
                </div>
              );
            })}
          </div>
          {draft && <div className="sc-draft" style={{ display: 'block', ...draft }} />}
          {freqDrag && (
            <div className={`sc-fprev sc-${freqDrag.end === 'f1' ? 'top' : 'bot'}`}
              style={{ display: 'block', height: freqDrag.end === 'f1' ? freqDrag.y : size.height - freqDrag.y }}>
              <b>{(freqDrag.f / 1000).toFixed(2)} kHz</b>
            </div>
          )}
          {cursorX >= 0 && cursorX <= size.width && <div className="sc-vline sc-cur sc-top" style={{ display: 'block', left: cursorX }} />}
        </div>
        <div className="sc-faxcol">
          <div className="sc-faxis">
            {freqTicks.map(({ k, y }) => <span key={k} className="sc-mono" style={{ top: y }}>{k} kHz</span>)}
          </div>
          <div className={`sc-fh sc-top${view.f1 < fmax ? ' sc-cropped' : ''}${freqDrag?.end === 'f1' ? ' sc-dragging' : ''}`}
            style={freqDrag?.end === 'f1' ? { top: clamp(freqDrag.y - 6, 0, size.height - 13) } : undefined}
            title="Drag to set the top of the frequency range · double-click to reset"
            onMouseDown={startFreqDrag('f1')} onDoubleClick={() => onFreqRange('f1', fmax)} />
          <div className={`sc-fh sc-bot${view.f0 > 0 ? ' sc-cropped' : ''}${freqDrag?.end === 'f0' ? ' sc-dragging' : ''}`}
            style={freqDrag?.end === 'f0' ? { top: clamp(freqDrag.y - 6, 0, size.height - 13), bottom: 'auto' } : undefined}
            title="Drag to set the bottom of the frequency range · double-click to reset"
            onMouseDown={startFreqDrag('f0')} onDoubleClick={() => onFreqRange('f0', 0)} />
        </div>
      </div>
      <div className="sc-taxis">
        {timeTicks.map(t => <span key={t} className="sc-mono" style={{ left: tx(t) }}>{fmtTime(t).replace(/\.0$/, '')}</span>)}
      </div>
    </>
  );
}
