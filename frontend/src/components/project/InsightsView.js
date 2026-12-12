import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import EffortGantt from './EffortGantt';
import SiteMap, { BASEMAPS, DEFAULT_BASEMAP, STATUS_FILL, STATUS_STROKE, resolveBasemap, useAppDarkMode } from './SiteMap';
import SpeciesSidePanel from './SpeciesSidePanel';
import { SpeciesHover, SpeciesShot, Tile } from './common';
import { saveDescription } from '../../utils/projectApi';
import { SCORE_SCALE_LABELS } from '../../utils/supportedModels';
import { formatCount, formatDate } from '../../utils/format';
import { useHeadshots } from '../../hooks/useHeadshots';
import { useDisplayName } from '../../hooks/useClassNames';

const DESCRIPTION_SAVE_DELAY_MS = 700;
const DESCRIPTION_ROWS = 4;
const BASEMAP_KEY = 'dipper_project_basemap';
const LAYERS = [['richness', 'Richness'], ['effort', 'Effort']];

function DescriptionCard({ initial }) {
  const [text, setText] = useState(initial);
  const [status, setStatus] = useState('saved'); // saved | pending | saving | error
  const timer = useRef(null);
  const latest = useRef(text);

  const save = useCallback(async () => {
    clearTimeout(timer.current);
    timer.current = null;
    setStatus('saving');
    try {
      await saveDescription(latest.current);
      setStatus(timer.current ? 'pending' : 'saved');
    } catch (err) {
      console.warn('Could not save the description:', err.message);
      setStatus('error');
    }
  }, []);

  useEffect(() => () => { if (timer.current) saveDescription(latest.current).catch(err => console.warn('Could not save the description:', err.message)); }, []);

  const change = (e) => {
    latest.current = e.target.value;
    setText(e.target.value);
    setStatus('pending');
    clearTimeout(timer.current);
    timer.current = setTimeout(save, DESCRIPTION_SAVE_DELAY_MS);
  };
  const message = { saved: 'Saved to project.dipper', pending: 'Editing…', saving: 'Saving…', error: 'Could not save: your last edit is not stored' }[status];
  return (
    <div className="pj-card pj-pad">
      <div className="pj-eyebrow" style={{ marginBottom: 6 }}>Description</div>
      <textarea className="pj-desc" rows={DESCRIPTION_ROWS} value={text} onChange={change} spellCheck
        placeholder="Describe the project: study design, goals, equipment, notes for collaborators…" />
      <div className="pj-muted" style={{ fontSize: 11.5, marginTop: 4 }}>{message}</div>
    </div>
  );
}

function GlanceCard({ dashboard, summaries, headshots, threshold, onSelect }) {
  const displayName = useDisplayName();
  const { totals, annotations } = dashboard;
  const confirmed = summaries.filter(s => s.state === 'confirmed').length;
  return (
    <div className="pj-card pj-pad">
      <div className="pj-eyebrow" style={{ marginBottom: 10 }}>At a glance</div>
      <div className="pj-tiles">
        <Tile value={confirmed} label="species confirmed" />
        <Tile value={summaries.length - confirmed} label="candidates only" />
        <Tile value={formatCount(totals.deployments)} label="deployments" />
        <Tile value={formatCount(totals.windows)} label="scored clips" />
        <Tile value={formatCount(annotations.total)} label="annotations" />
        <Tile value={annotations.total ? `${Math.round((100 * annotations.yes) / annotations.total)}%` : '–'} label="of them yes" />
      </div>
      {[['Confirmed species', summaries.filter(s => s.state === 'confirmed')],
        ['Detected, not confirmed', summaries.filter(s => s.state !== 'confirmed')]].map(([title, group]) => group.length > 0 && (
        <React.Fragment key={title}>
          <div className="pj-eyebrow" style={{ margin: '16px 0 8px' }}>{title} ({group.length})</div>
          <div className="pj-faces">
            {group.map(s => (
              <SpeciesHover key={s.name} summary={s} headshotUrl={headshots[s.name]} detectionThreshold={threshold}>
                <button className={s.state === 'candidate' ? 'unc' : ''} onClick={() => onSelect(s.name)} aria-label={displayName(s.name)}>
                  <SpeciesShot name={s.name} headshotUrl={headshots[s.name]} untitled />
                </button>
              </SpeciesHover>
            ))}
          </div>
        </React.Fragment>
      ))}
    </div>
  );
}

function SitePanel({ deployment, summaries, selected, headshots, onSelectSpecies }) {
  const displayName = useDisplayName();
  if (!deployment) return <div className="pj-site pj-muted">Click a site for its species.</div>;
  const here = summaries.map(s => ({ s, site: s.sites.find(x => x.deployment_id === deployment.id) })).filter(x => x.site);
  const confirmed = here.filter(x => x.site.status === 'confirmed').map(x => x.s);
  const candidates = here.filter(x => x.site.status !== 'confirmed').map(x => x.s);
  const chip = (s, cls) => <button key={s.name} className={`pj-sc ${cls}`} onClick={() => onSelectSpecies(s.name)}><SpeciesShot name={s.name} headshotUrl={headshots[s.name]} />{displayName(s.name)}</button>;
  const selectedSite = selected && summaries.find(s => s.name === selected)?.sites.find(x => x.deployment_id === deployment.id);
  return (
    <div className="pj-site">
      <h3 style={{ fontSize: 16, margin: '0 0 6px' }}>{deployment.name}</h3>
      <div className="pj-kv" style={{ margin: '8px 0' }}>
        <span>Location</span><span>{deployment.latitude === null ? '–' : `${deployment.latitude.toFixed(3)}, ${deployment.longitude.toFixed(3)}`}</span>
        <span>Recordings</span><span>{formatCount(deployment.recordings)}</span>
        <span>Scored clips</span><span>{formatCount(deployment.windows)}</span>
        <span>First – last</span><span>{formatDate(deployment.first_recording)} – {formatDate(deployment.last_recording)}</span>
      </div>
      {selected && <div style={{ margin: '4px 0 8px' }}><div className="pj-eyebrow">{selected} here</div>
        <div>{selectedSite ? <><i className={`pj-dot ${selectedSite.status}`} /> {selectedSite.status} <span className="pj-muted">· {formatCount(selectedSite.clips)} clips</span></> : <span className="pj-muted">not detected</span>}</div></div>}
      <div className="pj-eyebrow" style={{ marginTop: 8 }}>{confirmed.length} confirmed species</div>
      <div style={{ marginTop: 5 }}>{confirmed.map(s => chip(s, ''))}</div>
      {candidates.length > 0 && <><div className="pj-eyebrow">{candidates.length} detected, not confirmed</div><div style={{ marginTop: 5 }}>{candidates.map(s => chip(s, 'cand'))}</div></>}
    </div>
  );
}

function MapCard({ dashboard, summaries, selectedSpecies, selectedSiteId, onSelectSite, onSelectSpecies, onClearSpecies, headshots, onAddLocations }) {
  const [layer, setLayer] = useState('richness');
  const [basemapId, setBasemapId] = useState(() => {
    try { return localStorage.getItem(BASEMAP_KEY) || DEFAULT_BASEMAP; } catch { return DEFAULT_BASEMAP; }
  });
  const dark = useAppDarkMode();
  const basemap = resolveBasemap(basemapId, dark);
  const selectedBasemapId = BASEMAPS.some(b => b.id === basemapId) ? basemapId : DEFAULT_BASEMAP;
  const chooseBasemap = (id) => {
    setBasemapId(id);
    try { localStorage.setItem(BASEMAP_KEY, id); } catch { /* the choice is just not remembered */ }
  };
  const { deployments } = dashboard;
  const species = selectedSpecies && summaries.find(s => s.name === selectedSpecies);
  const located = deployments.filter(d => d.latitude !== null && d.longitude !== null);

  const richness = useMemo(() => {
    const counts = new Map();
    summaries.forEach(s => s.sites.forEach(site => { if (site.status === 'confirmed') counts.set(site.deployment_id, (counts.get(site.deployment_id) ?? 0) + 1); }));
    return counts;
  }, [summaries]);

  const points = useMemo(() => {
    const maxClips = Math.max(1, ...deployments.map(d => d.windows));
    const maxSiteClips = species ? Math.max(1, ...species.sites.map(s => s.clips)) : 1;
    return deployments.map(d => {
      const base = { id: d.id, name: d.name, latitude: d.latitude, longitude: d.longitude };
      if (selectedSpecies) {
        const site = species?.sites.find(s => s.deployment_id === d.id);
        const status = site ? site.status : 'none';
        return { ...base, radius: site ? 7 + 9 * Math.sqrt(site.clips / maxSiteClips) : 5, fill: STATUS_FILL[status], stroke: STATUS_STROKE[status] };
      }
      if (layer === 'effort') return { ...base, radius: 6 + 14 * (d.windows / maxClips), fill: '#4f5d75', opacity: 0.8 };
      return { ...base, radius: 8 + 1.3 * (richness.get(d.id) ?? 0), fill: '#395756', opacity: 0.85 };
    });
  }, [deployments, species, selectedSpecies, layer, richness]);

  const subtitle = selectedSpecies
    ? <>Showing <b>{selectedSpecies}</b>: green = confirmed, ring = detected but rejected, yellow = unreviewed</>
    : 'Click a recorder for its species';
  return (
    <div className="pj-card">
      <div className="pj-maptools">
        <div><div className="pj-eyebrow">Sites</div><div className="pj-muted" style={{ fontSize: 12 }}>{subtitle}</div></div>
        <div className="pj-grow" />
        <select className="pj-select" value={selectedBasemapId} onChange={e => chooseBasemap(e.target.value)} title="Basemap" aria-label="Basemap">
          {BASEMAPS.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
        </select>
        {selectedSpecies
          ? <button onClick={onClearSpecies}>✕ {selectedSpecies}</button>
          : <><span className="pj-muted">Colour by</span><div className="pj-seg">{LAYERS.map(([key, label]) => <button key={key} className={layer === key ? 'on' : ''} onClick={() => setLayer(key)}>{label}</button>)}</div></>}
      </div>
      <div className="pj-mapbody">
        <div className="pj-mapwrap">
          {located.length === 0
            ? <div className="pj-nometa"><div><h3>No deployment locations yet</h3><p>Import a CSV with coordinates for your deployments to see them on a map.</p><button className="pj-primary" onClick={onAddLocations}>Add site locations…</button></div></div>
            : <SiteMap points={points} selectedId={selectedSiteId} onSelect={onSelectSite} basemap={basemap} />}
        </div>
        <SitePanel deployment={deployments.find(d => d.id === selectedSiteId)} summaries={summaries} selected={selectedSpecies} headshots={headshots} onSelectSpecies={onSelectSpecies} />
      </div>
      {located.length > 0 && located.length < deployments.length && <div className="pj-muted" style={{ fontSize: 12, padding: '0 14px 12px' }}>{deployments.length - located.length} of {deployments.length} deployments have no coordinates and are not shown.</div>}
    </div>
  );
}

/** The detection threshold of the species lists: the model's default unless changed (see useDetectionThreshold). */
function ThresholdField({ detection }) {
  const { threshold, defaultThreshold, scale, setThreshold } = detection;
  const [text, setText] = useState(threshold === null ? '' : String(threshold));
  useEffect(() => { setText(threshold === null ? '' : String(threshold)); }, [threshold]);
  const commit = (value) => {
    setText(value);
    if (value.trim() !== '' && !Number.isNaN(Number(value))) setThreshold(Number(value));
  };
  return (
    <label style={{ fontSize: 12.5 }}>Detection threshold{' '}
      <input type="number" step="0.1" value={text} placeholder="score" style={{ width: 90 }} onChange={e => commit(e.target.value)} />
      {' '}<span className="pj-muted">{scale ? SCORE_SCALE_LABELS[scale] : ''}</span>
      {defaultThreshold !== threshold && defaultThreshold !== null && <button className="pj-link" style={{ marginLeft: 8 }} onClick={() => setThreshold(null)}>Reset to {defaultThreshold}</button>}
      {threshold === null && <span className="pj-muted"> This model has no default: enter a score to list detected species.</span>}
    </label>
  );
}

export default function InsightsView({ userIdField, detection, isActive, dashboard, species, classes, onCreateTask, onOpenRecording, onAddLocations }) {
  const threshold = detection.threshold;
  const [selectedSpecies, setSelectedSpecies] = useState(null);
  const [selectedSiteId, setSelectedSiteId] = useState(null);
  const [requested, setRequested] = useState([]);
  const summaries = species ?? [];
  const faces = useMemo(() => summaries.map(s => s.name), [species]);
  const headshots = useHeadshots(useMemo(() => [...new Set([...faces, ...requested, ...(selectedSpecies ? [selectedSpecies] : [])])], [faces, requested, selectedSpecies]));
  const requestHeadshots = useCallback((names) => setRequested(prev => (names.every(n => prev.includes(n)) ? prev : [...new Set([...prev, ...names])])), []);

  return (
    <div className="pj-layout">
      <div className="pj-main">
        <DescriptionCard initial={dashboard.project.description} />
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>{userIdField}<ThresholdField detection={detection} /></div>
        <GlanceCard dashboard={dashboard} summaries={summaries} headshots={headshots} threshold={threshold} onSelect={setSelectedSpecies} />
        <MapCard dashboard={dashboard} summaries={summaries} selectedSpecies={selectedSpecies} selectedSiteId={selectedSiteId}
          onSelectSite={setSelectedSiteId} onSelectSpecies={setSelectedSpecies} onClearSpecies={() => setSelectedSpecies(null)}
          headshots={headshots} onAddLocations={onAddLocations} />
        <EffortGantt deployments={dashboard.deployments} />
      </div>
      <SpeciesSidePanel isActive={isActive} threshold={threshold} classes={classes} summaries={summaries} headshots={headshots} requestHeadshots={requestHeadshots}
        selected={selectedSpecies} onSelect={setSelectedSpecies} selectedSiteId={selectedSiteId} onSelectSite={setSelectedSiteId}
        deployments={dashboard.deployments} onCreateTask={onCreateTask} onOpenRecording={onOpenRecording} />
    </div>
  );
}
