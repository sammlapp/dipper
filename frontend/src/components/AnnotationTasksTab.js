import React, { useEffect, useState } from 'react';
import { useProjectContext } from '../hooks/useProject';
import { useProjectSummary } from '../hooks/useProjectSummary';
import { getUserId } from '../utils/userId';
import ProgressView from './project/ProgressView';
import AnnotationTaskWizard from './AnnotationTaskWizard';
import './project/project.css';

/**
 * The project's annotation tasks and the progress of the reviewer (user ID set on the Project
 * tab), with the "New Annotation Task" wizard. `classRequest` ({classes, ts}) opens the wizard
 * with those classes selected (the Project page's "Create task for X").
 */
export default function AnnotationTasksTab({ isActive, classRequest, onOpenTask, onTaskCreateAndRun }) {
  const { project } = useProjectContext();
  const [userId, setUserId] = useState(getUserId);
  const [wizard, setWizard] = useState(null); // null (closed) | {classes}
  const { dashboard, error, refresh } = useProjectSummary({ isActive, userId });

  // The user ID is entered on the Project tab
  useEffect(() => { if (isActive) setUserId(getUserId()); }, [isActive]);
  useEffect(() => { if (classRequest) setWizard({ classes: classRequest.classes }); }, [classRequest]);

  if (!project) {
    return (
      <div className="task-creation-form">
        <h3>Annotation Tasks</h3>
        <div className="error-message">Open the project that has the predictions in the Project tab first. Predictions from elsewhere can be imported into a project from the Project tab.</div>
      </div>
    );
  }

  const create = (spec, name) => {
    onTaskCreateAndRun({ task_type: 'extraction_inline', spec }, name);
    setWizard(null);
  };

  let body;
  if (!userId) body = <p className="pj-muted">Enter your user ID on the Project tab to see annotation progress: it is shown for each user.</p>;
  else if (error && !dashboard) body = <div className="error-message">Could not load the project summary: {error}</div>;
  else if (!dashboard) body = <div className="loading-message">Loading annotation tasks…</div>;
  else body = <ProgressView dashboard={dashboard} onOpenTask={onOpenTask} onRefresh={refresh} />;

  return (
    <div className="pj-root">
      <div className="pj-row" style={{ marginBottom: 14 }}>
        <div className="pj-grow">
          <h1 style={{ fontSize: 24, margin: 0 }}>Annotation Tasks</h1>
          <div className="pj-muted" style={{ fontSize: 12.5 }}>{project.name}: clips selected from its scores, to review in the Review tab</div>
        </div>
        <button className="pj-primary" onClick={() => setWizard({ classes: [] })}>New Annotation Task</button>
      </div>
      {body}
      {wizard && <AnnotationTaskWizard initialClasses={wizard.classes} tasks={dashboard ? dashboard.tasks : []} onCreate={create} onClose={() => setWizard(null)} />}
    </div>
  );
}
