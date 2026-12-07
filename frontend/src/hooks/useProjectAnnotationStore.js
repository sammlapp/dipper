/**
 * Annotation store backed by the project database: the same interface as useAnnotationStore
 * (the CSV implementation), for clips loaded from an annotation task of the open project.
 *
 * Differences from the CSV store:
 *  - every label change is written to the database immediately, as the current user
 *    (`dirty` is always false; save / saveAs / autosave do nothing);
 *  - a comment is saved when its text box loses focus (`commitComment`), whether or not the clip
 *    has a label;
 *  - `undo` writes the previous label back (a new write, not a rollback);
 *  - there is one annotation per user, clip and class: labeling again replaces it.
 * Writes are sent one after another, in the order they were made (`flush` resolves when they are
 * done). `applyExternal` takes in labels and comments that something else wrote (the focus view).
 */
import { useState, useCallback, useRef, useMemo } from 'react';
import { getBackendUrl } from '../utils/backendConfig';
import { getUserId } from '../utils/userId';

const toAnnotationItem = (clip, annotationColumn) => ({
  recording_id: clip.recording_id,
  start_time: clip.start_time,
  end_time: clip.end_time,
  class_name: clip.class_name,
  annotation: clip[annotationColumn] ?? '',
});

export function useProjectAnnotationStore({ annotationColumn, taskId }) {
  const [clips, setClips] = useState([]);
  const [loadVersion, setLoadVersion] = useState(0);
  const [sourcePath, setSourcePath] = useState(null);
  const [undoDepth, setUndoDepth] = useState(0);
  const [writeError, setWriteError] = useState('');
  const undoStack = useRef([]);
  const clipsRef = useRef(clips);
  clipsRef.current = clips;
  const writeQueue = useRef(Promise.resolve());

  const clipById = useMemo(() => new Map(clips.map(clip => [clip.id, clip])), [clips]);

  /** Queue a write to the project database, as the current user. Writes are sent in order. */
  const enqueueWrite = useCallback((path, payload, what) => {
    writeQueue.current = writeQueue.current.then(async () => {
      try {
        const userId = getUserId();
        if (!userId) throw new Error('Set your user ID in the Project tab before annotating.');
        const backendUrl = await getBackendUrl();
        const response = await fetch(`${backendUrl}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: userId, task_id: taskId, ...payload }),
        });
        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
        setWriteError('');
      } catch (err) {
        setWriteError(`${what} was not saved: ${err.message}`);
      }
    });
  }, [taskId]);

  /** Queue a database write of the given clips' annotations. */
  const persist = useCallback((clipList) => {
    enqueueWrite('/project/annotations/set', { items: clipList.map(clip => toAnnotationItem(clip, annotationColumn)) }, 'Annotation');
  }, [annotationColumn, enqueueWrite]);

  const load = useCallback((loadedClips, loadedFrom) => {
    setClips(loadedClips);
    setLoadVersion(v => v + 1);
    setSourcePath(loadedFrom);
    undoStack.current = [];
    setUndoDepth(0);
    setWriteError('');
  }, []);

  const close = useCallback(() => load([], null), [load]);

  const pushUndo = (entry) => {
    undoStack.current.push(entry);
    setUndoDepth(undoStack.current.length);
  };

  const applyLabels = useCallback((labelById) => {
    const next = clipsRef.current.map(clip => (labelById.has(clip.id) ? { ...clip, [annotationColumn]: labelById.get(clip.id) } : clip));
    clipsRef.current = next;
    setClips(next);
    persist(next.filter(clip => labelById.has(clip.id)));
  }, [annotationColumn, persist]);

  /** Set the annotation of one or more clips. `label` is 'yes' | 'no' | 'uncertain' | '' (unlabeled). */
  const setLabel = useCallback((clipIds, label) => {
    const ids = new Set(clipIds);
    const previous = clipsRef.current
      .filter(clip => ids.has(clip.id) && (clip[annotationColumn] ?? '') !== label)
      .map(clip => ({ id: clip.id, label: clip[annotationColumn] ?? '' }));
    if (previous.length === 0) return;
    pushUndo({ previous });
    applyLabels(new Map(previous.map(p => [p.id, label])));
  }, [annotationColumn, applyLabels]);

  /** Revert the most recent label change. Returns the ids it touched, or null if nothing to undo. */
  const undo = useCallback(() => {
    const entry = undoStack.current.pop();
    setUndoDepth(undoStack.current.length);
    if (!entry) return null;
    applyLabels(new Map(entry.previous.map(p => [p.id, p.label])));
    return entry.previous.map(p => p.id);
  }, [applyLabels]);

  /** Update the comment in the UI; it is written to the database by `commitComment`. */
  const setComment = useCallback((clipId, comment) => {
    const next = clipsRef.current.map(clip => (clip.id === clipId ? { ...clip, comments: comment } : clip));
    clipsRef.current = next;
    setClips(next);
  }, []);

  /** Write the clip's current comment to the database (labeled or not). */
  const commitComment = useCallback((clipId) => {
    const clip = clipsRef.current.find(c => c.id === clipId);
    if (!clip) return;
    const item = {
      recording_id: clip.recording_id,
      start_time: clip.start_time,
      end_time: clip.end_time,
      class_name: clip.class_name,
      comment: clip.comments || '',
    };
    enqueueWrite('/project/comments/set', { items: [item] }, 'Comment');
  }, [enqueueWrite]);

  /** Resolves when every write made so far has been sent. */
  const flush = useCallback(() => writeQueue.current, []);

  /**
   * Show labels and comments that were saved elsewhere (updates: {clipId, label, comment}); nothing is
   * written. A label change is added to the undo history as an edit made here, so Undo in the grid
   * reverts what was done in the focus view; a change that restores the label the last undo entry
   * recorded (the focus view's own undo) removes that entry instead.
   */
  const applyExternal = useCallback((updates) => {
    const byId = new Map(updates.map(update => [update.clipId, update]));
    const labelChanges = [];
    let changed = false;
    const next = clipsRef.current.map(clip => {
      const update = byId.get(clip.id);
      if (!update || ((clip[annotationColumn] ?? '') === update.label && (clip.comments || '') === update.comment)) return clip;
      changed = true;
      const before = clip[annotationColumn] ?? '';
      if (before !== update.label) labelChanges.push({ id: clip.id, label: before, now: update.label });
      return { ...clip, [annotationColumn]: update.label, comments: update.comment };
    });
    if (!changed) return;
    clipsRef.current = next;
    setClips(next);
    labelChanges.forEach(({ id, label, now }) => {
      const top = undoStack.current[undoStack.current.length - 1];
      if (top && top.previous.length === 1 && top.previous[0].id === id && top.previous[0].label === now) undoStack.current.pop();
      else undoStack.current.push({ previous: [{ id, label }] });
    });
    setUndoDepth(undoStack.current.length);
  }, [annotationColumn]);

  // Annotations are a single column in the database: there are no extra columns to add or files to save
  const addColumn = useCallback(() => {}, []);
  const save = useCallback(async () => true, []);
  const autosave = useCallback(async () => false, []);

  return {
    clips, clipById, loadVersion, dirty: false, savePath: null, sourcePath, canUndo: undoDepth > 0, writeError,
    load, close, setLabel, undo, setComment, commitComment, flush, applyExternal, addColumn, save, saveAs: save, autosave,
  };
}
