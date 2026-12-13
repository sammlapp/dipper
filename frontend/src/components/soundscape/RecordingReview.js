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
const CURSOR_JUMP_SECONDS = 1.5;
const MIN_VIEW_SECONDS = 2;
const MIN_BOTTOM = 110;
const DEFAULT_BOTTOM = 240;
const TOAST_MS = 1500;
const PULSE_MS = 900;
const ZOOM_STEPS = [2, 4, 8, 15, 30, 60, 90, 300, 900, 3600];

const shortName = (path) => path.split(/[\\/]/).slice(-1)[0];
const bestScore = (list, drawnScore) => list.reduce((m, e) => Math.max(m, e.score ?? drawnScore), -Infinity);

/** Class colors stay the same while a recording is open, whatever is added to it. */
function useClassColors(events, projectClasses) {
  const assigned = useRef(new Map());
  const map = assigned.current;
  const unassigned = [...events].sort((a, b) => a.t0 - b.t0).map(e => e.cls).concat(projectClasses).filter(c => !map.has(c));
  [...new Set(unassigned)].forEach(cls => map.set(cls, PALETTE[map.size % PALETTE.length]));
  return Object.fromEntries(map);
}

/**
 * Loads the events of one recording, then shows the review workspace.
 *
 * `task` (the focus view of an annotation task in the Review tab): the task's clips of the
 * recording are the candidates being reviewed, and stepping goes through the task's clips:
 * {path, id, clipId (the clip to show), position, total (of the clip's bin), progress ({yes, no,
 * uncertain, total}), binLabel, step(dir, unreviewedOnly) -> bool, stepBin(dir) -> bool, exit(),
 * onSync(candidates): every change to a candidate's label or comment}.
 *
 * `onReady` is called once the recording's events are loaded and the spectrogram of its first view is
 * drawn (or loading failed), so a caller can keep showing the previous recording until then. A
 * workspace that is not `visible` does not take the keyboard or `flushRef`.
 */
export default function RecordingReview({
  recordingId, userId, flushRef, task = null, visible = true, onReady = null, isActive, ...rest
}) {
  const store = useRecordingEvents({ recordingId, userId, task });
  useEffect(() => { if (visible) flushRef.current = store.flush; }, [flushRef, store.flush, visible]);
  useEffect(() => { if (store.error && onReady) onReady(); }, [store.error]);
  if (store.loading) return <div className="sc-work"><div className="sc-busy sc-on"><div><div className="sc-lmsg">Loading recording…</div></div></div></div>;
  if (store.error) return <div className="sc-work"><div className="sc-busy sc-on"><div><div className="sc-err">{store.error}</div></div></div></div>;
  return <Workspace store={store} task={task} isActive={isActive && visible} onReady={onReady} {...rest} />;
}

function Workspace({
  store, task, projectClasses, headshots, loadHeadshots, prefs, setPrefs, thresholds, setThreshold, spec, setSpec, navigation = null, entry = 'first', isActive, onReady,
}) {
  const { recording, events, scoreRange } = store;
  // model classes, then classes created in review (this project's, and any just created here)
  const reviewClasses = useMemo(
    () => [...new Set([...projectClasses, ...store.extraClasses, ...events.map(e => e.cls)])], [projectClasses, store.extraClasses, events]);
  const duration = recording.duration, fmax = recording.sample_rate / 2;
  const colors = useClassColors(events, reviewClasses);
  useEffect(() => { loadHeadshots([...new Set(events.map(e => e.cls))]); }, [loadHeadshots]);

  const reviewedCount = events.filter(e => e.label !== '').length;
  useEffect(() => { if (navigation) navigation.reportReviewed(recording.id, reviewedCount); }, [recording.id, reviewedCount]);
  // The task's grid shows the labels and comments of its clips
  const candidateState = task ? events.filter(e => e.clipId !== null).map(e => `${e.clipId}\u0001${e.label}\u0001${e.comment}`).join('\n') : '';
  useEffect(() => {
    if (task) task.onSync(events.filter(e => e.clipId !== null).map(e => ({ clipId: e.clipId, label: e.label, comment: e.comment })));
  }, [candidateState]);

  // Scores may be probabilities or logits: bars, thresholds and histograms use the observed range
  const scoreLo = Math.min(0, Math.floor(scoreRange.min)), scoreHi = Math.max(1, Math.ceil(scoreRange.max));
  const scoreNorm = useCallback((v) => clamp((v - scoreLo) / (scoreHi - scoreLo), 0, 1), [scoreLo, scoreHi]);
  const formatScore = (v) => (scoreHi - scoreLo <= 1 ? v.toFixed(2).replace(/^0/, '') : v.toFixed(1));
  const thresholdOf = useCallback((cls) => thresholds[cls] ?? scoreLo, [thresholds, scoreLo]);
  // In a task every event is shown (the task chose its candidates; the other tasks' clips are the backdrop); without a task
  // each class has its review threshold
  const passes = useCallback((e) => task !== null || e.label !== '' || e.score === null || e.score >= thresholdOf(e.cls), [thresholdOf, task]);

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

  const specReady = specSize.width > 0 && !!tiles && tiles.covers(view.t, view.t + view.len);
  const readyReported = useRef(false);
  useEffect(() => {
    if (onReady && !readyReported.current && (specReady || tileError)) { readyReported.current = true; onReady(); }
  }, [specReady, tileError, tilesVersion]);

  // ---------------------------------------------------------------- selection and navigation
  const [selectedKey, setSelectedKey] = useState(null);
  const [hoverKey, setHoverKey] = useState(null);
  // kept in prefs: the workspace is remounted for each recording and stepping must stay on the class.
  // A task is reviewed clip by clip (`task.step`), so there is no class focus in it.
  const focusCls = task ? null : prefs.focusCls;
  const setFocusCls = useCallback((cls) => setPrefs(p => ({ ...p, focusCls: cls })), [setPrefs]);
  const [cursorT, setCursorT] = useState(0);
  const [classFocusKey, setClassFocusKey] = useState(null);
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

  // Past the first / last event, stepping continues into the previous / next recording (in a task: the previous / next clip of the task)
  const step = useCallback((dir) => {
    if (task) {
      if (!task.step(dir, prefs.onlyUnreviewed)) showToast(dir > 0 ? 'End of the task' : 'Start of the task');
      return;
    }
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
  }, [active, navList, select, navigation, task, prefs.onlyUnreviewed, showToast]);

  const enteredRef = useRef(false);
  useEffect(() => {
    if (task) return;
    if (enteredRef.current) return;
    enteredRef.current = true;
    if (entry.time !== undefined) {
      // Opened at a time: the event there (the closest start if several), else just show that time
      const here = navList.filter(e => e.t0 <= entry.time && entry.time < e.t1);
      const nearest = here.sort((a, b) => Math.abs(a.t0 - entry.time) - Math.abs(b.t0 - entry.time))[0];
      if (nearest) select(nearest.key);
      else { select(null); setView(entry.time); setCursorT(entry.time); }
      return;
    }
    const first = entry === 'last' ? navList[navList.length - 1] : navList[0];
    select(first ? first.key : null);
  }, [entry, navList, select, setView]);
  // A task shows the event of its current clip
  useEffect(() => {
    if (!task) return;
    const candidate = live.current.events.find(e => e.clipId === task.clipId);
    select(candidate ? candidate.key : null);
  }, [task && task.clipId]);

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
    // The player stops what it plays first, which reports the old run's end; set the state after that
    playerRef.current.play(from, to, {
      onTick: (t) => {
        setCursorT(t);
        const { view: v, lanesSpan: span } = live.current;
        if (follow && t > v.t + span) setView(t);
      },
      onEnd: () => { setPlaying(false); setEventOnly(false); },
      onError: (err) => showToast(`Audio: ${err.message}`, 'center', 4000),
    });
    setEventOnly(only);
    setPlaying(true);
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

  const jumpCursor = (delta) => {
    const t = clamp(cursorT + delta, 0, duration);
    const { view: v, lanesSpan: span } = live.current;
    if (t < v.t || t > v.t + span) setView(t - span / 2);
    moveCursor(t);
  };

  // ---------------------------------------------------------------- editing
  const annotate = (value) => {
    if (!active) return;
    const event = active;
    const wasDrawnRemoval = event.modelClass === null && value === '';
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
  const deleteActive = () => { if (active && active.modelClass === null) annotate(''); };
  const undo = () => {
    if (!store.canUndo) {
      // This recording's history is empty: continue with the task's (changes made in other recordings)
      if (task) task.undoPrevious().then(done => showToast(done ? '↶ Undone' : 'Nothing to undo'));
      else showToast('Nothing to undo');
      return;
    }
    const key = store.undo();
    if (key) { select(key); pulseEvent(key); }
    showToast('↶ Undone');
  };
  const draw = ({ t0, t1, f0, f1 }) => {
    const cls = focusCls || active?.cls || events.find(e => task && e.clipId === task.clipId)?.cls || projectClasses[0];
    const key = store.add({ cls, t0, t1, f0, f1 });
    setSelectedKey(key);
    setClassFocusKey(key); // the class box takes the keyboard, to type the species of the new event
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
    if (task && (k === 'u' || k === 'i' || k === 'K' || k === 'J')) {
      if (!task.stepBin(k === 'i' || k === 'K' ? 1 : -1)) showToast('No more bins in that direction');
    } else if (k === 'K' || k === 'J') {
      if (!navigation.step(k === 'K' ? 1 : -1, 'first')) showToast(k === 'K' ? 'This is the last recording' : 'This is the first recording');
    } else if (k === 'ArrowRight' || k === 'k') step(1);
    else if (k === 'ArrowLeft' || k === 'j') step(-1);
    else if (k === ' ') { e.preventDefault(); togglePlay(); }
    else if (k === 'p') togglePlayEvent();
    else if (k === 'Enter' && active) { e.preventDefault(); setClassFocusKey(active.key); }
    else if (k === ',' || k === '.') jumpCursor(k === '.' ? CURSOR_JUMP_SECONDS : -CURSOR_JUMP_SECONDS);
    else if (k === 'Backspace' || k === 'Delete') deleteActive();
    else if (k === 'Escape') {
      e.preventDefault(); // the Review tab would otherwise take this Escape for the grid's
      if (specOpen) setSpecOpen(false);
      else if (popover) setPopover(null);
      else if (focusCls) toggleFocus(focusCls);
      else if (task) task.exit();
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
  const dimmed = useCallback((e) => !passes(e) || e.label === 'no' || (focusCls && e.cls !== focusCls) || (task && e.clipId === null), [passes, focusCls, task]);
  const counts = { yes: 0, no: 0, uncertain: 0, '': 0 };
  let shown = 0;
  events.forEach(e => { if (passes(e)) { counts[e.label]++; shown++; } });
  const reviewed = shown - counts[''];
  const zoomSteps = ZOOM_STEPS.filter(z => z < duration);
  const position = task ? (active && active.clipId !== null ? task.position : -1) : active ? navList.findIndex(e => e.key === active.key) : -1;
  const popClass = popover && groups.find(g => g.cls === popover.cls);

  return (
    <>
      <header className="sc-header">
        <div className="sc-brand">Dipper <span>{task ? 'Focus' : 'Soundscape'}</span></div>
        {task ? (
          <div className="sc-fnav">
            <button title="Previous bin (U)" disabled={!task.canStepBin(-1)} onClick={() => task.stepBin(-1)}>‹</button>
            <span className="sc-mono" title="Current bin of the annotation task">{task.binLabel}</span>
            <button title="Next bin (I)" disabled={!task.canStepBin(1)} onClick={() => task.stepBin(1)}>›</button>
            <button title="Back to the grid (Esc)" onClick={task.exit}>▦ Grid</button>
          </div>
        ) : (
          <div className="sc-fnav">
            {navigation.filter}
            <button title="Previous recording (Shift+J)" disabled={navigation.index <= 0} onClick={() => navigation.step(-1, 'first')}>‹</button>
            <select className="sc-mono" value={navigation.index} onChange={(e) => navigation.open(+e.target.value)} title="Recording">
              {navigation.items.map((r, i) => <option key={r.id} value={i}>{navigation.label(r, i)}</option>)}
            </select>
            <button title="Next recording (Shift+K)" disabled={navigation.index >= navigation.items.length - 1} onClick={() => navigation.step(1, 'first')}>›</button>
          </div>
        )}
        <div className="sc-file sc-mono"><span className="sc-muted">{task && `${shortName(recording.filename)} · `}{fmtTime(duration)} · {(recording.sample_rate / 1000).toFixed(recording.sample_rate % 1000 ? 2 : 0)} kHz · {events.length} events</span></div>
        <div className="sc-prog">
          <div className="sc-pbar">
            {task
              ? STATUSES.filter(s => s.value !== '').map(s => <i key={s.name} style={{ width: `${(task.progress[s.value] / task.progress.total) * 100}%`, background: s.color }} />)
              : STATUSES.filter(s => s.value !== '').map(s => <i key={s.name} style={{ width: `${shown ? (counts[s.value] / shown) * 100 : 0}%`, background: s.color }} />)}
          </div>
          <span className="sc-mono">{task
            ? `${task.progress.yes + task.progress.no + task.progress.uncertain}/${task.progress.total} clips of this bin reviewed`
            : `${reviewed}/${shown} reviewed · ${events.length - shown} below threshold`}</span>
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
            <button className={prefs.mode === 'time' ? 'sc-on' : ''} onClick={() => setPrefs(p => ({ ...p, mode: 'time' }))}>Time</button>
            <button className={prefs.mode === 'box' ? 'sc-on' : ''} onClick={() => setPrefs(p => ({ ...p, mode: 'box' }))}>Bbox</button>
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
          isBelow={(e) => !passes(e)} isUnfocused={(e) => (focusCls !== null && e.cls !== focusCls) || (task !== null && e.clipId === null)}
          cursorT={cursorT} onSelect={select} onCursor={moveCursor} onViewTime={(t) => setView(t)} onZoom={zoomAround}
          onFreqRange={setFreqRange} onPreview={store.preview} onEditEnd={store.finishPreview} onDraw={draw} onHover={setHoverKey} />

        <div className="sc-splitter" title="Drag to resize · double-click to reset" onMouseDown={startSplit}
          onDoubleClick={() => setPrefs(p => ({ ...p, bottomH: DEFAULT_BOTTOM }))} />
        <div className="sc-bottom">
          <div className="sc-lanecol">
            {!task && (
              <SpeciesChips groups={groups} colors={colors} passes={passes} thresholdOf={thresholdOf} formatScore={formatScore}
                focusCls={focusCls} onFocus={toggleFocus}
                onName={(cls, anchor) => { jumpToBest(cls); setPopover({ cls, anchor }); }} />
            )}
            <Lanes wrapRef={lanesRef} size={lanesSize} specWidth={specSize.width} recording={recording} view={view} scale={scale}
              groups={groups} colors={colors} passes={passes} scoreNorm={scoreNorm} focusCls={focusCls} activeKey={selectedKey}
              hoverKey={hoverKey} pulse={pulse} cursorT={cursorT} onSelect={select} onCursor={moveCursor} onHover={setHoverKey}
              onPreview={store.preview} onEditEnd={store.finishPreview} onViewTime={(t) => setView(t)} onZoom={zoomAround}>
              <div className={`sc-ltoast sc-${toast.side}${toast.text ? ' sc-show' : ''}`}>
                {toast.text}{toast.hint && <small>{toast.hint}</small>}
              </div>
            </Lanes>
          </div>
          <EventInspector event={active} classes={reviewClasses} colors={colors} headshots={headshots} position={position}
            total={task ? task.total : navList.length} threshold={!task && active && active.score !== null ? thresholdOf(active.cls) : null}
            scoreNorm={scoreNorm} playing={playing && eventOnly}
            onStep={step} onVerdict={annotate} onPlay={togglePlayEvent} onReclassify={reclassify}
            onComment={(text) => store.setComment(active.key, text)} onCommentDone={() => store.saveComment(active.key)}
            onDelete={deleteActive}
            focusClass={active !== null && active.key === classFocusKey} onClassFocused={() => setClassFocusKey(null)} />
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
    ['J K or ← →', 'Previous / next event above its threshold (within the focused class if focused; unreviewed only if ticked). In a task: previous / next clip of the task (other events are shown and editable, but not stepped through)'],
    ['Shift + J K · U I', 'Previous / next recording (Soundscape; stepping past the last event of a recording opens the next one). In a task: previous / next bin'],
    ['Space', 'Play from the cursor / pause (the cursor stays where it stopped)'],
    ['P', 'Play the selected event only'],
    [', .', 'Move the cursor 1.5 s back / forward (jumps playback if playing)'],
    ['Click spectrogram or lanes', 'Set the playback cursor (jumps playback if already playing)'],
    ['Drag spectrogram', 'Pan · ⌘/Ctrl + scroll to zoom'],
    ['Drag the kHz handles', 'Crop the visible frequency range · double-click a handle to reset'],
    ['Shift + drag', 'Draw a new event (in Time–frequency mode with frequency bounds)'],
    ['Drag event edges', 'Adjust start / end, on the spectrogram or in the lanes · drag the body to move'],
    ['[ ] · { }', 'Nudge start · nudge end by 50 ms'],
    ['⌫', 'Delete the selected event (events you drew)'],
    ['⌘/Ctrl + Z', 'Undo the last change and jump back to it'],
    ['Click class chip', 'Jump to its top hit and set its threshold (Soundscape tab)'],
    ['◎ / double-click chip', 'Focus on one class (Soundscape tab)'],
    ['Esc', 'Close popover → exit class focus → deselect (in a task: back to the grid)'],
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
