/**
 * Sharing an annotation task with a reviewer who does not have the project or its audio.
 *
 *  - ExportTaskDialog writes a task package (task.json, annotations.csv, clips/ with audio
 *    excerpts) to a folder. The sender chooses how many seconds of audio context to include
 *    around each clip; nearby clips of one recording share an excerpt (backend/task_export.py).
 *  - ImportAnnotationsDialog reads the reviewer's annotations.csv back into the project
 *    database as that reviewer.
 *  - ExportDialog is the one Export entry point: it asks what to export (a review package with audio, or
 *    just the labels as a CSV), then opens one of the two dialogs below.
 *  - ExportLabelsDialog writes the labels of one task, or of the whole project, to a CSV that the
 *    Project page's Import view reads back (backend/label_export.py).
 * The reviewer opens task.json with "Open exported task package…" in the Review tab.
 */
import React, { useState } from 'react';
import { join } from 'pathe';
import { Dialog, DialogTitle, DialogContent, DialogActions, Radio, RadioGroup, FormControlLabel } from '@mui/material';
import { selectFolder, selectCSVFiles, saveFile } from '../utils/fileOperations';
import { exportAnnotations } from '../utils/projectApi';
import { getBackendUrl } from '../utils/backendConfig';

const DEFAULT_PADDING_SECONDS = 5;

async function postJson(path, body) {
  const backendUrl = await getBackendUrl();
  const response = await fetch(`${backendUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
  return data;
}

export function ExportTaskDialog({ task, onClose }) {
  const [parentFolder, setParentFolder] = useState('');
  const [padding, setPadding] = useState(String(DEFAULT_PADDING_SECONDS));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const paddingSeconds = Number(padding);
  const valid = parentFolder !== '' && padding.trim() !== '' && paddingSeconds >= 0;

  const chooseFolder = async () => {
    const folder = await selectFolder();
    if (folder) setParentFolder(folder);
  };

  const exportTask = async () => {
    setBusy(true);
    setError('');
    try {
      setResult(await postJson('/project/tasks/export', {
        task_path: task.path,
        output_dir: join(parentFolder, task.task_id),
        padding: paddingSeconds,
      }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Export “{task.name}” for review</DialogTitle>
      <DialogContent>
        <p style={{ marginTop: 0 }}>
          Creates a folder with the task’s review settings, audio excerpts and an annotations.csv to send to a reviewer.
          They open <code>task.json</code> in the Review tab; you import their <code>annotations.csv</code> back into this project.
        </p>
        <label style={{ display: 'block', marginBottom: 12 }}>
          Audio context around each clip (seconds, before and after):
          <input type="number" min="0" step="1" value={padding} onChange={(e) => setPadding(e.target.value)} style={{ marginLeft: 8, width: 80 }} disabled={busy} />
          <div className="path-help-text"><small>Excerpts of clips less than twice this apart are merged into one audio file.</small></div>
        </label>
        <div className="file-path-control">
          <input type="text" readOnly value={parentFolder} placeholder="Folder to create the package in" className="path-input" />
          <button className="select-folder-button" type="button" onClick={chooseFolder} disabled={busy}>Browse</button>
        </div>
        {parentFolder && <div className="path-help-text"><small>The package is written to {join(parentFolder, task.task_id)}</small></div>}
        {error && <div className="error-message" style={{ marginTop: 12 }}>{error}</div>}
        {result && (
          <div style={{ marginTop: 12, color: '#2e7d32' }}>
            Exported {result.n_clips} clips as {result.n_audio_files} audio file(s) ({Math.round(result.audio_seconds)} s of audio) to {result.output_dir}
          </div>
        )}
      </DialogContent>
      <DialogActions>
        <button className="button-secondary" onClick={onClose} disabled={busy}>{result ? 'Close' : 'Cancel'}</button>
        {!result && <button className="primary-button" onClick={exportTask} disabled={!valid || busy}>{busy ? 'Exporting…' : 'Export'}</button>}
      </DialogActions>
    </Dialog>
  );
}

export function ImportAnnotationsDialog({ onClose, onImported }) {
  const [labelsPath, setLabelsPath] = useState('');
  const [reviewer, setReviewer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const chooseFile = async () => {
    const files = await selectCSVFiles();
    if (files && files.length > 0) setLabelsPath(files[0]);
  };

  const importAnnotations = async () => {
    setBusy(true);
    setError('');
    try {
      setResult(await postJson('/project/annotations/import', { labels_path: labelsPath, user_id: reviewer.trim() }));
      onImported();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Import reviewed annotations</DialogTitle>
      <DialogContent>
        <p style={{ marginTop: 0 }}>
          Adds the labels and comments of a reviewed <code>annotations.csv</code> (from an exported task package) to this project as the
          reviewer’s annotations. A label replaces that reviewer’s earlier annotation of the same clip.
        </p>
        <div className="file-path-control" style={{ marginBottom: 12 }}>
          <input type="text" readOnly value={labelsPath} placeholder="annotations.csv" className="path-input" />
          <button className="select-folder-button" type="button" onClick={chooseFile} disabled={busy}>Browse</button>
        </div>
        <label>
          Reviewer’s user ID:
          <input type="text" value={reviewer} onChange={(e) => setReviewer(e.target.value)} style={{ marginLeft: 8 }} disabled={busy} />
        </label>
        {error && <div className="error-message" style={{ marginTop: 12 }}>{error}</div>}
        {result && <div style={{ marginTop: 12, color: '#2e7d32' }}>Imported {result.annotations} annotation(s) and {result.comments} comment(s) of task {result.task_id}.</div>}
      </DialogContent>
      <DialogActions>
        <button className="button-secondary" onClick={onClose} disabled={busy}>{result ? 'Close' : 'Cancel'}</button>
        {!result && <button className="primary-button" onClick={importAnnotations} disabled={!labelsPath || !reviewer.trim() || busy}>{busy ? 'Importing…' : 'Import'}</button>}
      </DialogActions>
    </Dialog>
  );
}

/** Export labels (annotations and comments) to a CSV: of `task`, or of the whole project when task is null. */
export function ExportLabelsDialog({ task, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const exportLabels = async () => {
    setError('');
    try {
      const outputPath = await saveFile(task ? `${task.task_id}_labels.csv` : 'annotations.csv');
      if (!outputPath) return;
      setBusy(true);
      setResult(await exportAnnotations(outputPath, task ? task.path : null));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{task ? `Export labels of “${task.name}”` : 'Export all labels of the project'}</DialogTitle>
      <DialogContent>
        <p style={{ marginTop: 0 }}>
          Writes a CSV with one row per annotation: audio file (full path), start and end time, class, label (yes / no / uncertain),
          reviewer, comment and frequency bounds. {task
            ? 'It holds the labels and comments saved for this task, from every reviewer.'
            : 'It holds every annotation and comment in the project, from every reviewer.'} The Import view reads the file back.
        </p>
        {error && <div className="error-message">{error}</div>}
        {result && (
          <div style={{ color: '#2e7d32' }}>
            Exported {result.annotations} annotation(s) and {result.comments} comment(s) from {result.users.length} reviewer(s) to {result.path}
          </div>
        )}
      </DialogContent>
      <DialogActions>
        <button className="button-secondary" onClick={onClose} disabled={busy}>{result ? 'Close' : 'Cancel'}</button>
        {!result && <button className="primary-button" onClick={exportLabels} disabled={busy}>{busy ? 'Exporting…' : 'Choose file and export…'}</button>}
      </DialogActions>
    </Dialog>
  );
}

/** Export of `task`, or of the whole project when task is null: first choose what to export. */
export function ExportDialog({ task, onClose }) {
  const [kind, setKind] = useState(task ? 'package' : 'csv');
  const [chosen, setChosen] = useState(false);

  if (chosen) return kind === 'package' ? <ExportTaskDialog task={task} onClose={onClose} /> : <ExportLabelsDialog task={task} onClose={onClose} />;
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{task ? `Export “${task.name}”` : 'Export the project’s annotations'}</DialogTitle>
      <DialogContent>
        <RadioGroup value={kind} onChange={(e) => setKind(e.target.value)}>
          <FormControlLabel
            value="package" disabled={!task} control={<Radio />}
            label={<span><b>Audio and annotations</b> — a review package to send to a reviewer{!task && ' (per task: use a task’s Export button)'}</span>}
          />
          <FormControlLabel value="csv" control={<Radio />} label={<span><b>Annotations only</b> — a CSV of labels and comments</span>} />
        </RadioGroup>
      </DialogContent>
      <DialogActions>
        <button className="button-secondary" onClick={onClose}>Cancel</button>
        <button className="primary-button" onClick={() => setChosen(true)}>Continue</button>
      </DialogActions>
    </Dialog>
  );
}
