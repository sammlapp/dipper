/**
 * The settings of the "New annotation task" wizard (components/AnnotationTaskWizard.js): their
 * names and defaults, validation, the task spec the backend takes (`Project.create_annotation_task`),
 * and the config file the wizard saves and loads.
 */
import { clipsPerStratum } from './annotationRecipes';

export const DEFAULT_PERCENTILE_BINS = '0, 50, 75, 87.5, 100';

/** The wizard's steps; `validate` assigns each problem to one. */
export const STEPS = ['Setup', 'Classes', 'Selection', 'Review procedure', 'Preview'];
export const STEP = { setup: 0, classes: 1, selection: 2, review: 3, preview: 4 };

/** Initial values of the wizard's settings. Text fields hold text (numbers are parsed in `buildSpec`). */
export const DEFAULT_FORM = {
  classes: [],
  selection: 'top', // 'top' | 'random' | 'binned' | 'all'
  nPerStratum: 50,
  percentileBins: DEFAULT_PERCENTILE_BINS,
  includeTop: false,
  nTop: 10,
  randomSeed: '',
  siteGrouping: 'deployment', // '' | 'deployment' | 'file' | 'field:<imported site metadata column>'
  dateUnit: '',
  customRanges: [{ start: '', end: '', label: '' }],
  minScore: '',
  maxScore: '',
  startDate: '',
  endDate: '',
  selectedDeployments: null, // names included in the selection; null = all of the project's
  sort: 'score_desc',
  limitPerBin: false, // false: a review bin shows every clip selected for it
  maxClipsPerBin: 10,
  positives: '1',
  negatives: '',
};

/** "0, 50, 100" (percentiles) -> [0, 0.5, 1]; throws a readable error for bad input. */
export function parsePercentileBins(text) {
  const edges = text.split(',').map(part => part.trim()).filter(Boolean).map(Number);
  if (edges.length < 2 || edges.some(Number.isNaN)) throw new Error('Percentile bins must be numbers separated by commas, e.g. 0, 50, 100');
  if (edges.some((edge, i) => i > 0 && edge <= edges[i - 1])) throw new Error('Percentile bins must be increasing');
  if (edges[0] < 0 || edges[edges.length - 1] > 100) throw new Error('Percentile bins must be between 0 and 100');
  return edges.map(edge => edge / 100);
}

const optionalNumber = (text) => (String(text).trim() === '' ? null : Number(text));

/**
 * The form with a recipe's settings applied; classes and filters are kept, except a recipe's
 * minimum score when it follows the model's default detection threshold (`threshold`; null when the
 * model has none: then the minimum score is left for the user to enter).
 */
export function applyRecipe(form, recipe, threshold) {
  const r = recipe.settings;
  return {
    ...form,
    minScore: r.useModelThreshold ? (threshold === null ? '' : String(threshold)) : form.minScore,
    selection: r.selection,
    nPerStratum: r.nPerStratum,
    percentileBins: r.percentileBins || form.percentileBins,
    includeTop: r.includeTop,
    nTop: r.nTop || form.nTop,
    siteGrouping: r.byDeployment ? 'deployment' : '',
    dateUnit: r.dateUnit,
    sort: r.sort,
    positives: r.positives,
    negatives: r.negatives,
    limitPerBin: false,
  };
}

/** The form for a custom task: default settings, keeping the chosen classes. */
export function customForm(form) {
  return { ...DEFAULT_FORM, classes: form.classes };
}

/** [{step, message}] for everything that stops the task from being created. */
export function validate(form, deployments) {
  const problems = [];
  const add = (step, message) => problems.push({ step, message });
  if (form.classes.length === 0) add(STEP.classes, 'Select at least one class.');
  if (form.selection === 'all') {
    if (optionalNumber(form.minScore) === null) add(STEP.selection, 'Selecting all clips above a score needs a minimum score.');
  } else if (!(form.nPerStratum >= 1)) {
    add(STEP.selection, 'The number of clips per stratum must be at least 1.');
  }
  if (form.selection === 'binned') {
    try { parsePercentileBins(form.percentileBins); } catch (err) { add(STEP.selection, err.message); }
  }
  if (form.includeTop && !(form.nTop >= 1)) add(STEP.selection, 'The number of top-scoring clips must be at least 1.');
  if (form.dateUnit === 'custom') {
    const ranges = form.customRanges.filter(r => r.start || r.end);
    if (ranges.length === 0 || ranges.some(r => !r.start || !r.end)) add(STEP.selection, 'Give each date range a start and an end date.');
    else if (ranges.some(r => r.end < r.start)) add(STEP.selection, 'A date range ends before it starts.');
  }
  if (deployments.length > 0 && form.selectedDeployments !== null && form.selectedDeployments.length === 0) {
    add(STEP.selection, 'Select at least one deployment.');
  }
  if (form.limitPerBin && !(form.maxClipsPerBin >= 1)) add(STEP.review, 'The clip limit per bin must be at least 1.');
  return problems;
}

/** The task spec for the backend. Call only when `validate` found no problems. */
export function buildSpec(form, deployments) {
  const binEdges = form.selection === 'binned' ? parsePercentileBins(form.percentileBins) : null;
  let dateBins = null;
  if (form.dateUnit === 'custom') {
    const ranges = form.customRanges.filter(r => r.start || r.end);
    dateBins = { unit: 'custom', ranges: ranges.map(r => ({ start: r.start, end: r.end, label: r.label.trim() })) };
  } else if (form.dateUnit) {
    dateBins = { unit: form.dateUnit };
  }
  const perBinCapacity = form.selection === 'all' ? null : clipsPerStratum({
    selection: form.selection, nPerStratum: form.nPerStratum, binCount: binEdges ? binEdges.length - 1 : 0,
    includeTop: form.includeTop, nTop: form.nTop,
  });
  const restrictDeployments = form.selectedDeployments !== null && form.selectedDeployments.length < deployments.length;
  return {
    classes: form.classes,
    selection: form.selection,
    n_per_stratum: form.selection === 'all' ? null : form.nPerStratum,
    bin_edges: binEdges,
    include_top: form.includeTop,
    n_top: form.includeTop ? form.nTop : null,
    by_deployment: form.siteGrouping === 'deployment',
    by_file: form.siteGrouping === 'file',
    site_field: form.siteGrouping.startsWith('field:') ? form.siteGrouping.slice('field:'.length) : null,
    date_bins: dateBins,
    deployments: restrictDeployments ? form.selectedDeployments : null,
    min_score: optionalNumber(form.minScore),
    max_score: optionalNumber(form.maxScore),
    start_date: form.startDate || null,
    end_date: form.endDate || null,
    random_seed: optionalNumber(form.randomSeed),
    sort: form.sort,
    max_clips_per_bin: form.limitPerBin ? form.maxClipsPerBin : perBinCapacity, // null: every selected clip
    stopping: {
      positives: form.positives === '' ? null : parseInt(form.positives),
      negatives: form.negatives === '' ? null : parseInt(form.negatives),
    },
  };
}

const SELECTION_TEXT = {
  top: 'Highest-scoring clips',
  random: 'Random clips',
  binned: 'Random clips from each score percentile bin',
  all: 'Every clip above the minimum score',
};

const DATE_UNIT_TEXT = { day: 'day', '3days': '3 days', week: 'week', month: 'month', year: 'year', custom: 'custom date range' };

/** [[label, text]] rows that describe what the task will select and how it is reviewed. */
export function describeForm(form, deployments) {
  const nDeployments = form.selectedDeployments === null ? deployments.length : form.selectedDeployments.length;
  const siteText = form.siteGrouping === 'deployment' ? `each deployment (${nDeployments})`
    : form.siteGrouping === 'file' ? 'each audio file (review bins only; clips are not selected per file)'
      : form.siteGrouping.startsWith('field:') ? `each value of ${form.siteGrouping.slice('field:'.length)}`
        : 'none: the whole project';
  const strata = [`class (${form.classes.length})`];
  if (form.siteGrouping === 'deployment' || form.siteGrouping.startsWith('field:')) strata.push('site');
  if (form.dateUnit) strata.push(`date (${DATE_UNIT_TEXT[form.dateUnit]})`);

  const rows = [['Selection', SELECTION_TEXT[form.selection]]];
  if (form.selection !== 'all') {
    const perStratum = clipsPerStratum({
      selection: form.selection, nPerStratum: form.nPerStratum,
      binCount: form.selection === 'binned' ? form.percentileBins.split(',').length - 1 : 0,
      includeTop: form.includeTop, nTop: form.nTop,
    });
    rows.push(['Clips per stratum', `up to ${perStratum}${form.selection === 'binned' ? ` (${form.nPerStratum} per bin${form.includeTop ? `, plus ${form.nTop} top-scoring` : ''})` : ''}`]);
    rows.push(['Strata', strata.join(' × ')]);
    if (!form.dateUnit && form.siteGrouping !== 'file') {
      const nStrata = form.classes.length * (form.siteGrouping === 'deployment' ? nDeployments : 1);
      rows.push(['At most', `${(nStrata * perStratum).toLocaleString()} clips`]);
    } else if (form.siteGrouping !== 'file') {
      rows.push(['At most', 'the above for each date period that has recordings']);
    }
  } else {
    rows.push(['Strata', strata.join(' × ')]);
    rows.push(['Number of clips', 'known after the task is created']);
  }
  rows.push(['Sites', siteText]);
  const filters = [];
  if (form.minScore !== '') filters.push(`score ≥ ${form.minScore}`);
  if (form.maxScore !== '') filters.push(`score ≤ ${form.maxScore}`);
  if (form.startDate) filters.push(`from ${form.startDate}`);
  if (form.endDate) filters.push(`to ${form.endDate}`);
  if (form.selectedDeployments !== null && form.selectedDeployments.length < deployments.length) filters.push(`${form.selectedDeployments.length} of ${deployments.length} deployments`);
  rows.push(['Filters', filters.length ? filters.join(', ') : 'none']);
  rows.push(['Order in a bin', { score_desc: 'highest score first', random: 'random', original: 'as selected' }[form.sort]]);
  rows.push(['Clips shown per bin', form.limitPerBin ? `at most ${form.maxClipsPerBin}` : 'all selected clips']);
  const done = [];
  if (form.positives !== '') done.push(`${form.positives} “yes”`);
  if (form.negatives !== '') done.push(`${form.negatives} “no”`);
  rows.push(['A bin is done after', done.length ? `${done.join(' or ')}, or when all its clips are labeled` : 'all its clips are labeled']);
  return rows;
}

/**
 * The form for the rules an existing task was created with (`Project.task_settings`): the
 * inverse of `buildSpec`. A task stores its clip limit per bin as a number even when the form
 * left it unlimited, so a limit equal to what the selection yields anyway counts as no limit.
 */
export function formFromTaskSettings({ settings, n_clips: nClips }) {
  const edges = settings.bin_edges;
  const capacity = settings.selection === 'all' ? nClips : clipsPerStratum({
    selection: settings.selection, nPerStratum: settings.n_per_stratum, binCount: edges ? edges.length - 1 : 0,
    includeTop: settings.include_top, nTop: settings.n_top,
  });
  const limited = settings.max_clips_per_bin !== capacity;
  const text = (value) => (value === null ? '' : String(value));
  const custom = settings.date_bins && settings.date_bins.unit === 'custom';
  return {
    classes: settings.classes,
    selection: settings.selection,
    nPerStratum: settings.n_per_stratum === null ? DEFAULT_FORM.nPerStratum : settings.n_per_stratum,
    percentileBins: edges ? edges.map(e => Number((e * 100).toFixed(6))).join(', ') : DEFAULT_FORM.percentileBins,
    includeTop: settings.include_top,
    nTop: settings.n_top === null ? DEFAULT_FORM.nTop : settings.n_top,
    randomSeed: text(settings.random_seed),
    siteGrouping: settings.by_file ? 'file' : settings.site_field ? `field:${settings.site_field}` : settings.by_deployment ? 'deployment' : '',
    dateUnit: settings.date_bins ? settings.date_bins.unit : '',
    customRanges: custom ? settings.date_bins.ranges.map(r => ({ start: r.start, end: r.end, label: r.label })) : DEFAULT_FORM.customRanges,
    minScore: text(settings.min_score),
    maxScore: text(settings.max_score),
    startDate: text(settings.start_date),
    endDate: text(settings.end_date),
    selectedDeployments: settings.deployments,
    sort: settings.sort,
    limitPerBin: limited,
    maxClipsPerBin: limited ? settings.max_clips_per_bin : DEFAULT_FORM.maxClipsPerBin,
    positives: text(settings.stopping.positives),
    negatives: text(settings.stopping.negatives),
  };
}

const CONFIG_KIND = 'dipper_annotation_task_config';
const CONFIG_VERSION = 1;

/** The config file's text for the form (the task name is not part of it). */
export function configToJson(form) {
  return JSON.stringify({ kind: CONFIG_KIND, version: CONFIG_VERSION, settings: form }, null, 2);
}

/** The form stored in a config file's text; throws a readable error if it is not one. */
export function formFromConfigJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`The file is not valid JSON: ${err.message}`);
  }
  if (!data || data.kind !== CONFIG_KIND) throw new Error('This is not an annotation task config file.');
  if (data.version !== CONFIG_VERSION) throw new Error(`Unsupported config version ${data.version}.`);
  const missing = Object.keys(DEFAULT_FORM).filter(key => !(key in data.settings));
  if (missing.length > 0) throw new Error(`The config file lacks these settings: ${missing.join(', ')}.`);
  return Object.fromEntries(Object.keys(DEFAULT_FORM).map(key => [key, data.settings[key]]));
}

/**
 * Adapt a loaded form to the open project. Returns {form, notices}: classes, deployments and a
 * site metadata column the project does not have are removed, and each removal is reported.
 */
export function fitFormToProject(form, { classLabels, deployments, siteColumns }) {
  const notices = [];
  const fitted = { ...form };
  const classes = form.classes.filter(c => classLabels.includes(c));
  if (classes.length < form.classes.length) notices.push(`${form.classes.length - classes.length} class(es) of the config are not in this project and were left out.`);
  fitted.classes = classes;
  if (form.selectedDeployments !== null) {
    const known = form.selectedDeployments.filter(d => deployments.includes(d));
    if (known.length < form.selectedDeployments.length) notices.push(`${form.selectedDeployments.length - known.length} deployment(s) of the config are not in this project and were left out.`);
    fitted.selectedDeployments = known;
  }
  if (form.siteGrouping.startsWith('field:') && !siteColumns.includes(form.siteGrouping.slice('field:'.length))) {
    notices.push(`The site metadata column “${form.siteGrouping.slice('field:'.length)}” is not in this project; sites are grouped by deployment instead.`);
    fitted.siteGrouping = 'deployment';
  }
  return { form: fitted, notices };
}
