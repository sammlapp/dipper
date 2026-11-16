/** Backend calls of the Soundscape tab (see backend/project_api.py, "recordings"). */
import { getBackendUrl } from './backendConfig';

async function post(path, body) {
  const backendUrl = await getBackendUrl();
  const response = await fetch(`${backendUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
  return data;
}

async function getBinary(path, params) {
  const backendUrl = await getBackendUrl();
  const response = await fetch(`${backendUrl}${path}?${new URLSearchParams(params)}`);
  if (!response.ok) {
    let message = `HTTP error ${response.status}`;
    try { message = (await response.json()).error || message; } catch { /* not JSON: keep the status */ }
    throw new Error(message);
  }
  return response.arrayBuffer();
}

export const createDetections = (threshold) => post('/project/detections/create', { threshold });

export const listRecordings = ({ userId, deploymentId, offset, limit }) =>
  post('/project/recordings/list', { user_id: userId, deployment_id: deploymentId, offset, limit });

/** `taskPath`: an annotation task whose clips of the recording are marked as candidates, or null. */
export const loadRecordingEvents = (recordingId, userId, taskPath) =>
  post('/project/recordings/events', { recording_id: recordingId, user_id: userId, task_path: taskPath });

/** Create (annotation_id null) or update an annotation; resolves to its id. */
export const saveAnnotation = async (userId, recordingId, item) =>
  (await post('/project/recordings/annotation', { user_id: userId, recording_id: recordingId, item })).annotation_id;

export const deleteAnnotation = (userId, recordingId, annotationId, drawn) =>
  post('/project/recordings/annotation/delete', {
    user_id: userId, recording_id: recordingId, annotation_id: annotationId, drawn,
  });

/** `commentKey`: [class_name, start_time, end_time] of the event (see Project.recording_events). */
export const saveComment = (userId, recordingId, taskId, commentKey, comment) =>
  post('/project/comments/set', {
    user_id: userId,
    task_id: taskId,
    items: [{
      recording_id: recordingId, class_name: commentKey[0], start_time: commentKey[1], end_time: commentKey[2], comment,
    }],
  });

export const fetchSpectrogramTile = (recordingId, tile, windowSize) =>
  getBinary('/project/recordings/spectrogram', { recording_id: recordingId, tile, window_size: windowSize });

export const fetchAudioSegment = (recordingId, start, end) =>
  getBinary('/project/recordings/audio', { recording_id: recordingId, start, end });

/** class names -> headshot image URLs (only for classes that have one) */
export async function fetchHeadshotUrls(classNames) {
  const backendUrl = await getBackendUrl();
  const data = await post('/species/headshots', { names: classNames });
  return Object.fromEntries(
    Object.entries(data.headshots).filter(([, file]) => file).map(([name, file]) => [name, `${backendUrl}/species/headshot/${file}`]),
  );
}
