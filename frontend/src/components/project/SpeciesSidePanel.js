import React, { useEffect, useMemo, useRef, useState } from 'react';
import AnnotationCard from '../AnnotationCard';
import { SpeciesShot, StateChip, Tile } from './common';
import { fetchClip, fetchSpeciesDetail } from '../../utils/projectApi';
import { formatCount } from '../../utils/format';
import { useDisplayName } from '../../hooks/useClassNames';

const FILTERS = [['detected', 'Detected'], ['confirmed', 'Confirmed'], ['candidate', 'Unconfirmed'], ['all', 'All classes']];
const PAGE_ROWS = 150; // rows rendered at a time; more are added when the list is scrolled to its end
const BEST_CLIP_COUNT = 5;

const stateOf = (summary) => (summary ? summary.state : 'none');

/** The class list (default: detected classes) or, once one is chosen, its detail. */
export default function SpeciesSidePanel({ isActive, threshold, classes, summaries, headshots, requestHeadshots, selected, onSelect, onSelectSite, selectedSiteId, deployments, onCreateTask, onOpenRecording }) {
  const displayName = useDisplayName();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('detected');
  const [cursor, setCursor] = useState(0);
  const [shown, setShown] = useState(PAGE_ROWS);
  const searchRef = useRef(null);

  const confirmedCount = summaries.filter(s => s.state === 'confirmed').length;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byName = new Map(summaries.map(s => [s.name, s]));
    const pool = filter === 'all' ? classes : summaries.map(s => s.name);
    return pool
      .filter(name => name.toLowerCase().includes(q) || displayName(name).toLowerCase().includes(q))
      .map(name => ({ name, summary: byName.get(name) }))
      .filter(({ summary }) => filter === 'all' || filter === 'detected' || summary.state === filter)
      .sort((a, b) => (b.summary?.sites_confirmed ?? -1) - (a.summary?.sites_confirmed ?? -1) || displayName(a.name).localeCompare(displayName(b.name)));
  }, [classes, summaries, query, filter, displayName]);

  useEffect(() => { setCursor(0); setShown(PAGE_ROWS); }, [query, filter]);
  const visible = rows.slice(0, shown);
  useEffect(() => { requestHeadshots(visible.map(r => r.name)); }, [visible.length, query, filter]);

  // Typing anywhere on the page (outside inputs) starts a search; Esc leaves the detail
  useEffect(() => {
    if (!isActive) return undefined; // the tab stays mounted while hidden; other tabs own the keys then
    const onKey = (e) => {
      if (e.key === 'Escape' && selected) { onSelect(null); return; }
      const typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
      if (!selected && !typing && !e.metaKey && !e.ctrlKey && !e.altKey && /^[a-z]$/i.test(e.key)) {
        setQuery(q => q + e.key);
        searchRef.current?.focus();
        e.preventDefault();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isActive, selected, onSelect]);

  const summary = summaries.find(s => s.name === selected);
  const loaded = useSpeciesDetail(selected, threshold, summary);

  // The list stays up until the species' detail (including its first clip) is ready, so the panel appears complete.
  if (selected && loaded) {
    return (
      <SpeciesDetail
        detail={loaded.detail} error={loaded.error}
        threshold={threshold} name={selected} summary={summary} headshotUrl={headshots[selected]}
        onBack={() => onSelect(null)} onSelectSite={onSelectSite} selectedSiteId={selectedSiteId}
        deployments={deployments} onCreateTask={onCreateTask} onOpenRecording={onOpenRecording}
      />
    );
  }

  const onSearchKey = (e) => {
    if (e.key === 'ArrowDown') { setCursor(c => Math.min(rows.length - 1, c + 1)); e.preventDefault(); }
    if (e.key === 'ArrowUp') { setCursor(c => Math.max(0, c - 1)); e.preventDefault(); }
    if (e.key === 'Enter' && rows[cursor]) onSelect(rows[cursor].name);
  };
  const onScroll = (e) => {
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 200 && shown < rows.length) setShown(n => n + PAGE_ROWS);
  };

  return (
    <aside className="pj-card pj-side">
      <div className="pj-sidehead">
        <div className="pj-row"><h3 style={{ margin: 0, fontSize: 17 }}>Species</h3>
          <span className="pj-muted" style={{ fontSize: 12.5 }}>{confirmedCount} confirmed · {summaries.length - confirmedCount} unconfirmed · {classes.length - summaries.length} none</span></div>
        <input ref={searchRef} type="search" placeholder="Type to find a species…" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onSearchKey} autoComplete="off" />
        <div className="pj-seg" style={{ marginTop: 8 }}>
          {FILTERS.map(([key, label]) => <button key={key} className={filter === key ? 'on' : ''} onClick={() => setFilter(key)}>{label}</button>)}
        </div>
      </div>
      <div className="pj-scroll" onScroll={onScroll}>
        <div className="pj-li th"><span /><span>Species</span><span style={{ textAlign: 'right' }}>Sites</span><span style={{ textAlign: 'right' }}>Clips ≥ {threshold}</span></div>
        {visible.map(({ name, summary }, i) => (
          <button key={name} className={`pj-li${summary ? '' : ' faded'}${i === cursor ? ' cursor' : ''}`} onClick={() => onSelect(name)}>
            <SpeciesShot name={name} headshotUrl={headshots[name]} />
            <div style={{ lineHeight: 1.2 }}>{displayName(name)}
              {summary?.state === 'candidate' && <div className="pj-muted" style={{ fontSize: 11.5 }}>unconfirmed</div>}
              {!summary && <div className="pj-muted" style={{ fontSize: 11.5 }}>none detected</div>}</div>
            <div className="st pj-mono">{summary ? <><b style={{ color: 'var(--pj-ink)' }}>{summary.sites_confirmed}</b> / {summary.sites_detected}</> : '–'}</div>
            <div className="st pj-mono">{summary ? formatCount(summary.clips_above) : '–'}</div>
          </button>
        ))}
        {rows.length === 0 && <div className="pj-muted" style={{ padding: 16 }}>{summaries.length === 0 && filter !== 'all' ? 'No class has a clip scoring above the threshold yet.' : 'No species match.'}</div>}
        <div className="pj-muted" style={{ fontSize: 11.5, padding: '10px 16px' }}>Sites = confirmed / detected (a clip scoring ≥ {threshold}). Showing {visible.length} of {rows.length}.</div>
      </div>
    </aside>
  );
}

/** Detail of the selected class plus its first best clip. `null` until that class has loaded (or failed). */
function useSpeciesDetail(name, threshold, summary) {
  const [loaded, setLoaded] = useState(null);

  useEffect(() => {
    if (!name) { setLoaded(null); return undefined; }
    let cancelled = false;
    if (threshold === null) {
      setLoaded({ name, detail: null, error: 'Enter a detection threshold on the Insights page to see this species.' });
      return undefined;
    }
    fetchSpeciesDetail(name, threshold)
      .then(async data => {
        const first = data.best_clips[0];
        const firstClip = first ? await fetchClip(first.filename, first.start_time, first.end_time) : null;
        if (!cancelled) setLoaded({ name, detail: { ...data, firstClip }, error: '' });
      })
      .catch(err => { if (!cancelled) setLoaded({ name, detail: null, error: err.message }); });
    return () => { cancelled = true; };
  }, [name, threshold, summary?.annotated, summary?.clips_above]);

  return loaded?.name === name ? loaded : null;
}

function SpeciesDetail({ detail, error, threshold, name, summary, headshotUrl, onBack, onSelectSite, selectedSiteId, deployments, onCreateTask, onOpenRecording }) {
  const displayName = useDisplayName();
  const [log, setLog] = useState(true);

  const state = stateOf(summary);
  const deploymentName = (id) => deployments.find(d => d.id === id)?.name ?? String(id);
  const labelTotals = detail && detail.histogram.reduce((acc, b) => {
    ['yes', 'no', 'uncertain', 'unannotated'].forEach(k => { acc[k] += b[k]; });
    return acc;
  }, { yes: 0, no: 0, uncertain: 0, unannotated: 0 });

  return (
    <aside className="pj-card pj-side">
      <div className="pj-sidehead"><div className="pj-row"><button className="pj-link" onClick={onBack}>‹ All species</button><div className="pj-grow" /><span className="pj-muted" style={{ fontSize: 12 }}>Esc to go back</span></div></div>
      <div className="pj-scroll"><div className="pj-det">
        <div className="pj-row" style={{ alignItems: 'flex-start' }}>
          <SpeciesShot name={name} headshotUrl={headshotUrl} large />
          <div className="pj-grow"><h2 style={{ fontSize: 22, lineHeight: 1.15, margin: 0 }}>{displayName(name)}</h2>
            <div style={{ marginTop: 6 }}><StateChip state={state} /></div>
            <div className="pj-muted" style={{ fontSize: 12.5, marginTop: 6 }}>{summary
              ? `${summary.sites_confirmed} of ${deployments.length} sites confirmed · ${summary.sites_detected} detected`
              : `No clip scored ≥ ${threshold}`}</div></div>
        </div>
        {error && <div className="error-message" style={{ marginTop: 12 }}>{error}</div>}
        {detail && <BestClips clips={detail.best_clips} firstClip={detail.firstClip} onOpenRecording={onOpenRecording} />}
        {summary && <div className="pj-stats">
          <Tile value={formatCount(summary.clips_above)} label={`clips ≥ ${threshold}`} />
          <Tile value={<>{summary.sites_confirmed}<span className="pj-muted" style={{ fontSize: 14 }}> / {summary.sites_detected}</span></>} label="sites confirmed / detected" />
          <Tile value={formatCount(summary.annotated)} label="clips annotated" />
        </div>}
        {detail && summary && <>
          <div className="pj-h4">Score histogram, coloured by label<div className="pj-grow" />
            <label style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}><input type="checkbox" checked={log} onChange={e => setLog(e.target.checked)} /> log counts</label></div>
          <ScoreHistogram bins={detail.histogram} log={log} />
          <div className="pj-legend">
            {[['yes', 'yes', 'var(--pj-yes)'], ['no', 'no', 'var(--pj-no)'], ['uncertain', 'uncertain', 'var(--pj-unc)'], ['unannotated', 'unannotated', 'var(--pj-unl)']].map(([key, label, color]) => (
              <span key={key}><i className="pj-dot" style={{ background: color, width: 10, height: 10 }} /> {label} <b className="pj-mono" style={{ color: 'var(--pj-ink)' }}>{formatCount(labelTotals[key])}</b></span>
            ))}
          </div>
          <div className="pj-h4">Seasonal pattern</div>
          <WeeklyBars weekly={detail.weekly} />
          <div className="pj-h4">Sites <span className="pj-muted" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}>(click to highlight)</span></div>
          <table className="pj-table"><tbody>
            {[...summary.sites].sort((a, b) => (b.status === 'confirmed') - (a.status === 'confirmed') || b.clips - a.clips).map(s => (
              <tr key={s.deployment_id} className={`click${s.deployment_id === selectedSiteId ? ' sel' : ''}`} onClick={() => onSelectSite(s.deployment_id)}>
                <td>{deploymentName(s.deployment_id)}</td><td className="num pj-mono">{formatCount(s.clips)}</td><td style={{ width: 20 }}><i className={`pj-dot ${s.status}`} title={s.status} /></td>
              </tr>))}
          </tbody></table>
        </>}
        <div className="pj-h4">Tasks</div>
        <button className="pj-primary" onClick={() => onCreateTask(name)}>Create task for {displayName(name)}…</button>
      </div></div>
    </aside>
  );
}

/** The best clips of a class (labeled-yes first): the Review tab's click-to-play card, with a button to open the recording in the Soundscape tab. */
function BestClips({ clips, firstClip, onOpenRecording }) {
  const [k, setK] = useState(0);
  const [clip, setClip] = useState(firstClip);
  const [error, setError] = useState('');
  const current = clips[k % Math.max(1, clips.length)];

  useEffect(() => {
    if (!current) return undefined;
    if (k === 0 && firstClip) return undefined;  // already fetched with the species detail
    let cancelled = false;
    // The previous clip stays on screen until the next one arrives, so the panel does not collapse and re-expand.
    setError('');
    fetchClip(current.filename, current.start_time, current.end_time)
      .then(result => { if (!cancelled) setClip(result); })
      .catch(err => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [current?.recording_id, current?.start_time]);

  if (!current) return <div className="pj-muted" style={{ margin: '16px 0', padding: 14, border: '1px dashed var(--pj-line)', borderRadius: 8 }}>Nothing detected above the display threshold. Run inference on more audio, or create a task from lower-scoring clips.</div>;

  const shown = Math.min(clips.length, BEST_CLIP_COUNT);
  const clipData = { ...clip, file: current.filename, start_time: current.start_time, end_time: current.end_time, annotation: current.label };
  return (
    <>
      <div className="pj-h4">{current.label === 'yes' ? 'Highest-scoring confirmed detection' : 'Highest-scoring detection (not yet confirmed)'}<div className="pj-grow" />
        {shown > 1 && <button className="pj-link" style={{ textTransform: 'none', letterSpacing: 0 }} onClick={() => setK(k + 1)}>next › {(k % shown) + 1}/{shown}</button>}</div>
      <div className="rv-root" style={{ background: 'none' }}>
        <AnnotationCard
          key={k}
          clipData={clipData}
          annotationColumn="annotation"
          showFileName={false}
          showBinaryControls={false}
          onOpenFocus={() => onOpenRecording({
            recordingId: current.recording_id, time: current.start_time,
            item: { id: current.recording_id, filename: current.filename, datetime: current.datetime, deployment: current.deployment, detections: 0, annotations: 0 },
          })}
        />
      </div>
      {error && <div className="error-message" style={{ marginTop: 8 }}>{error}</div>}
      <div className="pj-row" style={{ marginTop: 8, fontSize: 12.5 }}>
        <span className="pj-mono">score <b>{current.score.toFixed(2)}</b></span>
        <span className="pj-muted pj-grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{current.deployment}{current.datetime && ` · ${current.datetime.slice(0, 16).replace('T', ' ')}`}</span>
      </div>
    </>
  );
}

const HIST = { W: 430, H: 150, L: 34, B: 18 };

function ScoreHistogram({ bins, log }) {
  const { W, H, L, B } = HIST;
  const bw = (W - L) / bins.length, plotH = H - B - 6;
  const scale = v => (log ? Math.log10(v + 1) : v);
  const totals = bins.map(b => b.yes + b.no + b.uncertain + b.unannotated);
  const peak = Math.max(1, ...totals);
  const colors = { yes: 'var(--pj-yes)', uncertain: 'var(--pj-unc)', no: 'var(--pj-no)', unannotated: 'var(--pj-unl)' };
  const yOf = v => H - B - (plotH * scale(v)) / scale(peak);
  const ticks = log ? [1, 10, 100, 1000, 10000, 100000, 1000000].filter(t => t <= peak * 1.2) : [0, 0.5, 1].map(f => Math.round(f * peak));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%">
      {ticks.map(t => <g key={t}><line x1={L} x2={W} y1={yOf(t)} y2={yOf(t)} stroke="var(--pj-line)" /><text x={L - 4} y={yOf(t) + 3} fontSize="9.5" textAnchor="end" fill="var(--pj-muted)">{formatCount(t)}</text></g>)}
      {bins.map((b, i) => {
        let filled = 0; // stacked in log space proportionally, so the segments add up to the bar
        const total = totals[i];
        return (
          <g key={b.lo}>
            {['yes', 'uncertain', 'no', 'unannotated'].filter(k => b[k]).map(k => {
              const h = (H - B - yOf(total)) * b[k] / total;
              const y = H - B - filled - h;
              filled += h;
              return <rect key={k} x={L + i * bw + 2} y={y} width={bw - 4} height={Math.max(h, 0.8)} fill={colors[k]}><title>{`${b.lo.toFixed(1)}–${(b.lo + 1 / bins.length).toFixed(1)}: ${b.yes} yes · ${b.no} no · ${b.uncertain} uncertain · ${b.unannotated} unannotated`}</title></rect>;
            })}
            <text x={L + i * bw + bw / 2} y={H - 4} fontSize="9.5" textAnchor="middle" fill="var(--pj-muted)">{b.lo.toFixed(1)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function WeeklyBars({ weekly }) {
  if (weekly.length === 0) return <div className="pj-muted">No dated recordings with detections.</div>;
  const peak = Math.max(1, ...weekly.map(w => w.clips));
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 56 }}>
        {weekly.map(w => <i key={w.week} title={`week of ${w.week}: ${formatCount(w.clips)} clips`} style={{ flex: 1, background: 'var(--pj-dark)', borderRadius: '2px 2px 0 0', height: Math.max(1, (56 * w.clips) / peak) }} />)}
      </div>
      <div className="pj-row pj-muted" style={{ justifyContent: 'space-between', fontSize: 11 }}><span>{weekly[0].week}</span><span>{weekly[weekly.length - 1].week}</span></div>
    </div>
  );
}
