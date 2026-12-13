import React, { useEffect, useRef, useState } from 'react';
import { Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { getUserId, setUserId } from '../../utils/userId';
import { useProjectContext } from '../../hooks/useProject';
import { useProjectSummary } from '../../hooks/useProjectSummary';
import { useDetectionThreshold } from '../../hooks/useDetectionThreshold';
import HelpIcon from '../HelpIcon';
import InsightsView from './InsightsView';
import ImportView from './ImportView';
import DeploymentsView from './DeploymentsView';
import ModelRunDialog from '../ModelRunDialog';
import { projectModelLabel } from '../../utils/projectModel';
import './project.css';

/** The open project: description, species and site insights, and imports. */
export default function ProjectOverview({ isActive, onCreateTask, onNewAnnotationTask, onOpenRecording, mlEnvReady, onTaskCreate, onTaskCreateAndRun }) {
  const { project, closeProject } = useProjectContext();
  const [userId, setUserIdState] = useState(getUserId);
  const [view, setView] = useState('insights');
  const [importKind, setImportKind] = useState(null);
  const [deploymentsDirty, setDeploymentsDirty] = useState(false);
  const [modelRun, setModelRun] = useState(false);
  const detection = useDetectionThreshold(project);
  const { dashboard, species, error, refresh } = useProjectSummary({ isActive, userId, threshold: detection.ready ? detection.threshold : undefined });
  const modelName = projectModelLabel(project);

  // Once per opened project (this component lives as long as the project is open): point an empty project to the ways of adding scores
  const [emptyNotice, setEmptyNotice] = useState(false);
  const emptyNoticeChecked = useRef(false);
  useEffect(() => {
    if (!dashboard || emptyNoticeChecked.current) return;
    emptyNoticeChecked.current = true;
    if (dashboard.totals.windows === 0) setEmptyNotice(true);
  }, [dashboard]);
  const startFromNotice = (action) => {
    setEmptyNotice(false);
    action();
  };

  const userIdField = (
    <label style={{ fontSize: 12.5 }}>Your user ID <HelpIcon section="project-user-id" />{' '}
      <input type="text" value={userId} placeholder="Recorded with every annotation you save" style={{ width: 280 }}
        onChange={e => { setUserIdState(e.target.value); setUserId(e.target.value); }} /></label>
  );

  let body;
  let userIdInInsights = false;
  if (view === 'deployments') body = null; // DeploymentsView stays mounted below, so unsaved edits survive switching views
  else if (view === 'import') body = <ImportView kind={importKind} setKind={setImportKind} classes={project.class_labels} userId={userId} onImported={refresh} />;
  else if (!userId) body = <p className="pj-muted">Enter your user ID above to see the project summary: annotation progress is shown for each user.</p>;
  else if (error && !dashboard) body = <div className="error-message">Could not load the project summary: {error}</div>;
  else if (!dashboard) body = <div className="loading-message">Loading project summary…</div>;
  else if (view === 'insights') {
    userIdInInsights = true;
    body = <InsightsView userIdField={userIdField} detection={detection} isActive={isActive} dashboard={dashboard} species={species} classes={project.class_labels} onCreateTask={onCreateTask} onOpenRecording={onOpenRecording}
      onAddLocations={() => { setImportKind('site_metadata'); setView('import'); }} />;
  }

  return (
    <div className="pj-root">
      <div className="pj-row" style={{ alignItems: 'flex-start', marginBottom: 14 }}>
        <div className="pj-grow">
          <h1 style={{ fontSize: 24, margin: 0 }}>{project.name} <span className="pj-chip" title="The model that scores this project's audio" style={{ verticalAlign: 'middle', fontSize: 12.5 }}>Model: {modelName}</span></h1>
          <div className="pj-muted" style={{ fontSize: 12.5 }}>{project.folder} · {project.class_labels.length} classes{dashboard && ` · created ${dashboard.project.created.slice(0, 10)}`}</div>
        </div>
        <button className="pj-primary" onClick={onNewAnnotationTask} title="Select clips from the project's scores to review (opens the Annotation Tasks tab)">New Annotation Task</button>
        <button className="pj-primary" onClick={() => setModelRun(true)} title="Run the project's model on audio files and add the scores to the project">New Model Run</button>
        <button onClick={closeProject}>Close project</button>
      </div>
      <div className="pj-seg pj-viewseg" style={{ marginBottom: 14 }}>
        {[['insights', 'Insights', 'species, sites, detections'], ['deployments', 'Deployments', 'view and edit site metadata'], ['import', 'Import', 'scores, annotations, site metadata']].map(([key, label, sub]) => (
          <button key={key} className={view === key ? 'on' : ''} onClick={() => setView(key)}>{label}{key === 'deployments' && deploymentsDirty && ' •'}<small>{key === 'deployments' && deploymentsDirty ? 'unsaved changes' : sub}</small></button>
        ))}
      </div>
      {!userIdInInsights && view !== 'deployments' && <div style={{ marginBottom: 14 }}>{userIdField}</div>}
      {body}
      <div style={{ display: view === 'deployments' ? 'block' : 'none' }}>
        <DeploymentsView active={isActive && view === 'deployments'} onDirtyChange={setDeploymentsDirty} onSaved={refresh} />
      </div>
      <Dialog open={emptyNotice} onClose={() => setEmptyNotice(false)} maxWidth="sm" fullWidth>
        <DialogTitle>No scored audio yet</DialogTitle>
        <DialogContent>
          This project has no scored audio yet. Get started by generating prediction scores for audio files, importing prediction scores, or importing project metadata.
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
          <button className="pj-primary" onClick={() => startFromNotice(() => setModelRun(true))}>Generate scores</button>
          <button onClick={() => startFromNotice(() => { setImportKind('scores'); setView('import'); })}>Import scores</button>
          <button onClick={() => startFromNotice(() => { setImportKind('site_metadata'); setView('import'); })}>Import project metadata</button>
          <button onClick={() => setEmptyNotice(false)}>Close</button>
        </DialogActions>
      </Dialog>
      {modelRun && <ModelRunDialog mlEnvReady={mlEnvReady} onTaskCreate={onTaskCreate} onTaskCreateAndRun={onTaskCreateAndRun} onClose={() => setModelRun(false)} />}
    </div>
  );
}
