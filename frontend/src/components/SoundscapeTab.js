/**
 * Soundscape tab: review the detections of a recording on its spectrogram, one recording at a
 * time (the project's "focus" view; the grid in the Review tab reviews clips of an annotation
 * task). Shows every detection in the project database for the recording, not only those
 * assigned to a task, and saves the reviewer's annotations as they are made.
 */
import {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { useProjectContext } from '../hooks/useProject';
import { getBackendUrl } from '../utils/backendConfig';
import { readSpectrogramSettings, writeSpectrogramSettings } from '../utils/reviewSettings';
import {
  createDetections, fetchHeadshotUrls, listRecordings,
} from '../utils/soundscapeApi';
import { getUserId, setUserId } from '../utils/userId';
import RecordingReview from './soundscape/RecordingReview';
import './soundscape/soundscape.css';

const LIST_LIMIT = 2000;

const toSpec = (stored) => ({
  windowSize: stored.spec_window_size, dbRange: stored.dB_range, colormap: stored.spectrogram_colormap,
});

const shortName = (path) => path.split(/[\\/]/).slice(-1)[0];

function EmptyState({ title, children }) {
  return (
    <div className="sc-root" style={{ alignItems: 'center', justifyContent: 'center' }}>
      <div className="sc-card" style={{ padding: '22px 26px', maxWidth: 560 }}>
        <h3 style={{ margin: '0 0 8px' }}>{title}</h3>
        {children}
      </div>
    </div>
  );
}

function CreateDetections({ onCreated }) {
  const [threshold, setThreshold] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await createDetections(Number(threshold));
      onCreated();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="sc-muted">
        The project has no detections yet. Detections are the scores at or above a threshold; this view shows all of
        them, and each class gets its own review threshold. Choose a low one to keep more to look at.
      </p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <label>Detect scores ≥ <input type="text" inputMode="decimal" value={threshold} style={{ width: 70 }}
          onChange={(e) => setThreshold(e.target.value)} /></label>
        <button disabled={busy || threshold.trim() === '' || Number.isNaN(Number(threshold))} onClick={submit}>
          {busy ? 'Creating…' : 'Create detections'}
        </button>
      </div>
      {error && <p className="sc-err">{error}</p>}
    </>
  );
}

export default function SoundscapeTab({ isActive }) {
  const { project } = useProjectContext();
  const [userId, setUserIdState] = useState(getUserId);
  const [draftUser, setDraftUser] = useState('');
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [listState, setListState] = useState('idle'); // idle | loading | ready | error
  const [listError, setListError] = useState('');
  // The recording on screen stays until the next one is loaded and drawn (in a hidden stage), as in
  // the Review tab's focus view (`TaskFocus`), so stepping never shows a blank workspace
  const [shownId, setShownId] = useState(null);
  const frozenStage = useRef(null);
  const [deployments, setDeployments] = useState([]);
  const [deploymentId, setDeploymentId] = useState(null);
  const [index, setIndex] = useState(0);
  const [entry, setEntry] = useState('first');
  const [spec, setSpecState] = useState(() => toSpec(readSpectrogramSettings()));
  const [thresholds, setThresholds] = useState({});
  const [headshots, setHeadshots] = useState({});
  const [prefs, setPrefs] = useState({
    mode: 'time', viewLen: 10, bottomH: 240, showTags: true, autoAdvance: true, onlyUnreviewed: false, focusCls: null,
  });
  const flushRef = useRef(null);

  // The grid view shares the spectrogram settings: pick up changes made there
  useEffect(() => { if (isActive) setSpecState(toSpec(readSpectrogramSettings())); }, [isActive]);
  useEffect(() => { if (isActive) setUserIdState(getUserId()); }, [isActive]);

  const setSpec = useCallback((next) => {
    setSpecState(next);
    writeSpectrogramSettings({ spec_window_size: next.windowSize, dB_range: next.dbRange, spectrogram_colormap: next.colormap });
  }, []);

  const loadList = useCallback(async () => {
    setListState('loading');
    try {
      const data = await listRecordings({ userId, deploymentId, offset: 0, limit: LIST_LIMIT });
      setItems(data.recordings);
      setTotal(data.total);
      setIndex(0);
      setEntry('first');
      setListState('ready');
    } catch (err) {
      setListError(err.message);
      setListState('error');
    }
  }, [userId, deploymentId]);

  useEffect(() => {
    if (isActive && project && userId) loadList();
  }, [isActive, project, userId, deploymentId, loadList]);

  useEffect(() => {
    if (!isActive || !project) return;
    (async () => {
      try {
        const backendUrl = await getBackendUrl();
        setDeployments((await (await fetch(`${backendUrl}/project/deployments`)).json()).deployments);
      } catch (err) {
        console.warn('Deployments unavailable:', err.message);
      }
    })();
  }, [isActive, project]);

  const open = useCallback(async (i, how) => {
    if (flushRef.current) await flushRef.current();
    setEntry(how);
    setIndex(i);
  }, []);

  const navigation = useMemo(() => ({
    items,
    index,
    open: (i) => open(i, 'first'),
    step: (dir, how) => {
      const next = index + dir;
      if (next < 0 || next >= items.length) return false;
      open(next, how);
      return true;
    },
    label: (r, i) => `${i + 1}/${items.length} · ${r.deployment} · ${shortName(r.filename)} · ${r.annotations ? `${r.annotations}/` : ''}${r.detections}`,
    filter: (
      <select value={deploymentId ?? ''} title="Deployment"
        onChange={(e) => setDeploymentId(e.target.value === '' ? null : Number(e.target.value))}>
        <option value="">All deployments</option>
        {deployments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
    ),
  }), [items, index, open, deploymentId, deployments]);

  const addHeadshots = useCallback(async (classNames) => {
    try {
      const urls = await fetchHeadshotUrls(classNames);
      setHeadshots(prev => ({ ...prev, ...urls }));
    } catch (err) {
      console.warn('Species headshots unavailable:', err.message);
    }
  }, []);

  if (!project) {
    return <EmptyState title="Soundscape review"><p className="sc-muted">Open a project in the Project tab first.</p></EmptyState>;
  }
  if (!userId) {
    return (
      <EmptyState title="Who is reviewing?">
        <p className="sc-muted">Annotations are recorded under your user id.</p>
        <div style={{ display: 'flex', gap: 8 }}>
          <input type="text" value={draftUser} placeholder="user id" onChange={(e) => setDraftUser(e.target.value)} />
          <button disabled={!draftUser.trim()} onClick={() => { setUserId(draftUser); setUserIdState(getUserId()); }}>Continue</button>
        </div>
      </EmptyState>
    );
  }
  if (listState === 'error') return <EmptyState title="Could not list the recordings"><p className="sc-err">{listError}</p></EmptyState>;
  if (listState !== 'ready') return <EmptyState title="Soundscape review"><p className="sc-muted">Loading recordings…</p></EmptyState>;
  if (items.length === 0) {
    return (
      <EmptyState title="No recordings with detections">
        {deploymentId === null ? <CreateDetections onCreated={loadList} /> : (
          <>
            <p className="sc-muted">This deployment has no detections.</p>
            {navigation.filter}
          </>
        )}
      </EmptyState>
    );
  }

  const current = items[index];
  const pending = shownId !== null && current.id !== shownId && frozenStage.current !== null;
  const currentStage = { id: current.id, entry, navigation: { ...navigation, total } };
  if (!pending) frozenStage.current = currentStage;

  const stage = ({ id, entry: stageEntry, navigation: stageNavigation }, visible) => (
    <div key={id} className={`sc-stage${visible ? '' : ' sc-stage-hidden'}`}>
      <RecordingReview
        recordingId={id}
        userId={userId}
        flushRef={flushRef}
        visible={visible}
        onReady={() => setShownId(id)}
        projectClasses={project.class_labels}
        headshots={headshots}
        loadHeadshots={addHeadshots}
        prefs={prefs}
        setPrefs={setPrefs}
        thresholds={thresholds}
        setThreshold={(cls, value) => setThresholds(prev => ({ ...prev, [cls]: value }))}
        spec={spec}
        setSpec={setSpec}
        navigation={{
          ...stageNavigation,
          reportReviewed: (recordingId, count) => setItems(prev => prev.map(r => (r.id === recordingId && r.annotations !== count ? { ...r, annotations: count } : r))),
        }}
        entry={stageEntry}
        isActive={isActive && visible && !pending}
      />
    </div>
  );

  // One keyed list, so the stage that was loading keeps its state when it becomes the visible one
  const stages = [stage(pending ? frozenStage.current : currentStage, true)];
  if (pending) stages.push(stage(currentStage, false));
  return (
    <div className="sc-root" style={{ '--bottomH': `${prefs.bottomH}px` }}>
      {stages}
    </div>
  );
}
