import React, { useEffect, useMemo, useState } from 'react';
import { selectCSVFiles, selectFolder } from '../../utils/fileOperations';
import { DEPLOYMENT_GROUPINGS } from '../../utils/deploymentGroupings';
import {
  describeAnnotationTable, describeScoreSource, previewAnnotationImport, importAnnotationTable, previewScoreImport, importScoreTable,
} from '../../utils/projectApi';

const PREVIEW_DELAY_MS = 400;
const DROP = '__drop__';
const LABEL_CHOICES = [['yes', 'yes'], ['no', 'no'], ['uncertain', 'uncertain'], ['', 'unlabeled (leave the row out)']];
const NO_COLUMN = '';
const COPY_NOTICE_MS = 1500;

const nullIfEmpty = (value) => (value === '' ? null : value);

/** Scores can be any number (negative for logits), so a threshold is valid if it parses as one. */
const isNumber = (text) => text.trim() !== '' && Number.isFinite(Number(text));

/** A file path that can be selected and copied (the app disables text selection globally). */
function CopyablePath({ text }) {
  const [state, setState] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('Copied');
    } catch (err) {
      setState(`Could not copy: ${err.message}`);
    }
    setTimeout(() => setState(''), COPY_NOTICE_MS);
  };
  return (
    <span className="pj-copypath">
      <span className="pj-path">{text}</span>
      <button className="pj-copy" onClick={copy} title="Copy the path">{state || 'Copy'}</button>
    </span>
  );
}

function Field({ label, hint, children }) {
  return <div className="pj-field"><label>{label}</label>{children}{hint && <div className="pj-hint">{hint}</div>}</div>;
}

function ColumnSelect({ columns, value, onChange, optional = false, placeholder = 'Select a column…' }) {
  return (
    <select className="pj-select" value={value} onChange={e => onChange(e.target.value)}>
      <option value={NO_COLUMN}>{optional ? 'None' : placeholder}</option>
      {columns.map(c => <option key={c} value={c}>{c}</option>)}
    </select>
  );
}

function FilePick({ path, onPick, label }) {
  return (
    <div className="pj-row">
      <button onClick={onPick}>{label}</button>
      {path && <CopyablePath text={path} />}
    </div>
  );
}

/**
 * Where added recordings go. Every recording belongs to a deployment (a recording site or unit; the
 * Project page's map, effort and task creation group recordings by it), so the new ones need one.
 */
function DeploymentChoice({ mode, setMode, name, setName, grouping, setGrouping, recordings }) {
  return (
    <div>
      <div className="pj-hint" style={{ marginBottom: 4 }}>
        Every recording belongs to a <strong>deployment</strong> (a recording site or unit; the map, effort chart and review tasks group
        recordings by it). Say which deployment the recordings you add belong to:
      </div>
      <div className="pj-row" style={{ flexWrap: 'wrap' }}>
        <select className="pj-select" value={mode} onChange={e => setMode(e.target.value)}>
          <option value="name">All in one deployment</option>
          <option value="grouping">Named by each file's path</option>
        </select>
        {mode === 'name'
          ? <input type="text" value={name} placeholder="Deployment name" onChange={e => setName(e.target.value)} />
          : <select className="pj-select" value={grouping} onChange={e => setGrouping(e.target.value)}>
            {DEPLOYMENT_GROUPINGS.map(g => <option key={g.value} value={g.value}>{g.label}</option>)}
          </select>}
      </div>
      <div className="pj-hint">{deploymentOutcome(recordings, mode)}</div>
    </div>
  );
}

/** What the deployment choice amounts to, from the preview's recordings summary. */
function deploymentOutcome(recordings, mode) {
  if (!recordings) return mode === 'grouping' ? 'An existing deployment with the same name is reused.' : '';
  const names = recordings.new_deployments;
  if (recordings.to_create === 0) return 'There are no recordings to add.';
  if (names.length === 0) return 'The recordings go to existing deployments: no new deployment is created.';
  const more = names.length > 1 ? ` and ${(names.length - 1).toLocaleString()} more` : '';
  return `Creates ${names.length.toLocaleString()} new deployment${names.length === 1 ? '' : 's'}: “${names[0]}”${more}. Existing deployments with the same name are reused.`;
}

/** Warning for converted paths that point at no file on this computer. */
function notFoundMessage(preview) {
  const missing = preview?.problems?.new_recordings_not_on_disk;
  if (!missing) return null;
  return `${missing[0].toLocaleString()} of the ${preview.recordings.to_create.toLocaleString()} recordings to add were not found on this computer (e.g. ${missing[1]}).`;
}

/** Choose, for each class (or label value) of the file that the project does not know, what it becomes. */
function MappingEditor({ title, names, choices, mapping, setMapping, allowDrop = true }) {
  if (names.length === 0) return null;
  return (
    <Field label={title}>
      {names.map(name => (
        <div className="pj-maprow" key={name}>
          <span>{name}</span>→
          <select className="pj-select" value={name in mapping ? (mapping[name] === null ? DROP : mapping[name]) : '__unset__'}
            onChange={e => {
              const next = { ...mapping };
              if (e.target.value === '__unset__') delete next[name];
              else next[name] = e.target.value === DROP ? null : e.target.value;
              setMapping(next);
            }}>
            <option value="__unset__">Choose…</option>
            {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            {allowDrop && <option value={DROP}>Leave out</option>}
          </select>
        </div>
      ))}
    </Field>
  );
}

const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

/** A few lines on what the chosen source contains. */
function InfoBox({ lines, error }) {
  if (error) return <div className="error-message">{error}</div>;
  if (!lines || lines.length === 0) return null;
  return <div className="pj-preview">{lines.map(line => <div key={line}>{line}</div>)}</div>;
}

function annotationTableLines(info) {
  const lines = [`${plural(info.n_rows, 'row')}${info.n_files === null ? '' : ` in ${plural(info.n_files, 'file')}`}`];
  if (info.n_files === null) lines.push('No "file" column: the table needs file, start_time and end_time columns.');
  return lines;
}

function scoreSourceLines(info) {
  if (info.kind === 'project') {
    const { scores, detections, annotations } = info;
    return [
      `${plural(info.recordings, 'recording')} in ${plural(info.deployments, 'deployment')}`,
      `Scores: ${plural(scores.windows, 'window')} of ${plural(scores.recordings, 'recording')}, ${plural(scores.classes, 'class')}`,
      `Detections: ${plural(detections.count, 'detection')} across ${plural(detections.classes, 'class')}`,
      `Annotations: ${plural(annotations.count, 'annotation')} across ${plural(annotations.classes, 'class')} by ${plural(annotations.reviewers, 'reviewer')}, ${plural(annotations.comments, 'comment')}`,
    ];
  }
  if (info.layout === 'wide') {
    const lines = [`${plural(info.n_rows, 'window')} from ${plural(info.n_files, 'file')}, ${plural(info.classes, 'class')}${info.class_names.length ? ` (${info.class_names.join(', ')}${info.classes > info.class_names.length ? ', …' : ''})` : ''}`];
    if (info.empty_cells > 0) lines.push(`${info.empty_cells.toLocaleString()} of ${info.cells.toLocaleString()} scores are empty: a sparse table, which can be imported as detections`);
    return lines;
  }
  return [`${plural(info.n_rows, 'row')} from ${plural(info.n_files, 'file')}${info.classes === null ? '' : ` across ${plural(info.classes, 'class')}`}`];
}

/** Positive counterpart of notFoundMessage: what matched. */
function foundMessage(preview) {
  if (!preview?.recordings) return null;
  const { matched, to_create: toCreate } = preview.recordings;
  const parts = [];
  if (matched > 0) parts.push(`${matched.toLocaleString()} ${matched === 1 ? 'file matches a recording' : 'files match recordings'} already in the project`);
  if (toCreate > 0 && !preview.problems.new_recordings_not_on_disk) parts.push(`${toCreate === 1 ? 'the file to add was' : `all ${toCreate.toLocaleString()} files to add were`} found on this computer`);
  return parts.length ? `${parts.join('; ')}.` : null;
}

function NotFoundWarning({ preview }) {
  const message = notFoundMessage(preview);
  if (!message) return null;
  return (
    <div className="pj-warning" role="alert">
      <strong>⚠ Audio files not found.</strong> {message} They can still be imported, but cannot be played or reviewed until the audio is
      there. If the audio is somewhere else on this computer, set the audio folder or "Audio moved?" above so the paths point to it.
    </div>
  );
}

/** The backend's preview of an import (label_import / score_import summaries). */
function PreviewReport({ preview, error, busy }) {
  if (error) return <div className="error-message">{error}</div>;
  if (!preview) return <div className="pj-muted">{busy ? 'Checking…' : 'Fill in the form to see what would be imported.'}</div>;
  const r = preview.recordings;
  const counts = [];
  if ('annotations' in preview) counts.push(plural(preview.annotations, 'annotation'), plural(preview.comments, 'comment'));
  else counts.push(`${preview.n_rows.toLocaleString()} rows`);
  const classCount = typeof preview.classes === 'number' ? preview.classes : preview.classes?.imported;
  if (classCount !== undefined) counts.push(`across ${plural(classCount, 'class')}`);
  const skipped = Object.entries(preview.skipped);
  return (
    <div className={`pj-preview ${preview.ok ? 'ok' : 'bad'}`}>
      {preview.errors.map(e => <div key={e} className="error-message">{e}</div>)}
      <NotFoundWarning preview={preview} />
      <div><strong>{counts.join(', ')}</strong>{'users' in preview && preview.users.length > 0 && <> · by {preview.users.join(', ')}</>}</div>
      <div>
        Recordings: {r.matched} found in the project, {r.to_create} to add
        {r.already_scored > 0 && <> · {plural(r.already_scored, 'recording')} already have scores and keep them</>}
      </div>
      {skipped.length > 0 && <ul>{skipped.map(([why, n]) => <li key={why}>{n} left out: {why}</li>)}</ul>}
    </div>
  );
}

/** Shared by both forms: debounced preview of the spec, accumulated unknown names, the import button. */
function useImportPreview(spec, preview) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const key = spec ? JSON.stringify(spec) : null;
  useEffect(() => {
    setReport(null);
    setError('');
    if (key === null) return undefined;
    let cancelled = false;
    setBusy(true);
    const timer = setTimeout(() => {
      preview(JSON.parse(key))
        .then(data => { if (!cancelled) setReport(data); })
        .catch(err => { if (!cancelled) setError(err.message); })
        .finally(() => { if (!cancelled) setBusy(false); });
    }, PREVIEW_DELAY_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [key, preview]);
  return { report, error, busy };
}

function useAccumulated(values) {
  const [seen, setSeen] = useState([]);
  const joined = (values ?? []).join('\u0000');
  useEffect(() => {
    if (values && values.length) setSeen(prev => [...new Set([...prev, ...values])]);
  }, [joined]);
  return [seen, () => setSeen([])];
}

function ImportButton({ ok, run, label }) {
  const [state, setState] = useState({ busy: false, message: '', error: '' });
  const click = async () => {
    setState({ busy: true, message: '', error: '' });
    try {
      setState({ busy: false, message: await run(), error: '' });
    } catch (err) {
      setState({ busy: false, message: '', error: err.message });
    }
  };
  return (
    <div>
      <button className="pj-primary" disabled={!ok || state.busy} onClick={click}>{state.busy ? 'Importing…' : label}</button>
      {state.message && <div className="success-message" style={{ marginTop: 8 }}>{state.message}</div>}
      {state.error && <div className="error-message" style={{ marginTop: 8 }}>{state.error}</div>}
    </div>
  );
}

function AnnotationImport({ classes, userId, onImported }) {
  const [path, setPath] = useState('');
  const [columns, setColumns] = useState([]);
  const [labelColumn, setLabelColumn] = useState(NO_COLUMN);
  const [classMode, setClassMode] = useState('fixed');
  const [className, setClassName] = useState('');
  const [classColumn, setClassColumn] = useState(NO_COLUMN);
  const [userMode, setUserMode] = useState('me');
  const [userColumn, setUserColumn] = useState(NO_COLUMN);
  const [commentColumn, setCommentColumn] = useState(NO_COLUMN);
  const [lowColumn, setLowColumn] = useState(NO_COLUMN);
  const [highColumn, setHighColumn] = useState(NO_COLUMN);
  const [audioRoot, setAudioRoot] = useState('');
  const [oldFolder, setOldFolder] = useState('');
  const [createMissing, setCreateMissing] = useState(true);
  const [deploymentMode, setDeploymentMode] = useState('grouping');
  const [deploymentName, setDeploymentName] = useState('');
  const [grouping, setGrouping] = useState(DEPLOYMENT_GROUPINGS[0].value);
  const [classMap, setClassMap] = useState({});
  const [labelMap, setLabelMap] = useState({});
  const [fileError, setFileError] = useState('');
  const [info, setInfo] = useState(null);

  const pick = async () => {
    try {
      const files = await selectCSVFiles();
      if (!files || files.length === 0) return;
      const described = await describeAnnotationTable(files[0]);
      const names = described.columns;
      setPath(files[0]);
      setInfo(described);
      setColumns(names);
      setLabelColumn(names.includes('annotation') ? 'annotation' : NO_COLUMN);
      setClassMap({});
      setLabelMap({});
      setFileError('');
    } catch (err) {
      if (err.message) setFileError(err.message);
    }
  };

  const extra = columns.filter(c => !['file', 'start_time', 'end_time'].includes(c));
  const spec = useMemo(() => {
    if (!path || labelColumn === NO_COLUMN) return null;
    if (classMode === 'fixed' ? !className : classColumn === NO_COLUMN) return null;
    if (userMode === 'me' ? !userId : userColumn === NO_COLUMN) return null;
    if (createMissing && deploymentMode === 'name' && !deploymentName) return null;
    if (oldFolder && !audioRoot) return null;
    return {
      labels_path: path, label_column: labelColumn,
      class_column: classMode === 'column' ? classColumn : null, class_name: classMode === 'fixed' ? className : null,
      class_map: classMap, label_map: labelMap,
      user_id: userMode === 'me' ? userId : null, user_column: userMode === 'column' ? userColumn : null,
      comment_column: nullIfEmpty(commentColumn), low_freq_column: nullIfEmpty(lowColumn), high_freq_column: nullIfEmpty(highColumn),
      audio_root: nullIfEmpty(audioRoot), path_replace: oldFolder ? [oldFolder, audioRoot] : null, create_missing: createMissing,
      deployment: createMissing && deploymentMode === 'name' ? deploymentName : null,
      grouping: createMissing && deploymentMode === 'grouping' ? grouping : null,
    };
  }, [path, labelColumn, classMode, className, classColumn, userMode, userColumn, userId, commentColumn, lowColumn, highColumn,
    audioRoot, oldFolder, createMissing, deploymentMode, deploymentName, grouping, classMap, labelMap]);

  const { report, error, busy } = useImportPreview(spec, previewAnnotationImport);
  const [unknownClasses] = useAccumulated(report?.problems.unknown_classes);
  const [unknownLabels] = useAccumulated(report?.problems.unknown_labels);

  return (
    <div className="pj-form">
      <p className="pj-muted" style={{ margin: 0 }}>
        Import labels from a CSV with <code>file</code>, <code>start_time</code> and <code>end_time</code> columns: annotations saved by earlier
        Dipper versions, other tools, or a reviewed task. Each row becomes an annotation of its reviewer.
      </p>
      <Field label="Annotation table"><FilePick path={path} onPick={pick} label={path ? 'Choose another CSV…' : 'Choose CSV…'} /></Field>
      {fileError && <div className="error-message">{fileError}</div>}
      {info && <InfoBox lines={annotationTableLines(info)} />}
      {path && (
        <>
          <div className="pj-fieldrow">
            <Field label="Label column" hint="yes / no / uncertain; empty cells are unlabeled"><ColumnSelect columns={extra} value={labelColumn} onChange={setLabelColumn} /></Field>
            <Field label="Class">
              <div className="pj-row">
                <select className="pj-select" value={classMode} onChange={e => setClassMode(e.target.value)}>
                  <option value="fixed">One class for all rows</option>
                  <option value="column">From a column</option>
                </select>
                {classMode === 'fixed'
                  ? <select className="pj-select" value={className} onChange={e => setClassName(e.target.value)}>
                    <option value="">Select a class…</option>
                    {classes.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                  : <ColumnSelect columns={extra} value={classColumn} onChange={setClassColumn} />}
              </div>
            </Field>
          </div>
          <div className="pj-fieldrow">
            <Field label="Reviewer" hint={userMode === 'me' && !userId ? 'Enter your user ID at the top of the page' : 'Recorded as the annotator of each row'}>
              <div className="pj-row">
                <select className="pj-select" value={userMode} onChange={e => setUserMode(e.target.value)}>
                  <option value="me">Me{userId ? ` (${userId})` : ''}</option>
                  <option value="column">From a column</option>
                </select>
                {userMode === 'column' && <ColumnSelect columns={extra} value={userColumn} onChange={setUserColumn} />}
              </div>
            </Field>
            <Field label="Comment column"><ColumnSelect columns={extra} value={commentColumn} onChange={setCommentColumn} optional /></Field>
          </div>
          <div className="pj-fieldrow">
            <Field label="Low frequency column"><ColumnSelect columns={extra} value={lowColumn} onChange={setLowColumn} optional /></Field>
            <Field label="High frequency column"><ColumnSelect columns={extra} value={highColumn} onChange={setHighColumn} optional /></Field>
          </div>
          <AudioLocation root={audioRoot} setRoot={setAudioRoot} oldFolder={oldFolder} setOldFolder={setOldFolder} relativePaths
            firstFile={info?.first_file} locatedAs={report?.example?.[1]} notFound={notFoundMessage(report)} found={foundMessage(report)} />
          <Field label="Recordings that are not in the project yet">
            <label style={{ fontWeight: 'normal' }}><input type="checkbox" checked={createMissing} onChange={e => setCreateMissing(e.target.checked)} /> Add them to the project</label>
            {createMissing && <DeploymentChoice mode={deploymentMode} setMode={setDeploymentMode} name={deploymentName} setName={setDeploymentName} grouping={grouping} setGrouping={setGrouping} recordings={report?.recordings} />}
          </Field>
          <MappingEditor title="Classes in the file that are not project classes" names={unknownClasses}
            choices={classes.map(c => [c, c])} mapping={classMap} setMapping={setClassMap} />
          <MappingEditor title="Label values that are not yes / no / uncertain" names={unknownLabels}
            choices={LABEL_CHOICES} mapping={labelMap} setMapping={setLabelMap} allowDrop={false} />
          <PreviewReport preview={report} error={error} busy={busy} />
          <ImportButton ok={report?.ok} label="Import annotations" run={async () => {
            const r = await importAnnotationTable(spec);
            onImported();
            return `Imported ${plural(r.annotations, 'annotation')} and ${plural(r.comments, 'comment')}${r.recordings_created ? `; added ${plural(r.recordings_created, 'recording')}` : ''}.`;
          }} />
        </>
      )}
    </div>
  );
}

/**
 * Where the source's audio is on this computer. The audio folder is the new location; the old
 * folder is the start of absolute paths written where the audio lived elsewhere, which is replaced
 * by the audio folder. Relative paths (tables only) are taken relative to the audio folder.
 */
function AudioLocation({ root, setRoot, oldFolder, setOldFolder, firstFile, locatedAs, notFound, found, relativePaths }) {
  return (
    <Field label="Audio location">
      <div className="pj-row">
        <button onClick={async () => { const folder = await selectFolder(); if (folder) setRoot(folder); }}>Choose audio folder…</button>
        {root ? <><CopyablePath text={root} /><button onClick={() => setRoot('')}>Clear</button></> : <span className="pj-muted">none: file paths are used as written</span>}
      </div>
      <div className="pj-hint">
        The folder where this computer has the audio.{relativePaths && ' Relative file paths in the table are taken relative to it.'} Files are
        always matched by their full path, never by name alone.
      </div>
      {firstFile && <div className="pj-hint" style={{ marginTop: 6 }}>First file in the source: <CopyablePath text={firstFile} /></div>}
      <div className="pj-row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
        <label style={{ fontWeight: 'normal' }}>Old folder to replace:</label>
        <input type="text" value={oldFolder} placeholder="start of the old absolute paths (optional)" style={{ minWidth: 280 }} onChange={e => setOldFolder(e.target.value)} />
      </div>
      <div className="pj-hint">
        If the paths are absolute and were written where the audio lived elsewhere, give the start of those paths (e.g. the folder above):
        it is replaced by the audio folder.
      </div>
      {oldFolder && !root && <div className="pj-warning" role="alert">Choose the audio folder that replaces the old folder.</div>}
      {locatedAs && locatedAs !== firstFile && <div className="pj-hint">The first file is looked for as: <CopyablePath text={locatedAs} /></div>}
      {notFound && <div className="pj-warning" role="alert">⚠ {notFound} Check the audio folder and the old folder.</div>}
      {found && <div className="pj-ok">✓ {found[0].toUpperCase() + found.slice(1)}</div>}
    </Field>
  );
}

function ScoreImport({ classes, onImported }) {
  const [sourceKind, setSourceKind] = useState('project');
  const [path, setPath] = useState('');
  const [oldFolder, setOldFolder] = useState('');
  const [data, setData] = useState('scores');
  const [layout, setLayout] = useState('wide');
  const [columns, setColumns] = useState([]);
  const [classColumn, setClassColumn] = useState(NO_COLUMN);
  const [scoreColumn, setScoreColumn] = useState(NO_COLUMN);
  const [minScore, setMinScore] = useState('0.5');
  const [audioRoot, setAudioRoot] = useState('');
  const [createMissing, setCreateMissing] = useState(true);
  const [deploymentMode, setDeploymentMode] = useState('grouping');
  const [deploymentName, setDeploymentName] = useState('');
  const [grouping, setGrouping] = useState(DEPLOYMENT_GROUPINGS[0].value);
  const [classMap, setClassMap] = useState({});
  const [fileError, setFileError] = useState('');

  const reset = () => { setPath(''); setColumns([]); setClassMap({}); setFileError(''); };
  const pickProject = async () => { const folder = await selectFolder(); if (folder) { reset(); setPath(folder); } };
  const pickTable = async () => {
    try {
      const files = await selectCSVFiles();
      if (!files || files.length === 0) return;
      reset();
      setPath(files[0]);
      setColumns(files[0].toLowerCase().endsWith('.csv') ? (await describeAnnotationTable(files[0])).columns : []);
    } catch (err) {
      if (err.message) setFileError(err.message);
    }
  };

  const isTable = sourceKind === 'table';
  const [info, setInfo] = useState(null);
  const [infoError, setInfoError] = useState('');
  useEffect(() => {
    setInfo(null);
    setInfoError('');
    if (!path) return undefined;
    let cancelled = false;
    describeScoreSource({
      source_kind: sourceKind, source_path: path, layout: isTable ? layout : null,
      class_column: isTable && classColumn !== NO_COLUMN ? classColumn : null,
    })
      .then(data => { if (!cancelled) setInfo(data); })
      .catch(err => { if (!cancelled) setInfoError(err.message); });
    return () => { cancelled = true; };
  }, [path, sourceKind, layout, classColumn, isTable]);
  const effectiveData = isTable && layout === 'long' ? 'detections' : data;
  const spec = useMemo(() => {
    if (!path) return null;
    if (oldFolder && !audioRoot) return null;
    const path_replace = oldFolder ? [oldFolder, audioRoot] : null;
    const base = { source_kind: sourceKind, source_path: path, data: effectiveData, class_map: classMap, create_missing: createMissing };
    if (!isTable) {
      return { ...base, layout: null, class_column: null, score_column: null, min_score: null, audio_root: null, deployment: null, grouping: null,
        path_replace };
    }
    if (layout === 'long' && (classColumn === NO_COLUMN || scoreColumn === NO_COLUMN)) return null;
    if (layout === 'wide' && effectiveData === 'detections' && !isNumber(minScore)) return null;
    if (createMissing && deploymentMode === 'name' && !deploymentName) return null;
    return {
      ...base, layout, path_replace,
      class_column: layout === 'long' ? classColumn : null, score_column: layout === 'long' ? scoreColumn : null,
      min_score: layout === 'wide' && effectiveData === 'detections' ? Number(minScore) : null,
      audio_root: nullIfEmpty(audioRoot),
      deployment: createMissing && deploymentMode === 'name' ? deploymentName : null,
      grouping: createMissing && deploymentMode === 'grouping' ? grouping : null,
    };
  }, [sourceKind, path, effectiveData, layout, classColumn, scoreColumn, minScore, audioRoot, oldFolder, createMissing,
    deploymentMode, deploymentName, grouping, classMap, isTable]);

  const { report, error, busy } = useImportPreview(spec, previewScoreImport);
  const [unknownClasses] = useAccumulated(report?.problems.unknown_classes);
  const nonClassColumns = columns.filter(c => !['file', 'start_time', 'end_time'].includes(c));

  return (
    <div className="pj-form">
      <p className="pj-muted" style={{ margin: 0 }}>
        Copy classifier scores, detections or (from another Dipper project) annotations into this project, or import scores and detections from a table (the CSV or pickle written by
        Dipper v0.3.2 and opensoundscape). Recordings that already have scores keep them.
      </p>
      <Field label="Source">
        <div className="pj-seg">
          {[['project', 'Another project'], ['table', 'Table file']].map(([key, label]) => (
            <button key={key} className={sourceKind === key ? 'on' : ''} onClick={() => { setSourceKind(key); if (key === 'table' && data === 'annotations') setData('scores'); reset(); }}>{label}</button>
          ))}
        </div>
      </Field>
      {isTable
        ? <Field label="Table" hint="Wide: file, start_time, end_time, then one column per class. Long: one row per file, window, class and score.">
          <FilePick path={path} onPick={pickTable} label={path ? 'Choose another file…' : 'Choose CSV or pickle…'} /></Field>
        : <Field label="Project folder" hint="The other project must not be open in Dipper."><FilePick path={path} onPick={pickProject} label={path ? 'Choose another folder…' : 'Choose project folder…'} /></Field>}
      {fileError && <div className="error-message">{fileError}</div>}
      {path && <InfoBox lines={info && scoreSourceLines(info)} error={infoError} />}
      {path && (
        <>
          {isTable && (
            <Field label="Layout">
              <select className="pj-select" value={layout} onChange={e => setLayout(e.target.value)}>
                <option value="wide">Wide (a column per class)</option>
                <option value="long">Long (a class and a score column)</option>
              </select>
            </Field>
          )}
          {isTable && layout === 'long' && (
            <div className="pj-fieldrow">
              <Field label="Class column"><ColumnSelect columns={nonClassColumns} value={classColumn} onChange={setClassColumn} /></Field>
              <Field label="Score column"><ColumnSelect columns={nonClassColumns} value={scoreColumn} onChange={setScoreColumn} /></Field>
            </div>
          )}
          {!(isTable && layout === 'long') && (
            <Field label="Import as">
              <div className="pj-row">
                <div className="pj-seg">
                  {[['scores', 'Scores'], ['detections', 'Detections'], ...(isTable ? [] : [['annotations', 'Annotations']])].map(([key, label]) => (
                    <button key={key} className={data === key ? 'on' : ''} onClick={() => setData(key)}>{label}</button>
                  ))}
                </div>
                {isTable && data === 'detections' && (
                  <label style={{ fontWeight: 'normal' }}>Keep scores ≥ <input type="text" value={minScore} style={{ width: 80 }} onChange={e => setMinScore(e.target.value)} /></label>
                )}
              </div>
              {!isTable && data === 'annotations' && <div className="pj-hint">Annotations and comments keep their reviewer and time; a reviewer's annotation of the same clip and class is replaced. Tasks are not copied.</div>}
              {isTable && data === 'scores' && <div className="pj-hint">A sparse table (empty cells where a score was not kept) can only be imported as detections.</div>}
            </Field>
          )}
          <AudioLocation root={audioRoot} setRoot={setAudioRoot} oldFolder={oldFolder} setOldFolder={setOldFolder} relativePaths={isTable}
            firstFile={info?.first_file} locatedAs={report?.example?.[1]} notFound={notFoundMessage(report)} found={foundMessage(report)} />
          <Field label="Recordings that are not in the project yet">
            <label style={{ fontWeight: 'normal' }}><input type="checkbox" checked={createMissing} onChange={e => setCreateMissing(e.target.checked)} /> Add them to the project{!isTable && ' (with the source project\'s deployments)'}</label>
            {!isTable && createMissing && <div className="pj-hint">{deploymentOutcome(report?.recordings, 'source')}</div>}
            {isTable && createMissing && <DeploymentChoice mode={deploymentMode} setMode={setDeploymentMode} name={deploymentName} setName={setDeploymentName} grouping={grouping} setGrouping={setGrouping} recordings={report?.recordings} />}
          </Field>
          <MappingEditor title="Classes in the source that are not project classes" names={unknownClasses}
            choices={classes.map(c => [c, c])} mapping={classMap} setMapping={setClassMap} />
          <PreviewReport preview={report} error={error} busy={busy} />
          <ImportButton ok={report?.ok} label={`Import ${effectiveData}`} run={async () => {
            const r = await importScoreTable(spec);
            onImported();
            return `Imported ${r.written.toLocaleString()} ${{ scores: 'score windows', detections: 'detections', annotations: 'annotations' }[effectiveData]}${r.recordings_created ? `; added ${plural(r.recordings_created, 'recording')}` : ''}.`;
          }} />
        </>
      )}
    </div>
  );
}

/** Import annotations, scores and detections into the open project. */
export default function ImportView({ classes, userId, onImported }) {
  const [kind, setKind] = useState('annotations');
  return (
    <div className="pj-card pj-pad">
      <div className="pj-row" style={{ marginBottom: 14 }}>
        <div className="pj-eyebrow pj-grow">Import into this project</div>
        <div className="pj-seg">
          {[['annotations', 'Annotation table'], ['scores', 'From a project or score table']].map(([key, label]) => (
            <button key={key} className={kind === key ? 'on' : ''} onClick={() => setKind(key)}>{label}</button>
          ))}
        </div>
      </div>
      {kind === 'annotations'
        ? <AnnotationImport classes={classes} userId={userId} onImported={onImported} />
        : <ScoreImport classes={classes} onImported={onImported} />}
    </div>
  );
}
