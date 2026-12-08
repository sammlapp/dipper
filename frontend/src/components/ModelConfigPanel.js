import React, { useState, useCallback, useEffect, useRef } from 'react';
import { basename } from 'pathe';
import { FormControl, Select, MenuItem, Tabs, Tab, Box, Checkbox, Menu } from '@mui/material';
import { MapContainer, TileLayer, Marker, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import HelpIcon from './HelpIcon';
import { selectFolder, selectTextFiles, selectModelFiles, saveFile, writeFile, readFile } from '../utils/fileOperations';
import { getBackendUrl } from '../utils/backendConfig';
import { SCORE_SCALE_LABELS, classColumn, useSupportedModels } from '../utils/supportedModels';

// Fix leaflet default marker icon (broken by webpack)
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: require('leaflet/dist/images/marker-icon-2x.png'),
  iconUrl: require('leaflet/dist/images/marker-icon.png'),
  shadowUrl: require('leaflet/dist/images/marker-shadow.png'),
});


function MapClickHandler({ onMapClick }) {
  useMapEvents({ click: (e) => onMapClick(e.latlng.lat, e.latlng.lng) });
  return null;
}

// Flatten a selected_species object array to a string[] of class labels for the given model
export function flattenSpeciesForConfig(models, selected_species, model) {
  const col = classColumn(models, model);
  return selected_species.map(s => s[col] || s.scientific_name);
}

// Class tables render at most this many rows (a model has thousands of classes); filter to narrow.
const MAX_TABLE_ROWS = 200;

const RUGR_CWT_DEFAULTS = {
  class_name: 'Ruffed Grouse',
  sample_rate: 400,
  window_len: 60,
  center_frequency: 50,
  wavelet: 'morl',
  peak_threshold: 0.2,
  peak_separation: 0.0375,
  dt_range: [0.05, 0.8],
  dy_range: [-0.2, 0.0],
  d2y_range: [-0.05, 0.15],
  max_skip: 3,
  duration_range: [1, 15],
  points_range: [9, 100],
};

/** Defaults for the model-related part of a project configuration. */
export const DEFAULT_MODEL_CONFIG = {
  model_source: 'bmz',
  model: 'Perch2',
  score_scale: null, // only chosen for a local model file; the other sources are in the supported models table
  species_filter: {
    selected_species: [], // [{ebird_code, scientific_name, common_name, probability}]
  },
  ribbit_settings: {
    class_name: '',
    signal_band: [1000, 2000],
    noise_bands: [[0, 200]],
    pulse_rate_range: [5, 20],
    clip_duration: 2.0,
    clip_overlap: 0.0,
    spec_window_samples: 512,
    audio_sample_rate: 32000,
  },
  cwt_settings: {
    class_name: '',
    sample_rate: 400,
    window_len: 60,
    center_frequency: 50,
    wavelet: 'morl',
    peak_threshold: 0.2,
    peak_separation: 0.0375,
    dt_range: [0.05, 0.8],
    dy_range: [-0.2, 0.0],
    d2y_range: [-0.05, 0.15],
    max_skip: 3,
    duration_range: [1, 15],
    points_range: [9, 100],
  },
};

/**
 * Model and class-list selection (model source, model, species list, RIBBIT/CWT settings).
 * Used by the Project tab when creating a project. Controlled: `config` has the shape of
 * DEFAULT_MODEL_CONFIG and `setConfig` is a React state setter for it.
 */
function ModelConfigPanel({ config, setConfig }) {
  const { models, error: modelsError } = useSupportedModels();
  // Species filter UI state (not persisted to config)
  const [geoLat, setGeoLat] = useState('');
  const [geoLon, setGeoLon] = useState('');
  const [geoWeek, setGeoWeek] = useState(1);
  const [geoMinProb, setGeoMinProb] = useState(0.05);
  const [speciesLoading, setSpeciesLoading] = useState(false);
  const [speciesError, setSpeciesError] = useState('');
  const [classifierLabels, setClassifierLabels] = useState([]);
  const [geoFilteredClasses, setGeoFilteredClasses] = useState(null); // null = show all; array = geomodel result
  const [availableSearch, setAvailableSearch] = useState('');
  const [selectedSearch, setSelectedSearch] = useState('');
  const [addSearchInput, setAddSearchInput] = useState('');
  const addSearchRef = useRef(null);

  // Fetch classifier label list whenever the model changes (and species filter is supported)
  useEffect(() => {
    const classifierKey = config.model;
    setClassifierLabels([]);
    setGeoFilteredClasses(null);
    setConfig(prev => ({ ...prev, species_filter: { ...prev.species_filter, selected_species: [] } }));
    if (!classifierKey) return;
    let cancelled = false;
    getBackendUrl().then(backendUrl =>
      fetch(`${backendUrl}/geomodel/classifier_labels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ classifier: classifierKey }),
      })
    ).then(r => r.json()).then(result => {
      if (!cancelled && result.status === 'success') setClassifierLabels(result.labels); // array of {common_name, scientific_name, ebird_code, alpha, ...}
    }).catch(() => { });
    return () => { cancelled = true; };
  }, [config.model]);

  const handleMapClick = useCallback((lat, lon) => {
    setGeoLat(lat.toFixed(5));
    setGeoLon(lon.toFixed(5));
  }, []);

  const handleLoadSpecies = async () => {
    const lat = parseFloat(geoLat);
    const lon = parseFloat(geoLon);
    const week = parseInt(geoWeek);
    if (isNaN(lat) || isNaN(lon) || isNaN(week)) {
      setSpeciesError('Please enter valid lat, lon, and week values.');
      return;
    }
    const classifierKey = config.model;
    if (!classifierKey) {
      setSpeciesError('Selected model does not support species filtering.');
      return;
    }
    setSpeciesLoading(true);
    setSpeciesError('');
    try {
      const backendUrl = await getBackendUrl();
      const response = await fetch(`${backendUrl}/geomodel/species_list`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lon, week, min_probability: geoMinProb, classifier: classifierKey }),
      });
      const result = await response.json();
      if (result.status === 'success') {
        setGeoFilteredClasses(result.species);
      } else {
        setSpeciesError(result.error || 'Failed to load species list.');
      }
    } catch (err) {
      setSpeciesError('Error contacting backend: ' + err.message);
    } finally {
      setSpeciesLoading(false);
    }
  };

  // The canonical identity key for a species object is the model's native label field.
  const modelKeyField = models && config.model_source === 'bmz' ? classColumn(models, config.model) : null;

  const getSpeciesKey = (sp) => sp[modelKeyField] || sp.scientific_name || sp.common_name || sp.ebird_code || '';

  const handleRemoveSpecies = (key) => {
    setConfig(prev => ({
      ...prev,
      species_filter: {
        ...prev.species_filter,
        selected_species: prev.species_filter.selected_species.filter(s => getSpeciesKey(s) !== key),
      },
    }));
  };

  const handleAddSpecies = (sp) => {
    if (!sp) return;
    const key = getSpeciesKey(sp);
    if (config.species_filter.selected_species.some(s => getSpeciesKey(s) === key)) {
      setAddSearchInput('');
      return;
    }
    setConfig(prev => ({
      ...prev,
      species_filter: {
        ...prev.species_filter,
        selected_species: [sp, ...prev.species_filter.selected_species],
      },
    }));
    setAddSearchInput('');
  };

  const handleClearAllSpecies = () => {
    setConfig(prev => ({ ...prev, species_filter: { ...prev.species_filter, selected_species: [] } }));
  };

  const handleUseAllClasses = () => {
    setConfig(prev => ({ ...prev, species_filter: { ...prev.species_filter, selected_species: classifierLabels } }));
    setGeoFilteredClasses(null);
  };

  const handleSaveSpeciesList = async () => {
    try {
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const defaultName = `species_list_${timestamp}.txt`;
      const filePath = await saveFile(defaultName);
      if (!filePath) return;
      const lines = config.species_filter.selected_species.map(s => getSpeciesKey(s)).join('\n');
      await writeFile(filePath, lines);
      console.log(`Species list saved to: ${basename(filePath)}`);
    } catch (err) {
      console.error('Failed to save species list: ' + err.message);
    }
  };

  const handleLoadSpeciesList = async () => {
    try {
      const files = await selectTextFiles();
      if (!files || files.length === 0) return;
      const content = await readFile(files[0]);
      const loaded = content.split('\n').map(l => l.trim()).filter(Boolean)
        .map(label => ({ ebird_code: '', scientific_name: '', common_name: '', [modelKeyField]: label, probability: null }));
      setConfig(prev => ({ ...prev, species_filter: { ...prev.species_filter, selected_species: loaded } }));
      console.log(`Loaded ${loaded.length} species from ${basename(files[0])}`);
    } catch (err) {
      console.error('Failed to load species list: ' + err.message);
    }
  };



  const handleModelFileSelection = async () => {
    try {
      const files = await selectModelFiles();
      if (files && files.length > 0) {
        const modelFile = files[0];
        setConfig(prev => ({ ...prev, model: modelFile }));
      }
    } catch (error) {
      console.error('Failed to select model file:', error);
    }
  };


  if (modelsError) return <div className="error-message">Could not load the supported models: {modelsError}</div>;
  if (!models) return <div className="loading-message">Loading models…</div>;

  return (
          <div className="form-grid inference-tab-grid">
            {/* Model Source Selection */}
            <div className="form-group full-width">
              <label>Model Source <HelpIcon section="inference-model-source" /></label>
              <div className="segmented-control not-too-big">
                <button
                  type="button"
                  className={`segment ${config.model_source === 'bmz' ? 'active' : ''}`}
                  onClick={() => setConfig(prev => ({ ...prev, model_source: 'bmz', model: 'Perch2', score_scale: null }))}
                >
                  Bioacoustics Model Zoo
                </button>
                <button
                  type="button"
                  className={`segment ${config.model_source === 'local_file' ? 'active' : ''}`}
                  onClick={() => setConfig(prev => ({ ...prev, model_source: 'local_file', model: '', score_scale: null }))}
                >
                  Local Model File
                </button>
                <button
                  type="button"
                  className={`segment ${config.model_source === 'ribbit' ? 'active' : ''}`}
                  onClick={() => setConfig(prev => ({ ...prev, model_source: 'ribbit', model: 'ribbit', score_scale: null }))}
                >
                  RIBBIT
                </button>
                <button
                  type="button"
                  className={`segment ${config.model_source === 'cwt_detector' ? 'active' : ''}`}
                  onClick={() => setConfig(prev => ({ ...prev, model_source: 'cwt_detector', model: 'cwt_detector', score_scale: null }))}
                >
                  CWT Detector
                </button>
              </div>
            </div>

            {/* BMZ model picker */}
            {config.model_source === 'bmz' && (
              <div className="form-group">
                <label>Model <HelpIcon section="inference-models" /></label>
                <FormControl size="small" sx={{ mt: 0.5, minWidth: 320, maxWidth: '100%' }}>
                  <Select
                    value={config.model}
                    onChange={(e) => setConfig(prev => ({ ...prev, model: e.target.value }))}
                  >
                    <MenuItem value="Perch2">Perch V2 Global Classifier</MenuItem>
                    <MenuItem value="Perch2LiteRT">Perch V2 (LiteRT)</MenuItem>
                    <MenuItem value="Perch2ONNX">Perch V2 (ONNX)</MenuItem>
                    <MenuItem value="HawkEars">HawkEars N. American Bird Classifier (V1.0.8)</MenuItem>
                    <MenuItem value="HawkEars_Low_Band">Ruffed &amp; Spruce Grouse (HawkEars Low-band)</MenuItem>
                    <MenuItem value="Perch">Perch (V1) Global Classifier</MenuItem>
                    <MenuItem value="BirdNET">BirdNET Global bird classifier (V2.4)</MenuItem>
                    <MenuItem value="BirdSetEfficientNetB1">BirdSet-EfficientNetB1 Global bird classifier </MenuItem>
                    <MenuItem value="BirdSetConvNeXT">BirdSet-ConvNeXT Global bird classifier </MenuItem>
                  </Select>
                </FormControl>
              </div>
            )}

            {/* Clip Overlap / Batch Size / Workers — compact row */}
            {(config.model_source === 'bmz' || config.model_source === 'local_file') && (
              <div className="form-group full-width">
                <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.8rem' }}>Clip Overlap (sec) <HelpIcon section="inference-overlap" /></label>
                    <input className="compact-input" type="number" min="0" max="1" step="0.1"
                      value={config.overlap}
                      onChange={(e) => setConfig(prev => ({ ...prev, overlap: parseFloat(e.target.value) }))}
                      style={{ width: 70 }}
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.8rem' }}>Batch Size <HelpIcon section="inference-batch-size" /></label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input type="checkbox"
                        checked={config.batch_size === null}
                        onChange={(e) => setConfig(prev => ({ ...prev, batch_size: e.target.checked ? null : 1 }))}
                      />
                      <span style={{ fontSize: '0.8rem' }}>Auto</span>
                      <input className="compact-input" type="number" min="1" max="32"
                        value={config.batch_size ?? ''}
                        disabled={config.batch_size === null}
                        onChange={(e) => setConfig(prev => ({ ...prev, batch_size: parseInt(e.target.value) || 1 }))}
                        style={{ width: 60 }}
                      />
                    </div>
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.8rem' }}>Workers <HelpIcon section="inference-workers" /></label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input type="checkbox"
                        checked={config.worker_count === null}
                        onChange={(e) => setConfig(prev => ({ ...prev, worker_count: e.target.checked ? null : 0 }))}
                      />
                      <span style={{ fontSize: '0.8rem' }}>Auto</span>
                      <input className="compact-input" type="number" min="0" max="8"
                        value={config.worker_count ?? ''}
                        disabled={config.worker_count === null}
                        onChange={(e) => setConfig(prev => ({ ...prev, worker_count: parseInt(e.target.value) || 0 }))}
                        style={{ width: 60 }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Species filter panel — shown for bmz only */}
            {config.model_source === 'bmz' && (
              <div className="form-group full-width">
                <label>Class list <HelpIcon section="project-class-list" /></label>
                <small style={{ display: 'block', marginTop: 2, color: 'var(--medium-gray)' }}>
                  The project database stores scores for exactly these classes. This cannot be changed after the project is created.
                </small>
                <small style={{ display: 'block', marginTop: 2, color: 'var(--medium-gray)' }}>
                  powered by BirdNET GeoModel
                </small>



                <>
                  <div style={{ marginTop: 12, marginLeft: 4, display: 'flex', flexDirection: 'column', gap: 12 }}>

                    {/* Geo location picker */}
                    {config.model_source === 'bmz' && config.model ? (
                      <>
                        <div style={{ fontSize: '0.85rem', fontWeight: 500 }}>
                          Load species list by location &amp; week
                        </div>

                        {/* Map */}
                        <div style={{ height: 220, maxWidth: '700px', borderRadius: 6, overflow: 'hidden', border: '1px solid var(--border-color)' }}>
                          <MapContainer
                            center={[geoLat || 40, geoLon || -95]}
                            zoom={3}
                            style={{ height: '100%', width: '100%' }}
                          >
                            <TileLayer
                              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                            />
                            <MapClickHandler onMapClick={handleMapClick} />
                            {geoLat !== '' && geoLon !== '' && (
                              <Marker position={[parseFloat(geoLat), parseFloat(geoLon)]} />
                            )}
                          </MapContainer>

                        </div>

                        {/* Lat/lon/week/prob inputs */}
                        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                          <div className="form-group" style={{ marginBottom: 0 }}>
                            <label style={{ fontSize: '0.8rem' }}>Latitude</label>
                            <input
                              className="compact-input"
                              type="number"
                              min="-90" max="90" step="0.0001"
                              value={geoLat}
                              onChange={(e) => setGeoLat(e.target.value)}
                              placeholder="e.g. 40.71"
                              style={{ width: 100 }}
                            />
                          </div>
                          <div className="form-group" style={{ marginBottom: 0 }}>
                            <label style={{ fontSize: '0.8rem' }}>Longitude</label>
                            <input
                              className="compact-input"
                              type="number"
                              min="-180" max="180" step="0.0001"
                              value={geoLon}
                              onChange={(e) => setGeoLon(e.target.value)}
                              placeholder="e.g. -74.01"
                              style={{ width: 100 }}
                            />
                          </div>
                          <div className="form-group" style={{ marginBottom: 0 }}>
                            <label style={{ fontSize: '0.8rem' }}>Week of year (1–52)</label>
                            <input
                              className="compact-input"
                              type="number"
                              min="1" max="52"
                              value={geoWeek}
                              onChange={(e) => setGeoWeek(parseInt(e.target.value))}
                              style={{ width: 60 }}
                            />
                          </div>
                          <div className="form-group" style={{ marginBottom: 0 }}>
                            <label style={{ fontSize: '0.8rem' }}>Min occurrence probability</label>
                            <input
                              className="compact-input"
                              type="number"
                              min="0" max="1" step="0.01"
                              value={geoMinProb}
                              onChange={(e) => setGeoMinProb(parseFloat(e.target.value))}
                              style={{ width: 70 }}
                            />
                          </div>
                          <button
                            type="button"
                            onClick={handleLoadSpecies}
                            disabled={speciesLoading}
                            style={{ alignSelf: 'flex-end', marginBottom: 1 }}
                          >
                            {speciesLoading ? 'Loading…' : 'Get Species List'}
                          </button>
                        </div>

                        {speciesError && (
                          <div style={{ fontSize: '0.8rem', color: 'var(--error-color, #c00)' }}>{speciesError}</div>
                        )}
                      </>
                    ) : (
                      <div style={{ fontSize: '0.8rem', color: 'var(--medium-gray)' }}>
                        Geographic species list generation is not currently supported for this model. You can still load a species list from a .txt file below.
                      </div>
                    )}

                    {/* Two-table class list UI */}
                    {(() => {
                      const selectedKeys = new Set(config.species_filter.selected_species.map(s => getSpeciesKey(s)));
                      // Available pool: geomodel result if active, otherwise all classifier labels as minimal objects
                      // classifierLabels is now an array of full record objects
                      const availablePool = geoFilteredClasses !== null ? geoFilteredClasses : classifierLabels;
                      const searchLower = availableSearch.trim().toLowerCase();
                      const availableFiltered = availablePool.filter(sp => {
                        if (selectedKeys.has(getSpeciesKey(sp))) return false;
                        if (!searchLower) return true;
                        return ['ebird_code', 'scientific_name', 'common_name', 'alpha'].some(f => sp[f] && sp[f].toLowerCase().includes(searchLower));
                      });
                      const selSearchLower = selectedSearch.trim().toLowerCase();
                      const selectedFiltered = config.species_filter.selected_species.filter(sp => {
                        if (!selSearchLower) return true;
                        return ['ebird_code', 'scientific_name', 'common_name', 'alpha'].some(f => sp[f] && sp[f].toLowerCase().includes(selSearchLower));
                      });
                      // All name columns beyond the native key field, in display order
                      const allExtraCols = ['scientific_name', 'common_name', 'ebird_code', 'alpha'].filter(f => f !== modelKeyField);
                      // Only show extra columns when at least one row has data in them
                      const hasExtraData = (pool) => allExtraCols.some(f => pool.some(sp => sp[f] && sp[f] !== sp[modelKeyField]));
                      const availHasExtra = hasExtraData(availablePool);
                      const selHasExtra = hasExtraData(config.species_filter.selected_species);

                      // borderCollapse causes scroll bleed through sticky headers; use border-separate + box-shadow instead
                      const tableStyle = { width: '100%', borderCollapse: 'separate', borderSpacing: 0, fontSize: '0.8rem' };
                      const thStyle = { padding: '4px 8px', textAlign: 'left', whiteSpace: 'nowrap', background: 'var(--surface-secondary, #f5f5f5)', position: 'sticky', top: 0, boxShadow: 'inset 0 -1px 0 var(--border-color)' };
                      const tdStyle = { padding: '3px 8px', borderTop: '1px solid var(--border-color)' };
                      const rowStyle = { cursor: 'pointer' };
                      const panelStyle = { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', border: '1px solid var(--border-color)', borderRadius: 4, overflow: 'hidden' };
                      const colLabel = { scientific_name: 'Scientific Name', common_name: 'Common Name', ebird_code: 'eBird Code', alpha: 'Alpha' };
                      const isItalic = (f) => f === 'scientific_name';

                      const renderRow = (sp, onClick, showExtra, allExtraCols) => {
                        const key = getSpeciesKey(sp);
                        return (
                          <tr key={key} style={rowStyle} onClick={onClick}
                            onMouseEnter={e => e.currentTarget.style.background = 'var(--hover-bg, #f0f0f0)'}
                            onMouseLeave={e => e.currentTarget.style.background = ''}
                          >
                            <td style={{ ...tdStyle, fontStyle: isItalic(modelKeyField) ? 'italic' : 'normal' }}>{sp[modelKeyField] || '—'}</td>
                            {showExtra && allExtraCols.map(f => (
                              <td key={f} style={{ ...tdStyle, color: 'var(--medium-gray)', fontStyle: isItalic(f) ? 'italic' : 'normal' }}>
                                {sp[f] && sp[f] !== sp[modelKeyField] ? sp[f] : '—'}
                              </td>
                            ))}
                            {sp.probability != null && <td style={{ ...tdStyle, color: 'var(--medium-gray)', whiteSpace: 'nowrap' }}>{sp.probability.toFixed(3)}</td>}
                          </tr>
                        );
                      };

                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {/* Tip */}
                          <div style={{ fontSize: '0.75rem', color: 'var(--medium-gray)', fontStyle: 'italic' }}>
                            Tip: You can save the selected list as a plain text file (one class per line, no header), edit it, and reload it with Load List.
                          </div>

                          {/* Side-by-side tables */}
                          <div style={{ display: 'flex', gap: 10, alignItems: 'stretch' }}>

                            {/* Left: Available */}
                            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                              {/* above-panel controls aligned to right */}
                              <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginBottom: 4, minHeight: '1.6rem' }}>
                                {geoFilteredClasses !== null && (
                                  <button type="button" className="button-secondary" style={{ fontSize: '0.8rem', padding: '2px 8px' }} onClick={() => setGeoFilteredClasses(null)}>
                                    Reset to All Classes
                                  </button>
                                )}
                              </div>
                              <div style={{ ...panelStyle, flex: 1 }}>
                              <div style={{ padding: '4px 8px', background: 'var(--surface-secondary, #f5f5f5)', borderBottom: '1px solid var(--border-color)', fontSize: '0.8rem', fontWeight: 500, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span>
                                  Available
                                  {geoFilteredClasses !== null && <span style={{ fontWeight: 400, color: 'var(--medium-gray)', marginLeft: 6 }}>(geo-filtered to {geoFilteredClasses.length} species)</span>}
                                </span>
                                <button
                                  type="button" className="button-secondary"
                                  style={{ fontSize: '0.75rem', padding: '2px 8px' }}
                                  onClick={() => setConfig(prev => ({ ...prev, species_filter: { ...prev.species_filter, selected_species: [...prev.species_filter.selected_species, ...availableFiltered] } }))}
                                  title="Add all visible available classes to selected"
                                >
                                  Add All →
                                </button>
                              </div>
                              <div style={{ overflowY: 'auto', maxHeight: 260 }}>
                                <div style={{ position: 'sticky', top: 0, background: 'var(--surface, #fff)', zIndex: 1, padding: '4px', borderBottom: '1px solid var(--border-color)' }}>
                                  <input
                                    type="text" value={availableSearch} onChange={e => setAvailableSearch(e.target.value)}
                                    placeholder="Filter…"
                                    style={{ width: '100%', boxSizing: 'border-box', padding: '3px 6px', fontSize: '0.8rem', border: '1px solid var(--border-color)', borderRadius: 3 }}
                                  />
                                </div>
                                <table style={tableStyle}>
                                  {availHasExtra && (
                                    <thead>
                                      <tr>
                                        <th style={thStyle}>{colLabel[modelKeyField]}</th>
                                        {allExtraCols.map(f => <th key={f} style={thStyle}>{colLabel[f]}</th>)}
                                        {availablePool.some(sp => sp.probability != null) && <th style={thStyle}>Prob.</th>}
                                      </tr>
                                    </thead>
                                  )}
                                  <tbody>
                                    {availableFiltered.slice(0, MAX_TABLE_ROWS).map(sp => renderRow(sp, () => handleAddSpecies(sp), availHasExtra, allExtraCols))}
                                    {availableFiltered.length > MAX_TABLE_ROWS && (
                                      <tr><td colSpan={99} style={{ ...tdStyle, color: 'var(--medium-gray)' }}>
                                        {availableFiltered.length - MAX_TABLE_ROWS} more: use the filter to narrow the list
                                      </td></tr>
                                    )}
                                    {availableFiltered.length === 0 && (
                                      <tr><td colSpan={99} style={{ ...tdStyle, color: 'var(--medium-gray)' }}>
                                        {availablePool.length === 0 ? 'No classes available — select a model or run geo filter' : 'All classes selected'}
                                      </td></tr>
                                    )}
                                  </tbody>
                                </table>
                              </div>
                              </div>{/* end inner panelStyle */}
                            </div>{/* end Available column */}

                            {/* Right: Selected */}
                            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                              {/* above-panel controls for Selected */}
                              <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginBottom: 4, minHeight: '1.6rem' }}>
                                <button type="button" className="button-secondary" style={{ fontSize: '0.8rem', padding: '2px 8px' }} onClick={handleSaveSpeciesList}>
                                  Save List (.txt)
                                </button>
                                <button type="button" className="button-secondary" style={{ fontSize: '0.8rem', padding: '2px 8px' }} onClick={handleLoadSpeciesList}>
                                  Load List (.txt)
                                </button>
                              </div>
                            <div style={panelStyle}>
                              <div style={{ padding: '4px 8px', background: 'var(--surface-secondary, #f5f5f5)', borderBottom: '1px solid var(--border-color)', fontSize: '0.8rem', fontWeight: 500, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span>Selected ({config.species_filter.selected_species.length})</span>
                                <button
                                  type="button" className="button-clear"
                                  style={{ fontSize: '0.75rem', padding: '2px 8px' }}
                                  onClick={handleClearAllSpecies}
                                  title="Remove all selected classes"
                                >
                                  ← Remove All
                                </button>
                              </div>
                              <div style={{ overflowY: 'auto', maxHeight: 260 }}>
                                <div style={{ position: 'sticky', top: 0, background: 'var(--surface, #fff)', zIndex: 1, padding: '4px', borderBottom: '1px solid var(--border-color)' }}>
                                  <input
                                    type="text" value={selectedSearch} onChange={e => setSelectedSearch(e.target.value)}
                                    placeholder="Filter…"
                                    style={{ width: '100%', boxSizing: 'border-box', padding: '3px 6px', fontSize: '0.8rem', border: '1px solid var(--border-color)', borderRadius: 3 }}
                                  />
                                </div>
                                <table style={tableStyle}>
                                  {selHasExtra && (
                                    <thead>
                                      <tr>
                                        <th style={thStyle}>{colLabel[modelKeyField]}</th>
                                        {allExtraCols.map(f => <th key={f} style={thStyle}>{colLabel[f]}</th>)}
                                        {config.species_filter.selected_species.some(sp => sp.probability != null) && <th style={thStyle}>Prob.</th>}
                                      </tr>
                                    </thead>
                                  )}
                                  <tbody>
                                    {selectedFiltered.slice(0, MAX_TABLE_ROWS).map(sp => renderRow(sp, () => handleRemoveSpecies(getSpeciesKey(sp)), selHasExtra, allExtraCols))}
                                    {selectedFiltered.length > MAX_TABLE_ROWS && (
                                      <tr><td colSpan={99} style={{ ...tdStyle, color: 'var(--medium-gray)' }}>
                                        {selectedFiltered.length - MAX_TABLE_ROWS} more: use the filter to narrow the list
                                      </td></tr>
                                    )}
                                    {selectedFiltered.length === 0 && (
                                      <tr><td colSpan={99} style={{ ...tdStyle, color: 'var(--medium-gray)' }}>
                                        {config.species_filter.selected_species.length === 0 ? 'No classes selected' : 'No matches'}
                                      </td></tr>
                                    )}
                                  </tbody>
                                </table>
                              </div>
                            </div>{/* end inner panelStyle */}
                            </div>{/* end Selected column */}
                          </div>

                          {/* Search-to-add from full classifier labels (for adding classes not in geo filter) */}
                          {classifierLabels.length > 0 && (() => {
                            const q = addSearchInput.trim().toLowerCase();
                            const filtered = q.length > 0
                              ? classifierLabels.filter(sp =>
                                !selectedKeys.has(getSpeciesKey(sp)) &&
                                ['common_name', 'scientific_name', 'ebird_code', 'alpha', modelKeyField].some(f => sp[f] && sp[f].toLowerCase().includes(q))
                              ).slice(0, 50)
                              : [];
                            return (
                              <div style={{ position: 'relative' }} ref={addSearchRef}>
                                <input
                                  type="text"
                                  value={addSearchInput}
                                  onChange={(e) => setAddSearchInput(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') setAddSearchInput('');
                                    if (e.key === 'Enter' && filtered.length > 0) { handleAddSpecies(filtered[0]); setAddSearchInput(''); }
                                  }}
                                  placeholder="Search full model class list to add…"
                                  style={{ width: '100%', maxWidth: 360, padding: '3px 6px', fontSize: '0.8rem' }}
                                />
                                {filtered.length > 0 && (
                                  <div style={{
                                    position: 'absolute', zIndex: 100, background: 'var(--surface, #fff)',
                                    border: '1px solid var(--border-color)', borderRadius: 4,
                                    maxHeight: 200, overflowY: 'auto', width: '100%', maxWidth: 360,
                                    boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                                  }}>
                                    {filtered.map(sp => {
                                      const key = getSpeciesKey(sp);
                                      const secondary = ['common_name', 'scientific_name', 'ebird_code'].filter(f => f !== modelKeyField && sp[f] && sp[f] !== sp[modelKeyField]);
                                      return (
                                        <div key={key}
                                          onClick={() => { handleAddSpecies(sp); setAddSearchInput(''); }}
                                          style={{ padding: '5px 10px', cursor: 'pointer', fontSize: '0.8rem' }}
                                          onMouseEnter={e => e.currentTarget.style.background = 'var(--hover-bg, #f0f0f0)'}
                                          onMouseLeave={e => e.currentTarget.style.background = ''}
                                        >
                                          <span style={{ fontStyle: isItalic(modelKeyField) ? 'italic' : 'normal' }}>{sp[modelKeyField]}</span>
                                          {secondary.length > 0 && <span style={{ color: 'var(--medium-gray)', marginLeft: 6, fontSize: '0.75rem', fontStyle: isItalic(secondary[0]) ? 'italic' : 'normal' }}>{sp[secondary[0]]}</span>}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      );
                    })()}
                  </div>
                </>
              </div>
            )}

            {/* Local file model picker */}
            {config.model_source === 'local_file' && (
              <div className="form-group full-width">
                <label>Local Model File <HelpIcon section="inference-local-model" /></label>
                <div className="file-selection">
                  <div className="file-selection-buttons">
                    <button onClick={handleModelFileSelection}>Select Model File</button>
                    {config.model && (
                      <button onClick={() => setConfig(prev => ({ ...prev, model: '' }))} className="button-clear" title="Clear selected model file">
                        Clear
                      </button>
                    )}
                  </div>
                  {config.model && <span className="selected-path">{basename(config.model)}</span>}
                </div>
                <label style={{ marginTop: 8 }}>Model scores</label>
                <select value={config.score_scale || ''} onChange={(e) => setConfig(prev => ({ ...prev, score_scale: e.target.value || null }))}>
                  <option value="">Select the scale of the model's scores…</option>
                  {Object.entries(SCORE_SCALE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <small style={{ display: 'block', color: 'var(--medium-gray)' }}>
                  Used to suggest a score threshold (for example when creating annotation tasks). It cannot be changed after the project is created.
                </small>
              </div>
            )}

            {/* RIBBIT parameters */}
            {config.model_source === 'ribbit' && (
              <div className="form-group full-width">
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ fontSize: '0.8rem', color: 'var(--medium-gray)' }}>
                    Detects periodic, pulsed vocalizations by measuring rhythmic energy at a target pulse rate.{' '}
                    <HelpIcon section="ribbit-overview" />
                  </div>

                  <div className="form-group">
                    <label>Output Class Name <HelpIcon section="ribbit-class-name" /></label>
                    <input
                      type="text"
                      value={config.ribbit_settings.class_name}
                      onChange={(e) => setConfig(prev => ({ ...prev, ribbit_settings: { ...prev.ribbit_settings, class_name: e.target.value } }))}
                      placeholder="e.g. Great Plains Toad"
                      style={{ maxWidth: 280 }}
                    />
                    <small style={{ display: 'block', marginTop: 2, color: 'var(--medium-gray)' }}>Column name in output CSV</small>
                  </div>

                  <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                    <div className="form-group">
                      <label>Signal Band (Hz) <HelpIcon section="ribbit-signal-band" /></label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input className="compact-input" type="number" min="0" max="20000" step="50"
                          value={config.ribbit_settings.signal_band[0]}
                          onChange={(e) => setConfig(prev => ({ ...prev, ribbit_settings: { ...prev.ribbit_settings, signal_band: [parseFloat(e.target.value), prev.ribbit_settings.signal_band[1]] } }))}
                        />
                        <span style={{ color: 'var(--medium-gray)' }}>–</span>
                        <input className="compact-input" type="number" min="0" max="20000" step="50"
                          value={config.ribbit_settings.signal_band[1]}
                          onChange={(e) => setConfig(prev => ({ ...prev, ribbit_settings: { ...prev.ribbit_settings, signal_band: [prev.ribbit_settings.signal_band[0], parseFloat(e.target.value)] } }))}
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Pulse Rate Range (pulses/sec) <HelpIcon section="ribbit-pulse-rate" /></label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input className="compact-input" type="number" min="0" max="100" step="0.5"
                          value={config.ribbit_settings.pulse_rate_range[0]}
                          onChange={(e) => setConfig(prev => ({ ...prev, ribbit_settings: { ...prev.ribbit_settings, pulse_rate_range: [parseFloat(e.target.value), prev.ribbit_settings.pulse_rate_range[1]] } }))}
                        />
                        <span style={{ color: 'var(--medium-gray)' }}>–</span>
                        <input className="compact-input" type="number" min="0" max="100" step="0.5"
                          value={config.ribbit_settings.pulse_rate_range[1]}
                          onChange={(e) => setConfig(prev => ({ ...prev, ribbit_settings: { ...prev.ribbit_settings, pulse_rate_range: [prev.ribbit_settings.pulse_rate_range[0], parseFloat(e.target.value)] } }))}
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Clip Duration (sec) <HelpIcon section="ribbit-clip-duration" /></label>
                      <input className="compact-input" type="number" min="0.1" max="60" step="0.1"
                        value={config.ribbit_settings.clip_duration}
                        onChange={(e) => setConfig(prev => ({ ...prev, ribbit_settings: { ...prev.ribbit_settings, clip_duration: parseFloat(e.target.value) } }))}
                      />
                    </div>

                    <div className="form-group">
                      <label>Clip Overlap (sec) <HelpIcon section="ribbit-clip-overlap" /></label>
                      <input className="compact-input" type="number" min="0" max="60" step="0.1"
                        value={config.ribbit_settings.clip_overlap}
                        onChange={(e) => setConfig(prev => ({ ...prev, ribbit_settings: { ...prev.ribbit_settings, clip_overlap: parseFloat(e.target.value) } }))}
                      />
                    </div>

                    <div className="form-group">
                      <label>Spectrogram Window Size (samples) <HelpIcon section="ribbit-spec-window-samples" /></label>
                      <input className="compact-input" type="number" min="32" max="8192" step="32"
                        value={config.ribbit_settings.spec_window_samples}
                        onChange={(e) => setConfig(prev => ({ ...prev, ribbit_settings: { ...prev.ribbit_settings, spec_window_samples: parseInt(e.target.value) } }))}
                      />
                    </div>

                    <div className="form-group">
                      <label>Audio Sample Rate (Hz) <HelpIcon section="ribbit-audio-sample-rate" /></label>
                      <input className="compact-input" type="number" min="1000" max="192000" step="1000"
                        value={config.ribbit_settings.audio_sample_rate}
                        onChange={(e) => setConfig(prev => ({ ...prev, ribbit_settings: { ...prev.ribbit_settings, audio_sample_rate: parseInt(e.target.value) } }))}
                      />
                    </div>
                  </div>

                  <div className="form-group">
                    <label>Noise Bands (Hz) <small style={{ fontWeight: 400, color: 'var(--medium-gray)' }}>— up to 3, subtracted from signal</small> <HelpIcon section="ribbit-noise-bands" /></label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {[0, 1, 2].map(i => (
                        <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <span style={{ fontSize: '0.8rem', color: 'var(--medium-gray)', minWidth: 16 }}>{i + 1}.</span>
                          <input className="compact-input" type="number" min="0" max="20000" step="50"
                            placeholder="min"
                            value={config.ribbit_settings.noise_bands[i] ? config.ribbit_settings.noise_bands[i][0] : ''}
                            onChange={(e) => {
                              const val = e.target.value === '' ? null : parseFloat(e.target.value);
                              setConfig(prev => {
                                const bands = [
                                  [...(prev.ribbit_settings.noise_bands[0] || [null, null])],
                                  [...(prev.ribbit_settings.noise_bands[1] || [null, null])],
                                  [...(prev.ribbit_settings.noise_bands[2] || [null, null])],
                                ];
                                bands[i][0] = val;
                                return { ...prev, ribbit_settings: { ...prev.ribbit_settings, noise_bands: bands.filter(b => b[0] !== null || b[1] !== null) } };
                              });
                            }}
                          />
                          <span style={{ color: 'var(--medium-gray)' }}>–</span>
                          <input className="compact-input" type="number" min="0" max="20000" step="50"
                            placeholder="max"
                            value={config.ribbit_settings.noise_bands[i] ? config.ribbit_settings.noise_bands[i][1] : ''}
                            onChange={(e) => {
                              const val = e.target.value === '' ? null : parseFloat(e.target.value);
                              setConfig(prev => {
                                const bands = [
                                  [...(prev.ribbit_settings.noise_bands[0] || [null, null])],
                                  [...(prev.ribbit_settings.noise_bands[1] || [null, null])],
                                  [...(prev.ribbit_settings.noise_bands[2] || [null, null])],
                                ];
                                bands[i][1] = val;
                                return { ...prev, ribbit_settings: { ...prev.ribbit_settings, noise_bands: bands.filter(b => b[0] !== null || b[1] !== null) } };
                              });
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* CWT Detector parameters */}
            {config.model_source === 'cwt_detector' && (
              <div className="form-group full-width">
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ fontSize: '0.8rem', color: 'var(--medium-gray)' }}>
                    Detects accelerating sequences of peaks via continuous wavelet transform — designed for Ruffed Grouse drumming and similar accelerating pulse patterns.{' '}
                    <HelpIcon section="cwt-overview" />
                  </div>

                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <button
                      type="button"
                      className="button-secondary"
                      style={{ fontSize: '0.8rem', padding: '4px 10px' }}
                      onClick={() => setConfig(prev => ({ ...prev, cwt_settings: { ...RUGR_CWT_DEFAULTS } }))}
                    >
                      Load Default RUGR Parameters
                    </button>
                    <small style={{ color: 'var(--medium-gray)' }}>Ruffed Grouse drumming (Lapp et al. 2022)</small>
                  </div>

                  <div className="form-group">
                    <label>Output Class Name <HelpIcon section="cwt-class-name" /></label>
                    <input
                      type="text"
                      value={config.cwt_settings.class_name}
                      onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, class_name: e.target.value } }))}
                      placeholder="e.g. Ruffed Grouse"
                      style={{ maxWidth: 280 }}
                    />
                    <small style={{ display: 'block', marginTop: 2, color: 'var(--medium-gray)' }}>Column name in output CSV</small>
                  </div>

                  <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                    <div className="form-group">
                      <label>Sample Rate (Hz) <HelpIcon section="cwt-sample-rate" /></label>
                      <input className="compact-input" type="number" min="100" max="48000"
                        value={config.cwt_settings.sample_rate}
                        onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, sample_rate: parseInt(e.target.value) } }))}
                      />
                    </div>
                    <div className="form-group">
                      <label>Window Length (sec) <HelpIcon section="cwt-window-len" /></label>
                      <input className="compact-input" type="number" min="1" max="600"
                        value={config.cwt_settings.window_len}
                        onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, window_len: parseFloat(e.target.value) } }))}
                      />
                    </div>
                    <div className="form-group">
                      <label>Center Frequency (Hz) <HelpIcon section="cwt-center-frequency" /></label>
                      <input className="compact-input" type="number" min="1" max="500"
                        value={config.cwt_settings.center_frequency}
                        onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, center_frequency: parseFloat(e.target.value) } }))}
                      />
                    </div>
                    <div className="form-group">
                      <label>Wavelet <HelpIcon section="cwt-wavelet" /></label>
                      <input className="compact-input" type="text"
                        value={config.cwt_settings.wavelet}
                        onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, wavelet: e.target.value } }))}
                        style={{ width: 80 }}
                      />
                    </div>
                    <div className="form-group">
                      <label>Peak Threshold <HelpIcon section="cwt-peak-threshold" /></label>
                      <input className="compact-input" type="number" min="0" max="1" step="0.01"
                        value={config.cwt_settings.peak_threshold}
                        onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, peak_threshold: parseFloat(e.target.value) } }))}
                      />
                    </div>
                    <div className="form-group">
                      <label>Peak Separation (sec) <HelpIcon section="cwt-peak-separation" /></label>
                      <input className="compact-input" type="number" min="0" max="1" step="0.001"
                        value={config.cwt_settings.peak_separation}
                        onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, peak_separation: parseFloat(e.target.value) } }))}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                    <div className="form-group">
                      <label>&delta;t Range (sec) <HelpIcon section="cwt-dt-range" /></label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input className="compact-input" type="number" step="0.01"
                          value={config.cwt_settings.dt_range[0]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, dt_range: [parseFloat(e.target.value), prev.cwt_settings.dt_range[1]] } }))}
                        />
                        <span style={{ color: 'var(--medium-gray)' }}>–</span>
                        <input className="compact-input" type="number" step="0.01"
                          value={config.cwt_settings.dt_range[1]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, dt_range: [prev.cwt_settings.dt_range[0], parseFloat(e.target.value)] } }))}
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label>&delta;y Range <HelpIcon section="cwt-dy-range" /></label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input className="compact-input" type="number" step="0.01"
                          value={config.cwt_settings.dy_range[0]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, dy_range: [parseFloat(e.target.value), prev.cwt_settings.dy_range[1]] } }))}
                        />
                        <span style={{ color: 'var(--medium-gray)' }}>–</span>
                        <input className="compact-input" type="number" step="0.01"
                          value={config.cwt_settings.dy_range[1]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, dy_range: [prev.cwt_settings.dy_range[0], parseFloat(e.target.value)] } }))}
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label>&delta;²y Range <HelpIcon section="cwt-d2y-range" /></label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input className="compact-input" type="number" step="0.01"
                          value={config.cwt_settings.d2y_range[0]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, d2y_range: [parseFloat(e.target.value), prev.cwt_settings.d2y_range[1]] } }))}
                        />
                        <span style={{ color: 'var(--medium-gray)' }}>–</span>
                        <input className="compact-input" type="number" step="0.01"
                          value={config.cwt_settings.d2y_range[1]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, d2y_range: [prev.cwt_settings.d2y_range[0], parseFloat(e.target.value)] } }))}
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label>Max Skip <HelpIcon section="cwt-max-skip" /></label>
                      <input className="compact-input" type="number" min="0" max="20"
                        value={config.cwt_settings.max_skip}
                        onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, max_skip: parseInt(e.target.value) } }))}
                      />
                    </div>
                    <div className="form-group">
                      <label>Duration Range (sec) <HelpIcon section="cwt-duration-range" /></label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input className="compact-input" type="number" min="0" step="0.5"
                          value={config.cwt_settings.duration_range[0]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, duration_range: [parseFloat(e.target.value), prev.cwt_settings.duration_range[1]] } }))}
                        />
                        <span style={{ color: 'var(--medium-gray)' }}>–</span>
                        <input className="compact-input" type="number" min="0" step="0.5"
                          value={config.cwt_settings.duration_range[1]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, duration_range: [prev.cwt_settings.duration_range[0], parseFloat(e.target.value)] } }))}
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label>Points Range <HelpIcon section="cwt-points-range" /></label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input className="compact-input" type="number" min="1"
                          value={config.cwt_settings.points_range[0]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, points_range: [parseInt(e.target.value), prev.cwt_settings.points_range[1]] } }))}
                        />
                        <span style={{ color: 'var(--medium-gray)' }}>–</span>
                        <input className="compact-input" type="number" min="1"
                          value={config.cwt_settings.points_range[1]}
                          onChange={(e) => setConfig(prev => ({ ...prev, cwt_settings: { ...prev.cwt_settings, points_range: [prev.cwt_settings.points_range[0], parseInt(e.target.value)] } }))}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

          </div>
  );
}

// Memoized: typing in a sibling field (e.g. the project name) must not re-render the class tables.
export default React.memo(ModelConfigPanel);
