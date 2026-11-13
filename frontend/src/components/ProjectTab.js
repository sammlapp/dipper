import React, { useState, useEffect, useCallback } from 'react';
import { selectFolder } from '../utils/fileOperations';
import { getBackendUrl } from '../utils/backendConfig';
import { getUserId, setUserId } from '../utils/userId';
import { useProjectContext } from '../hooks/useProject';
import ModelConfigPanel, { DEFAULT_MODEL_CONFIG, flattenSpeciesForConfig } from './ModelConfigPanel';
import HelpIcon from './HelpIcon';
import SiteMetadataImport from './SiteMetadataImport';
import { ExportTaskDialog, ImportAnnotationsDialog } from './TaskPackageDialogs';

const DASHBOARD_REFRESH_MS = 10000;
const STATUS_LABEL = { unstarted: 'Unstarted', in_progress: 'In progress', complete: 'Complete' };
const STATUS_COLOR = { unstarted: '#9e9e9e', in_progress: '#2196f3', complete: '#4caf50' };

const formatCount = (n) => n.toLocaleString();
const formatDate = (iso) => (iso ? iso.slice(0, 10) : '–');

/** Class labels the project will store scores for, from the model configuration. */
async function resolveClassLabels(modelConfig) {
  if (modelConfig.model_source === 'bmz') {
    const labels = flattenSpeciesForConfig(modelConfig.species_filter.selected_species, modelConfig.model);
    if (labels.length === 0) throw new Error('Select the classes to store (or use all of the model\'s classes).');
    return labels;
  }
  if (modelConfig.model_source === 'ribbit' || modelConfig.model_source === 'cwt_detector') {
    const settings = modelConfig.model_source === 'ribbit' ? modelConfig.ribbit_settings : modelConfig.cwt_settings;
    if (!settings.class_name) throw new Error('Enter a class name for the detector.');
    return [settings.class_name];
  }
  // local model file: the classes are whatever the model predicts
  if (!modelConfig.model) throw new Error('Select a model file.');
  const backendUrl = await getBackendUrl();
  const response = await fetch(`${backendUrl}/project/model-classes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model_path: modelConfig.model, model_source: modelConfig.model_source }),
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
  return data.classes;
}

/** The part of the model config that is saved in project.dipper (the class list is saved separately). */
const projectModelConfig = (modelConfig) => ({
  model_source: modelConfig.model_source,
  model: modelConfig.model,
  ribbit_settings: modelConfig.model_source === 'ribbit' ? modelConfig.ribbit_settings : null,
  cwt_settings: modelConfig.model_source === 'cwt_detector' ? modelConfig.cwt_settings : null,
});

function CreateProjectForm({ onCreated }) {
  const { createProject } = useProjectContext();
  const [name, setName] = useState('');
  const [parentFolder, setParentFolder] = useState('');
  const [modelConfig, setModelConfig] = useState(DEFAULT_MODEL_CONFIG);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const chooseFolder = async () => {
    try {
      const folder = await selectFolder();
      if (folder) setParentFolder(folder);
    } catch (err) {
      if (err.message) setError('Failed to select folder: ' + err.message);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const classLabels = await resolveClassLabels(modelConfig);
      const created = await createProject({
        folder: parentFolder,
        name,
        modelConfig: projectModelConfig(modelConfig),
        classLabels,
      });
      onCreated(created);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="task-creation-form">
      <h3>Create a project</h3>
      <p style={{ color: 'var(--medium-gray)', marginTop: 0 }}>
        A project is a folder holding the model and class list you choose here, the database of
        model scores, and your annotations. The folder is created if it does not exist.
      </p>
      <div className="form-grid">
        <div className="form-group full-width">
          <label>Project name</label>
          <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Owl survey 2026" />
        </div>
        <div className="form-group full-width">
          <label>Project folder</label>
          <div className="file-path-control">
            <button className="select-folder-button" onClick={chooseFolder}>Select folder…</button>
            {parentFolder && <span className="path-input" style={{ marginLeft: 8 }}>{parentFolder}</span>}
          </div>
          <small style={{ color: 'var(--medium-gray)' }}>Scores are stored in this folder and can be large; choose a drive with enough space.</small>
        </div>
      </div>
      <h4 style={{ marginBottom: 4 }}>Model and classes <HelpIcon section="project-model" /></h4>
      <ModelConfigPanel config={modelConfig} setConfig={setModelConfig} />
      {error && <div className="error-message" style={{ marginTop: 12 }}>{error}</div>}
      <div style={{ marginTop: 16 }}>
        <button className="button-primary" onClick={submit} disabled={busy || !name.trim() || !parentFolder}>
          {busy ? 'Creating…' : 'Create project'}
        </button>
      </div>
    </div>
  );
}

function OpenProjectPanel() {
  const { openProject, recentProjects } = useProjectContext();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const open = async (folder) => {
    setBusy(true);
    setError('');
    try {
      await openProject(folder);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const browse = async () => {
    try {
      const folder = await selectFolder();
      if (folder) await open(folder);
    } catch (err) {
      if (err.message) setError('Failed to select folder: ' + err.message);
    }
  };

  return (
    <div className="task-creation-form">
      <h3>Open a project</h3>
      <button className="button-primary" onClick={browse} disabled={busy}>Open project folder…</button>
      {recentProjects.length > 0 && (
        <>
          <h4>Recent projects</h4>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {recentProjects.map(p => (
              <li key={p.folder} style={{ marginBottom: 6 }}>
                <button className="button-clear" onClick={() => open(p.folder)} disabled={busy} style={{ textAlign: 'left' }}>
                  <strong>{p.name}</strong> <span style={{ color: 'var(--medium-gray)' }}>{p.folder}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <div className="error-message" style={{ marginTop: 12 }}>{error}</div>}
    </div>
  );
}

const tableCell = { padding: '4px 10px', textAlign: 'left' };
const numberCell = { ...tableCell, textAlign: 'right' };

function StatTile({ label, value }) {
  return (
    <div style={{ minWidth: 120 }}>
      <div style={{ fontSize: '1.6rem', fontWeight: 600 }}>{value}</div>
      <div style={{ color: 'var(--medium-gray)', fontSize: '0.85rem' }}>{label}</div>
    </div>
  );
}

function ProgressBar({ done, total, color }) {
  const percent = total === 0 ? 0 : Math.round((100 * done) / total);
  return (
    <div style={{ background: 'rgba(128,128,128,0.25)', borderRadius: 4, height: 8, width: 140 }} title={`${percent}%`}>
      <div style={{ background: color, width: `${percent}%`, height: '100%', borderRadius: 4 }} />
    </div>
  );
}

/** Bins finished out of all bins; clips annotated out of all clips for a task without bins. */
function TaskProgress({ progress, color }) {
  const { bins, clips } = progress;
  const done = bins ? bins.complete : clips.annotated;
  const total = bins ? bins.total : clips.total;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <ProgressBar done={done} total={total} color={color} />
      <span style={{ fontSize: '0.85rem' }}>{formatCount(done)} / {formatCount(total)} {bins ? 'bins' : 'clips'}</span>
    </div>
  );
}

function Dashboard({ isActive, onOpenTask, userId }) {
  const [dashboard, setDashboard] = useState(null);
  const [error, setError] = useState('');
  const [expandedTasks, setExpandedTasks] = useState(() => new Set());
  const [exportingTask, setExportingTask] = useState(null);
  const [importing, setImporting] = useState(false);
  const toggleExpanded = (taskId) => setExpandedTasks(prev => {
    const next = new Set(prev);
    if (!next.delete(taskId)) next.add(taskId);
    return next;
  });

  const refresh = useCallback(async () => {
    try {
      const backendUrl = await getBackendUrl();
      const response = await fetch(`${backendUrl}/project/dashboard?user_id=${encodeURIComponent(userId)}`);
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
      setDashboard(data);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [userId]);

  useEffect(() => {
    if (!isActive || !userId) return undefined;
    refresh();
    const timer = setInterval(refresh, DASHBOARD_REFRESH_MS);
    return () => clearInterval(timer);
  }, [isActive, refresh]);

  if (!userId) return <p style={{ color: 'var(--medium-gray)' }}>Enter your user ID above to see the project summary: annotation progress is shown for each user.</p>;
  if (error) return <div className="error-message">Could not load the project summary: {error}</div>;
  if (!dashboard) return <div className="loading-message">Loading project summary…</div>;

  const { totals, deployments, annotations, tasks } = dashboard;
  return (
    <div>
      <h3>Predictions database</h3>
      <div style={{ display: 'flex', gap: 32, flexWrap: 'wrap', marginBottom: 12 }}>
        <StatTile label="deployments" value={formatCount(totals.deployments)} />
        <StatTile label="recordings scored" value={formatCount(totals.recordings)} />
        <StatTile label="scored clips" value={formatCount(totals.windows)} />
        <StatTile label="classes" value={formatCount(dashboard.project.n_classes)} />
      </div>
      {deployments.length === 0 ? (
        <p style={{ color: 'var(--medium-gray)' }}>No scores yet. Run an inference task to score audio into this project.</p>
      ) : (
        <table style={{ borderCollapse: 'collapse', marginBottom: 24 }}>
          <thead>
            <tr><th style={tableCell}>Deployment</th><th style={numberCell}>Recordings</th><th style={numberCell}>Clips</th><th style={tableCell}>First recording</th><th style={tableCell}>Last recording</th></tr>
          </thead>
          <tbody>
            {deployments.map(d => (
              <tr key={d.id}>
                <td style={tableCell}>{d.name}</td>
                <td style={numberCell}>{formatCount(d.scored_recordings)}</td>
                <td style={numberCell}>{formatCount(d.windows)}</td>
                <td style={tableCell}>{formatDate(d.first_recording)}</td>
                <td style={tableCell}>{formatDate(d.last_recording)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Annotations</h3>
      {annotations.total === 0 ? (
        <p style={{ color: 'var(--medium-gray)' }}>No annotations yet.</p>
      ) : (
        <div style={{ display: 'flex', gap: 32, flexWrap: 'wrap', marginBottom: 12 }}>
          <StatTile label="annotations" value={formatCount(annotations.total)} />
          <StatTile label="yes" value={formatCount(annotations.yes)} />
          <StatTile label="no" value={formatCount(annotations.no)} />
          <StatTile label="uncertain" value={formatCount(annotations.uncertain)} />
        </div>
      )}

      <h3>Annotation tasks</h3>
      <div style={{ marginBottom: 8 }}>
        <button className="button-secondary" title="Add the labels of a reviewer's annotations.csv from an exported task" onClick={() => setImporting(true)}>Import reviewed annotations…</button>
      </div>
      {exportingTask && <ExportTaskDialog task={exportingTask} onClose={() => setExportingTask(null)} />}
      {importing && <ImportAnnotationsDialog onClose={() => setImporting(false)} onImported={refresh} />}
      {tasks.length === 0 ? (
        <p style={{ color: 'var(--medium-gray)' }}>No annotation tasks yet. Create one in the Annotation Tasks tab.</p>
      ) : (
        <table style={{ borderCollapse: 'collapse' }}>
          <thead>
            <tr><th style={tableCell}>Task</th><th style={tableCell}>Status</th><th style={tableCell}>Progress</th><th style={numberCell}>Yes</th><th style={numberCell}>No</th><th style={numberCell}>Uncertain</th><th style={tableCell} /></tr>
          </thead>
          <tbody>
            {tasks.map(t => {
              const color = STATUS_COLOR[t.status];
              const expandable = t.bins !== null && t.bins.by_species !== null;
              const expanded = expandable && expandedTasks.has(t.task_id);
              return (
                <React.Fragment key={t.task_id}>
                  <tr>
                    <td style={tableCell}>
                      {expandable
                        ? <button className="button-clear" style={{ padding: '0 6px', marginRight: 4 }} aria-expanded={expanded} title={expanded ? 'Hide progress per species' : 'Show progress per species'} onClick={() => toggleExpanded(t.task_id)}>{expanded ? '▾' : '▸'}</button>
                        : <span style={{ display: 'inline-block', width: 34 }} />}
                      {t.name}
                    </td>
                    <td style={tableCell}><span style={{ color, fontWeight: 600 }}>{STATUS_LABEL[t.status]}</span></td>
                    <td style={tableCell}><TaskProgress progress={t} color={color} /></td>
                    <td style={numberCell}>{formatCount(t.clips.yes)}</td>
                    <td style={numberCell}>{formatCount(t.clips.no)}</td>
                    <td style={numberCell}>{formatCount(t.clips.uncertain)}</td>
                    <td style={tableCell}><button className="button-secondary" onClick={() => onOpenTask(t.path)}>Review</button>{' '}<button className="button-secondary" title="Create a folder with this task and audio excerpts to send to a reviewer" onClick={() => setExportingTask(t)}>Export…</button></td>
                  </tr>
                  {expanded && t.bins.by_species.map(sp => (
                    <tr key={sp.name} style={{ fontSize: '0.9rem' }}>
                      <td style={{ ...tableCell, paddingLeft: 44 }}>{sp.name}</td>
                      <td style={tableCell} />
                      <td style={tableCell}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <ProgressBar done={sp.complete} total={sp.total} color={STATUS_COLOR[sp.complete === sp.total ? 'complete' : sp.complete === 0 ? 'unstarted' : 'in_progress']} />
                          <span style={{ fontSize: '0.85rem' }}>{formatCount(sp.complete)} / {formatCount(sp.total)} bins</span>
                        </div>
                      </td>
                      <td style={numberCell} colSpan={3}>
                        {formatCount(sp.present)} present · {formatCount(sp.absent)} absent{sp.unresolved > 0 && ` · ${formatCount(sp.unresolved)} need expert`}
                      </td>
                      <td style={tableCell} />
                    </tr>
                  ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ProjectOverview({ isActive, onOpenTask }) {
  const { project, closeProject } = useProjectContext();
  const [userId, setUserIdState] = useState(getUserId);
  const modelName = project.model_config.model_source === 'bmz' || project.model_config.model_source === 'local_file'
    ? project.model_config.model
    : project.model_config.model_source;

  return (
    <div className="task-creation-form">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
        <div>
          <h2 style={{ margin: 0 }}>{project.name}</h2>
          <div style={{ color: 'var(--medium-gray)' }}>{project.folder}</div>
          <div style={{ marginTop: 4 }}>Model: <strong>{modelName}</strong> · {project.class_labels.length} classes</div>
        </div>
        <button className="button-clear" onClick={closeProject}>Close project</button>
      </div>
      <div className="form-group" style={{ margin: '16px 0', maxWidth: 360 }}>
        <label>Your user ID <HelpIcon section="project-user-id" /></label>
        <input
          type="text"
          value={userId}
          onChange={e => { setUserIdState(e.target.value); setUserId(e.target.value); }}
          placeholder="Recorded with every annotation you save"
        />
      </div>
      <Dashboard isActive={isActive} onOpenTask={onOpenTask} userId={userId} />
      <SiteMetadataImport isActive={isActive} />
    </div>
  );
}

function ProjectTab({ isActive, onOpenTask }) {
  const { project, ready } = useProjectContext();
  const [mode, setMode] = useState('open'); // 'open' | 'create' (only used when no project is open)

  if (!ready) return <div className="loading-message">Connecting to the backend…</div>;
  if (project) return <ProjectOverview isActive={isActive} onOpenTask={onOpenTask} />;

  return (
    <div>
      <div className="segmented-control not-too-big" style={{ marginBottom: 16 }}>
        <button type="button" className={`segment ${mode === 'open' ? 'active' : ''}`} onClick={() => setMode('open')}>Open project</button>
        <button type="button" className={`segment ${mode === 'create' ? 'active' : ''}`} onClick={() => setMode('create')}>Create project</button>
      </div>
      {mode === 'open' ? <OpenProjectPanel /> : <CreateProjectForm onCreated={() => setMode('open')} />}
    </div>
  );
}

export default ProjectTab;
