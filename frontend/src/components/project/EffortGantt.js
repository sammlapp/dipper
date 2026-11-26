import React from 'react';
import { formatCount, formatDate } from '../../utils/format';

const DAY_MS = 864e5;

/** Recording period of each deployment (first to last recording). */
export default function EffortGantt({ deployments }) {
  const dated = deployments.filter(d => d.first_recording && d.last_recording);
  if (dated.length === 0) return null;
  const day = (iso) => new Date(iso).getTime() / DAY_MS;
  const first = Math.min(...dated.map(d => day(d.first_recording)));
  const last = Math.max(...dated.map(d => day(d.last_recording)));
  const span = Math.max(1, last - first);
  return (
    <div className="pj-card pj-pad">
      <div className="pj-row" style={{ marginBottom: 8 }}><h3 style={{ margin: 0, fontSize: 16 }}>Recording effort</h3>
        <span className="pj-muted" style={{ fontSize: 12 }}>{formatDate(new Date(first * DAY_MS).toISOString())} → {formatDate(new Date(last * DAY_MS).toISOString())}</span></div>
      {dated.map(d => {
        const a = (100 * (day(d.first_recording) - first)) / span;
        const b = (100 * (day(d.last_recording) - first)) / span;
        return (
          <div className="pj-gr" key={d.id} title={`${d.name}: ${formatDate(d.first_recording)} → ${formatDate(d.last_recording)} · ${formatCount(d.recordings)} recordings`}>
            <span>{d.name}</span><div className="pj-track"><i style={{ left: `${a}%`, width: `${Math.max(0.5, b - a)}%` }} /></div>
          </div>
        );
      })}
    </div>
  );
}
