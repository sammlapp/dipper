/**
 * Annotation store for the Review tab: the single place that holds the clips under review,
 * applies label edits, tracks undo, and persists to disk.
 *
 * The Review UI only talks to this interface (clips, setLabel, setComment, setBoundingBox,
 * undo, save/autosave), never to CSV details. This is the CSV-file implementation. A
 * project-database implementation can replace it behind the same interface:
 *   - clips are loaded from a task's query/review set instead of a CSV;
 *   - `setLabel` writes the annotation row immediately, so `dirty`, `save`, `saveAs` and
 *     the first-autosave path prompt disappear (`autosave` becomes a no-op);
 *   - `undo` becomes a compensating write of the previous label, recorded in the
 *     annotation's provenance, with the same session-local stack kept here.
 * Clips are addressed by the stable `id` the loader assigns; a database store would use its
 * (file, start, end, class) key.
 */
import { useState, useCallback, useRef, useMemo } from 'react';
import { basename } from 'pathe';
import { saveFile, writeFile } from '../utils/fileOperations';

const INTERNAL_COLUMNS = new Set([
  'id', 'spectrogram_base64', 'audio_base64', 'clip_id', 'frequency_range', 'time_range',
  'sample_rate', 'duration', 'status', 'originalData',
]);
const STANDARD_COLUMNS = ['file', 'start_time', 'end_time'];

const bboxColumns = (annotationColumn) => [
  `${annotationColumn}_start_time`, `${annotationColumn}_end_time`,
  `${annotationColumn}_low_freq`, `${annotationColumn}_high_freq`,
];

export function exportToCSV(clips, annotationColumn) {
  if (clips.length === 0) return '';
  const annotationCols = [annotationColumn, 'comments'];
  const bboxCols = bboxColumns(annotationColumn);
  const excluded = new Set([...INTERNAL_COLUMNS, ...STANDARD_COLUMNS, ...annotationCols, ...bboxCols]);
  const extraCols = Object.keys(clips[0]).filter(col => !excluded.has(col));
  const headers = [...STANDARD_COLUMNS, ...annotationCols, ...bboxCols, ...extraCols];

  const encode = (value) => {
    if (value === null || value === undefined || value === '' || Number.isNaN(value)) return '';
    return `"${String(value).replace(/"/g, '""')}"`;
  };
  return [
    headers.join(','),
    ...clips.map(clip => headers.map(header => encode(clip[header])).join(',')),
  ].join('\n');
}

export function useAnnotationStore({ annotationColumn }) {
  const [clips, setClips] = useState([]);
  // Bumped on every load, so views derived from the loaded set (bins, sort order) can rebuild once per load
  const [loadVersion, setLoadVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [savePath, setSavePath] = useState(null);
  const [sourcePath, setSourcePath] = useState(null);
  const [undoDepth, setUndoDepth] = useState(0);
  const undoStack = useRef([]);
  const clipsRef = useRef(clips);
  clipsRef.current = clips;

  const clipById = useMemo(() => new Map(clips.map(clip => [clip.id, clip])), [clips]);

  const load = useCallback((loadedClips, loadedFrom) => {
    setClips(loadedClips);
    setLoadVersion(v => v + 1);
    setSourcePath(loadedFrom);
    setSavePath(null);
    setDirty(false);
    undoStack.current = [];
    setUndoDepth(0);
  }, []);

  const close = useCallback(() => load([], null), [load]);

  const pushUndo = (entry) => {
    undoStack.current.push(entry);
    setUndoDepth(undoStack.current.length);
  };

  /** Set the annotation of one or more clips. `label` is 'yes' | 'no' | 'uncertain' | '' (unlabeled). */
  const setLabel = useCallback((clipIds, label) => {
    const ids = new Set(clipIds);
    const previous = [];
    clipsRef.current.forEach(clip => {
      if (ids.has(clip.id) && (clip[annotationColumn] ?? '') !== label) {
        previous.push({ id: clip.id, label: clip[annotationColumn] ?? '' });
      }
    });
    if (previous.length === 0) return;
    pushUndo({ column: annotationColumn, previous });
    const changed = new Set(previous.map(p => p.id));
    setClips(prev => prev.map(clip => (changed.has(clip.id) ? { ...clip, [annotationColumn]: label } : clip)));
    setDirty(true);
  }, [annotationColumn]);

  /** Revert the most recent label change. Returns the ids it touched, or null if nothing to undo. */
  const undo = useCallback(() => {
    const entry = undoStack.current.pop();
    setUndoDepth(undoStack.current.length);
    if (!entry) return null;
    const byId = new Map(entry.previous.map(p => [p.id, p.label]));
    setClips(prev => prev.map(clip => (byId.has(clip.id) ? { ...clip, [entry.column]: byId.get(clip.id) } : clip)));
    setDirty(true);
    return entry.previous.map(p => p.id);
  }, []);

  const setComment = useCallback((clipId, comment) => {
    setClips(prev => prev.map(clip => (clip.id === clipId && clip.comments !== comment ? { ...clip, comments: comment } : clip)));
    setDirty(true);
  }, []);

  /** `box` is {start_time, end_time, low_freq, high_freq}, or null to clear. */
  const setBoundingBox = useCallback((clipId, box) => {
    const [startCol, endCol, lowCol, highCol] = bboxColumns(annotationColumn);
    const values = box
      ? { [startCol]: box.start_time, [endCol]: box.end_time, [lowCol]: box.low_freq, [highCol]: box.high_freq }
      : { [startCol]: null, [endCol]: null, [lowCol]: null, [highCol]: null };
    setClips(prev => prev.map(clip => (clip.id === clipId ? { ...clip, ...values } : clip)));
    setDirty(true);
  }, [annotationColumn]);

  /** Add an empty annotation column to every clip. */
  const addColumn = useCallback((name) => {
    setClips(prev => prev.map(clip => (name in clip ? clip : { ...clip, [name]: '' })));
    setDirty(true);
  }, []);

  const writeTo = async (path) => {
    await writeFile(path, exportToCSV(clipsRef.current, annotationColumn));
    setDirty(false);
  };

  const promptForPath = async () => {
    const defaultName = sourcePath ? basename(sourcePath) : `annotations_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`;
    return saveFile(defaultName);
  };

  /** Save to the current path, asking for one first if this session has none. */
  const save = useCallback(async () => {
    let path = savePath;
    if (!path) {
      path = await promptForPath();
      if (!path) return false;
      setSavePath(path);
    }
    await writeTo(path);
    return true;
  }, [savePath, sourcePath, annotationColumn]);

  const saveAs = useCallback(async () => {
    const path = await promptForPath();
    if (!path) return false;
    setSavePath(path);
    await writeTo(path);
    return true;
  }, [sourcePath, annotationColumn]);

  /** Persist pending edits if there are any (called when the reviewer moves to another bin/page). */
  const autosave = useCallback(async () => {
    if (!dirty || clipsRef.current.length === 0) return false;
    return save();
  }, [dirty, save]);

  return {
    clips, clipById, loadVersion, dirty, savePath, sourcePath, canUndo: undoDepth > 0,
    load, close, setLabel, undo, setComment, setBoundingBox, addColumn, save, saveAs, autosave,
  };
}
