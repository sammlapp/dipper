/**
 * Soundscape tab: review a recording on its spectrogram, one recording at a time, whatever the
 * species. The events are the putative detections of the recording: the clips of every annotation
 * task of the project (a task that selects all clips above a threshold fills it with everything
 * the model found). The reviewer cycles through all of them, or one species ("focus"), and
 * each annotation is saved as it is made, under the task its clip belongs to. The Review tab's
 * focus view steps through one task's clips instead.
 */
import {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { useProjectContext } from '../hooks/useProject';
import { getBackendUrl } from '../utils/backendConfig';
import { readSpectrogramSettings, writeSpectrogramSettings } from '../utils/reviewSettings';
import { fetchHeadshotUrls, listRecordings } from '../utils/soundscapeApi';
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

/**
 * `openRequest` ({recordingId, time, item, ts}) opens one recording at a time. A recording without
 * clips in any task is not in the list: the request's `item` is put at the front of it.
 */
export default function SoundscapeTab({ isActive, openRequest }) {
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
  const pendingRequest = useRef(null); // the list is loaded on activation; it opens this recording
  useEffect(() => { if (openRequest) pendingRequest.current = openRequest; }, [openRequest]);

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
      const request = pendingRequest.current;
      pendingRequest.current = null;
      let recordings = data.recordings, at = recordings.findIndex(r => request && r.id === request.recordingId);
      if (request && at < 0) { recordings = [request.item, ...recordings]; at = 0; }
      setItems(recordings);
      setTotal(data.total + (recordings.length - data.recordings.length));
      setIndex(Math.max(at, 0));
      setEntry(request ? { time: request.time } : 'first');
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
      <EmptyState title="No putative detections yet">
        {deploymentId === null ? (
          <p className="sc-muted">
            This view shows the clips of the project's annotation tasks, for any species. Create an annotation task in the
            Annotation Tasks tab; for everything a model found, select all clips scoring at least a threshold, for all species.
          </p>
        ) : (
          <>
            <p className="sc-muted">No annotation task has clips in this deployment.</p>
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
