/**
 * Focus view of the Review tab: the clip of an annotation task that is open in the grid, shown on
 * the spectrogram of its recording. The task's clips of the recording are the candidates being
 * reviewed; previous / next / auto-advance go through the task's clips only. The putative
 * detections of the project's other tasks (other species, other selections) are drawn too and
 * can be edited, but are not stepped through, and there are no species widgets: the task is the
 * unit of review. Reviewing everything of a recording, any species, is the Soundscape tab. The Review tab owns the position in the task (`ReviewTab`); this connects it to the
 * recording workspace.
 */
import { useCallback, useRef, useState } from 'react';
import { fetchHeadshotUrls } from '../../utils/soundscapeApi';
import RecordingReview from './RecordingReview';
import './soundscape.css';

const DEFAULT_PREFS = {
  mode: 'time', viewLen: 10, bottomH: 240, showTags: true, autoAdvance: true, onlyUnreviewed: false, focusCls: null,
};

/**
 * `task`: {path, id} of the open annotation task. `clip`: the task clip to show. `position` /
 * `total`: its place in the current bin. `progress`: {yes, no, uncertain, total} of the bin.
 * `step`, `stepBin`, `canStepBin`, `exit`, `onSync`, `undoPrevious`: see RecordingReview. `flushRef` receives the
 * function that resolves when the recording's edits have been written.
 */
export default function TaskFocus({
  task, clip, position, total, progress, binLabel, step, stepBin, canStepBin, exit, onSync, undoPrevious,
  userId, projectClasses, spec, setSpec, isActive, flushRef,
}) {
  const [prefs, setPrefs] = useState(DEFAULT_PREFS);
  const [thresholds, setThresholds] = useState({});
  const [headshots, setHeadshots] = useState({});

  const loadHeadshots = useCallback(async (classNames) => {
    try {
      const urls = await fetchHeadshotUrls(classNames);
      setHeadshots(prev => ({ ...prev, ...urls }));
    } catch (err) {
      console.warn('Species headshots unavailable:', err.message);
    }
  }, []);

  // The recording on screen stays until the next clip's recording is loaded and drawn (in a hidden
  // stage), so moving between recordings never shows a blank workspace. Meanwhile the visible one
  // keeps the props of the clip it shows and ignores the keyboard.
  const [shownRecording, setShownRecording] = useState(clip.recording_id);
  const pending = clip.recording_id !== shownRecording;
  const current = { clip, position, total, progress, binLabel };
  const frozen = useRef(current);
  if (!pending) frozen.current = current;

  const stage = (recordingId, props, visible) => {
    const { clip: stageClip, ...clipProps } = props;
    return (
      <div key={recordingId} className={`sc-stage${visible ? '' : ' sc-stage-hidden'}`}>
        <RecordingReview
          recordingId={recordingId}
          userId={userId}
          flushRef={flushRef}
          visible={visible}
          onReady={visible ? null : () => setShownRecording(recordingId)}
          task={{
            ...task, clipId: stageClip.id, ...clipProps, canStepBin, stepBin, exit, onSync, undoPrevious, step,
          }}
          projectClasses={projectClasses}
          headshots={headshots}
          loadHeadshots={loadHeadshots}
          prefs={prefs}
          setPrefs={setPrefs}
          thresholds={thresholds}
          setThreshold={(cls, value) => setThresholds(prev => ({ ...prev, [cls]: value }))}
          spec={spec}
          setSpec={setSpec}
          isActive={isActive && !pending}
        />
      </div>
    );
  };

  // One keyed list, so the stage that was loading keeps its state when it becomes the visible one
  const stages = [stage(shownRecording, pending ? frozen.current : current, true)];
  if (pending) stages.push(stage(clip.recording_id, current, false));

  return (
    <div className="sc-root" style={{ '--bottomH': `${prefs.bottomH}px` }}>
      {stages}
    </div>
  );
}
