/**
 * The open Dipper project (see backend/project_db.py). The backend holds the open project, so
 * this hook mirrors it: it reads the current project at startup, reopens the last-used project
 * if the backend was restarted, and exposes create / open / close.
 *
 * Use through ProjectContext (provided by App) so every tab sees the same project.
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getBackendUrl } from '../utils/backendConfig';

const LAST_PROJECT_KEY = 'dipper_last_project_folder';
const RECENT_PROJECTS_KEY = 'dipper_recent_projects';
const MAX_RECENT = 8;

export const ProjectContext = createContext(null);
export const useProjectContext = () => useContext(ProjectContext);

const readStored = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
};
const writeStored = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable: the project still works, it just is not remembered
  }
};

async function postJson(path, body) {
  const backendUrl = await getBackendUrl();
  const response = await fetch(`${backendUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || data.error) {
    const error = new Error(data.error || `HTTP error ${response.status}`);
    error.data = data; // e.g. `needs_migration` of /project/open
    throw error;
  }
  return data;
}

export function useProject() {
  const [project, setProject] = useState(null); // {name, folder, model_config, class_labels} | null
  const [ready, setReady] = useState(false); // false until the startup check has finished
  const [recentProjects, setRecentProjects] = useState(() => readStored(RECENT_PROJECTS_KEY, []));

  const remember = useCallback((opened) => {
    writeStored(LAST_PROJECT_KEY, opened.folder);
    setRecentProjects(prev => {
      const next = [{ name: opened.name, folder: opened.folder }, ...prev.filter(p => p.folder !== opened.folder)].slice(0, MAX_RECENT);
      writeStored(RECENT_PROJECTS_KEY, next);
      return next;
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const backendUrl = await getBackendUrl();
        const current = await (await fetch(`${backendUrl}/project/current`)).json();
        let opened = current.project;
        const lastFolder = readStored(LAST_PROJECT_KEY, null);
        if (!opened && lastFolder) {
          try {
            opened = await postJson('/project/open', { folder: lastFolder });
          } catch (err) {
            console.warn(`Could not reopen last project ${lastFolder}:`, err.message);
          }
        }
        if (!cancelled) setProject(opened);
      } catch (err) {
        console.warn('Project status unavailable (is the backend running?):', err.message);
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const createProject = useCallback(async ({ parentFolder, name, modelConfig, classLabels }) => {
    const created = await postJson('/project/create', {
      parent_folder: parentFolder, name, model_config: modelConfig, class_labels: classLabels,
    });
    setProject(created);
    remember(created);
    return created;
  }, [remember]);

  /** Opens the project in `folder`. One made by an older Dipper is not opened: the error has
   *  `data.needs_migration` and what updating it would do (`data.steps`); see `migrateProject`. */
  const openProject = useCallback(async (folder) => {
    const opened = await postJson('/project/open', { folder });
    setProject(opened);
    remember(opened);
    return opened;
  }, [remember]);

  /** Updates the project in `folder` to the current project format and opens it. */
  const migrateProject = useCallback(async (folder) => {
    const migrated = await postJson('/project/migrate', { folder });
    setProject(migrated);
    remember(migrated);
    return migrated;
  }, [remember]);

  const closeProject = useCallback(async () => {
    await postJson('/project/close', {});
    setProject(null);
    writeStored(LAST_PROJECT_KEY, null);
  }, []);

  return { project, ready, recentProjects, createProject, openProject, migrateProject, closeProject };
}
