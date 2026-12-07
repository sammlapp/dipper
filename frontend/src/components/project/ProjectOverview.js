import React, { useState } from 'react';
import { getUserId, setUserId } from '../../utils/userId';
import { useProjectContext } from '../../hooks/useProject';
import { useProjectSummary } from '../../hooks/useProjectSummary';
import HelpIcon from '../HelpIcon';
import InsightsView from './InsightsView';
import ProgressView from './ProgressView';
import ImportView from './ImportView';
import './project.css';

/** The open project: description, species and site insights, and annotation progress. */
export default function ProjectOverview({ isActive, onOpenTask, onCreateTask }) {
  const { project, closeProject } = useProjectContext();
  const [userId, setUserIdState] = useState(getUserId);
  const [view, setView] = useState('insights');
  const [importKind, setImportKind] = useState(null);
  const { dashboard, species, error, refresh } = useProjectSummary({ isActive, userId });
  const modelName = project.model_config.model_source === 'bmz' || project.model_config.model_source === 'local_file'
    ? project.model_config.model
    : project.model_config.model_source;
  const inProgress = dashboard ? dashboard.tasks.filter(t => t.status === 'in_progress').length : 0;

  let body;
  if (view === 'import') body = <ImportView kind={importKind} setKind={setImportKind} classes={project.class_labels} userId={userId} onImported={refresh} />;
  else if (!userId) body = <p className="pj-muted">Enter your user ID above to see the project summary: annotation progress is shown for each user.</p>;
  else if (error && !dashboard) body = <div className="error-message">Could not load the project summary: {error}</div>;
  else if (!dashboard) body = <div className="loading-message">Loading project summary…</div>;
  else if (view === 'insights') {
    body = <InsightsView isActive={isActive} dashboard={dashboard} species={species} classes={project.class_labels} onCreateTask={onCreateTask}
      onAddLocations={() => { setImportKind('site_metadata'); setView('import'); }} />;
  } else body = <ProgressView dashboard={dashboard} onOpenTask={onOpenTask} onRefresh={refresh} />;

  return (
    <div className="pj-root">
      <div className="pj-row" style={{ alignItems: 'flex-start', marginBottom: 14 }}>
        <div className="pj-grow">
          <h1 style={{ fontSize: 24, margin: 0 }}>{project.name}</h1>
          <div className="pj-muted" style={{ fontSize: 12.5 }}>{project.folder} · {modelName} · {project.class_labels.length} classes{dashboard && ` · created ${dashboard.project.created.slice(0, 10)}`}</div>
        </div>
        <label style={{ fontSize: 12.5 }}>Your user ID <HelpIcon section="project-user-id" />{' '}
          <input type="text" value={userId} placeholder="Recorded with every annotation you save" style={{ width: 220 }}
            onChange={e => { setUserIdState(e.target.value); setUserId(e.target.value); }} /></label>
        <button onClick={closeProject}>Close project</button>
      </div>
      <div className="pj-seg pj-viewseg" style={{ marginBottom: 14 }}>
        {[['insights', 'Insights', 'species, sites, detections'], ['progress', 'Progress', `${inProgress} tasks in progress`], ['import', 'Import', 'scores, annotations, site metadata']].map(([key, label, sub]) => (
          <button key={key} className={view === key ? 'on' : ''} onClick={() => setView(key)}>{label}<small>{sub}</small></button>
        ))}
      </div>
      {body}
    </div>
  );
}
