import React, { useMemo, useState } from 'react';
import { ExportDialog, ImportAnnotationsDialog } from '../TaskPackageDialogs';
import { LabelBar, SpeciesShot, StatusChip, Tile } from './common';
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

function SpeciesRings({ task, headshots }) {
  const binsOf = task.bins?.by_species && Object.fromEntries(task.bins.by_species.map(b => [b.name, b]));
  return (
    <>
      <div className="pj-rings">
        {task.species.map(s => {
          const annotated = s.yes + s.no + s.uncertain;
          const bins = binsOf?.[s.name];
          const title = `${s.name}: ${s.yes} yes · ${s.no} no · ${s.uncertain} uncertain`
            + (bins ? ` · bins: ${bins.present} present, ${bins.absent} absent${bins.unresolved ? `, ${bins.unresolved} need expert` : ''}` : '');
          return (
            <div className="pj-ring" key={s.name} title={title}>
              <div className="pj-ring-w"><Ring {...s} /><SpeciesShot name={s.name} headshotUrl={headshots[s.name]} /></div>
              <div className="pj-ring-n">{s.name}</div>
              <div className="pj-muted pj-mono" style={{ fontSize: 11 }}>{annotated === s.total ? '✓ ' : ''}{formatCount(annotated)} / {formatCount(s.total)}</div>
            </div>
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

function TaskRow({ task, open, onToggle, onOpenTask, onExport, headshots }) {
  const { clips, bins } = task;
  const done = bins ? bins.complete : clips.annotated;
  const total = bins ? bins.total : clips.total;
  return (
    <div className={`pj-acc${open ? ' pj-open' : ''}`}>
      <div className="pj-acc-h" onClick={onToggle}>
        <span className="pj-caret">▶</span>
        <div className="pj-grow"><b>{task.name}</b><div className="pj-muted" style={{ fontSize: 12 }}>{formatDate(task.created)}</div></div>
        <div style={{ width: 190 }}>
          <LabelBar yes={clips.yes} no={clips.no} uncertain={clips.uncertain} total={clips.total} />
          <div className="pj-muted" style={{ fontSize: 11.5, marginTop: 2 }}>{formatCount(done)} / {formatCount(total)} {bins ? 'bins' : 'clips'}</div>
        </div>
        <StatusChip status={task.status} />
        <button onClick={(e) => { e.stopPropagation(); onOpenTask(task.path); }}>Review</button>
        <button title="Export this task: a review package with audio, or its annotations as a CSV" onClick={(e) => { e.stopPropagation(); onExport(task); }}>Export…</button>
      </div>
      {open && (
        <div className="pj-acc-b">
          <div className="pj-kv" style={{ maxWidth: 360, margin: '6px 0 12px' }}>
            <span>Clips annotated</span><span>{formatCount(clips.annotated)} / {formatCount(clips.total)}</span>
            <span>Yes / No / Uncertain</span><span>{clips.yes} / {clips.no} / {clips.uncertain}</span>
            {bins && <><span>Bins complete</span><span>{formatCount(bins.complete)} / {formatCount(bins.total)}</span></>}
            {bins && <><span>Present / absent / need expert</span><span>{bins.present} / {bins.absent} / {bins.unresolved}</span></>}
          </div>
          <SpeciesRings task={task} headshots={headshots} />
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
          <Tile value={formatCount(annotations.total)} label="clips annotated" />
          <Tile value={formatCount(annotations.yes)} label="yes" /><Tile value={formatCount(annotations.no)} label="no" /><Tile value={formatCount(annotations.uncertain)} label="uncertain" />
        </div>
        {annotations.total > 0 && <div style={{ marginTop: 12 }}><LabelBar yes={annotations.yes} no={annotations.no} uncertain={annotations.uncertain} total={annotations.total} /></div>}
      </div>
      <div className="pj-card">
        <div className="pj-row pj-pad" style={{ paddingBottom: 10 }}><h3 style={{ margin: 0, fontSize: 16 }}>Annotation tasks</h3><div className="pj-grow" />
          <button title="Export all annotations and comments of the project as a CSV" onClick={() => setExporting(null)}>Export…</button>
          <button title="Add the labels of a reviewer's annotations.csv from an exported task" onClick={() => setImporting(true)}>Import reviewed annotations…</button></div>
        {tasks.length === 0 && <p className="pj-muted pj-pad" style={{ margin: 0 }}>No annotation tasks yet. Create one in the Annotation Tasks tab.</p>}
        {tasks.map(t => <TaskRow key={t.task_id} task={t} open={openTasks.has(t.task_id)} onToggle={() => toggle(t.task_id)} onOpenTask={onOpenTask} onExport={setExporting} headshots={headshots} />)}
      </div>
      {exporting !== undefined && <ExportDialog task={exporting} onClose={() => setExporting(undefined)} />}
      {importing && <ImportAnnotationsDialog onClose={() => setImporting(false)} onImported={onRefresh} />}
    </div>
  );
}
