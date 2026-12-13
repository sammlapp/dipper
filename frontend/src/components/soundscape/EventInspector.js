import { useEffect, useRef, useState } from 'react';
import { useHeadshotCredit } from '../../utils/headshotCredits';
import {
  STATUSES, fmtHz, fmtScore, fmtTime,
} from './shared';
import { useDisplayName } from '../../hooks/useClassNames';

/** Class headshot, or the class's initials in its color when there is none. */
export function Shot({ cls, color, url, small = false }) {
  const credit = useHeadshotCredit(url);
  return url
    ? <span className={`sc-shot${small ? ' sc-sm' : ''}`} style={{ '--c': color }} title={credit}><img src={url} alt="" /></span>
    : <span className={`sc-shot sc-mono${small ? ' sc-sm' : ''}`} style={{ '--c': color }} title={`No headshot for ${cls}`}>
      {cls.replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase()}
    </span>;
}

function matchRank(name, query) {
  const n = name.toLowerCase();
  if (n.startsWith(query)) return 0;
  if (n.split(/[\s_-]+/).some(w => w.startsWith(query))) return 1;
  return n.includes(query) ? 2 : -1;
}

/** Type to filter the project's classes; Enter or a click picks one. */
function ClassCombobox({ value, classes, colors, headshots, onChoose, autoFocus, onAutoFocused }) {
  const displayName = useDisplayName();
  const inputRef = useRef(null);
  const justFocused = useRef(false); // the mouseup of the focusing click would otherwise drop the selection
  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current.focus();
    onAutoFocused();
  }, [autoFocus]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(null); // null: show the current class and all options
  const [index, setIndex] = useState(0);
  const q = (query || '').trim().toLowerCase();
  const options = q
    ? classes.map(c => [c, Math.max(matchRank(displayName(c), q), matchRank(c, q))]).filter(([, r]) => r >= 0).sort((a, b) => a[1] - b[1]).map(([c]) => c)
    : classes;
  const typed = (query || '').trim();
  // typing a name that is no class offers to create it (a class without model scores, kept by its annotations)
  const canCreate = typed !== '' && !classes.some(c => c.toLowerCase() === q || displayName(c).toLowerCase() === q);
  const rows = canCreate ? [...options, null] : options; // null: the "create" row
  const rect = open && inputRef.current ? inputRef.current.getBoundingClientRect() : null;
  const close = () => { setOpen(false); setQuery(null); };
  const choose = (cls) => { close(); inputRef.current.blur(); if (cls !== value) onChoose(cls); };
  const chooseRow = (i) => { if (rows[i] === null) choose(typed); else if (rows[i] !== undefined) choose(rows[i]); };

  return (
    <div className="sc-combo">
      <i className="sc-cdot" style={{ background: colors[value] }} />
      <input ref={inputRef} type="text" autoComplete="off" spellCheck="false" title="Type to change class"
        value={query ?? displayName(value)}
        onFocus={(e) => { justFocused.current = true; setOpen(true); setIndex(Math.max(0, classes.indexOf(value))); e.target.select(); }}
        onMouseUp={(e) => { if (justFocused.current) e.preventDefault(); justFocused.current = false; }}
        onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
        onBlur={close}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex(i => Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1))));
          } else if (e.key === 'Enter') { e.preventDefault(); chooseRow(index); }
          else if (e.key === 'Escape') { close(); e.target.blur(); }
        }} />
      <span className="sc-caret">▾</span>
      {rect && (
        <div className="sc-combo-list sc-open" style={{
          width: Math.max(rect.width, 280), left: Math.min(rect.left, window.innerWidth - 288),
          ...(window.innerHeight - rect.bottom < 280 ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
        }}
        onMouseDown={(e) => e.preventDefault()}>
          {options.map((cls, i) => (
            <div key={cls} className={`sc-opt${i === index ? ' sc-sel' : ''}${cls === value ? ' sc-cur' : ''}`} onClick={() => choose(cls)}>
              <Shot cls={cls} color={colors[cls]} url={headshots[cls]} small /><span>{displayName(cls)}</span>
            </div>
          ))}
          {canCreate && (
            <div className={`sc-opt sc-add${index === options.length ? ' sc-sel' : ''}`} onClick={() => choose(typed)}
              title="Label this event with a new class (any sound, species or not)">
              + Create class “<b>{typed}</b>”
            </div>
          )}
          {!rows.length && <div className="sc-none">No matching class</div>}
        </div>
      )}
    </div>
  );
}

/** The selected event: class, score, times, verdict buttons, comment. */
export default function EventInspector({
  event, classes, colors, headshots, position, total, threshold, scoreNorm, playing,
  onStep, onVerdict, onPlay, onReclassify, onComment, onCommentDone, onDelete, focusClass, onClassFocused,
}) {
  const displayName = useDisplayName();
  if (!event) {
    return (
      <div className="sc-card sc-insp">
        <div className="sc-empty"><b>No event selected</b>Click an event in the lanes, or press <kbd>K</kbd> to start.</div>
      </div>
    );
  }
  const color = colors[event.cls], drawn = event.modelClass === null;
  return (
    <div className="sc-card sc-insp">
      <div className="sc-ih" style={{ '--c': color }}>
        <Shot cls={event.cls} color={color} url={headshots[event.cls]} />
        <div className="sc-nmw">
          <div className="sc-iname" title={displayName(event.cls)}>{displayName(event.cls)}</div>
          <div className="sc-isci">{drawn ? 'drawn by you' : `predicted as ${displayName(event.modelClass)}`}</div>
        </div>
        <div className="sc-nav">
          <button title="Previous (J)" onClick={() => onStep(-1)}>‹</button>
          <span className="sc-mono">{position >= 0 ? position + 1 : '–'}/{total}</span>
          <button title="Next (K)" onClick={() => onStep(1)}>›</button>
        </div>
      </div>
      <ClassCombobox value={event.cls} classes={classes} colors={colors} headshots={headshots} onChoose={onReclassify}
        autoFocus={focusClass} onAutoFocused={onClassFocused} />
      {!drawn && event.cls !== event.modelClass && <div className="sc-note">Model predicted {event.modelClass}</div>}
      <div>
        <div className="sc-conf">
          <div className="sc-cbar" title={`threshold ${threshold}`}>
            <i style={{ width: `${(event.score === null ? 1 : scoreNorm(event.score)) * 100}%` }} />
            {threshold !== null && <b style={{ left: `${scoreNorm(threshold) * 100}%` }} />}
          </div>
          <b className="sc-mono">{fmtScore(event)}</b>
        </div>
        <div className="sc-times sc-mono">
          {fmtTime(event.t0)} – {fmtTime(event.t1)} · {(event.t1 - event.t0).toFixed(2)} s
          {event.f0 !== null && ` · ${fmtHz(event.f0)}–${fmtHz(event.f1)}`}
        </div>
      </div>
      <div className="sc-verdict">
        <div className="sc-quad">
          {STATUSES.map(status => (
            <button key={status.name} className={event.label === status.value ? 'sc-on' : ''} style={{ '--sc': status.color }}
              title={`${drawn && status.value === '' ? 'Remove' : status.label} (${status.key.toUpperCase()})`}
              onClick={() => onVerdict(status.value)}>
              {status.glyph}<small>{status.key.toUpperCase()}</small>
            </button>
          ))}
        </div>
        <button className={`sc-playbtn${playing ? ' sc-on' : ''}`} title="Play event (P)" onClick={onPlay}>{playing ? '■' : '▶'}</button>
      </div>
      <div className="sc-crow">
        <input type="text" placeholder="Comment…" value={event.comment}
          onChange={(e) => onComment(e.target.value)} onBlur={onCommentDone}
          onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }} />
        {drawn && <button className="sc-del" title="Delete event (⌫)" onClick={onDelete}>Delete</button>}
      </div>
    </div>
  );
}
