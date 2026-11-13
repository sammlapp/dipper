/**
 * Annotation tasks: what is reviewed and how.
 *
 * A task is a JSON file in the project's annotation_tasks/ folder, created from the project
 * database (backend/project_db.py). It lists candidate clips as database keys (recording,
 * start, end, class); the backend resolves them against the database when the task is opened
 * (POST /project/tasks/load), adding file names and the current user's annotations. The task
 * says which columns stratify the clips into bins (species, site, date), how clips are ordered
 * within a bin, and when a bin is finished (the stopping rule). The Review tab holds no
 * stratification settings of its own: everything comes from the task.
 *
 * The task definition returned by the backend (version 2; the clip list is sent separately):
 * {
 *   "version": 2,
 *   "task_id": "owls_20261113T101500",
 *   "annotation_column": "annotation",    // yes / no / uncertain (a column of the loaded clips)
 *   "score_column": "score",
 *   "sort": "score_desc",                 // "score_desc" | "original" | "random"
 *   "max_clips_per_bin": 6,
 *   "stratification": {
 *     "species": { "column": "class_name" },   // or null
 *     "site":    { "column": "deployment" },
 *     "date":    { "column": "date_group" }
 *   },
 *   "stopping": { "positives": 1, "negatives": 3 }   // either may be null; a bin always ends
 * }                                                  // once every clip in it is annotated
 */
export const TASK_VERSION = 2;
export const SORT_STRATEGIES = ['score_desc', 'original', 'random'];
export const AXES = ['species', 'site', 'date'];

function requireField(condition, message) {
  if (!condition) throw new Error(`Invalid review task: ${message}`);
}

/** Validate a task definition from the backend. Throws on any problem. */
export function parseReviewTask(taskJson, taskPath) {
  requireField(taskJson && typeof taskJson === 'object', 'not a JSON object');
  requireField(taskJson.version === TASK_VERSION, `unsupported version ${taskJson.version} (expected ${TASK_VERSION})`);
  requireField(typeof taskJson.task_id === 'string' && taskJson.task_id, '"task_id" is required');
  requireField(typeof taskJson.annotation_column === 'string' && taskJson.annotation_column, '"annotation_column" is required');
  requireField(SORT_STRATEGIES.includes(taskJson.sort), `"sort" must be one of ${SORT_STRATEGIES.join(', ')}`);
  requireField(Number.isInteger(taskJson.max_clips_per_bin) && taskJson.max_clips_per_bin > 0, '"max_clips_per_bin" must be a positive integer');
  if (taskJson.sort === 'score_desc') {
    requireField(typeof taskJson.score_column === 'string' && taskJson.score_column, '"score_column" is required when sort is "score_desc"');
  }

  const strat = taskJson.stratification;
  requireField(strat && typeof strat === 'object', '"stratification" is required');
  AXES.forEach(axis => {
    requireField(axis in strat, `"stratification.${axis}" is required (use null to disable)`);
    if (strat[axis] !== null) {
      requireField(typeof strat[axis].column === 'string' && strat[axis].column, `"stratification.${axis}.column" is required`);
    }
  });

  const stopping = taskJson.stopping;
  requireField(stopping && typeof stopping === 'object', '"stopping" is required');
  ['positives', 'negatives'].forEach(key => {
    requireField(key in stopping, `"stopping.${key}" is required (use null to disable)`);
    requireField(stopping[key] === null || (Number.isInteger(stopping[key]) && stopping[key] > 0), `"stopping.${key}" must be a positive integer or null`);
  });

  return {
    ...taskJson,
    taskPath,
  };
}

/** The columns a task stratifies by, as {axis: column}. Disabled axes are omitted. */
export function stratificationColumns(task) {
  const columns = {};
  AXES.forEach(axis => {
    if (task.stratification[axis]) columns[axis] = task.stratification[axis].column;
  });
  return columns;
}

/** Throw if a review set lacks a column the task needs. */
export function validateReviewSet(task, clips) {
  requireField(clips.length > 0, 'the review set is empty');
  const needed = [...Object.values(stratificationColumns(task))];
  if (task.sort === 'score_desc') needed.push(task.score_column);
  const missing = needed.filter(col => !(col in clips[0]));
  requireField(missing.length === 0, `review set is missing column(s): ${missing.join(', ')}`);
}

const cellValue = (clip, column) => (clip[column] === null || clip[column] === undefined ? '' : String(clip[column]));

export const binKey = ({ species = '', site = '', date = '' }) => [species, site, date].join('\u0001');

function sortClips(clips, task) {
  const sorted = [...clips];
  if (task.sort === 'score_desc') {
    const score = clip => {
      const v = parseFloat(clip[task.score_column]);
      return Number.isNaN(v) ? -Infinity : v;
    };
    sorted.sort((a, b) => score(b) - score(a));
  } else if (task.sort === 'random') {
    for (let i = sorted.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
    }
  }
  return sorted;
}

const compareLabels = (a, b) => a.localeCompare(b, undefined, { numeric: true });

/**
 * Split a review set into bins.
 * @returns {{bins: Map<string, {key, values, clipIds, totalClips}>, species: string[], sites: string[], dates: string[]}}
 *   `species`, `sites` and `dates` are the sorted axis values; an axis the task does not use is [''].
 */
export function buildBins(task, clips) {
  const columns = stratificationColumns(task);
  const groups = new Map();
  clips.forEach(clip => {
    const values = {};
    AXES.forEach(axis => { values[axis] = columns[axis] ? cellValue(clip, columns[axis]) : ''; });
    const key = binKey(values);
    if (!groups.has(key)) groups.set(key, { key, values, clips: [] });
    groups.get(key).clips.push(clip);
  });

  const bins = new Map();
  const axisValues = { species: new Set(), site: new Set(), date: new Set() };
  groups.forEach(group => {
    const ordered = sortClips(group.clips, task);
    bins.set(group.key, {
      key: group.key,
      values: group.values,
      clipIds: ordered.slice(0, task.max_clips_per_bin).map(clip => clip.id),
      totalClips: ordered.length,
    });
    AXES.forEach(axis => axisValues[axis].add(group.values[axis]));
  });

  return {
    bins,
    species: [...axisValues.species].sort(compareLabels),
    sites: [...axisValues.site].sort(compareLabels),
    dates: [...axisValues.date].sort(compareLabels),
  };
}

/**
 * Progress of one bin under the task's stopping rule.
 * state: 'none' (no clips) | 'open' | 'present' | 'absent' | 'unresolved' (finished, only uncertain labels)
 */
export function binProgress(task, clips) {
  const counts = { yes: 0, no: 0, uncertain: 0, unlabeled: 0 };
  clips.forEach(clip => {
    const label = clip[task.annotation_column];
    if (label === 'yes' || label === 'no' || label === 'uncertain') counts[label]++;
    else counts.unlabeled++;
  });
  if (clips.length === 0) return { counts, complete: true, state: 'none' };

  const { positives, negatives } = task.stopping;
  const complete = counts.unlabeled === 0
    || (positives !== null && counts.yes >= positives)
    || (negatives !== null && counts.no >= negatives);
  if (!complete) return { counts, complete, state: 'open' };
  const state = counts.yes > 0 ? 'present' : counts.uncertain > 0 ? 'unresolved' : 'absent';
  return { counts, complete, state };
}

/** A site bin's name for display: tasks stratified by audio file have full file paths as sites. */
export function siteName(task, site) {
  return task.stratification.site && task.stratification.site.column === 'file' ? site.split(/[\\/]/).pop() : site;
}

export const STATE_LABEL = {
  present: 'Present',
  absent: 'Absent',
  none: 'No detections',
  open: 'In review',
  unresolved: 'Needs expert',
};

/** Plain-language description of the stopping rule, for the bin header. */
export function describeStopping(stopping) {
  const parts = [];
  if (stopping.positives !== null) parts.push(`${stopping.positives} yes`);
  if (stopping.negatives !== null) parts.push(`${stopping.negatives} no`);
  return parts.length ? `Stops after ${parts.join(' or ')}, or when every clip is reviewed` : 'Review every clip';
}
