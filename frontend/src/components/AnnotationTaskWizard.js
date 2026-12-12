import React, { useEffect, useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogActions, Tabs, Tab } from '@mui/material';
import { getBackendUrl } from '../utils/backendConfig';
import { selectJSONFiles, saveFile, writeFile, readFile } from '../utils/fileOperations';
import { useProjectContext } from '../hooks/useProject';
import { useSupportedModels, modelScoring, SCORE_SCALE_LABELS } from '../utils/supportedModels';
import { fetchScoreSummary, fetchTaskSettings, previewTask } from '../utils/projectApi';
import HelpIcon from './HelpIcon';
import { RECIPES, DATE_UNITS } from '../utils/annotationRecipes';
import {
  DEFAULT_FORM, STEPS, applyRecipe, customForm, validate, buildSpec, describeForm,
  configToJson, formFromConfigJson, fitFormToProject, formFromTaskSettings,
} from '../utils/annotationTaskForm';

const MAX_LISTED_CLASSES = 300;
const MAX_SUMMARY_CLASSES = 12; // classes whose score distribution is shown (each adds to the scan of the scores)
const SUMMARY_DELAY_MS = 500;

const formatScore = (v) => (v === null ? '–' : v.toFixed(2));

const SELECTION_MODES = [
  { value: 'top', label: 'Highest scoring', hint: 'The clips with the highest scores' },
  { value: 'random', label: 'Random', hint: 'Randomly chosen clips' },
  { value: 'binned', label: 'Score-binned', hint: 'A random sample of clips from each score percentile bin' },
  { value: 'all', label: 'All above a score', hint: 'Every clip scoring at least the minimum score' },
];

const subLabel = { fontWeight: 'normal', fontSize: 12.5 };
const hint = { display: 'block', color: 'var(--medium-gray)', marginTop: 4 };
const column = { display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 };
const twoColumns = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 24, alignItems: 'start' };

function OptionCard({ title, description, selected, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        textAlign: 'left', padding: '10px 12px', borderRadius: 'var(--radius-md)', cursor: 'pointer',
        border: `1px solid ${selected ? 'var(--primary-button-bg)' : 'var(--border-color)'}`,
        background: selected ? 'var(--surface-secondary, transparent)' : 'transparent',
        boxShadow: selected ? '0 0 0 1px var(--primary-button-bg)' : 'none',
      }}
    >
      <strong style={{ display: 'block' }}>{title}</strong>
      <span style={{ fontSize: 12, color: 'var(--medium-gray)' }}>{description}</span>
    </button>
  );
}

/**
 * Pop-up wizard that creates an annotation task from the open project's scores, one step at a
 * time: setup (name, recipe / custom / config file), classes, selection (clip selection,
 * stratification, filters), review procedure and a preview. The settings can be saved to and
 * loaded from a JSON config file. `onCreate(spec, name)` receives the backend task spec.
 */
export default function AnnotationTaskWizard({ initialClasses, tasks, onCreate, onClose }) {
  const { project, classNames: { displayName } } = useProjectContext();
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [start, setStart] = useState(null); // recipe id | 'custom' | 'config' | null (nothing chosen yet)
  const [form, setForm] = useState({ ...DEFAULT_FORM, classes: initialClasses });
  const [classFilter, setClassFilter] = useState('');
  const [deployments, setDeployments] = useState([]);
  const [siteColumns, setSiteColumns] = useState([]);
  const [notices, setNotices] = useState([]);
  const [copiedPath, setCopiedPath] = useState('');
  const [dryRun, setDryRun] = useState(null); // null | {running} | {counts} | {error}
  const [scoreSummary, setScoreSummary] = useState(null); // null: loading / not shown | {summaries} | {error}
  const [error, setError] = useState('');

  const set = (patch) => setForm(prev => ({ ...prev, ...patch }));
  const toggleIn = (key, value) => setForm(prev => ({
    ...prev, [key]: prev[key].includes(value) ? prev[key].filter(v => v !== value) : [...prev[key], value],
  }));

  useEffect(() => {
    (async () => {
      try {
        const backendUrl = await getBackendUrl();
        const data = await (await fetch(`${backendUrl}/project/deployments`)).json();
        setDeployments((data.deployments || []).map(d => d.name));
        const metadata = await (await fetch(`${backendUrl}/project/site-metadata`)).json();
        setSiteColumns((metadata.columns || []).map(c => c.name));
      } catch (err) {
        setError(`Could not load the project's deployments: ${err.message}`);
      }
    })();
  }, []);

  const matchingClasses = useMemo(() => {
    const needle = classFilter.trim().toLowerCase();
    return project.class_labels.filter(c => c.toLowerCase().includes(needle) || displayName(c).toLowerCase().includes(needle));
  }, [project, classFilter, displayName]);

  // Score distribution of the selected classes, to pick a minimum score for "all above a score"
  const summaryClasses = form.classes.slice(0, MAX_SUMMARY_CLASSES);
  const summaryKey = JSON.stringify([form.selection, summaryClasses, form.selectedDeployments, form.startDate, form.endDate]);
  useEffect(() => {
    setScoreSummary(null);
    if (form.selection !== 'all' || summaryClasses.length === 0) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchScoreSummary(summaryClasses, form.selectedDeployments, form.startDate || null, form.endDate || null)
        .then(data => { if (!cancelled) setScoreSummary(data); })
        .catch(err => { if (!cancelled) setScoreSummary({ error: err.message }); });
    }, SUMMARY_DELAY_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [summaryKey]);

  // A dry run describes the settings it was run with
  const formKey = JSON.stringify(form);
  useEffect(() => { setDryRun(null); }, [formKey]);

  const runDryRun = async () => {
    setDryRun({ running: true });
    try {
      setDryRun({ counts: await previewTask(buildSpec(form, deployments)) });
    } catch (err) {
      setDryRun({ error: err.message });
    }
  };

  const problems = useMemo(() => validate(form, deployments), [form, deployments]);
  const rows = useMemo(() => describeForm(form, deployments), [form, deployments]);
  const selectedDeployments = form.selectedDeployments === null ? deployments : form.selectedDeployments;
  const last = step === STEPS.length - 1;

  const { models } = useSupportedModels();
  const { scale, threshold } = models ? modelScoring(models, project.model_config) : { scale: null, threshold: null };
  const chooseRecipe = (recipe) => { setStart(recipe.id); setForm(prev => applyRecipe(prev, recipe, threshold));
    setNotices(recipe.settings.useModelThreshold && threshold === null ? ["This project's model has no default detection threshold, so enter the minimum score yourself."] : []);
  };
  const chooseCustom = () => { setStart('custom'); setForm(prev => customForm(prev)); setNotices([]); };

  // Start from the rules of an existing task (the old task is left as it is)
  const copyTask = async (task) => {
    try {
      const loaded = formFromTaskSettings(await fetchTaskSettings(task.path));
      const fitted = fitFormToProject(loaded, { classLabels: project.class_labels, deployments, siteColumns });
      setForm(fitted.form);
      setNotices(fitted.notices);
      if (!name.trim()) setName(`${task.name} (copy)`);
      setStart('copy');
      setCopiedPath(task.path);
      setError('');
    } catch (err) {
      setError(`Could not copy the task: ${err.message}`);
    }
  };

  const loadConfig = async () => {
    try {
      const files = await selectJSONFiles();
      if (!files || files.length === 0) return;
      const loaded = formFromConfigJson(await readFile(files[0]));
      const fitted = fitFormToProject(loaded, { classLabels: project.class_labels, deployments, siteColumns });
      setForm(fitted.form);
      setNotices(fitted.notices);
      setStart('config');
      setError('');
    } catch (err) {
      if (err.message) setError(`Could not load the config: ${err.message}`);
    }
  };

  const saveConfig = async () => {
    try {
      const path = await saveFile('annotation_task_config.json');
      if (!path) return;
      await writeFile(path, configToJson(form));
      setError('');
    } catch (err) {
      if (err.message) setError(`Could not save the config: ${err.message}`);
    }
  };

  const create = () => {
    onCreate(buildSpec(form, deployments), name.trim() || null);
  };

  const stepHasProblem = (i) => problems.some(p => p.step === i);

  const setupStep = (
    <div style={column}>
      <div>
        <label>Task name (optional)</label>
        <input type="text" value={name} onChange={e => setName(e.target.value)} style={{ width: '100%', maxWidth: 480 }} />
      </div>
      <div>
        <label>Start from <HelpIcon section="annotation-task-recipes" /></label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10, marginTop: 6 }}>
          {RECIPES.map(recipe => (
            <OptionCard key={recipe.id} title={recipe.name} description={recipe.description} selected={start === recipe.id} onClick={() => chooseRecipe(recipe)} />
          ))}
          <OptionCard title="Custom" description="Choose every setting yourself, starting from the defaults." selected={start === 'custom'} onClick={chooseCustom} />
          <OptionCard title="Copy an existing task" description="Start from the rules of a task in this project. The old task is not changed." selected={start === 'copy'} onClick={() => setStart('copy')} />
          <OptionCard title="Load a config file…" description="Reuse the settings of a task saved with “Save config”." selected={start === 'config'} onClick={loadConfig} />
        </div>
        {start === 'copy' && (
          <div style={{ marginTop: 8 }}>
            {tasks.length === 0
              ? <small style={hint}>This project has no annotation tasks yet.</small>
              : (
                <select value={copiedPath} onChange={e => e.target.value && copyTask(tasks.find(t => t.path === e.target.value))}>
                  <option value="">Choose the task to copy…</option>
                  {tasks.map(t => <option key={t.path} value={t.path}>{t.name}</option>)}
                </select>
              )}
          </div>
        )}
        <small style={hint}>
          A recipe fills in the selection, stratification and review settings; every step can still be adjusted. You choose the classes next.
        </small>
        {notices.map(n => <div key={n} className="pj-warning" style={{ marginTop: 6 }}>{n}</div>)}
      </div>
    </div>
  );

  const classesStep = (
    <div style={{ ...column, height: '100%' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ margin: 0 }}>Classes ({form.classes.length} selected) <HelpIcon section="annotation-task-classes" /></label>
        <input type="text" placeholder="Search the project's classes…" value={classFilter} onChange={e => setClassFilter(e.target.value)} style={{ flex: '1 1 220px', maxWidth: 360 }} />
        <button className="button-secondary" onClick={() => set({ classes: [...new Set([...form.classes, ...matchingClasses])] })} disabled={matchingClasses.length === 0}>
          Add all {matchingClasses.length} shown
        </button>
        <button className="button-clear" onClick={() => set({ classes: [] })} disabled={form.classes.length === 0}>Clear</button>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: 6, padding: 8, columns: '3 240px' }}>
        {matchingClasses.slice(0, MAX_LISTED_CLASSES).map(c => (
          <label key={c} style={{ display: 'block', fontWeight: 'normal', breakInside: 'avoid' }}>
            <input type="checkbox" checked={form.classes.includes(c)} onChange={() => toggleIn('classes', c)} /> {displayName(c)}
          </label>
        ))}
        {matchingClasses.length > MAX_LISTED_CLASSES && (
          <div style={{ color: 'var(--medium-gray)' }}>…and {matchingClasses.length - MAX_LISTED_CLASSES} more: narrow the search</div>
        )}
      </div>
    </div>
  );

  const selectionStep = (
    <div style={twoColumns}>
      <div style={column}>
        <div>
          <label>Clip selection <HelpIcon section="annotation-task-selection" /></label>
          <div className="segmented-control not-too-big">
            {SELECTION_MODES.map(mode => (
              <button key={mode.value} type="button" title={mode.hint} className={`segment ${form.selection === mode.value ? 'active' : ''}`}
                onClick={() => set({ selection: mode.value, includeTop: mode.value === 'binned' ? form.includeTop : false })}>
                {mode.label}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 16, marginTop: 8, flexWrap: 'wrap' }}>
            {form.selection === 'all' ? (
              <small style={{ color: 'var(--medium-gray)' }}>Every clip of the selected classes scoring at least the <strong>minimum score</strong> (under Filters) is added.</small>
            ) : (
              <div>
                <label style={subLabel}>{form.selection === 'binned' ? 'Clips per bin' : 'Clips per stratum'}</label>
                <input className="compact-input" type="number" min="1" value={form.nPerStratum} onChange={e => set({ nPerStratum: parseInt(e.target.value) })} />
              </div>
            )}
            {form.selection === 'binned' && (
              <div>
                <label style={subLabel}>Percentile bins</label>
                <input type="text" value={form.percentileBins} onChange={e => set({ percentileBins: e.target.value })} />
              </div>
            )}
            {(form.selection === 'random' || form.selection === 'binned') && (
              <div>
                <label style={subLabel}>Random seed (optional)</label>
                <input className="compact-input" type="number" value={form.randomSeed} onChange={e => set({ randomSeed: e.target.value })} />
              </div>
            )}
          </div>
          {form.selection === 'binned' && (
            <div style={{ marginTop: 8 }}>
              <label style={subLabel}>
                <input type="checkbox" checked={form.includeTop} onChange={e => set({ includeTop: e.target.checked })} /> Also include the top-scoring clips
              </label>
              {form.includeTop && (
                <span style={{ marginLeft: 12 }}>
                  <input className="compact-input" type="number" min="1" value={form.nTop} onChange={e => set({ nTop: parseInt(e.target.value) })} /> per stratum
                </span>
              )}
              <small style={hint}>Clips already chosen for a score bin are not repeated.</small>
            </div>
          )}
        </div>

        <div>
          <label>Filters (optional)</label>
          <small style={{ ...hint, marginTop: 0, marginBottom: 4 }}>
            Model scores: {scale ? SCORE_SCALE_LABELS[scale] : 'scale not known'}
          </small>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <div><label style={subLabel}>Min score{form.selection === 'all' ? ' (required)' : ''}</label>
              <input className="compact-input" type="number" step="0.1" value={form.minScore} onChange={e => set({ minScore: e.target.value })} /></div>
            <div><label style={subLabel}>Max score</label>
              <input className="compact-input" type="number" step="0.1" value={form.maxScore} onChange={e => set({ maxScore: e.target.value })} /></div>
          </div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 8 }}>
            <div><label style={subLabel}>Earliest date</label>
              <input type="date" value={form.startDate} onChange={e => set({ startDate: e.target.value })} /></div>
            <div><label style={subLabel}>Latest date</label>
              <input type="date" value={form.endDate} onChange={e => set({ endDate: e.target.value })} /></div>
          </div>
        </div>

        {form.selection === 'all' && (
          <div>
            <label>Scores of the selected classes (within the filters)</label>
            {summaryClasses.length === 0 && <small style={hint}>Select classes to see their scores.</small>}
            {summaryClasses.length > 0 && scoreSummary === null && <small style={hint}>Reading scores…</small>}
            {scoreSummary && scoreSummary.error && <div className="error-message">{scoreSummary.error}</div>}
            {scoreSummary && scoreSummary.summaries && (
              <>
                <table style={{ fontSize: 12.5, borderCollapse: 'collapse', width: '100%' }}>
                  <thead>
                    <tr style={{ textAlign: 'right', color: 'var(--medium-gray)' }}>
                      <th style={{ textAlign: 'left', fontWeight: 500 }}>Class</th><th>Clips</th><th>Min</th><th>Median</th><th>99%</th><th>Max</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scoreSummary.summaries.map(s => (
                      <tr key={s.name} style={{ textAlign: 'right' }}>
                        <td style={{ textAlign: 'left' }}>{s.name}</td><td>{s.clips.toLocaleString()}</td>
                        <td>{formatScore(s.min)}</td><td>{formatScore(s.median)}</td><td>{formatScore(s.p99)}</td><td>{formatScore(s.max)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <small style={hint}>
                  Median and 99% are approximate.{form.classes.length > MAX_SUMMARY_CLASSES && ` Shown for the first ${MAX_SUMMARY_CLASSES} of ${form.classes.length} classes.`}
                </small>
              </>
            )}
          </div>
        )}
      </div>

      <div style={column}>
        <div>
          <label>Stratify the selection</label>
          <label style={{ ...subLabel, display: 'block', marginBottom: 6 }}>
            By site:{' '}
            <select value={form.siteGrouping} onChange={e => set({ siteGrouping: e.target.value })}>
              <option value="">Not by site</option>
              <option value="deployment">Each deployment</option>
              {siteColumns.map(c => <option key={c} value={`field:${c}`}>Each {c} (site metadata)</option>)}
              <option value="file">Each audio file (review bins only)</option>
            </select>
          </label>
          <label style={subLabel}>
            By date:{' '}
            <select value={form.dateUnit} onChange={e => set({ dateUnit: e.target.value })}>
              {DATE_UNITS.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}
            </select>
          </label>
          <small style={hint}>Clips are selected separately for each class and stratum. Audio files only split the review into one bin per file. Add site columns by importing site metadata in the Project tab.</small>
          {form.dateUnit === 'custom' && (
            <div style={{ marginTop: 6 }}>
              {form.customRanges.map((range, i) => {
                const update = (patch) => set({ customRanges: form.customRanges.map((r, k) => (k === i ? { ...r, ...patch } : r)) });
                return (
                  <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4, flexWrap: 'wrap' }}>
                    <input type="date" value={range.start} onChange={e => update({ start: e.target.value })} />
                    <span>to</span>
                    <input type="date" value={range.end} onChange={e => update({ end: e.target.value })} />
                    <input type="text" placeholder="Label" value={range.label} onChange={e => update({ label: e.target.value })} style={{ width: 110 }} />
                    <button className="button-clear" onClick={() => set({ customRanges: form.customRanges.filter((_, k) => k !== i) })} disabled={form.customRanges.length === 1}>Remove</button>
                  </div>
                );
              })}
              <button className="button-secondary" onClick={() => set({ customRanges: [...form.customRanges, { start: '', end: '', label: '' }] })}>Add range</button>
              <small style={hint}>End dates are included. Recordings outside every range are left out.</small>
            </div>
          )}
        </div>

        {deployments.length > 0 && (
          <div>
            <label>Deployments ({selectedDeployments.length} of {deployments.length} selected)</label>
            <div style={{ display: 'flex', gap: 8, margin: '4px 0' }}>
              <button className="button-secondary" onClick={() => set({ selectedDeployments: null })} disabled={form.selectedDeployments === null || selectedDeployments.length === deployments.length}>Select all</button>
              <button className="button-clear" onClick={() => set({ selectedDeployments: [] })} disabled={selectedDeployments.length === 0}>Select none</button>
            </div>
            <div style={{ maxHeight: 110, overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: 6, padding: 6, columns: '2 160px' }}>
              {deployments.map(d => (
                <label key={d} style={{ display: 'block', fontWeight: 'normal', breakInside: 'avoid' }}>
                  <input type="checkbox" checked={selectedDeployments.includes(d)}
                    onChange={() => set({ selectedDeployments: selectedDeployments.includes(d) ? selectedDeployments.filter(n => n !== d) : [...selectedDeployments, d] })} /> {d}
                </label>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  const reviewStep = (
    <div style={{ ...column, maxWidth: 560 }}>
      <label>How the task is reviewed <HelpIcon section="annotation-task-review" /></label>
      <div>
        <label style={subLabel}>Clip order within a bin</label>
        <select value={form.sort} onChange={e => set({ sort: e.target.value })}>
          <option value="score_desc">Highest score first</option>
          <option value="random">Random</option>
          <option value="original">As selected</option>
        </select>
      </div>
      <div>
        <label style={subLabel}>
          <input type="checkbox" checked={form.limitPerBin} onChange={e => set({ limitPerBin: e.target.checked })} /> Limit clips per bin
        </label>
        {form.limitPerBin
          ? <input className="compact-input" type="number" min="1" value={form.maxClipsPerBin} onChange={e => set({ maxClipsPerBin: parseInt(e.target.value) })} style={{ marginLeft: 8 }} />
          : <small style={hint}>Each bin shows all of its selected clips.</small>}
      </div>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <label style={subLabel}>Bin done after “yes” count</label>
          <input className="compact-input" type="number" min="1" placeholder="never" value={form.positives} onChange={e => set({ positives: e.target.value })} />
        </div>
        <div>
          <label style={subLabel}>…or after “no” count</label>
          <input className="compact-input" type="number" min="1" placeholder="never" value={form.negatives} onChange={e => set({ negatives: e.target.value })} />
        </div>
      </div>
      <small style={{ color: 'var(--medium-gray)' }}>
        A bin is one class (and site, and date period, if stratified). It is also done when all its clips are labeled. Leave a count empty to review every clip.
      </small>
    </div>
  );

  const previewStep = (
    <div style={{ ...column, maxWidth: 720 }}>
      <div>
        <label>The task “{name.trim() || 'untitled'}” will be created in project {project.name}</label>
        <div className="pj-kv" style={{ marginTop: 6 }}>
          <span>Classes</span>
          <span>{form.classes.length > 0 ? `${form.classes.length}: ${form.classes.slice(0, 6).map(displayName).join(', ')}${form.classes.length > 6 ? ', …' : ''}` : 'none'}</span>
          {rows.map(([label, text]) => <React.Fragment key={label}><span>{label}</span><span>{text}</span></React.Fragment>)}
        </div>
      </div>
      <div>
        <button onClick={runDryRun} disabled={problems.length > 0 || (dryRun !== null && dryRun.running)}
          title="Select the clips as the task would, without creating it, and count them">
          {dryRun && dryRun.running ? 'Calculating…' : 'Calculate clips and bins (dry run)'}
        </button>
        {dryRun && dryRun.error && <div className="error-message" style={{ marginTop: 8 }}>{dryRun.error}</div>}
        {dryRun && dryRun.counts && (
          <div className="pj-kv" style={{ marginTop: 8 }}>
            <span>Clips</span><span>{dryRun.counts.clips.toLocaleString()}</span>
            <span>Site bins</span><span>{dryRun.counts.sites.toLocaleString()}</span>
            <span>Date bins</span><span>{dryRun.counts.dates.toLocaleString()}</span>
            <span>Review bins</span><span>{dryRun.counts.bins.toLocaleString()} (class × site × date with clips)</span>
            <span>Clips per bin</span>
            <span>min {dryRun.counts.clips_per_bin.min}, median {dryRun.counts.clips_per_bin.median}, max {dryRun.counts.clips_per_bin.max}</span>
          </div>
        )}
        {dryRun && dryRun.counts && <small style={hint}>Random selections are drawn again when the task is created (unless a seed is set): the counts per bin stay the same.</small>}
      </div>
      {problems.length > 0 && (
        <div className="error-message">
          {problems.map(p => (
            <div key={p.message}>
              {p.message}{' '}
              <button className="button-clear" onClick={() => setStep(p.step)}>Go to “{STEPS[p.step]}”</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const stepContent = [setupStep, classesStep, selectionStep, reviewStep, previewStep][step];

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="lg" PaperProps={{ sx: { height: 'min(640px, 92vh)' } }}>
      <div style={{ padding: '14px 24px 0', display: 'flex', alignItems: 'baseline', gap: 12 }}>
        <h3 style={{ margin: 0 }}>New annotation task</h3>
        <span style={{ color: 'var(--medium-gray)', fontSize: 13 }}>from the scores in {project.name}</span>
      </div>
      <Tabs value={step} onChange={(_, value) => setStep(value)} variant="scrollable" scrollButtons="auto" sx={{ px: 2, borderBottom: '1px solid var(--border-color)', minHeight: 40 }}>
        {STEPS.map((label, i) => (
          <Tab key={label} value={i} sx={{ minHeight: 40, textTransform: 'none' }}
            label={<span>{i + 1}. {label}{stepHasProblem(i) ? <span style={{ color: 'var(--task-failed-border, #c00)' }}> •</span> : null}</span>} />
        ))}
      </Tabs>
      <DialogContent sx={{ pt: 2, flex: 1, minHeight: 0 }}>
        {stepContent}
      </DialogContent>
      {error && <div className="error-message" style={{ margin: '0 24px 8px' }}>{error}</div>}
      <DialogActions sx={{ px: 3, py: 1.5, borderTop: '1px solid var(--border-color)', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={saveConfig} title="Save these settings (not the name) to a JSON file">Save config…</button>
          <button onClick={loadConfig} title="Load settings from a saved config file">Load config…</button>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="button-clear" onClick={onClose}>Cancel</button>
          <button onClick={() => setStep(step - 1)} disabled={step === 0}>Back</button>
          {last
            ? <button className="button-primary" onClick={create} disabled={problems.length > 0}>Create annotation task</button>
            : <button className="button-primary" onClick={() => setStep(step + 1)}>Next</button>}
        </div>
      </DialogActions>
    </Dialog>
  );
}
