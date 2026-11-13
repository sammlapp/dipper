import { useEffect, useRef } from 'react';
import { clamp, drag } from './shared';

/**
 * The whole recording in one strip: a tick for every event (so it works for recordings of any
 * length without a spectrogram of all of it) and the part that is in view, which can be dragged.
 * `lanesFraction` is the share of the view that the lanes below it cover.
 */
export default function Overview({ duration, events, colors, dimmed, view, lanesFraction, onViewTime, onSeek }) {
  const stripRef = useRef(null);
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current, strip = stripRef.current;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(strip.clientWidth * dpr);
    canvas.height = Math.round(strip.clientHeight * dpr);
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, canvas.width, canvas.height);
    const tickWidth = Math.max(2, 3 * dpr), tickHeight = 12 * dpr;
    for (const event of events) {
      context.globalAlpha = dimmed(event) ? 0.2 : 1;
      context.fillStyle = colors[event.cls];
      context.fillRect((event.t0 / duration) * canvas.width, canvas.height - tickHeight, tickWidth, tickHeight);
    }
  }, [events, colors, dimmed, duration]);

  const onMouseDown = (e) => {
    const rect = stripRef.current.getBoundingClientRect();
    if (!e.target.closest('.sc-brush')) onSeek(((e.clientX - rect.left) / rect.width) * duration - view.len / 2);
    const start = clamp(view.t, 0, duration);
    drag(e, (dx) => onViewTime(start + (dx / rect.width) * duration));
  };

  return (
    <div ref={stripRef} className="sc-ov" onMouseDown={onMouseDown}>
      <canvas ref={canvasRef} />
      <div className="sc-brush" style={{ left: `${(view.t / duration) * 100}%`, width: `${Math.min(1, view.len / duration) * 100}%` }}>
        <i title="Not covered by the lanes" style={{ width: `${(1 - lanesFraction) * 100}%` }} />
      </div>
    </div>
  );
}
