/**
 * Sharing an annotation task with a reviewer who does not have the project or its audio.
 *
 *  - ExportTaskDialog writes a task package (task.json, annotations.csv, clips/ with audio
 *    excerpts) to a folder. The sender chooses how many seconds of audio context to include
 *    around each clip; nearby clips of one recording share an excerpt (backend/task_export.py).
 *  - ImportAnnotationsDialog reads the reviewer's annotations.csv back into the project
 *    database as that reviewer.
 *  - ExportDialog is the one Export entry point: it asks what to export (a review package with audio,
 *    just the labels as a CSV, or detection histories), then opens one of the two dialogs below.
 *  - ExportDetectionHistoryDialog writes a task's detection-nondetection histories (one CSV per species,
 *    audio effort, site metadata) for occupancy models (backend/detection_history.py).
 *  - ExportLabelsDialog writes the labels of one task, or of the whole project, to a CSV that the
 *    Project page's Import view reads back (backend/label_export.py).
 * The reviewer opens task.json with "Open exported task package…" in the Review tab.
 */
import React, { useEffect, useState } from 'react';
import { join } from 'pathe';
import { Dialog, DialogTitle, DialogContent, DialogActions, Radio, RadioGroup, FormControlLabel, Checkbox } from '@mui/material';
import { selectFolder, selectCSVFiles, saveFile } from '../utils/fileOperations';
import { exportAnnotations, fetchDetectionHistorySummary, exportDetectionHistory } from '../utils/projectApi';
import { getBackendUrl } from '../utils/backendConfig';
import { useProjectContext } from '../hooks/useProject';
import { nameTypeLabel } from '../hooks/useClassNames';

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
  const { classNames } = useProjectContext();
  const [nameType, setNameType] = useState(classNames.nameType); // the names the reviewer sees first (null: class labels)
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
        name_type: nameType,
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
        {classNames.nameTypes.length > 0 && (
          <label style={{ display: 'block', marginBottom: 12 }}>
            Class names the reviewer sees first:
            <select value={nameType ?? ''} onChange={(e) => setNameType(e.target.value || null)} style={{ marginLeft: 8 }} disabled={busy}>
              <option value="">Class labels</option>
              {classNames.nameTypes.map(type => <option key={type} value={type}>{nameTypeLabel(type)}</option>)}
            </select>
            <div className="path-help-text"><small>The package carries all of the model’s names for the task’s classes; the reviewer can switch in the Review tab. Labels are always saved as class labels.</small></div>
          </label>
        )}
        <div className="file-path-control">
          <input type="text" readOnly value={parentFolder} placeholder="Folder to create the package in" className="path-input" />
          <button className="select-folder-button" type="button" onClick={chooseFolder} disabled={busy}>Browse</button>
        </div>
        {parentFolder && <div className="path-help-text"><small>The package is written to {join(parentFolder, task.task_id)}</small></div>}
        {error && <div className="error-message" style={{ marginTop: 12 }}>{error}</div>}
        {result && (
          <div style={{ marginTop: 12, color: 'var(--chip-yes)' }}>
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
      <DialogTitle>Import annotation package</DialogTitle>
      <DialogContent>
        <p style={{ marginTop: 0 }}>
          Adds the labels and comments of a reviewed <code>annotations.csv</code> (from an exported task package) to this project as the
          reviewer’s annotations. A label replaces that reviewer’s earlier annotation of the same clip. For other annotation CSVs, use
          Project → Import → Annotations.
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
        {result && <div style={{ marginTop: 12, color: 'var(--chip-yes)' }}>Imported {result.annotations} annotation(s) and {result.comments} comment(s) of task {result.task_id}.</div>}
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
          <div style={{ color: 'var(--chip-yes)' }}>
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

const percent = (fraction) => `${Math.round(fraction * 100)}%`;

/** Detection-nondetection histories of `task`: summary first, then the folder for the CSVs. */
export function ExportDetectionHistoryDialog({ task, onClose }) {
  const [summary, setSummary] = useState(null);
  const [chosen, setChosen] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  useEffect(() => {
    fetchDetectionHistorySummary(task.path)
      .then((s) => { setSummary(s); setChosen(s.species.map((sp) => sp.name)); })
      .catch((err) => setError(err.message));
  }, [task.path]);

  const exportHistories = async () => {
    setError('');
    try {
      const folder = await selectFolder();
      if (!folder) return;
      setBusy(true);
      setResult(await exportDetectionHistory(task.path, folder, chosen));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (name) => setChosen((now) => (now.includes(name) ? now.filter((n) => n !== name) : [...now, name]));
  const sites = summary && (summary.site_label === 'deployment' ? 'deployments' : `sites (${summary.site_label})`);
  const { bins } = summary || {};

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="md" fullWidth>
      <DialogTitle>Detection histories of “{task.name}”</DialogTitle>
      <DialogContent>
        {error && <div className="error-message">{error}</div>}
        {!summary && !error && <div className="loading-message">Reading the task…</div>}
        {summary && (
          <>
            {summary.species.map((sp) => (
              <div key={sp.name}>
                <FormControlLabel
                  control={<Checkbox checked={chosen.includes(sp.name)} onChange={() => toggle(sp.name)} disabled={!!result} />}
                  label={
                    <span>
                      Exporting detection-nondetection histories for <b>{sp.name}</b> across {sp.sites} {sites}
                      {summary.has_dates ? ` and ${sp.visits} repeated visits` : ' (one column: the task has no date strata, so each site is 1 if it has a confirmed detection)'}.{' '}
                      Naive occupancy: {sp.naive_occupancy === null ? 'n/a' : `${percent(sp.naive_occupancy)} [${sp.detected_sites}/${sp.sites}]`}.
                    </span>
                  }
                />
              </div>
            ))}
            <p className="pj-muted" style={{ fontSize: 12.5 }}>
              Uncertain labels and unconfirmed model predictions are treated as non-detections. A cell is 1 if any reviewer confirmed
              the species there, 0 if there was audio but no confirmed detection, and empty if there was no audio.
            </p>
            {bins.open > 0 && (
              <div className="error-message">
                {bins.open} of {bins.total} bins are not completely annotated yet. Unreviewed clips count as non-detections, so
                the histories may miss detections.
              </div>
            )}
            {bins.unresolved > 0 && (
              <div className="error-message">
                {bins.unresolved} of {bins.total} bins are fully annotated but hold uncertain labels and no confirmed detection (counted as non-detections).
              </div>
            )}
            <p style={{ fontSize: 12.5 }}>
              Writes one <code>detection_history_&lt;species&gt;.csv</code> per selected species and <code>effort.csv</code> (audio minutes, same layout)
              to a folder you choose{summary.site_metadata ? ', plus site_metadata.csv with the deployments’ coordinates and imported metadata' : ''}.
            </p>
          </>
        )}
        {result && <div style={{ color: 'var(--chip-yes)' }}>Wrote {result.files.length} file(s) to {result.folder}</div>}
      </DialogContent>
      <DialogActions>
        <button className="button-secondary" onClick={onClose} disabled={busy}>{result ? 'Close' : 'Cancel'}</button>
        {summary && !result && (
          <button className="primary-button" onClick={exportHistories} disabled={busy || chosen.length === 0}>
            {busy ? 'Exporting…' : 'Choose folder and export…'}
          </button>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** Export of `task`, or of the whole project when task is null: first choose what to export. */
export function ExportDialog({ task, onClose }) {
  const [kind, setKind] = useState(task ? 'package' : 'csv');
  const [chosen, setChosen] = useState(false);

  if (chosen) {
    if (kind === 'package') return <ExportTaskDialog task={task} onClose={onClose} />;
    if (kind === 'history') return <ExportDetectionHistoryDialog task={task} onClose={onClose} />;
    return <ExportLabelsDialog task={task} onClose={onClose} />;
  }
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
          <FormControlLabel
            value="history" disabled={!task} control={<Radio />}
            label={<span><b>Detection histories</b> — detection / non-detection tables per species and site for occupancy models{!task && ' (per task: use a task’s Export button)'}</span>}
          />
        </RadioGroup>
      </DialogContent>
      <DialogActions>
        <button className="button-secondary" onClick={onClose}>Cancel</button>
        <button className="primary-button" onClick={() => setChosen(true)}>Continue</button>
      </DialogActions>
    </Dialog>
  );
}
