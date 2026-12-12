/** Backend calls of the Project page (see backend/project_api.py). */
import { getBackendUrl } from './backendConfig';
import { readSpectrogramSettings } from './reviewSettings';

const CLIP_IMAGE_WIDTH = 600;
const CLIP_IMAGE_HEIGHT = 240;

async function request(path, body) {
  const backendUrl = await getBackendUrl();
  const response = await fetch(`${backendUrl}${path}`, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
  return data;
}

export const fetchDashboard = (userId) => request(`/project/dashboard?user_id=${encodeURIComponent(userId)}`);

/** {threshold, species: [...]}: per detected class, where it was detected and confirmed. */
export const fetchSpeciesSummary = (threshold) => request(`/project/species?threshold=${threshold}`);

/** Score histogram by label, weekly counts and best clips of one class. */
export const fetchSpeciesDetail = (className, threshold) =>
  request(`/project/species/detail?${new URLSearchParams({ class_name: className, threshold })}`);

/** {summaries: [{name, clips, min, median, p99, max}]}: score distribution per class, within the filters. */
export const fetchScoreSummary = (classes, deployments, startDate, endDate) =>
  request('/project/scores/summary', { classes, deployments, start_date: startDate, end_date: endDate });

/** {clips, sites, dates, bins, clips_per_bin: {min, median, max}}: a dry run of creating a task from `spec`. */
export const previewTask = (spec) => request('/project/tasks/preview', { spec });

/** {name, n_clips, settings}: the rules a task was created with. */
export const fetchTaskSettings = (taskPath) => request('/project/tasks/settings', { task_path: taskPath });

export const saveDescription = (description) => request('/project/description', { description });

/** Spectrogram image and WAV (both base64) of a clip, drawn with the Review tab's spectrogram settings. */
export async function fetchClip(filePath, startTime, endTime) {
  const settings = readSpectrogramSettings();
  const params = new URLSearchParams({
    file_path: filePath,
    start_time: startTime,
    end_time: endTime,
    spec_window_size: settings.spec_window_size,
    spectrogram_colormap: settings.spectrogram_colormap,
    dB_range: JSON.stringify(settings.dB_range),
    resize_images: true,
    image_width: CLIP_IMAGE_WIDTH,
    image_height: CLIP_IMAGE_HEIGHT,
  });
  return request(`/clip?${params}`);
}

/** {columns, n_rows, n_files, first_file} of an annotation CSV, for mapping its columns. */
/** Write annotations and comments to a CSV the Import view reads back; taskPath null = the whole project. */
export const exportAnnotations = (outputPath, taskPath) => request('/project/annotations/export', { output_path: outputPath, task_path: taskPath });
export const fetchDetectionHistorySummary = (taskPath) => request('/project/detection-history/summary', { task_path: taskPath });
export const exportDetectionHistory = (taskPath, outputDir, species) => request('/project/detection-history/export', { task_path: taskPath, output_dir: outputDir, species });
/** Change a task's displayed name (its task id stays) / delete the task (its annotations stay). */
export const renameTask = (taskPath, name) => request('/project/tasks/rename', { task_path: taskPath, name });
export const removeTask = (taskPath) => request('/project/tasks/remove', { task_path: taskPath });
export const describeAnnotationTable = (path) => request('/project/annotations/import-table/columns', { labels_path: path });

/** What a score / detection / annotation source holds: {source_kind, source_path, layout, class_column} -> counts (backend/score_import.py describe_source). */
export const describeScoreSource = (source) => request('/project/scores/import/describe', source);

/** Specs are described in backend/label_import.py (annotations) and backend/score_import.py (scores, detections). */
export const previewAnnotationImport = (spec) => request('/project/annotations/import-table/preview', spec);
export const importAnnotationTable = (spec) => request('/project/annotations/import-table', spec);
export const previewScoreImport = (spec) => request('/project/scores/import/preview', spec);
export const importScoreTable = (spec) => request('/project/scores/import', spec);

/** {columns: [{name, type, editable}], rows: [{id, values}]}: the deployments as a table. */
export const fetchDeploymentTable = () => request('/project/deployment-table');

/** Save edited cells: changes = [{id, values: {column: value or null}}]. Returns {updated}. */
export const saveDeploymentChanges = (changes) => request('/project/deployments/update', { changes });

/** Write the deployments' name, coordinates and other attributes to a CSV that Import -> Site metadata reads back. */
export const exportDeploymentTable = (outputPath) => request('/project/deployments/export', { output_path: outputPath });
