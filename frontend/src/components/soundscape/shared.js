/** Constants and small helpers of the Soundscape tab. */
import { useLayoutEffect, useState } from 'react';

/** Colors of the classes present in a recording, assigned in order of first appearance. */
export const PALETTE = ['#e4572e', '#3a86ff', '#f4a300', '#9b5de5', '#00a896', '#8d6e63', '#6a994e', '#f15bb5',
  '#ff7f11', '#0077b6', '#c1121f', '#5e60ce', '#2b9348', '#b5179e', '#606c38', '#bc6c25'];

/** Review verdicts: `value` is the database label ('' = not reviewed), `name` the CSS suffix. */
export const STATUSES = [
  { value: 'yes', name: 'accept', label: 'Accept', key: 'a', glyph: '✓', color: '#91b487' },
  { value: 'no', name: 'reject', label: 'Reject', key: 's', glyph: '✕', color: '#cf7a6b' },
  { value: 'uncertain', name: 'uncertain', label: 'Uncertain', key: 'd', glyph: '?', color: '#e3cf8c' },
  { value: '', name: 'unlabeled', label: 'Not reviewed', key: 'f', glyph: '·', color: '#c9c9c9' },
];
export const statusOf = (label) => STATUSES.find(s => s.value === label);

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function fmtTime(t) {
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t - h * 3600 - m * 60;
  const seconds = s.toFixed(1).padStart(4, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${seconds}` : `${m}:${seconds}`;
}
export const fmtHz = (f) => (f >= 1000 ? `${(f / 1000).toFixed(1)} kHz` : `${Math.round(f)} Hz`);
export const fmtScore = (event) => (event.score === null ? 'drawn' : event.score.toFixed(2));
export const hexA = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;

/** Seconds between time-axis ticks for a view this long. */
export const tickStep = (viewSeconds) => (viewSeconds <= 8 ? 1 : viewSeconds <= 30 ? 2 : viewSeconds <= 60 ? 5 : viewSeconds <= 300 ? 30 : viewSeconds <= 1800 ? 120 : 600);

export const isTyping = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)
  && e.target.type !== 'checkbox' && e.target.type !== 'range';

/** Pointer drag: calls onMove(dx, dy, event) until the mouse is released, then onUp(moved, event). */
export function drag(downEvent, onMove, onUp) {
  const x0 = downEvent.clientX, y0 = downEvent.clientY;
  let moved = false;
  const move = (e) => {
    if (Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) > 3) moved = true;
    if (moved) onMove(e.clientX - x0, e.clientY - y0, e);
  };
  const up = (e) => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    if (onUp) onUp(moved, e);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

/** Size {width, height} of the element in `ref`, kept up to date. */
export function useElementSize(ref) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const measure = () => setSize(prev => (prev.width === element.clientWidth && prev.height === element.clientHeight
      ? prev : { width: element.clientWidth, height: element.clientHeight }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}
