/**
 * The events of one recording (Soundscape tab, or the focus view of an annotation task), with the
 * reviewer's edits.
 *
 * An event is one putative detection (a clip of any annotation task: a model prediction) with the
 * reviewer's annotation of it, or an annotation the reviewer drew (see backend/recording_view.py). The hook loads them, applies edits
 * at once, and writes each change to the database in order (one write at a time, so an annotation
 * created by one edit exists when the next edit updates it). What is written is always worked
 * out from the event as it is when its turn comes, so quick successive edits to one event
 * collapse into the latest state.
 *
 * `task` ({path, id}) is the annotation task being reviewed, or null (Soundscape tab). Its clips of
 * the recording are the candidates (`clipId`); the other events are the backdrop, and can be edited
 * too. An annotation is saved under the task of its clip (`taskId`: the reviewed task if the clip
 * is in it), or under the reviewed task if the reviewer drew it.
 *
 * Event fields: key (stable in this session), annotationId (null if none), clipId (the reviewed
 * task's clip this event is, else null), taskId (the task of its clip, null if drawn), modelClass and score (the model's, null for a drawn event), cls (the class shown: the annotation's),
 * t0 / t1 (seconds), f0 / f1 (Hz, null without frequency bounds), label ('yes' | 'no' | 'uncertain'
 * | '' not reviewed), comment, commentKey ([class, start, end] under which the database keeps
 * the comment).
 *
 * Only the fields in EDITABLE are changed by edits and restored by undo. An event the model
 * predicted (it has a modelClass) cannot be deleted, only left unreviewed (which also resets its
 * bounds to the prediction's); a drawn event has no unreviewed state and is deleted instead.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteAnnotation, loadRecordingEvents, saveAnnotation, saveComment,
} from '../utils/soundscapeApi';

const EDITABLE = ['cls', 't0', 't1', 'f0', 'f1', 'label', 'comment'];
const MAX_UNDO = 200;

export const snapshotEvent = (event) => Object.fromEntries(EDITABLE.map(field => [field, event[field]]));

function fromServer(event, index) {
  return {
    key: `e${index}`,
    clipId: event.clip_id,
    taskId: event.task_id,
    annotationId: event.annotation_id,
    modelClass: event.model_class,
    score: event.score,
    cls: event.class_name,
    t0: event.start_time,
    t1: event.end_time,
    f0: event.low_freq,
    f1: event.high_freq,
    label: event.label,
    comment: event.comment,
    commentKey: event.comment_key,
    deleted: false,
  };
}

const isDrawn = (event) => event.modelClass === null;

export function useRecordingEvents({ recordingId, userId, task }) {
  const taskPath = task ? task.path : null, taskId = task ? task.id : null;
  const [all, setAll] = useState([]); // includes deleted events: a delete may still be waiting to be written
  const [recording, setRecording] = useState(null);
  const [scoreRange, setScoreRange] = useState(null);
  const [extraClasses, setExtraClasses] = useState([]); // classes of the project's annotations that are no model class
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [undoDepth, setUndoDepth] = useState(0);
  const allRef = useRef(all);
  const queue = useRef(Promise.resolve());
  const undoStack = useRef([]);
  const nextKey = useRef(0);

  const commit = useCallback((updater) => {
    allRef.current = updater(allRef.current);
    setAll(allRef.current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    undoStack.current = [];
    setUndoDepth(0);
    loadRecordingEvents(recordingId, userId, taskPath)
      .then(data => {
        if (cancelled) return;
        nextKey.current = data.events.length;
        commit(() => data.events.map(fromServer));
        setRecording(data.recording);
        setScoreRange(data.scores);
        setExtraClasses(data.extra_classes);
        setLoading(false);
      })
      .catch(err => { if (!cancelled) { setError(err.message); setLoading(false); } });
    return () => { cancelled = true; };
  }, [recordingId, userId, taskPath, commit]);

  // ---------------------------------------------------------------- writing to the database
  const enqueue = useCallback((job) => {
    queue.current = queue.current.then(job).catch(err => setSaveError(err.message));
    return queue.current;
  }, []);

  /** Fields set by the database's answers, which are not edits and not undoable. */
  const settle = useCallback((key, fields) => {
    commit(events => events.map(e => (e.key === key ? { ...e, ...fields } : e)));
  }, [commit]);

  const persist = useCallback((key) => enqueue(async () => {
    const event = allRef.current.find(e => e.key === key);
    if (!event) return;
    if (event.deleted || event.label === '') {
      if (event.annotationId === null) return;
      await deleteAnnotation(userId, recordingId, event.annotationId, isDrawn(event));
      settle(key, { annotationId: null });
      return;
    }
    const id = await saveAnnotation(userId, recordingId, {
      annotation_id: event.annotationId,
      drawn: isDrawn(event),
      task_id: event.taskId ?? taskId,
      class_name: event.cls,
      start_time: event.t0,
      end_time: event.t1,
      low_freq: event.f0,
      high_freq: event.f1,
      label: event.label,
    });
    const created = event.annotationId === null;
    const drawn = isDrawn(event);
    // the comment of a drawn event is kept under the annotation's own class and bounds
    settle(key, { annotationId: id, ...(drawn ? { commentKey: [event.cls, event.t0, event.t1] } : {}) });
    if (created && drawn && event.comment) await saveComment(userId, recordingId, event.taskId ?? taskId, [event.cls, event.t0, event.t1], event.comment);
  }), [enqueue, settle, userId, recordingId, taskId]);

  /** Resolves when everything edited so far has been written (call before leaving the recording). */
  const flush = useCallback(() => queue.current, []);

  // ---------------------------------------------------------------- undo
  const pushUndo = (changes) => {
    undoStack.current.push(changes);
    if (undoStack.current.length > MAX_UNDO) undoStack.current.shift();
    setUndoDepth(undoStack.current.length);
  };

  /** Make event `key` look like `target` again: a snapshot, or null for an event that did not exist (deleted). */
  const restore = useCallback((key, target) => {
    commit(events => events.map(e => (e.key === key ? { ...e, ...(target || {}), deleted: target === null } : e)));
    persist(key);
  }, [commit, persist]);

  /** Revert the last change. Returns the key of an event it touched (still present), or null. */
  const undo = useCallback(() => {
    const changes = undoStack.current.pop();
    setUndoDepth(undoStack.current.length);
    if (!changes) return null;
    [...changes].reverse().forEach(c => restore(c.key, c.before));
    return changes.find(c => c.before !== null)?.key ?? null;
  }, [restore]);

  // ---------------------------------------------------------------- edits
  /** Change the display of an event without recording or writing it (while dragging). */
  const preview = useCallback((key, patch) => {
    commit(events => events.map(e => (e.key === key ? { ...e, ...patch } : e)));
  }, [commit]);

  /** Record and write an edit made with `preview`; `before` is the snapshot taken before it. */
  const finishPreview = useCallback((key, before) => {
    pushUndo([{ key, before }]);
    persist(key);
  }, [persist]);

  const remove = useCallback((key) => {
    const event = allRef.current.find(e => e.key === key);
    if (!event || !isDrawn(event)) return;
    commit(events => events.map(e => (e.key === key ? { ...e, deleted: true } : e)));
    pushUndo([{ key, before: snapshotEvent(event) }]);
    persist(key);
  }, [commit, persist]);

  /** Edit an event (label, class, bounds). A drawn event whose label is cleared is deleted. */
  const update = useCallback((key, patch) => {
    const event = allRef.current.find(e => e.key === key);
    if (!event) return;
    if (isDrawn(event) && patch.label === '') { remove(key); return; }
    // unreviewed again: back to what the model predicted
    const next = patch.label === '' && !isDrawn(event)
      ? { ...patch, cls: event.modelClass, t0: event.commentKey[1], t1: event.commentKey[2], f0: null, f1: null }
      : patch;
    if (Object.entries(next).every(([field, value]) => event[field] === value)) return;
    commit(events => events.map(e => (e.key === key ? { ...e, ...next } : e)));
    pushUndo([{ key, before: snapshotEvent(event) }]);
    persist(key);
  }, [commit, persist, remove]);

  /** The comment is written when `saveComment` is called (the text box lost focus); not undoable. */
  const setComment = useCallback((key, comment) => {
    commit(events => events.map(e => (e.key === key ? { ...e, comment } : e)));
  }, [commit]);

  const saveCommentOf = useCallback((key) => enqueue(async () => {
    const event = allRef.current.find(e => e.key === key);
    if (!event || event.deleted || event.commentKey === null) return;
    await saveComment(userId, recordingId, event.taskId ?? taskId, event.commentKey, event.comment);
  }), [enqueue, userId, recordingId, taskId]);

  const drawnEvent = (cls, t0, t1, f0, f1) => ({
    key: `e${nextKey.current++}`, clipId: null, taskId: null, annotationId: null, modelClass: null, score: null,
    cls, t0, t1, f0, f1, label: 'yes', comment: '', commentKey: null, deleted: false,
  });

  /** A new event drawn by the reviewer (accepted); returns its key. */
  const add = useCallback(({ cls, t0, t1, f0, f1 }) => {
    const event = drawnEvent(cls, t0, t1, f0, f1);
    commit(events => [...events, event]);
    pushUndo([{ key: event.key, before: null }]);
    persist(event.key);
    return event.key;
  }, [commit, persist]);

  /**
   * Change the class of an event. A prediction stays what the model said (class A): it is
   * rejected and a new event of the other class is drawn over it, as one undoable step.
   * Returns the key of the event that now carries the class.
   */
  const reclassify = useCallback((key, cls) => {
    const event = allRef.current.find(e => e.key === key);
    if (!event || event.cls === cls) return key;
    if (isDrawn(event)) { update(key, { cls }); return key; }
    const created = drawnEvent(cls, event.t0, event.t1, event.f0, event.f1);
    commit(events => [...events.map(e => (e.key === key ? { ...e, label: 'no' } : e)), created]);
    pushUndo([{ key, before: snapshotEvent(event) }, { key: created.key, before: null }]);
    persist(key);
    persist(created.key);
    return created.key;
  }, [commit, persist, update]);

  const events = useMemo(() => all.filter(e => !e.deleted), [all]);

  return {
    events, recording, scoreRange, extraClasses, loading, error, saveError, clearSaveError: () => setSaveError(''),
    canUndo: undoDepth > 0, preview, finishPreview, update, setComment, saveComment: saveCommentOf, add, remove, reclassify,
    undo, flush,
  };
}
