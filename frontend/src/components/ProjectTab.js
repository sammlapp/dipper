import React, { useState } from 'react';
import { selectFolder } from '../utils/fileOperations';
import { getBackendUrl } from '../utils/backendConfig';
import { useProjectContext } from '../hooks/useProject';
import { useSupportedModels, modelScoring } from '../utils/supportedModels';
import ModelConfigPanel, { DEFAULT_MODEL_CONFIG, flattenSpeciesForConfig } from './ModelConfigPanel';
import HelpIcon from './HelpIcon';
import ProjectOverview from './project/ProjectOverview';
import MigrationDialog from './project/MigrationDialog';

/** Class labels the project will store scores for, from the model configuration. */
async function resolveClassLabels(models, modelConfig) {
  if (modelConfig.model_source === 'bmz') {
    const labels = flattenSpeciesForConfig(models, modelConfig.species_filter.selected_species, modelConfig.model);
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

/** Whether the form has enough to resolve a non-empty class list (a local model's classes are read on create). */
function hasClasses(modelConfig) {
  if (modelConfig.model_source === 'bmz') return modelConfig.species_filter.selected_species.length > 0;
  if (modelConfig.model_source === 'ribbit') return Boolean(modelConfig.ribbit_settings.class_name);
  if (modelConfig.model_source === 'cwt_detector') return Boolean(modelConfig.cwt_settings.class_name);
  return Boolean(modelConfig.model) && Boolean(modelConfig.score_scale);
}

/** The part of the model config that is saved in project.dipper (the class list is saved separately). */
const projectModelConfig = (models, modelConfig) => {
  const { scale, threshold } = modelScoring(models, modelConfig);
  return {
    model_source: modelConfig.model_source,
    model: modelConfig.model,
    score_scale: scale,
    default_threshold: threshold,
    ribbit_settings: modelConfig.model_source === 'ribbit' ? modelConfig.ribbit_settings : null,
    cwt_settings: modelConfig.model_source === 'cwt_detector' ? modelConfig.cwt_settings : null,
  };
};

function CreateProjectForm({ onCreated }) {
  const { createProject } = useProjectContext();
  const { models } = useSupportedModels();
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
      const classLabels = await resolveClassLabels(models, modelConfig);
      const created = await createProject({
        parentFolder,
        name,
        modelConfig: projectModelConfig(models, modelConfig),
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
        model scores, and your annotations. Creating a project makes a new folder, named after the project, inside the folder you select.
      </p>
      <div className="form-grid">
        <div className="form-group full-width">
          <label>Project name</label>
          <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Owl survey 2026" />
        </div>
        <div className="form-group full-width">
          <label>Create project in</label>
          <div className="file-path-control">
            <button className="select-folder-button" onClick={chooseFolder}>Select folder…</button>
            {parentFolder && <span className="path-input" style={{ marginLeft: 8 }}>{parentFolder}</span>}
          </div>
          <small style={{ color: 'var(--medium-gray)' }}>Scores are stored in the project's folder and can be large; choose a drive with enough space.</small>
        </div>
      </div>
      <h4 style={{ marginBottom: 4 }}>Model and classes <HelpIcon section="project-model" /></h4>
      <ModelConfigPanel config={modelConfig} setConfig={setModelConfig} />
      {error && <div className="error-message" style={{ marginTop: 12 }}>{error}</div>}
      <div style={{ marginTop: 16 }}>
        <button className="button-primary" onClick={submit} disabled={busy || !models || !name.trim() || !parentFolder || !hasClasses(modelConfig)}>
          {busy ? 'Creating…' : 'Create project'}
        </button>
      </div>
    </div>
  );
}

function OpenProjectPanel() {
  const { openProject, migrateProject, recentProjects } = useProjectContext();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [migration, setMigration] = useState(null); // what updating an older project would do, until the user decides

  const open = async (folder) => {
    setBusy(true);
    setError('');
    try {
      await openProject(folder);
    } catch (err) {
      if (err.data?.needs_migration) setMigration(err.data);
      else setError(err.message);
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
      {migration && (
        <MigrationDialog
          migration={migration}
          onMigrate={() => migrateProject(migration.folder)}
          onClose={() => setMigration(null)}
        />
      )}
    </div>
  );
}

function ProjectTab({ isActive, onCreateTask, onNewAnnotationTask, onOpenRecording, mlEnvReady, onTaskCreate, onTaskCreateAndRun }) {
  const { project, ready } = useProjectContext();
  const [mode, setMode] = useState('open'); // 'open' | 'create' (only used when no project is open)

  if (!ready) return <div className="loading-message">Connecting to the backend…</div>;
  if (project) return <ProjectOverview isActive={isActive} onCreateTask={onCreateTask} onNewAnnotationTask={onNewAnnotationTask} onOpenRecording={onOpenRecording}
    mlEnvReady={mlEnvReady} onTaskCreate={onTaskCreate} onTaskCreateAndRun={onTaskCreateAndRun} />;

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
