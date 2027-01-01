import React, { useState, useEffect } from 'react';
import { TASK_STATUS } from '../utils/TaskManager';
import { openFolder } from '../utils/fileOperations';
import { isLocalMode } from '../utils/mode';

const formatClock = (totalSeconds) => {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
};

/**
 * Progress of a running task: a bar, file counts, elapsed time and estimated time remaining.
 * Inference tasks report these through the script's status file (`task.progressDetail`);
 * until the first report (or for other task types) the bar is indeterminate.
 */
function TaskProgress({ task }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const detail = task.progressDetail;
  if (!detail) {
    return (
      <div className="task-progress-block">
        <div className="task-progress-bar indeterminate"><div className="task-progress-fill" /></div>
        <div className="task-progress-text">{task.progress}</div>
      </div>
    );
  }

  const sinceReport = (now - detail.receivedAt) / 1000;
  const elapsed = detail.elapsed_s + sinceReport;
  const remaining = detail.eta_s === null ? null : Math.max(0, detail.eta_s - sinceReport);
  const percent = detail.files_total === 0 ? 100 : (100 * detail.files_done) / detail.files_total;

  return (
    <div className="task-progress-block">
      <div className="task-progress-bar" role="progressbar" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
        <div className="task-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <div className="task-progress-stats">
        <span className="task-progress-percent">{percent.toFixed(percent < 10 ? 1 : 0)}%</span>
        <span>{detail.files_done.toLocaleString()} / {detail.files_total.toLocaleString()} files</span>
        <span>Elapsed {formatClock(elapsed)}</span>
        <span>{remaining === null ? 'Estimating time remaining…' : `~${formatClock(remaining)} remaining`}</span>
      </div>
      <div className="task-progress-text">
        {detail.deployments_total > 1 && `Deployment ${detail.deployment_index} of ${detail.deployments_total}: `}
        {detail.deployment}
        {detail.files_skipped > 0 && ` · ${detail.files_skipped.toLocaleString()} files already scored (skipped)`}
      </div>
    </div>
  );
}

function TaskMonitor({ taskManager, onOpenTask }) {
  const [tasks, setTasks] = useState([]);
  const [queueInfo, setQueueInfo] = useState({
    currentTask: null,
    runningTasks: [],
    queueLength: 0,
    nextTasks: []
  });
  const [expandedErrors, setExpandedErrors] = useState(new Set());

  useEffect(() => {
    if (!taskManager) return;

    // Initial load
    setTasks(taskManager.getAllTasks());
    setQueueInfo(taskManager.getQueueInfo());

    // Listen for task updates
    const unsubscribe = taskManager.addListener((event, data) => {
      setTasks(taskManager.getAllTasks());
      setQueueInfo(taskManager.getQueueInfo());
    });

    return unsubscribe;
  }, [taskManager]);

  const getStatusColor = (status) => {
    switch (status) {
      case TASK_STATUS.RUNNING: return 'var(--chip-run)';
      case TASK_STATUS.COMPLETED: return 'var(--chip-yes)';
      case TASK_STATUS.FAILED: return 'var(--chip-no)';
      case TASK_STATUS.CANCELLED: return 'var(--chip-unc)';
      case TASK_STATUS.QUEUED: return 'var(--text-secondary)';
      default: return 'var(--text-secondary)';
    }
  };

  const formatDuration = (start, end) => {
    if (!start) return '';
    const duration = (end || Date.now()) - start;
    const seconds = Math.floor(duration / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) {
      return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    } else {
      return `${seconds}s`;
    }
  };

  const handleCancelTask = (taskId) => {
    if (taskManager) {
      taskManager.cancelTask(taskId);
    }
  };

  const handleDeleteTask = (taskId) => {
    if (taskManager) {
      taskManager.deleteTask(taskId);
    }
  };

  const handleRetryTask = (taskId) => {
    if (taskManager) {
      taskManager.queueTask(taskId);
    }
  };

  const handleClearHistory = () => {
    if (taskManager) {
      const tasksToDelete = tasks.filter(task =>
        [TASK_STATUS.COMPLETED, TASK_STATUS.FAILED, TASK_STATUS.CANCELLED].includes(task.status)
      );
      tasksToDelete.forEach(task => taskManager.deleteTask(task.id));
    }
  };

  const toggleErrorExpansion = (taskId) => {
    const newExpanded = new Set(expandedErrors);
    if (newExpanded.has(taskId)) {
      newExpanded.delete(taskId);
    } else {
      newExpanded.add(taskId);
    }
    setExpandedErrors(newExpanded);
  };

  return (
    <div className="task-monitor">
      {/* Currently Running Tasks */}
      {queueInfo.runningTasks && queueInfo.runningTasks.length > 0 && (
        <div className="current-task">
          <h4>Currently Running ({queueInfo.runningTasks.length})</h4>
          {queueInfo.runningTasks.map(task => (
            <div key={task.id} className="task-card running">
              <div className="task-header">
                <span className="task-name">{task.name}</span>
                <span className="task-status" style={{ color: getStatusColor(task.status) }}>
                  {task.status}
                </span>
              </div>
              <TaskProgress task={task} />
              <div className="task-meta">
                Duration: {formatDuration(task.started)}
              </div>
              <button
                className="task-action cancel"
                onClick={() => handleCancelTask(task.id)}
              >
                Cancel
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Queue Preview */}
      {queueInfo.queueLength > 0 && (
        <div className="queue-preview">
          <h4>Queue ({queueInfo.queueLength} tasks)</h4>
          {queueInfo.nextTasks.map((task, index) => (
            <div key={task.id} className="task-card queued">
              <div className="task-header">
                <span className="queue-position">#{index + 1}</span>
                <span className="task-name">{task.name}</span>
              </div>
              <button
                className="task-action cancel"
                onClick={() => handleCancelTask(task.id)}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      {/* All Tasks */}
      <div className="all-tasks">
        <div className="all-tasks-header">
          <h4>All Tasks ({tasks.length})</h4>
          <button
            className="task-action clear-history"
            onClick={handleClearHistory}
          >
            Clear History
          </button>
        </div>
        <div className="task-list">
          {tasks.map(task => (
            <div key={task.id} className={`task-card ${task.status}`}>
              <div className="task-header">
                <span className="task-name">{task.name}</span>
                <span className="task-status" style={{ color: getStatusColor(task.status) }}>
                  {task.status}
                </span>
              </div>

              <div className="task-details">
                <div className="task-config">
                  Model: {task.config.model}
                  {task.config.files?.length > 0 && ` • Files: ${task.config.files.length}`}
                  {task.config.file_globbing_patterns?.length > 0 && ' • Pattern-based selection'}
                  {task.config.file_list && ' • File list selection'}
                </div>

                {task.status === TASK_STATUS.RUNNING ? <TaskProgress task={task} /> : task.progress && (
                  <div className="task-progress">{task.progress}</div>
                )}

                <div className="task-meta">
                  <div>Created: {new Date(task.created).toLocaleString()}</div>
                  <div>Process ID: {task.systemPid || task.id}</div>
                  {task.started && (
                    <div>Duration: {formatDuration(task.started, task.completed)}</div>
                  )}
                </div>

                {task.result && task.result.failureHint && (
                  <div className="task-failure-hint">
                    <div className="failure-hint-summary">{task.result.failureHint.summary}</div>
                    {task.result.failureHint.settings && (
                      <div className="failure-hint-settings">{task.result.failureHint.settings}</div>
                    )}
                    <ul className="failure-hint-suggestions">
                      {task.result.failureHint.suggestions.map(suggestion => (
                        <li key={suggestion}>{suggestion}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {task.result && task.result.error && (
                  <div className="task-error">
                    <div
                      className="error-header"
                      onClick={() => toggleErrorExpansion(task.id)}
                      style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px' }}
                    >
                      <span className="error-toggle">
                        {expandedErrors.has(task.id) ? '▼' : '▶'}
                      </span>
                      <span>Error occurred (click to expand)</span>
                    </div>
                    {expandedErrors.has(task.id) && (
                      <div className="error-details" style={{ marginTop: '8px', paddingLeft: '20px' }}>
                        {task.result.error}
                      </div>
                    )}
                  </div>
                )}

                {task.result && task.result.output_path && (
                  <div className="task-result">
                    Output: {task.result.output_path}
                  </div>
                )}
              </div>

              <div className="task-actions">
                {task.status === TASK_STATUS.UNSTARTED && (
                  <>
                    <button
                      className="task-action start"
                      onClick={() => handleRetryTask(task.id)}
                    >
                      Start Task
                    </button>
                    <button
                      className="task-action delete"
                      onClick={() => handleDeleteTask(task.id)}
                    >
                      Clear
                    </button>
                  </>
                )}

                {task.status === TASK_STATUS.RUNNING && (
                  <button
                    className="task-action cancel"
                    onClick={() => handleCancelTask(task.id)}
                  >
                    Cancel
                  </button>
                )}

                {task.status === TASK_STATUS.FAILED && (
                  <>
                    <button
                      className="task-action retry"
                      onClick={() => handleRetryTask(task.id)}
                    >
                      Retry
                    </button>
                    <button
                      className="task-action delete"
                      onClick={() => handleDeleteTask(task.id)}
                    >
                      Delete
                    </button>
                  </>
                )}

                {task.status === TASK_STATUS.CANCELLED && (
                  <>
                    <button
                      className="task-action retry"
                      onClick={() => handleRetryTask(task.id)}
                    >
                      Retry
                    </button>
                    <button
                      className="task-action delete"
                      onClick={() => handleDeleteTask(task.id)}
                    >
                      Delete
                    </button>
                  </>
                )}

                {task.status === TASK_STATUS.COMPLETED && (
                  <>
                    {task.result?.task_path && (
                      <button
                        className="task-action"
                        onClick={() => onOpenTask(task.result.task_path)}
                      >
                        Open in Review
                      </button>
                    )}
                    {task.result?.job_folder && (
                      <button
                        className="task-action"
                        onClick={() => openFolder(task.result.job_folder)}
                      >
                        {isLocalMode() ? 'Open Folder' : 'Copy Path'}
                      </button>
                    )}
                    <button
                      className="task-action delete"
                      onClick={() => handleDeleteTask(task.id)}
                    >
                      Delete
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default TaskMonitor;