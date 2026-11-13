import {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { useRecordingEvents } from '../../hooks/useRecordingEvents';
import { SegmentPlayer } from '../../utils/segmentPlayer';
import { fetchAudioSegment } from '../../utils/soundscapeApi';
import { TileCache } from '../../utils/spectrogramTiles';
import EventInspector from './EventInspector';
import Lanes from './Lanes';
import Overview from './Overview';
import SpectrogramPane from './SpectrogramPane';
import SpectrogramSettings from './SpectrogramSettings';
import { SpeciesChips, ThresholdPopover } from './SpeciesChips';
import {
  PALETTE, STATUSES, clamp, drag, fmtTime, isTyping, useElementSize,
} from './shared';

const AUDIO_CHUNK_SECONDS = 20;
const NUDGE_SECONDS = 0.05;
const MIN_VIEW_SECONDS = 2;
const MIN_BOTTOM = 110;
const DEFAULT_BOTTOM = 240;
const TOAST_MS = 1500;
const PULSE_MS = 900;
const ZOOM_STEPS = [2, 4, 8, 15, 30, 60, 90, 300, 900, 3600];

const bestScore = (list, drawnScore) => list.reduce((m, e) => Math.max(m, e.score ?? drawnScore), -Infinity);

/** Class colors stay the same while a recording is open, whatever is added to it. */
function useClassColors(events, projectClasses) {
  const assigned = useRef(new Map());
  const map = assigned.current;
  const unassigned = [...events].sort((a, b) => a.t0 - b.t0).map(e => e.cls).concat(projectClasses).filter(c => !map.has(c));
  [...new Set(unassigned)].forEach(cls => map.set(cls, PALETTE[map.size % PALETTE.length]));
  return Object.fromEntries(map);
}

/** Loads the events of one recording, then shows the review workspace. */
export default function RecordingReview({ recordingId, userId, flushRef, ...rest }) {
  const store = useRecordingEvents({ recordingId, userId });
  useEffect(() => { flushRef.current = store.flush; }, [flushRef, store.flush]);
  if (store.loading) return <div className="sc-work"><div className="sc-busy sc-on"><div><div className="sc-lmsg">Loading recording…</div></div></div></div>;
  if (store.error) return <div className="sc-work"><div className="sc-busy sc-on"><div><div className="sc-err">{store.error}</div></div></div></div>;
  return <Workspace store={store} {...rest} />;
}

function Workspace({
  store, projectClasses, headshots, loadHeadshots, prefs, setPrefs, thresholds, setThreshold, spec, setSpec, navigation, entry, isActive,
}) {
  const { recording, events, scoreRange } = store;
  const duration = recording.duration, fmax = recording.sample_rate / 2;
  const colors = useClassColors(events, projectClasses);
  useEffect(() => { loadHeadshots([...new Set(events.map(e => e.cls))]); }, [loadHeadshots]);

  const reviewedCount = events.filter(e => e.label !== '').length;
  useEffect(() => { navigation.reportReviewed(recording.id, reviewedCount); }, [recording.id, reviewedCount]);

  // Scores may be probabilities or logits: bars, thresholds and histograms use the observed range
  const scoreLo = Math.min(0, Math.floor(scoreRange.min)), scoreHi = Math.max(1, Math.ceil(scoreRange.max));
  const scoreNorm = useCallback((v) => clamp((v - scoreLo) / (scoreHi - scoreLo), 0, 1), [scoreLo, scoreHi]);
  const formatScore = (v) => (scoreHi - scoreLo <= 1 ? v.toFixed(2).replace(/^0/, '') : v.toFixed(1));
  const thresholdOf = useCallback((cls) => thresholds[cls] ?? scoreLo, [thresholds, scoreLo]);
  const passes = useCallback((e) => e.label !== '' || e.score === null || e.score >= thresholdOf(e.cls), [thresholdOf]);

  // ---------------------------------------------------------------- view
  const specRef = useRef(null), lanesRef = useRef(null), specButtonRef = useRef(null);
  const specSize = useElementSize(specRef), lanesSize = useElementSize(lanesRef);
  const [view, setViewState] = useState(() => ({ t: 0, len: Math.min(prefs.viewLen, duration), f0: 0, f1: fmax }));
  const lanesSpan = specSize.width ? (view.len * lanesSize.width) / specSize.width : view.len;
  const live = useRef({});
  live.current = { view, lanesSpan };

  // The lanes end before the spectrogram does: the view may scroll until the end of the
  // recording reaches the end of the lanes
  const setView = useCallback((t, len = live.current.view.len) => {
    const l = clamp(len, Math.min(MIN_VIEW_SECONDS, duration), duration);
    const span = specSize.width ? (l * lanesSize.width) / specSize.width : l;
    setViewState(v => ({ ...v, t: clamp(t, 0, Math.max(0, duration - span)), len: l }));
    setPrefs(p => (p.viewLen === l ? p : { ...p, viewLen: l }));
  }, [duration, specSize.width, lanesSize.width, setPrefs]);
  const zoomAround = useCallback((tAt, fraction, factor) => {
    const len = clamp(live.current.view.len * factor, Math.min(MIN_VIEW_SECONDS, duration), duration);
    setView(tAt - fraction * len, len);
  }, [setView, duration]);
  const setFreqRange = useCallback((end, f) => setViewState(v => ({ ...v, [end]: f })), []);

  const scale = useMemo(() => ({
    tx: (t) => ((t - view.t) / view.len) * specSize.width,
    xToT: (x) => view.t + (x / specSize.width) * view.len,
    fy: (f) => (1 - (f - view.f0) / (view.f1 - view.f0)) * specSize.height,
    yToF: (y) => clamp(view.f0 + (1 - y / specSize.height) * (view.f1 - view.f0), 0, fmax),
  }), [view, specSize, fmax]);

  // ---------------------------------------------------------------- spectrogram tiles
  const [tiles, setTiles] = useState(null);
  const [tilesVersion, setTilesVersion] = useState(0);
  const [tileError, setTileError] = useState('');
  useEffect(() => {
    const cache = new TileCache({
      recording, windowSize: spec.windowSize, dbRange: spec.dbRange, colormap: spec.colormap,
      onTile: () => setTilesVersion(v => v + 1), onError: setTileError,
    });
    setTiles(cache);
    return () => cache.dispose();
  }, [recording, spec.windowSize]);
  useEffect(() => {
    if (!tiles) return;
    tiles.setAppearance(spec.dbRange, spec.colormap);
    setTilesVersion(v => v + 1);
  }, [tiles, spec.dbRange, spec.colormap]);

  // ---------------------------------------------------------------- selection and navigation
  const [selectedKey, setSelectedKey] = useState(null);
  const [hoverKey, setHoverKey] = useState(null);
  const [focusCls, setFocusCls] = useState(null);
  const [cursorT, setCursorT] = useState(0);
  const active = events.find(e => e.key === selectedKey) || null;

  const byTime = useMemo(() => [...events].sort((a, b) => a.t0 - b.t0), [events]);
  const navList = useMemo(
    () => byTime.filter(e => passes(e) && (!focusCls || e.cls === focusCls) && (!prefs.onlyUnreviewed || e.label === '')),
    [byTime, passes, focusCls, prefs.onlyUnreviewed],
  );
  const groups = useMemo(() => {
    const byClass = new Map();
    byTime.forEach(e => byClass.set(e.cls, [...(byClass.get(e.cls) || []), e]));
    return [...byClass].map(([cls, list]) => ({ cls, events: list }))
      .sort((a, b) => bestScore(b.events, scoreHi) - bestScore(a.events, scoreHi));
  }, [byTime, scoreHi]);

  const [toast, setToast] = useState({ text: null, hint: null, side: 'center' });
  const toastTimer = useRef(0);
  const showToast = useCallback((text, side = 'center', ms = TOAST_MS, hint = null) => {
    setToast({ text, hint, side });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(t => ({ ...t, text: null })), ms);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  const [pulse, setPulse] = useState({ key: null, at: 0 });
  const pulseEvent = useCallback((key) => {
    setPulse({ key, at: performance.now() });
    setTimeout(() => setPulse(p => ({ ...p })), PULSE_MS + 50);
  }, []);

  const playerRef = useRef(null);
  const select = useCallback((key) => {
    if (playerRef.current && playerRef.current.playing) playerRef.current.stop();
    setSelectedKey(key);
    const event = key && live.current.events?.find(e => e.key === key);
    if (!event) return;
    const { view: v, lanesSpan: span } = live.current;
    if (event.t0 < v.t || event.t1 > v.t + span) setView((event.t0 + event.t1) / 2 - span / 2);
    setCursorT(event.t0);
  }, [setView]);
  live.current.events = events;

  // Past the first / last event, stepping continues into the previous / next recording
  const step = useCallback((dir) => {
    let j;
    if (!active) j = dir > 0 ? 0 : navList.length - 1;
    else {
      const i = navList.findIndex(e => e.key === active.key);
      if (i >= 0) j = i + dir;
      else if (dir > 0) j = navList.findIndex(e => e.t0 > active.t0);
      else j = navList.map(e => e.t0 < active.t0).lastIndexOf(true);
    }
    if (j >= 0 && j < navList.length) { select(navList[j].key); return; }
    if (!navigation.step(dir, dir > 0 ? 'first' : 'last')) showToast(dir > 0 ? 'End of the last recording' : 'Start of the first recording');
  }, [active, navList, select, navigation, showToast]);

  const enteredRef = useRef(false);
  useEffect(() => {
    if (enteredRef.current) return;
    enteredRef.current = true;
    const first = entry === 'last' ? navList[navList.length - 1] : navList[0];
    select(first ? first.key : null);
  }, [entry, navList, select]);

  // ---------------------------------------------------------------- playback
  const [playing, setPlaying] = useState(false);
  const [eventOnly, setEventOnly] = useState(false);
  useEffect(() => {
    const player = new SegmentPlayer((a, b) => fetchAudioSegment(recording.id, a, b), AUDIO_CHUNK_SECONDS);
    playerRef.current = player;
    return () => player.dispose();
  }, [recording.id]);
  useEffect(() => { if (!isActive && playerRef.current) playerRef.current.stop(); }, [isActive]);

  const play = useCallback((from, to, { follow, only }) => {
    setEventOnly(only);
    setPlaying(true);
    playerRef.current.play(from, to, {
      onTick: (t) => {
        setCursorT(t);
        const { view: v, lanesSpan: span } = live.current;
        if (follow && t > v.t + span) setView(t);
      },
      onEnd: () => { setPlaying(false); setEventOnly(false); },
      onError: (err) => showToast(`Audio: ${err.message}`, 'center', 4000),
    });
  }, [setView, showToast]);
  const playFrom = useCallback((t) => {
    const { view: v } = live.current;
    if (t < v.t || t > v.t + v.len) setView(t - v.len * 0.1);
    play(t, duration, { follow: true, only: false });
  }, [play, setView, duration]);
  const togglePlay = () => (playing ? playerRef.current.stop() : playFrom(cursorT));
  const togglePlayEvent = () => {
    if (!active) return;
    if (playing && eventOnly) playerRef.current.stop();
    else play(active.t0, active.t1, { follow: false, only: true });
  };
  const moveCursor = useCallback((t) => {
    const next = clamp(t, 0, duration);
    setCursorT(next);
    if (playerRef.current.playing && !eventOnly) playFrom(next);
  }, [duration, eventOnly, playFrom]);

  // ---------------------------------------------------------------- editing
  const annotate = (value) => {
    if (!active) return;
    const event = active;
    const wasDrawnRemoval = event.detectionId === null && value === '';
    const i = navList.findIndex(e => e.key === event.key);
    store.update(event.key, { label: value });
    if (wasDrawnRemoval) {
      const neighbor = navList[i + 1] || navList[i - 1];
      setSelectedKey(neighbor && neighbor.key !== event.key ? neighbor.key : null);
      showToast(`Deleted ${event.cls} ${fmtTime(event.t0)}`, 'center', TOAST_MS, '⌘Z to undo');
    } else {
      if (prefs.autoAdvance && value !== '') step(1);
      pulseEvent(event.key);
    }
  };
  const deleteActive = () => { if (active && active.detectionId === null) annotate(''); };
  const undo = () => {
    if (!store.canUndo) { showToast('Nothing to undo'); return; }
    const key = store.undo();
    if (key) { select(key); pulseEvent(key); }
    showToast('↶ Undone');
  };
  const draw = ({ t0, t1, f0, f1 }) => {
    const cls = focusCls || active?.cls || projectClasses[0];
    const key = store.add({ cls, t0, t1, f0, f1 });
    setSelectedKey(key);
  };
  const reclassify = (cls) => {
    const key = store.reclassify(active.key, cls);
    setSelectedKey(key);
    pulseEvent(key);
  };
  const nudge = (edge, delta) => {
    if (!active) return;
    store.update(active.key, { [edge]: clamp(active[edge] + delta, 0, duration) });
  };

  // ---------------------------------------------------------------- popovers and panels
  const [popover, setPopover] = useState(null); // {cls, anchor}
  const [specOpen, setSpecOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const toggleFocus = (cls) => {
    const next = focusCls === cls ? null : cls;
    setFocusCls(next);
    if (next && (!active || active.cls !== next)) {
      const best = groups.find(g => g.cls === next)?.events.reduce((m, e) => (!m || (e.score ?? scoreHi) > (m.score ?? scoreHi) ? e : m), null);
      if (best) select(best.key);
    }
  };
  const jumpToBest = (cls) => {
    const best = groups.find(g => g.cls === cls)?.events.filter(e => e.score !== null).reduce((m, e) => (!m || e.score > m.score ? e : m), null);
    if (best) select(best.key);
  };

  // ---------------------------------------------------------------- keyboard
  const keyHandler = useRef(null);
  keyHandler.current = (e) => {
    if (!isActive) return;
    if (isTyping(e)) { if (e.key === 'Escape') e.target.blur(); return; }
    const k = e.key;
    if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    if (k === '?') { setHelpOpen(o => !o); return; }
    if (helpOpen) { if (k === 'Escape') setHelpOpen(false); return; }
    const status = STATUSES.find(s => s.key === k.toLowerCase());
    if (status && !e.metaKey && !e.ctrlKey && !e.altKey) { annotate(status.value); return; }
    if (k === 'K' || k === 'J') {
      if (!navigation.step(k === 'K' ? 1 : -1, 'first')) showToast(k === 'K' ? 'This is the last recording' : 'This is the first recording');
    } else if (k === 'ArrowRight' || k === 'k') step(1);
    else if (k === 'ArrowLeft' || k === 'j') step(-1);
    else if (k === ' ') { e.preventDefault(); togglePlay(); }
    else if (k === 'p') togglePlayEvent();
    else if (k === 'Backspace' || k === 'Delete') deleteActive();
    else if (k === 'Escape') {
      if (specOpen) setSpecOpen(false);
      else if (popover) setPopover(null);
      else if (focusCls) toggleFocus(focusCls);
      else setSelectedKey(null);
    } else if (active && '[]{}'.includes(k)) nudge('[]'.includes(k) ? 't0' : 't1', '[{'.includes(k) ? -NUDGE_SECONDS : NUDGE_SECONDS);
  };
  useEffect(() => {
    const handler = (e) => keyHandler.current(e);
    // Space is handled on keydown; without this a focused button would also be "clicked" on keyup
    // (in some webviews even after keydown was cancelled), restarting what was just paused
    const swallowSpace = (e) => { if (e.key === ' ' && !isTyping(e)) e.preventDefault(); };
    document.addEventListener('keydown', handler);
    document.addEventListener('keyup', swallowSpace);
    return () => {
      document.removeEventListener('keydown', handler);
      document.removeEventListener('keyup', swallowSpace);
    };
  }, []);

  // ---------------------------------------------------------------- bottom split
  const startSplit = (e) => {
    e.preventDefault();
    const start = prefs.bottomH;
    drag(e, (dx, dy) => setPrefs(p => ({ ...p, bottomH: clamp(start - dy, MIN_BOTTOM, window.innerHeight - 300) })));
  };

  // ---------------------------------------------------------------- render
  const dimmed = useCallback((e) => !passes(e) || e.label === 'no' || (focusCls && e.cls !== focusCls), [passes, focusCls]);
  const counts = { yes: 0, no: 0, uncertain: 0, '': 0 };
  let shown = 0;
  events.forEach(e => { if (passes(e)) { counts[e.label]++; shown++; } });
  const reviewed = shown - counts[''];
  const zoomSteps = ZOOM_STEPS.filter(z => z < duration);
  const position = active ? navList.findIndex(e => e.key === active.key) : -1;
  const popClass = popover && groups.find(g => g.cls === popover.cls);

  return (
    <>
      <header className="sc-header">
        <div className="sc-brand">Dipper <span>Soundscape</span></div>
        <div className="sc-fnav">
          {navigation.filter}
          <button title="Previous recording (Shift+J)" disabled={navigation.index <= 0} onClick={() => navigation.step(-1, 'first')}>‹</button>
          <select className="sc-mono" value={navigation.index} onChange={(e) => navigation.open(+e.target.value)} title="Recording">
            {navigation.items.map((r, i) => <option key={r.id} value={i}>{navigation.label(r, i)}</option>)}
          </select>
          <button title="Next recording (Shift+K)" disabled={navigation.index >= navigation.items.length - 1} onClick={() => navigation.step(1, 'first')}>›</button>
        </div>
        <div className="sc-file sc-mono"><span className="sc-muted">{fmtTime(duration)} · {(recording.sample_rate / 1000).toFixed(recording.sample_rate % 1000 ? 2 : 0)} kHz · {events.length} events</span></div>
        <div className="sc-prog">
          <div className="sc-pbar">
            {STATUSES.filter(s => s.value !== '').map(s => <i key={s.name} style={{ width: `${shown ? (counts[s.value] / shown) * 100 : 0}%`, background: s.color }} />)}
          </div>
          <span className="sc-mono">{reviewed}/{shown} reviewed · {events.length - shown} below threshold</span>
        </div>
      </header>
      <section className="sc-work">
        <div className="sc-toolbar">
          <button className={`sc-transport${playing && !eventOnly ? ' sc-on' : ''}`} title="Play from cursor (Space)" onClick={togglePlay}>{playing && !eventOnly ? '■' : '▶'}</button>
          <span className="sc-clock sc-mono">{fmtTime(cursorT)}</span>
          <div className="sc-sep" />
          <button title="Zoom out" onClick={() => { const c = view.t + view.len / 2, len = zoomSteps.find(z => z > view.len + 0.01) ?? duration; setView(c - len / 2, len); }}>−</button>
          <span className="sc-mono">{view.len >= 120 ? `${Math.round(view.len / 60)} min` : `${Math.round(view.len)} s`}</span>
          <button title="Zoom in" onClick={() => { const c = view.t + view.len / 2, len = [...zoomSteps].reverse().find(z => z < view.len - 0.01) ?? Math.min(MIN_VIEW_SECONDS, duration); setView(c - len / 2, len); }}>+</button>
          <div className="sc-sep" />
          <span className="sc-segctl" title="How events are drawn on the spectrogram">
            <button className={prefs.mode === 'time' ? 'sc-on' : ''} onClick={() => setPrefs(p => ({ ...p, mode: 'time' }))}>Time only</button>
            <button className={prefs.mode === 'box' ? 'sc-on' : ''} onClick={() => setPrefs(p => ({ ...p, mode: 'box' }))}>Time–frequency</button>
          </span>
          <label><input type="checkbox" checked={prefs.showTags} onChange={(e) => setPrefs(p => ({ ...p, showTags: e.target.checked }))} /> Tags</label>
          <label><input type="checkbox" checked={prefs.autoAdvance} onChange={(e) => setPrefs(p => ({ ...p, autoAdvance: e.target.checked }))} /> Auto-advance</label>
          <label title="Prev / next / auto-advance skip events that already have a verdict">
            <input type="checkbox" checked={prefs.onlyUnreviewed} onChange={(e) => setPrefs(p => ({ ...p, onlyUnreviewed: e.target.checked }))} /> Unreviewed only</label>
          <div className="sc-sep" />
          <button ref={specButtonRef} className={`sc-specBtn${specOpen ? ' sc-on' : ''}`} title="Spectrogram settings: window size, dB range, colormap" onClick={() => setSpecOpen(o => !o)}>Spectrogram ⚙</button>
          {tileError && <span className="sc-err" title={tileError}>⚠ {tileError.slice(0, 60)}</span>}
          {store.saveError && <span className="sc-err" title={store.saveError} onClick={store.clearSaveError}>⚠ Not saved: {store.saveError.slice(0, 60)}</span>}
          <div className="sc-tb-right">
            <span className="sc-legend">
              <span><i />unreviewed</span><span><i style={{ borderStyle: 'solid', background: '#64748b' }} />accepted</span>
              <span><i style={{ borderStyle: 'dashed' }} />uncertain</span><span><i style={{ border: '1px solid #64748b', opacity: 0.3 }} />rejected</span>
            </span>
            {focusCls && (
              <span className="sc-focusbar sc-on" style={{ '--fc': colors[focusCls] }} title={`Focused on ${focusCls}: prev/next limited to ${navList.length} events`}>
                ◉ {focusCls} · {navList.length}<button title="Exit focus (Esc)" onClick={() => toggleFocus(focusCls)}>Exit ✕</button>
              </span>
            )}
            <button className="sc-helpBtn" title="Keyboard shortcuts (?)" onClick={() => setHelpOpen(true)}>?</button>
          </div>
        </div>

        <Overview duration={duration} events={events} colors={colors} dimmed={dimmed} view={view}
          lanesFraction={specSize.width ? lanesSize.width / specSize.width : 1}
          onViewTime={(t) => setView(t)} onSeek={(t) => setView(t)} />

        <SpectrogramPane specRef={specRef} size={specSize} recording={recording} tiles={tiles} tilesVersion={tilesVersion}
          view={view} scale={scale} mode={prefs.mode} events={events} activeKey={selectedKey} hoverKey={hoverKey}
          showTags={prefs.showTags} colors={colors}
          isBelow={(e) => !passes(e)} isUnfocused={(e) => focusCls !== null && e.cls !== focusCls}
          cursorT={cursorT} onSelect={select} onCursor={moveCursor} onViewTime={(t) => setView(t)} onZoom={zoomAround}
          onFreqRange={setFreqRange} onPreview={store.preview} onEditEnd={store.finishPreview} onDraw={draw} onHover={setHoverKey} />

        <div className="sc-splitter" title="Drag to resize · double-click to reset" onMouseDown={startSplit}
          onDoubleClick={() => setPrefs(p => ({ ...p, bottomH: DEFAULT_BOTTOM }))} />
        <div className="sc-bottom">
          <div className="sc-lanecol">
            <SpeciesChips groups={groups} colors={colors} passes={passes} thresholdOf={thresholdOf} formatScore={formatScore}
              focusCls={focusCls} onFocus={toggleFocus}
              onName={(cls, anchor) => { jumpToBest(cls); setPopover({ cls, anchor }); }} />
            <Lanes wrapRef={lanesRef} size={lanesSize} specWidth={specSize.width} recording={recording} view={view} scale={scale}
              groups={groups} colors={colors} passes={passes} scoreNorm={scoreNorm} focusCls={focusCls} activeKey={selectedKey}
              hoverKey={hoverKey} pulse={pulse} cursorT={cursorT} onSelect={select} onCursor={moveCursor} onHover={setHoverKey}
              onPreview={store.preview} onEditEnd={store.finishPreview} onViewTime={(t) => setView(t)} onZoom={zoomAround}>
              <div className={`sc-ltoast sc-${toast.side}${toast.text ? ' sc-show' : ''}`}>
                {toast.text}{toast.hint && <small>{toast.hint}</small>}
              </div>
            </Lanes>
          </div>
          <EventInspector event={active} classes={projectClasses} colors={colors} headshots={headshots} position={position}
            total={navList.length} threshold={active && active.score !== null ? thresholdOf(active.cls) : null}
            scoreNorm={scoreNorm} playing={playing && eventOnly}
            onStep={step} onVerdict={annotate} onPlay={togglePlayEvent} onReclassify={reclassify}
            onComment={(text) => store.setComment(active.key, text)} onCommentDone={() => store.saveComment(active.key)}
            onDelete={deleteActive} />
        </div>
      </section>

      {popover && popClass && (
        <ThresholdPopover cls={popover.cls} anchor={popover.anchor} color={colors[popover.cls]} events={popClass.events}
          range={[scoreLo, scoreHi]} threshold={thresholdOf(popover.cls)} focused={focusCls === popover.cls} formatScore={formatScore}
          onThreshold={(v) => setThreshold(popover.cls, v)} onJumpToTop={() => jumpToBest(popover.cls)}
          onToggleFocus={() => toggleFocus(popover.cls)} onClose={() => setPopover(null)} />
      )}
      {specOpen && (
        <SpectrogramSettings settings={spec} sampleRate={recording.sample_rate} anchor={specButtonRef.current}
          onChange={setSpec} onClose={() => setSpecOpen(false)} />
      )}
      {helpOpen && <ShortcutsHelp onClose={() => setHelpOpen(false)} />}
    </>
  );
}

function ShortcutsHelp({ onClose }) {
  const rows = [
    ['A S D F', 'Accept / reject / uncertain / not reviewed (on an event you drew, F deletes it)'],
    ['J K or ← →', 'Previous / next event above its threshold (within the focused class if focused; unreviewed only if ticked)'],
    ['Shift + J K', 'Previous / next recording. Stepping past the last event of a recording opens the next one'],
    ['Space', 'Play from the cursor / pause (the cursor stays where it stopped)'],
    ['P', 'Play the selected event only'],
    ['Click spectrogram or lanes', 'Set the playback cursor (jumps playback if already playing)'],
    ['Drag spectrogram', 'Pan · ⌘/Ctrl + scroll to zoom'],
    ['Drag the kHz handles', 'Crop the visible frequency range · double-click a handle to reset'],
    ['Shift + drag', 'Draw a new event (in Time–frequency mode with frequency bounds)'],
    ['Drag event edges', 'Adjust start / end, on the spectrogram or in the lanes · drag the body to move'],
    ['[ ] · { }', 'Nudge start · nudge end by 50 ms'],
    ['⌫', 'Delete the selected event (events you drew)'],
    ['⌘/Ctrl + Z', 'Undo the last change and jump back to it'],
    ['Click class chip', 'Jump to its top hit and set its threshold'],
    ['◎ / double-click chip', 'Focus on one class'],
    ['Esc', 'Close popover → exit focus → deselect'],
    ['?', 'Show this panel'],
  ];
  return (
    <div className="sc-help-bg sc-open" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sc-help">
        <h3>Keyboard &amp; mouse <button onClick={onClose}>✕</button></h3>
        <dl>{rows.flatMap(([keys, text]) => [<dt key={`${keys}-k`}><kbd>{keys}</kbd></dt>, <dd key={`${keys}-d`}>{text}</dd>])}</dl>
      </div>
    </div>
  );
}
