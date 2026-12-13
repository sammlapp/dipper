import React, { useMemo, useState } from 'react';
import { Dialog, DialogTitle, DialogContent, DialogActions } from '@mui/material';
import { renameTask, removeTask } from '../../utils/projectApi';
import { ExportDialog, ImportAnnotationsDialog } from '../TaskPackageDialogs';
import { LabelBar, SpeciesHoverCard, SpeciesShot, StatusChip, Tile } from './common';
import { formatCount, formatDate } from '../../utils/format';
import { useHeadshots } from '../../hooks/useHeadshots';

function Ring({ yes, no, uncertain, total }) {
  const R = 29, C = 2 * Math.PI * R;
  let offset = 0;
  const segment = (n, color) => {
    const length = total ? (C * n) / total : 0;
    const circle = <circle key={color} r={R} cx="34" cy="34" fill="none" stroke={color} strokeWidth="6" strokeDasharray={`${length} ${C - length}`} strokeDashoffset={-offset} />;
    offset += length;
    return circle;
  };
  return (
    <svg width="68" height="68" viewBox="0 0 68 68" style={{ transform: 'rotate(-90deg)', position: 'absolute', inset: 0 }}>
      <circle r={R} cx="34" cy="34" fill="none" stroke="var(--pj-unl)" strokeWidth="6" opacity=".6" />
      {segment(yes, 'var(--pj-yes)')}{segment(no, 'var(--pj-no)')}{segment(uncertain, 'var(--pj-unc)')}
    </svg>
  );
}

function SpeciesRings({ task, headshots, onOpenTask }) {
  const binsOf = task.bins?.by_species && Object.fromEntries(task.bins.by_species.map(b => [b.name, b]));
  return (
    <>
      <div className="pj-rings">
        {task.species.map(s => {
          const annotated = s.yes + s.no + s.uncertain;
          const bins = binsOf?.[s.name];
          const lines = (
            <>
              <b style={{ fontSize: 12 }}>{formatCount(annotated)}</b> of {formatCount(s.total)} clips annotated in this task<br />
              {s.yes} yes · {s.no} no · {s.uncertain} uncertain
              {bins && <><br />bins: {bins.present} present, {bins.absent} absent{bins.unresolved ? `, ${bins.unresolved} need expert` : ''}</>}
              <br />Click to review this species
            </>
          );
          return (
            <SpeciesHoverCard key={s.name} name={s.name} headshotUrl={headshots[s.name]} lines={lines}
              chip={<span className={`pj-chip ${annotated === s.total ? 'complete' : annotated ? 'in_progress' : 'unstarted'}`}>
                {annotated === s.total ? 'Complete' : annotated ? 'In progress' : 'Unstarted'}</span>}>
              <div className="pj-ring" role="button" tabIndex={0}
                style={{ cursor: 'pointer' }} onClick={() => onOpenTask(task.path, s.name)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenTask(task.path, s.name); } }}>
                <div className="pj-ring-w"><Ring {...s} /><SpeciesShot name={s.name} headshotUrl={headshots[s.name]} untitled /></div>
                <div className="pj-ring-n">{s.name}</div>
                <div className="pj-muted pj-mono" style={{ fontSize: 11 }}>{annotated === s.total ? '✓ ' : ''}{formatCount(annotated)} / {formatCount(s.total)}</div>
              </div>
            </SpeciesHoverCard>
          );
        })}
      </div>
      <div className="pj-legend">
        <span><i className="pj-dot" style={{ background: 'var(--pj-yes)' }} /> yes</span><span><i className="pj-dot" style={{ background: 'var(--pj-no)' }} /> no</span>
        <span><i className="pj-dot" style={{ background: 'var(--pj-unc)' }} /> uncertain</span><span><i className="pj-dot" style={{ background: 'var(--pj-unl)' }} /> not yet annotated</span>
      </div>
    </>
  );
}

/** Confirm removing `task`; `onDone` refreshes the project summary. */
function RemoveTaskDialog({ task, onClose, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      await removeTask(task.path);
      onDone();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Remove “{task.name}”?</DialogTitle>
      <DialogContent>
        <p style={{ margin: 0 }}>The task and its clip list are deleted. Annotations and comments made in it stay in the project
          (and in other tasks that contain the same clips). This cannot be undone.</p>
        {error && <p className="pj-warning" style={{ marginTop: 8 }}>{error}</p>}
      </DialogContent>
      <DialogActions>
        <button onClick={onClose} disabled={busy}>Cancel</button>
        <button className="primary-button" onClick={run} disabled={busy}>Remove task</button>
      </DialogActions>
    </Dialog>
  );
}

/** The task's name; double-click to rename it (Enter saves, Escape cancels). The task id does not change. */
function TaskName({ task, onRenamed }) {
  const [draft, setDraft] = useState(null); // null = not editing
  const [error, setError] = useState('');
  const save = async () => {
    const name = draft.trim();
    if (!name || name === task.name) { setDraft(null); return; }
    try {
      await renameTask(task.path, name);
      setDraft(null);
      setError('');
      onRenamed();
    } catch (err) {
      setError(err.message);
    }
  };
  if (draft === null) {
    return <b title="Double-click to rename" onDoubleClick={(e) => { e.stopPropagation(); setDraft(task.name); }}>{task.name}</b>;
  }
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <input type="text" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') setDraft(null); }} />
      {error && <span className="pj-warning" style={{ marginLeft: 8 }}>{error}</span>}
    </span>
  );
}

function TaskRow({ task, open, onToggle, onOpenTask, onExport, onRemove, onRenamed, headshots }) {
  const { clips, bins } = task;
  const done = bins ? bins.complete : clips.annotated;
  const total = bins ? bins.total : clips.total;
  return (
    <div className={`pj-acc${open ? ' pj-open' : ''}`}>
      <div className="pj-acc-h" onClick={onToggle}>
        <span className="pj-caret">▶</span>
        <div className="pj-grow"><TaskName task={task} onRenamed={onRenamed} /><div className="pj-muted" style={{ fontSize: 12 }}>{formatDate(task.created)}</div></div>
        <div style={{ width: 190 }}>
          <LabelBar yes={clips.yes} no={clips.no} uncertain={clips.uncertain} total={clips.total} />
          <div className="pj-muted" style={{ fontSize: 11.5, marginTop: 2 }}>{formatCount(done)} / {formatCount(total)} {bins ? 'bins' : 'clips'}</div>
        </div>
        <StatusChip status={task.status} />
        <button onClick={(e) => { e.stopPropagation(); onOpenTask(task.path); }}>Review</button>
        <button title="Export this task: a review package with audio, its annotations as a CSV, or detection histories" onClick={(e) => { e.stopPropagation(); onExport(task); }}>Export…</button>
        <button title="Remove the task; its annotations are kept" onClick={(e) => { e.stopPropagation(); onRemove(task); }}>Remove…</button>
      </div>
      {open && (
        <div className="pj-acc-b">
          <div className="pj-kv" style={{ maxWidth: 360, margin: '6px 0 12px' }}>
            <span>Clips annotated</span><span>{formatCount(clips.annotated)} / {formatCount(clips.total)}</span>
            <span>Yes / No / Uncertain</span><span>{clips.yes} / {clips.no} / {clips.uncertain}</span>
            {bins && <><span>Bins complete</span><span>{formatCount(bins.complete)} / {formatCount(bins.total)}</span></>}
            {bins && <><span>Present / absent / need expert</span><span>{bins.present} / {bins.absent} / {bins.unresolved}</span></>}
          </div>
          <SpeciesRings task={task} headshots={headshots} onOpenTask={onOpenTask} />
          <div style={{ marginTop: 12 }} className="pj-row">
            <button onClick={() => onOpenTask(task.path)}>Continue in Review</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ProgressView({ dashboard, onOpenTask, onRefresh }) {
  const [openTasks, setOpenTasks] = useState(() => new Set());
  const [exporting, setExporting] = useState(undefined); // a task, null (whole project) or undefined (closed)
  const [importing, setImporting] = useState(false);
  const [removing, setRemoving] = useState(null); // the task being removed
  const { annotations, tasks } = dashboard;
  const speciesNames = useMemo(() => [...new Set(tasks.flatMap(t => t.species.map(s => s.name)))], [tasks]);
  const headshots = useHeadshots(speciesNames);
  const toggle = (id) => setOpenTasks(prev => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  const complete = tasks.filter(t => t.status === 'complete').length;

  return (
    <div className="pj-main">
      <div className="pj-card pj-pad">
        <div className="pj-eyebrow" style={{ marginBottom: 10 }}>Annotation progress</div>
        <div className="pj-tiles">
          <Tile value={<>{complete}<span className="pj-muted" style={{ fontSize: 16 }}> / {tasks.length}</span></>} label="tasks complete" />
          <Tile value={<>{formatCount(annotations.task_clips_annotated)}<span className="pj-muted" style={{ fontSize: 16 }}> / {formatCount(annotations.task_clips)}</span></>} label="clips annotated" />
          <Tile value={formatCount(annotations.yes)} label="yes" /><Tile value={formatCount(annotations.no)} label="no" /><Tile value={formatCount(annotations.uncertain)} label="uncertain" />
        </div>
        {annotations.total > 0 && <div style={{ marginTop: 12 }}><LabelBar yes={annotations.yes} no={annotations.no} uncertain={annotations.uncertain} total={annotations.total} /></div>}
      </div>
      <div className="pj-card">
        <div className="pj-row pj-pad" style={{ paddingBottom: 10 }}><h3 style={{ margin: 0, fontSize: 16 }}>Annotation tasks</h3><div className="pj-grow" />
          <button title="Export all annotations and comments of the project as a CSV" onClick={() => setExporting(null)}>Export…</button>
          <button title="Add the labels of a reviewer's annotations.csv from a returned task package (exported with a task's Export…). To import other annotation tables, use Project → Import → Annotations." onClick={() => setImporting(true)}>Import annotation package…</button></div>
        {tasks.length === 0 && <p className="pj-muted pj-pad" style={{ margin: 0 }}>No annotation tasks yet. Create one with New Annotation Task.</p>}
        {tasks.map(t => <TaskRow key={t.task_id} task={t} open={openTasks.has(t.task_id)} onToggle={() => toggle(t.task_id)} onOpenTask={onOpenTask} onExport={setExporting} onRemove={setRemoving} onRenamed={onRefresh} headshots={headshots} />)}
      </div>
      {exporting !== undefined && <ExportDialog task={exporting} onClose={() => setExporting(undefined)} />}
      {removing && <RemoveTaskDialog task={removing} onClose={() => setRemoving(null)} onDone={onRefresh} />}
      {importing && <ImportAnnotationsDialog onClose={() => setImporting(false)} onImported={onRefresh} />}
    </div>
  );
}
