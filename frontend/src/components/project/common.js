import React, { useState } from 'react';
import { useHeadshotCredit } from '../../utils/headshotCredits';
import { useDisplayName } from '../../hooks/useClassNames';

/** Round headshot of a class, or "no photo" when the backend has none. */
export function SpeciesShot({ name, headshotUrl, large = false, untitled = false }) {
  const credit = useHeadshotCredit(headshotUrl);
  return (
    <span className={`pj-hs${large ? ' big' : ''}`} title={untitled ? undefined : credit ?? name}>
      {headshotUrl ? <img src={headshotUrl} alt="" /> : <>no<br />photo</>}
    </span>
  );
}

const STATE_LABEL = { confirmed: 'confirmed', candidate: 'unconfirmed', none: 'no detections' };
const STATUS_LABEL = { unstarted: 'Unstarted', in_progress: 'In progress', complete: 'Complete' };

export const StateChip = ({ state }) => <span className={`pj-chip ${state}`}>{STATE_LABEL[state]}</span>;
export const StatusChip = ({ status }) => <span className={`pj-chip ${status}`}>{STATUS_LABEL[status]}</span>;

export function Tile({ value, label }) {
  return <div className="pj-tile"><div className="v">{value}</div><div className="l">{label}</div></div>;
}

/** Stacked yes / no / uncertain bar; the rest is unannotated. */
export function LabelBar({ yes, no, uncertain, total }) {
  const part = (n, color) => <i style={{ width: `${total ? (100 * n) / total : 0}%`, background: color }} />;
  return (
    <div className="pj-sbar" title={`${yes} yes · ${no} no · ${uncertain} uncertain`}>
      {part(yes, 'var(--pj-yes)')}{part(no, 'var(--pj-no)')}{part(uncertain, 'var(--pj-unc)')}
    </div>
  );
}

const TIP_GAP = 10;
const TIP_MARGIN = 10;

/**
 * Wraps `children`: hovering shows a card with the species' headshot and name, `chip` and `lines` beside it
 * and the photo credit at the bottom.
 */
export function SpeciesHoverCard({ name, headshotUrl, chip, lines, children }) {
  const displayName = useDisplayName();
  const [anchor, setAnchor] = useState(null); // {left, top, width}
  const credit = useHeadshotCredit(headshotUrl);
  const show = (e) => { const r = e.currentTarget.getBoundingClientRect(); setAnchor({ left: r.left, top: r.top, width: r.width }); };
  const cardWidth = 260;
  const left = anchor && Math.min(window.innerWidth - cardWidth - TIP_MARGIN, Math.max(TIP_MARGIN, anchor.left + anchor.width / 2 - cardWidth / 2));
  return (
    <span onMouseEnter={show} onMouseLeave={() => setAnchor(null)} onFocus={show} onBlur={() => setAnchor(null)} style={{ display: 'inline-flex' }}>
      {children}
      {anchor && (
        <span className="pj-tip" style={{ left, bottom: window.innerHeight - anchor.top + TIP_GAP, '--ax': `${anchor.left + anchor.width / 2 - left}px` }}>
          <span className="pj-tip-main">
            <SpeciesShot name={name} headshotUrl={headshotUrl} untitled />
            <span>
              <b>{displayName(name)}</b>
              <span style={{ display: 'block', marginTop: 3 }}>{chip}</span>
              <span className="pj-tip-m" style={{ display: 'block' }}>{lines}</span>
            </span>
          </span>
          {credit && <span className="pj-tip-credit" style={{ display: 'block' }}>{credit}</span>}
        </span>
      )}
    </span>
  );
}

/** A species' status card on the Project page. `summary` is a species_summary entry; `detectionThreshold` is the score a clip needs to count as a detection. */
export function SpeciesHover({ summary, headshotUrl, detectionThreshold, children }) {
  return (
    <SpeciesHoverCard name={summary.name} headshotUrl={headshotUrl} chip={<StateChip state={summary.state} />}
      lines={<>
        <b style={{ fontSize: 12 }}>{summary.sites_confirmed}</b> of {summary.sites_detected} detected sites confirmed<br />
        {summary.clips_above.toLocaleString()} clips ≥ {detectionThreshold}{summary.top_score !== null && ` · top score ${summary.top_score.toFixed(2)}`}
      </>}>
      {children}
    </SpeciesHoverCard>
  );
}
