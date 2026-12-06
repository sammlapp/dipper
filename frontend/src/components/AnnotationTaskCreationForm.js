import React, { useState, useEffect, useMemo, useRef } from 'react';
import { getBackendUrl } from '../utils/backendConfig';
import { useProjectContext } from '../hooks/useProject';
import HelpIcon from './HelpIcon';
import { RECIPES, DATE_UNITS, clipsPerStratum } from '../utils/annotationRecipes';

const MAX_LISTED_CLASSES = 200;
const DEFAULT_PERCENTILE_BINS = '0, 50, 75, 87.5, 100';

const SELECTION_MODES = [
  { value: 'top', label: 'Highest scoring', hint: 'The clips with the highest scores' },
  { value: 'random', label: 'Random', hint: 'Randomly chosen clips' },
  { value: 'binned', label: 'Score-binned', hint: 'A random sample of clips from each score percentile bin' },
  { value: 'all', label: 'All above a score', hint: 'Every clip scoring at least the minimum score' },
];

/** "0, 50, 100" (percentiles) -> [0, 0.5, 1]; throws a readable error for bad input. */
function parsePercentileBins(text) {
  const edges = text.split(',').map(part => part.trim()).filter(Boolean).map(Number);
  if (edges.length < 2 || edges.some(Number.isNaN)) throw new Error('Percentile bins must be numbers separated by commas, e.g. 0, 50, 100');
  if (edges.some((edge, i) => i > 0 && edge <= edges[i - 1])) throw new Error('Percentile bins must be increasing');
  if (edges[0] < 0 || edges[edges.length - 1] > 100) throw new Error('Percentile bins must be between 0 and 100');
  return edges.map(edge => edge / 100);
}

const optionalNumber = (text) => (text.trim() === '' ? null : Number(text));

function AnnotationTaskCreationForm({ onTaskCreateAndRun, isActive, classRequest }) {
  const { project } = useProjectContext();
  const [taskName, setTaskName] = useState('');
  const [selectedClasses, setSelectedClasses] = useState([]);
  const [classFilter, setClassFilter] = useState('');

  const [selection, setSelection] = useState('top');
  const [nPerStratum, setNPerStratum] = useState(50);
  const [percentileBins, setPercentileBins] = useState(DEFAULT_PERCENTILE_BINS);
  const [siteGrouping, setSiteGrouping] = useState('deployment'); // '' | 'deployment' | 'file' | 'field:<imported site metadata column>'
  const [siteColumns, setSiteColumns] = useState([]); // imported site metadata columns: {name, type}
  const [dateUnit, setDateUnit] = useState('');
  const [customRanges, setCustomRanges] = useState([{ start: '', end: '', label: '' }]);
  const [includeTop, setIncludeTop] = useState(false);
  const [nTop, setNTop] = useState(10);
  const [recipeId, setRecipeId] = useState(null); // the preset last applied (the settings below can be changed afterwards)
  const [deployments, setDeployments] = useState([]); // names available in the project
  const [selectedDeployments, setSelectedDeployments] = useState(null); // names included in the selection; null until the project's deployments have loaded
  const knownDeployments = useRef(new Set());
  const [minScore, setMinScore] = useState('');
  const [maxScore, setMaxScore] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [randomSeed, setRandomSeed] = useState('');
  const [sort, setSort] = useState('score_desc');
  const [limitPerBin, setLimitPerBin] = useState(false); // false: a review bin shows every clip selected for it
  const [maxClipsPerBin, setMaxClipsPerBin] = useState(10);
  const [positives, setPositives] = useState('1');
  const [negatives, setNegatives] = useState('3');
  const [error, setError] = useState('');

  // A class chosen on the Project page replaces the selection
  useEffect(() => {
    if (classRequest) setSelectedClasses(classRequest.classes);
  }, [classRequest]);

  // The project's deployments (for the filter), refreshed whenever the tab is shown
  useEffect(() => {
    if (!isActive || !project) return;
    (async () => {
      try {
        const backendUrl = await getBackendUrl();
        const data = await (await fetch(`${backendUrl}/project/deployments`)).json();
        const names = (data.deployments || []).map(d => d.name);
        setDeployments(names);
        // keep the user's choice among deployments that still exist; new deployments start selected
        setSelectedDeployments(prev => (prev === null ? names : [...prev.filter(n => names.includes(n)), ...names.filter(n => !knownDeployments.current.has(n))]));
        knownDeployments.current = new Set(names);
        const metadata = await (await fetch(`${backendUrl}/project/site-metadata`)).json();
        setSiteColumns(metadata.columns || []);
      } catch (err) {
        console.warn('Could not load deployments:', err.message);
      }
    })();
  }, [isActive, project]);

  // A different project has a different class list
  useEffect(() => { setSelectedClasses([]); setSiteGrouping('deployment'); setSelectedDeployments(null); knownDeployments.current = new Set(); }, [project?.folder]);

  const matchingClasses = useMemo(() => {
    if (!project) return [];
    const needle = classFilter.trim().toLowerCase();
    return project.class_labels.filter(c => c.toLowerCase().includes(needle));
  }, [project, classFilter]);

  if (!project) {
    return (
      <div className="task-creation-form">
        <h3>Create Annotation Task</h3>
        <div className="error-message">Open the project that has the predictions in the Project tab first. Predictions from elsewhere can be imported into a project from the Project tab.</div>
      </div>
    );
  }

  const toggle = (list, setList, value) => setList(list.includes(value) ? list.filter(v => v !== value) : [...list, value]);

  const applyRecipe = (recipe) => {
    const r = recipe.settings;
    setRecipeId(recipe.id);
    setSelection(r.selection);
    setNPerStratum(r.nPerStratum);
    if (r.percentileBins) setPercentileBins(r.percentileBins);
    setIncludeTop(r.includeTop);
    if (r.nTop) setNTop(r.nTop);
    setSiteGrouping(r.byDeployment ? 'deployment' : '');
    setDateUnit(r.dateUnit);
    setSort(r.sort);
    setPositives(r.positives);
    setNegatives(r.negatives);
    setLimitPerBin(false);
  };

  // Editing the selection method by hand: only score-binned selection has the top-scoring option
  const chooseSelection = (value) => {
    setSelection(value);
    if (value !== 'binned') setIncludeTop(false);
  };

  const submit = () => {
    try {
      const binEdges = selection === 'binned' ? parsePercentileBins(percentileBins) : null;
      let dateBins = null;
      if (dateUnit === 'custom') {
        const ranges = customRanges.filter(r => r.start || r.end);
        if (ranges.length === 0 || ranges.some(r => !r.start || !r.end)) throw new Error('Give each date range a start and an end date.');
        if (ranges.some(r => r.end < r.start)) throw new Error('A date range ends before it starts.');
        dateBins = { unit: 'custom', ranges: ranges.map(r => ({ start: r.start, end: r.end, label: r.label.trim() })) };
      } else if (dateUnit) {
        dateBins = { unit: dateUnit };
      }
      if (selection === 'all' && optionalNumber(minScore) === null) throw new Error('Selecting all detections needs a minimum score.');
      const perBinCapacity = selection === 'all' ? null : clipsPerStratum({
        selection, nPerStratum, binCount: binEdges ? binEdges.length - 1 : 0, includeTop, nTop,
      });
      const spec = {
        classes: selectedClasses,
        selection,
        n_per_stratum: selection === 'all' ? null : nPerStratum,
        bin_edges: binEdges,
        include_top: includeTop,
        n_top: includeTop ? nTop : null,
        by_deployment: siteGrouping === 'deployment',
        by_file: siteGrouping === 'file',
        site_field: siteGrouping.startsWith('field:') ? siteGrouping.slice('field:'.length) : null,
        date_bins: dateBins,
        deployments: selectedDeployments !== null && selectedDeployments.length < deployments.length ? selectedDeployments : null,
        min_score: optionalNumber(minScore),
        max_score: optionalNumber(maxScore),
        start_date: startDate || null,
        end_date: endDate || null,
        random_seed: optionalNumber(randomSeed),
        sort,
        max_clips_per_bin: limitPerBin ? maxClipsPerBin : perBinCapacity, // null: every selected clip
        stopping: {
          positives: positives === '' ? null : parseInt(positives),
          negatives: negatives === '' ? null : parseInt(negatives),
        },
      };
      setError('');
      onTaskCreateAndRun({ task_type: 'extraction_inline', spec }, taskName.trim() || null);
    } catch (err) {
      setError(err.message);
    }
  };

  const canCreate = selectedClasses.length > 0 && (deployments.length === 0 || (selectedDeployments !== null && selectedDeployments.length > 0)) && (selection === 'all' || nPerStratum >= 1) && (!limitPerBin || maxClipsPerBin >= 1) && (!includeTop || nTop >= 1);

  return (
    <div className="task-creation-form">
      <h3>Create Annotation Task</h3>
      <p style={{ marginTop: 0, color: 'var(--medium-gray)' }}>
        Selects clips from the scores in project <strong>{project.name}</strong> and saves a task you can open in the Review tab.
        To create a task from a different set of predictions, open that project in the Project tab (predictions can be imported there).
      </p>
      <div className="form-grid">
        <div className="form-group full-width">
          <label>Task name (optional)</label>
          <input type="text" value={taskName} onChange={e => setTaskName(e.target.value)} />
        </div>

        <div className="form-group full-width">
          <label>Recipe <HelpIcon section="annotation-task-recipes" /></label>
          <div className="segmented-control" style={{ flexWrap: 'wrap' }}>
            {RECIPES.map(recipe => (
              <button key={recipe.id} type="button" className={`segment ${recipeId === recipe.id ? 'active' : ''}`} onClick={() => applyRecipe(recipe)}>
                {recipe.name}
              </button>
            ))}
          </div>
          <small style={{ display: 'block', marginTop: 6, color: 'var(--medium-gray)' }}>
            {recipeId
              ? `${RECIPES.find(r => r.id === recipeId).description} Everything below can still be adjusted.`
              : 'Optional: a recipe fills in the settings below for a common workflow. You choose the species.'}
          </small>
        </div>

        <div className="form-group full-width">
          <label>Classes ({selectedClasses.length} selected) <HelpIcon section="annotation-task-classes" /></label>
          <input type="text" placeholder="Search the project's classes…" value={classFilter} onChange={e => setClassFilter(e.target.value)} />
          <div style={{ display: 'flex', gap: 8, margin: '6px 0' }}>
            <button className="button-secondary" onClick={() => setSelectedClasses(prev => [...new Set([...prev, ...matchingClasses])])} disabled={matchingClasses.length === 0}>
              Add all {matchingClasses.length} shown
            </button>
            <button className="button-clear" onClick={() => setSelectedClasses([])} disabled={selectedClasses.length === 0}>Clear</button>
          </div>
          <div style={{ maxHeight: 180, overflowY: 'auto', border: '1px solid rgba(128,128,128,0.4)', borderRadius: 4, padding: 6 }}>
            {matchingClasses.slice(0, MAX_LISTED_CLASSES).map(c => (
              <label key={c} style={{ display: 'block', fontWeight: 'normal' }}>
                <input type="checkbox" checked={selectedClasses.includes(c)} onChange={() => toggle(selectedClasses, setSelectedClasses, c)} /> {c}
              </label>
            ))}
            {matchingClasses.length > MAX_LISTED_CLASSES && (
              <div style={{ color: 'var(--medium-gray)' }}>…and {matchingClasses.length - MAX_LISTED_CLASSES} more: narrow the search</div>
            )}
          </div>
        </div>

        <div className="form-group full-width">
          <label>Clip selection <HelpIcon section="annotation-task-selection" /></label>
          <div className="segmented-control not-too-big">
            {SELECTION_MODES.map(mode => (
              <button key={mode.value} type="button" title={mode.hint} className={`segment ${selection === mode.value ? 'active' : ''}`} onClick={() => chooseSelection(mode.value)}>
                {mode.label}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 16, marginTop: 8, flexWrap: 'wrap' }}>
            {selection === 'all' ? (
              <small style={{ color: 'var(--medium-gray)' }}>
                Every clip of the selected classes scoring at least the <strong>minimum score</strong> (set under Filters below) is added to the task.
              </small>
            ) : (
            <div>
              <label style={{ fontWeight: 'normal' }}>{selection === 'binned' ? 'Clips per bin' : 'Clips'} (per class{siteGrouping === 'deployment' ? ' and deployment' : siteGrouping.startsWith('field:') ? ` and ${siteGrouping.slice('field:'.length)}` : ''}{dateUnit ? ' and date' : ''})</label>
              <input className="compact-input" type="number" min="1" value={nPerStratum} onChange={e => setNPerStratum(parseInt(e.target.value))} />
            </div>
            )}
            {selection === 'binned' && (
              <div>
                <label style={{ fontWeight: 'normal' }}>Percentile bins</label>
                <input type="text" value={percentileBins} onChange={e => setPercentileBins(e.target.value)} />
              </div>
            )}
            {(selection === 'random' || selection === 'binned') && (
              <div>
                <label style={{ fontWeight: 'normal' }}>Random seed (optional)</label>
                <input className="compact-input" type="number" value={randomSeed} onChange={e => setRandomSeed(e.target.value)} />
              </div>
            )}
          </div>
          {selection === 'binned' && (
            <div style={{ marginTop: 8 }}>
              <label style={{ fontWeight: 'normal' }}>
                <input type="checkbox" checked={includeTop} onChange={e => setIncludeTop(e.target.checked)} /> Also include the top-scoring clips
              </label>
              {includeTop && (
                <span style={{ marginLeft: 12 }}>
                  <input className="compact-input" type="number" min="1" value={nTop} onChange={e => setNTop(parseInt(e.target.value))} /> clips per stratum
                </span>
              )}
              <small style={{ display: 'block', color: 'var(--medium-gray)' }}>
                Clips already chosen for a score bin are not repeated, so the top-scoring set can be slightly smaller.
              </small>
            </div>
          )}
        </div>

        <div className="form-group full-width">
          <label>Stratify the selection</label>
          <label style={{ fontWeight: 'normal', display: 'block', marginBottom: 6 }}>
            By site:{' '}
            <select value={siteGrouping} onChange={e => setSiteGrouping(e.target.value)}>
              <option value="">Not by site</option>
              <option value="deployment">Each deployment</option>
              {siteColumns.map(c => <option key={c.name} value={`field:${c.name}`}>Each {c.name} (site metadata)</option>)}
              <option value="file">Each audio file (review bins only)</option>
            </select>
            <small style={{ display: 'block', color: 'var(--medium-gray)' }}>
              Clips are selected separately for each site group, except for audio files: those only split the review into one bin per file. Add columns in the Project tab by importing site metadata.
            </small>
          </label>
          <label style={{ fontWeight: 'normal' }}>
            By date:{' '}
            <select value={dateUnit} onChange={e => setDateUnit(e.target.value)}>
              {DATE_UNITS.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}
            </select>
          </label>
          {dateUnit === 'custom' && (
            <div style={{ marginTop: 6 }}>
              {customRanges.map((range, i) => (
                <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4, flexWrap: 'wrap' }}>
                  <input type="date" value={range.start} onChange={e => setCustomRanges(prev => prev.map((r, k) => (k === i ? { ...r, start: e.target.value } : r)))} />
                  <span>to</span>
                  <input type="date" value={range.end} onChange={e => setCustomRanges(prev => prev.map((r, k) => (k === i ? { ...r, end: e.target.value } : r)))} />
                  <input type="text" placeholder="Label (optional)" value={range.label} onChange={e => setCustomRanges(prev => prev.map((r, k) => (k === i ? { ...r, label: e.target.value } : r)))} />
                  <button className="button-clear" onClick={() => setCustomRanges(prev => prev.filter((_, k) => k !== i))} disabled={customRanges.length === 1}>Remove</button>
                </div>
              ))}
              <button className="button-secondary" onClick={() => setCustomRanges(prev => [...prev, { start: '', end: '', label: '' }])}>Add range</button>
              <small style={{ display: 'block', color: 'var(--medium-gray)' }}>End dates are included. Recordings outside every range are left out.</small>
            </div>
          )}
        </div>

        <div className="form-group full-width">
          <label>Filters (optional)</label>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <label style={{ fontWeight: 'normal' }}>Minimum score{selection === 'all' ? ' (required)' : ''}</label>
              <input className="compact-input" type="number" step="0.1" value={minScore} onChange={e => setMinScore(e.target.value)} />
            </div>
            <div>
              <label style={{ fontWeight: 'normal' }}>Maximum score</label>
              <input className="compact-input" type="number" step="0.1" value={maxScore} onChange={e => setMaxScore(e.target.value)} />
            </div>
            <div>
              <label style={{ fontWeight: 'normal' }}>From date</label>
              <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
            </div>
            <div>
              <label style={{ fontWeight: 'normal' }}>To date</label>
              <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} />
            </div>
          </div>
          {deployments.length > 0 && selectedDeployments !== null && (
            <div style={{ marginTop: 8 }}>
              <label style={{ fontWeight: 'normal' }}>Deployments ({selectedDeployments.length} of {deployments.length} selected)</label>
              <div style={{ display: 'flex', gap: 8, margin: '4px 0' }}>
                <button className="button-secondary" onClick={() => setSelectedDeployments(deployments)} disabled={selectedDeployments.length === deployments.length}>Select all</button>
                <button className="button-clear" onClick={() => setSelectedDeployments([])} disabled={selectedDeployments.length === 0}>Select none</button>
              </div>
              <div style={{ maxHeight: 120, overflowY: 'auto', border: '1px solid rgba(128,128,128,0.4)', borderRadius: 4, padding: 6 }}>
                {deployments.map(name => (
                  <label key={name} style={{ display: 'block', fontWeight: 'normal' }}>
                    <input type="checkbox" checked={selectedDeployments.includes(name)} onChange={() => toggle(selectedDeployments, setSelectedDeployments, name)} /> {name}
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="form-group full-width">
          <label>Review <HelpIcon section="annotation-task-review" /></label>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <label style={{ fontWeight: 'normal' }}>Clip order within a bin</label>
              <select value={sort} onChange={e => setSort(e.target.value)}>
                <option value="score_desc">Highest score first</option>
                <option value="random">Random</option>
                <option value="original">As selected</option>
              </select>
            </div>
            <div>
              <label style={{ fontWeight: 'normal' }}>
                <input type="checkbox" checked={limitPerBin} onChange={e => setLimitPerBin(e.target.checked)} /> Limit clips per bin
              </label>
              {limitPerBin
                ? <input className="compact-input" type="number" min="1" value={maxClipsPerBin} onChange={e => setMaxClipsPerBin(parseInt(e.target.value))} />
                : <small style={{ display: 'block', color: 'var(--medium-gray)' }}>Each bin shows all of its selected clips</small>}
            </div>
            <div>
              <label style={{ fontWeight: 'normal' }}>Bin done after “yes” count</label>
              <input className="compact-input" type="number" min="1" placeholder="never" value={positives} onChange={e => setPositives(e.target.value)} />
            </div>
            <div>
              <label style={{ fontWeight: 'normal' }}>…or after “no” count</label>
              <input className="compact-input" type="number" min="1" placeholder="never" value={negatives} onChange={e => setNegatives(e.target.value)} />
            </div>
          </div>
        </div>
      </div>
      {error && <div className="error-message" style={{ marginTop: 12 }}>{error}</div>}
      <div style={{ marginTop: 16 }}>
        <button className="button-primary" onClick={submit} disabled={!canCreate}>Create annotation task</button>
      </div>
    </div>
  );
}

export default AnnotationTaskCreationForm;
