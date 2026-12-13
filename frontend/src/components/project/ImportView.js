import React, { useEffect, useMemo, useState } from 'react';
import { selectCSVFiles, selectFolder } from '../../utils/fileOperations';
import SiteMetadataImport from '../SiteMetadataImport';
import { DEPLOYMENT_GROUPINGS } from '../../utils/deploymentGroupings';
import {
  describeAnnotationTable, describeScoreSource, previewAnnotationImport, importAnnotationTable, previewScoreImport, importScoreTable,
} from '../../utils/projectApi';

const PREVIEW_DELAY_MS = 400;
const MAP_FILTER_MIN = 8;
const MAP_MAX_ROWS = 200;
const LABEL_CHOICES = [['yes', 'yes'], ['no', 'no'], ['uncertain', 'uncertain'], ['', 'unlabeled (leave the row out)']];
const NO_COLUMN = '';
const COPY_NOTICE_MS = 1500;

const nullIfEmpty = (value) => (value === '' ? null : value);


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

/** Choose, for each label value of the file that is not yes / no / uncertain, what it becomes. */
function MappingEditor({ title, names, choices, mapping, setMapping }) {
  if (names.length === 0) return null;
  return (
    <Field label={title}>
      {names.map(name => (
        <div className="pj-maprow" key={name}>
          <span>{name}</span>→
          <select className="pj-select" value={name in mapping ? mapping[name] : '__unset__'}
            onChange={e => {
              const next = { ...mapping };
              if (e.target.value === '__unset__') delete next[name];
              else next[name] = e.target.value;
              setMapping(next);
            }}>
            <option value="__unset__">Choose…</option>
            {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      ))}
    </Field>
  );
}

/** One class of the source: type a project class to map it there; empty leaves it out. */
function ClassMapRow({ name, target, onChange, listId, projectClasses }) {
  const [text, setText] = useState(target ?? '');
  const invalid = text !== '' && !projectClasses.has(text);
  const change = (value) => {
    setText(value);
    if (value === '') onChange(null);
    else if (projectClasses.has(value)) onChange(value);
  };
  return (
    <div className="pj-maprow">
      <span title={name}>{name}</span>→
      <input type="text" list={listId} value={text} placeholder="Leave out" className={invalid ? 'pj-invalid' : ''}
        onChange={e => change(e.target.value)} />
      {invalid && <span className="pj-hint" style={{ minWidth: 0 }}>not a project class</span>}
    </div>
  );
}

/**
 * Which project class each unknown class of the source becomes. There can be thousands of them, so
 * the list scrolls and filters by name, only the first matches are drawn, and a class stays "left
 * out" (null in the mapping) unless the user types a project class for it.
 */
function ClassMappingEditor({ title, names, projectClasses, mapping, setMapping }) {
  const [filter, setFilter] = useState('');
  const classSet = useMemo(() => new Set(projectClasses), [projectClasses]);
  const joined = names.join('\u0000');
  useEffect(() => {
    setMapping(prev => {
      const missing = names.filter(n => !(n in prev));
      return missing.length ? { ...prev, ...Object.fromEntries(missing.map(n => [n, null])) } : prev;
    });
  }, [joined]);
  if (names.length === 0) return null;
  const needle = filter.trim().toLowerCase();
  const matching = needle ? names.filter(n => n.toLowerCase().includes(needle) || (mapping[n] ?? '').toLowerCase().includes(needle)) : names;
  const mapped = names.filter(n => mapping[n]).length;
  return (
    <Field label={title} hint={`${plural(names.length, 'class')} of the source are not project classes. They are left out unless you map them to a project class: ${mapped.toLocaleString()} mapped, ${(names.length - mapped).toLocaleString()} left out.`}>
      <datalist id="pj-project-classes">{projectClasses.map(c => <option key={c} value={c} />)}</datalist>
      {names.length > MAP_FILTER_MIN && <input type="text" value={filter} placeholder="Filter by name…" onChange={e => setFilter(e.target.value)} style={{ marginBottom: 6 }} />}
      <div className="pj-maplist">
        {matching.slice(0, MAP_MAX_ROWS).map(n => (
          <ClassMapRow key={n} name={n} target={mapping[n]} onChange={t => setMapping(prev => ({ ...prev, [n]: t }))} listId="pj-project-classes" projectClasses={classSet} />
        ))}
        {matching.length > MAP_MAX_ROWS && <div className="pj-hint">{(matching.length - MAP_MAX_ROWS).toLocaleString()} more match: type in the filter to narrow the list.</div>}
        {matching.length === 0 && <div className="pj-hint">No class matches the filter.</div>}
      </div>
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
    const { scores, annotations } = info;
    return [
      `${plural(info.recordings, 'recording')} in ${plural(info.deployments, 'deployment')}`,
      `Scores: ${plural(scores.windows, 'window')} of ${plural(scores.recordings, 'recording')}, ${plural(scores.classes, 'class')}`,
      `Annotations: ${plural(annotations.count, 'annotation')} across ${plural(annotations.classes, 'class')} by ${plural(annotations.reviewers, 'reviewer')}, ${plural(annotations.comments, 'comment')}`,
      `Annotation tasks: ${info.tasks}`,
    ];
  }
  const lines = [`${plural(info.n_rows, 'window')} from ${plural(info.n_files, 'file')}, ${plural(info.classes, 'class')}${info.class_names.length ? ` (${info.class_names.join(', ')}${info.classes > info.class_names.length ? ', …' : ''})` : ''}`];
  if (info.empty_cells > 0) lines.push(`${info.empty_cells.toLocaleString()} of ${info.cells.toLocaleString()} scores are empty: a sparse table cannot be imported, because scores need every cell`);
  return lines;
}

/** Positive counterpart of notFoundMessage: what matched. */
function foundMessage(preview) {
  if (!preview?.recordings) return null;
  const { matched, to_create: toCreate } = preview.recordings;
  const parts = [];
  if (matched > 0) parts.push(`${matched.toLocaleString()} ${matched === 1 ? 'file matches a recording' : 'files match recordings'} already in the project`);
  if (toCreate > 0 && !preview.problems.new_recordings_not_on_disk) parts.push(`${toCreate === 1 ? 'the file to add was' : `all ${toCreate.toLocaleString()} files to add were`} found on this computer`);
  return parts.length ? `Audio files: ${parts.join('; ')}.` : null;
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
  else counts.push(plural(preview.n_rows, 'score window'));
  const classCount = typeof preview.classes === 'number' ? preview.classes : preview.classes?.imported;
  if (classCount !== undefined) counts.push(`across ${plural(classCount, 'class')}`);
  const skipped = Object.entries(preview.skipped);
  return (
    <div className={`pj-preview ${preview.ok ? 'ok' : 'bad'}`}>
      {preview.errors.map(e => <div key={e} className="error-message">{e}</div>)}
      <NotFoundWarning preview={preview} />
      <div>To import: <strong>{counts.join(', ')}</strong>{'users' in preview && preview.users.length > 0 && <> · by {preview.users.join(', ')}</>}</div>
      <div>
        Recordings: {r.matched} found in the project, {r.to_create} to add
        {r.already_scored > 0 && <> · {plural(r.already_scored, 'recording')} already have scores and keep them</>}
      </div>
      {preview.tasks && <div>Annotation tasks: {preview.tasks.to_import} to import{preview.tasks.already_in_project > 0 && <>, {preview.tasks.already_in_project} already in the project (kept)</>}</div>}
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

function AnnotationImport({ path, classes, userId, onImported }) {
  const [columns, setColumns] = useState([]);
  const [labelColumn, setLabelColumn] = useState(NO_COLUMN);
  const [classMode, setClassMode] = useState('fixed');
  const [className, setClassName] = useState('');
  const [classColumn, setClassColumn] = useState(NO_COLUMN);
  const [userMode, setUserMode] = useState('me');
  const [userColumn, setUserColumn] = useState(NO_COLUMN);
  const [userName, setUserName] = useState('');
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

  useEffect(() => {
    let cancelled = false;
    describeAnnotationTable(path)
      .then(described => {
        if (cancelled) return;
        setInfo(described);
        setColumns(described.columns);
        const has = name => described.columns.includes(name);
        setLabelColumn(has('annotation') ? 'annotation' : NO_COLUMN);
        setClassMode(has('class') ? 'column' : 'fixed');
        setClassColumn(has('class') ? 'class' : NO_COLUMN);
        setUserMode(has('user_id') ? 'column' : 'me');
        setUserColumn(has('user_id') ? 'user_id' : NO_COLUMN);
        setCommentColumn(has('comment') ? 'comment' : NO_COLUMN);
        setLowColumn(has('low_freq') ? 'low_freq' : NO_COLUMN);
        setHighColumn(has('high_freq') ? 'high_freq' : NO_COLUMN);
      })
      .catch(err => { if (!cancelled) setFileError(err.message); });
    return () => { cancelled = true; };
  }, [path]);

  const extra = columns.filter(c => !['file', 'start_time', 'end_time'].includes(c));
  const spec = useMemo(() => {
    if (!path || labelColumn === NO_COLUMN) return null;
    if (classMode === 'fixed' ? !className : classColumn === NO_COLUMN) return null;
    if (userMode === 'me' ? !userId : userMode === 'name' ? !userName.trim() : userColumn === NO_COLUMN) return null;
    if (createMissing && deploymentMode === 'name' && !deploymentName) return null;
    if (oldFolder && !audioRoot) return null;
    return {
      labels_path: path, label_column: labelColumn,
      class_column: classMode === 'column' ? classColumn : null, class_name: classMode === 'fixed' ? className : null,
      class_map: classMap, label_map: labelMap,
      user_id: userMode === 'me' ? userId : userMode === 'name' ? userName.trim() : null, user_column: userMode === 'column' ? userColumn : null,
      comment_column: nullIfEmpty(commentColumn), low_freq_column: nullIfEmpty(lowColumn), high_freq_column: nullIfEmpty(highColumn),
      audio_root: nullIfEmpty(audioRoot), path_replace: oldFolder ? [oldFolder, audioRoot] : null, create_missing: createMissing,
      deployment: createMissing && deploymentMode === 'name' ? deploymentName : null,
      grouping: createMissing && deploymentMode === 'grouping' ? grouping : null,
    };
  }, [path, labelColumn, classMode, className, classColumn, userMode, userColumn, userName, userId, commentColumn, lowColumn, highColumn,
    audioRoot, oldFolder, createMissing, deploymentMode, deploymentName, grouping, classMap, labelMap]);

  const { report, error, busy } = useImportPreview(spec, previewAnnotationImport);
  const [unknownClasses] = useAccumulated(report?.problems.unknown_classes);
  const [unknownLabels] = useAccumulated(report?.problems.unknown_labels);

  return (
    <div className="pj-form">
      {fileError && <div className="error-message">{fileError}</div>}
      {info && <InfoBox lines={annotationTableLines(info)} />}
      {info && (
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
                  <option value="name">Specify a reviewer</option>
                  <option value="column">From a column</option>
                </select>
                {userMode === 'name' && <input type="text" value={userName} placeholder="Reviewer ID" onChange={e => setUserName(e.target.value)} />}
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
          <ClassMappingEditor title="Classes in the file that are not project classes" names={unknownClasses}
            projectClasses={classes} mapping={classMap} setMapping={setClassMap} />
          <MappingEditor title="Label values that are not yes / no / uncertain" names={unknownLabels}
            choices={LABEL_CHOICES} mapping={labelMap} setMapping={setLabelMap} />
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
      {found && <div className="pj-ok">✓ {found}</div>}
    </Field>
  );
}

function ScoreImport({ path, sourceKind, data, classes, onImported }) {
  const [oldFolder, setOldFolder] = useState('');
  const [audioRoot, setAudioRoot] = useState('');
  const [createMissing, setCreateMissing] = useState(true);
  const [deploymentMode, setDeploymentMode] = useState('grouping');
  const [deploymentName, setDeploymentName] = useState('');
  const [grouping, setGrouping] = useState(DEPLOYMENT_GROUPINGS[0].value);
  const [classMap, setClassMap] = useState({});
  const [importTasks, setImportTasks] = useState(true);

  const isTable = sourceKind === 'table';
  const [info, setInfo] = useState(null);
  const [infoError, setInfoError] = useState('');
  useEffect(() => {
    let cancelled = false;
    describeScoreSource({ source_kind: sourceKind, source_path: path })
      .then(described => { if (!cancelled) setInfo(described); })
      .catch(err => { if (!cancelled) setInfoError(err.message); });
    return () => { cancelled = true; };
  }, [path, sourceKind]);
  const spec = useMemo(() => {
    if (oldFolder && !audioRoot) return null;
    const path_replace = oldFolder ? [oldFolder, audioRoot] : null;
    const base = { source_kind: sourceKind, source_path: path, data, class_map: classMap, create_missing: createMissing, tasks: !isTable && data === 'annotations' && importTasks };
    if (!isTable) {
      return { ...base, audio_root: null, deployment: null, grouping: null, path_replace };
    }
    if (createMissing && deploymentMode === 'name' && !deploymentName) return null;
    return {
      ...base, path_replace,
      audio_root: nullIfEmpty(audioRoot),
      deployment: createMissing && deploymentMode === 'name' ? deploymentName : null,
      grouping: createMissing && deploymentMode === 'grouping' ? grouping : null,
    };
  }, [sourceKind, path, data, audioRoot, oldFolder, createMissing,
    deploymentMode, deploymentName, grouping, classMap, isTable, importTasks]);

  const { report, error, busy } = useImportPreview(spec, previewScoreImport);
  const [unknownClasses] = useAccumulated(report?.problems.unknown_classes);

  return (
    <div className="pj-form">
      {infoError && <InfoBox error={infoError} />}
      {info && <InfoBox lines={scoreSourceLines(info)} />}
      {info && (
        <>
          <AudioLocation root={audioRoot} setRoot={setAudioRoot} oldFolder={oldFolder} setOldFolder={setOldFolder} relativePaths={isTable}
            firstFile={info?.first_file} locatedAs={report?.example?.[1]} notFound={notFoundMessage(report)} found={foundMessage(report)} />
          {!isTable && data === 'annotations' && (
            <Field label="Annotation tasks" hint="Each task keeps its clips and review settings, limited to the recordings and classes that are imported. A task already in this project is left as it is.">
              <label style={{ fontWeight: 'normal' }}><input type="checkbox" checked={importTasks} onChange={e => setImportTasks(e.target.checked)} /> Also import the annotation tasks of the source project{info && ` (${plural(info.tasks, 'task')})`}</label>
            </Field>
          )}
          <Field label="Recordings that are not in the project yet">
            <label style={{ fontWeight: 'normal' }}><input type="checkbox" checked={createMissing} onChange={e => setCreateMissing(e.target.checked)} /> Add them to the project{!isTable && ' (with the source project\'s deployments)'}</label>
            {!isTable && createMissing && <div className="pj-hint">{deploymentOutcome(report?.recordings, 'source')}</div>}
            {isTable && createMissing && <DeploymentChoice mode={deploymentMode} setMode={setDeploymentMode} name={deploymentName} setName={setDeploymentName} grouping={grouping} setGrouping={setGrouping} recordings={report?.recordings} />}
          </Field>
          <ClassMappingEditor title="Classes in the source that are not project classes" names={unknownClasses}
            projectClasses={classes} mapping={classMap} setMapping={setClassMap} />
          <PreviewReport preview={report} error={error} busy={busy} />
          <ImportButton ok={report?.ok} label={`Import ${data}`} run={async () => {
            const r = await importScoreTable(spec);
            onImported();
            return `Imported ${r.written.toLocaleString()} ${{ scores: 'score windows', annotations: 'annotations' }[data]}${r.recordings_created ? `; added ${plural(r.recordings_created, 'recording')}` : ''}${r.tasks_imported ? `; imported ${plural(r.tasks_imported, 'annotation task')}` : ''}.`;
          }} />
        </>
      )}
    </div>
  );
}

const SOURCE_CHOICES = {
  scores: {
    intro: 'Copy classifier scores from another Dipper project, or from a table (the CSV or pickle written by Dipper v0.3.2 and opensoundscape). Recordings that already have scores keep them.',
    sources: [
      { kind: 'project', label: 'Project folder…', hint: 'Another Dipper project, which must not be open in Dipper.' },
      { kind: 'table', label: 'Score table (CSV or pickle)…', hint: 'file, start_time and end_time columns, then one column per class, with a score in every cell.' },
    ],
  },
  annotations: {
    intro: 'Import labels from a CSV (file, start_time and end_time columns plus a label column: annotations saved by earlier Dipper versions, other tools, or a reviewed task) or from another Dipper project. Each annotation keeps its reviewer.',
    sources: [
      { kind: 'table', label: 'CSV file…', hint: 'Needs file, start_time and end_time columns and a label column.' },
      { kind: 'project', label: 'Project folder…', hint: 'Annotations and comments keep their reviewer and time; a reviewer\'s annotation of the same clip and class is replaced. Annotation tasks can come along.' },
    ],
  },
};

/** Import scores or annotations: choose the file or project folder first, then configure it. */
function SourceImport({ data, classes, userId, onImported }) {
  const { intro, sources } = SOURCE_CHOICES[data];
  const [source, setSource] = useState(null); // { kind: 'project' | 'table', path }
  const [error, setError] = useState('');

  const pick = async (kind) => {
    try {
      const picked = kind === 'project' ? await selectFolder() : (await selectCSVFiles())?.[0];
      if (!picked) return;
      setSource({ kind, path: picked });
      setError('');
    } catch (err) {
      if (err.message) setError(err.message);
    }
  };

  return (
    <div className="pj-form">
      <p className="pj-muted" style={{ margin: 0 }}>{intro}</p>
      <Field label="Choose the source">
        <div className="pj-row" style={{ flexWrap: 'wrap' }}>
          {sources.map(({ kind, label }) => (
            <button key={kind} className={source?.kind === kind ? 'pj-primary' : ''} onClick={() => pick(kind)}>{label}</button>
          ))}
        </div>
        <div className="pj-hint">{sources.map(s => <div key={s.kind}><strong>{s.label.replace('…', '')}</strong>: {s.hint}</div>)}</div>
        {source && <div style={{ marginTop: 6 }}><CopyablePath text={source.path} /></div>}
      </Field>
      {error && <div className="error-message">{error}</div>}
      {source && (data === 'annotations' && source.kind === 'table'
        ? <AnnotationImport key={source.path} path={source.path} classes={classes} userId={userId} onImported={onImported} />
        : <ScoreImport key={`${source.kind}:${source.path}`} path={source.path} sourceKind={source.kind} data={data} classes={classes} onImported={onImported} />)}
    </div>
  );
}

const IMPORT_KINDS = [['scores', 'Scores'], ['annotations', 'Annotations'], ['site_metadata', 'Site metadata']];

/** Import scores, annotations or site metadata into the open project. */
export default function ImportView({ kind, setKind, classes, userId, onImported }) {
  return (
    <div className="pj-card pj-pad">
      <div className="pj-eyebrow" style={{ marginBottom: 8 }}>Import into this project</div>
      <div className="pj-seg" style={{ marginBottom: 14 }}>
        {IMPORT_KINDS.map(([key, label]) => (
          <button key={key} className={kind === key ? 'on' : ''} onClick={() => setKind(key)}>{label}</button>
        ))}
      </div>
      {kind === null && <p className="pj-muted" style={{ margin: 0 }}>Choose what to import: classifier scores, annotations (labels), or site metadata (coordinates and other attributes of each deployment).</p>}
      {(kind === 'scores' || kind === 'annotations') && <SourceImport key={kind} data={kind} classes={classes} userId={userId} onImported={onImported} />}
      {kind === 'site_metadata' && <SiteMetadataImport isActive onImported={onImported} />}
    </div>
  );
}
