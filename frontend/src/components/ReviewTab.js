import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { Divider, Drawer, IconButton, ListSubheader, Menu, MenuItem, Tooltip } from '@mui/material';
import {
  BarChart as BarChartIcon,
  Cancel as CancelIcon,
  CheckCircle as CheckCircleIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  DarkMode as DarkModeIcon,
  Edit as EditIcon,
  FastForward as FastForwardIcon,
  FilterAlt as FilterAltIcon,
  FolderOpen as FolderOpenIcon,
  Comment as CommentIcon,
  HelpOutline as HelpOutlineIcon,
  InfoOutlined as InfoOutlinedIcon,
  Keyboard as KeyboardIcon,
  LightMode as LightModeIcon,
  PauseCircle as PauseCircleIcon,
  PlayCircle as PlayCircleIcon,
  RestartAlt as RestartAltIcon,
  Save as SaveIcon,
  SaveAs as SaveAsIcon,
  Settings as SettingsIcon,
  Sync as SyncIcon,
  SyncDisabled as SyncDisabledIcon,
  Layers as LayersIcon,
  Undo as UndoIcon,
  Close as CloseIcon,
  CenterFocusStrong as FocusViewIcon,
  SkipPrevious as SkipPreviousIcon,
  SkipNext as SkipNextIcon,
} from '@mui/icons-material';
import AnnotationCard from './AnnotationCard';
import XenoCantoPanel from './XenoCantoPanel';
import ScoreHistogram from './ScoreHistogram';
import { useHttpAudioLoader, HttpServerStatus } from './HttpAudioLoader';
import SpeciesPanel, { SpeciesShot, summarizeStates } from './review/SpeciesPanel';
import GroupMatrix from './review/GroupMatrix';
import BinHeader from './review/BinHeader';
import ReviewSettingsPanel from './review/ReviewSettingsPanel';
import ReviewFilterPanel, { EMPTY_SORT } from './review/ReviewFilterPanel';
import ShortcutsHelp from './review/ShortcutsHelp';
import AnnotationColumnDialog from './review/AnnotationColumnDialog';
import './review/review.css';
import { parseReviewTask, validateReviewSet, buildBins, binKey, binProgress, siteName, STATE_LABEL } from '../utils/reviewTask';
import {
  DEFAULT_REVIEW_SETTINGS, pickRenderSettings, readSpectrogramSettings, REVIEW_SETTINGS_KEY as SETTINGS_KEY, VISUALIZATION_KEY,
} from '../utils/reviewSettings';
import { useAnnotationStore } from '../hooks/useAnnotationStore';
import { useProjectAnnotationStore } from '../hooks/useProjectAnnotationStore';
import TaskFocus from './soundscape/TaskFocus';
import { getUserId } from '../utils/userId';
import { useProjectContext } from '../hooks/useProject';
import { selectCSVFiles, selectFolder, selectJSONFiles, saveFile, writeFile, readFile } from '../utils/fileOperations';
import { isLocalMode } from '../utils/mode';
import { useDarkMode } from '../hooks/useDarkMode';
import { useBackendUrl } from '../hooks/useBackendUrl';
import taskManager from '../utils/TaskManager';
import { dirname, basename, isAbsolute, join } from 'pathe';

const NO_AXIS = [''];
const EMPTY_SHOWN = { ids: [], key: '', data: new Map() };
const UNDO_TOAST_MS = 5000; // the bin-completed toast offers Undo, so it stays longer than other toasts
const MAX_CACHED_CLIPS = 100; // rendered clips (spectrogram + audio) kept for instant revisits

const decodeSpectrogram = (result) => {
  const image = new Image();
  image.src = `data:image/png;base64,${result.spectrogram_base64}`;
  return image.decode().catch((err) => console.warn('Spectrogram decode failed:', err));
};

// Tauri throws string errors; Error objects have .message. Normalize to a readable string.
function getErrorMessage(err) {
  const raw = (err instanceof Error ? err.message : String(err)) || 'Unknown error';
  const lower = raw.toLowerCase();
  if (lower.includes('permission denied') || lower.includes('access is denied') || lower.includes('operation not permitted')) {
    return 'Permission denied: you do not have write access to the selected location. Choose a different directory.';
  }
  return raw;
}

function loadStoredSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY));
    if (stored) {
      const known = Object.fromEntries(Object.entries(stored).filter(([key]) => key in DEFAULT_REVIEW_SETTINGS));
      return { ...DEFAULT_REVIEW_SETTINGS, ...known };
    }
  } catch (e) {
    console.warn('Failed to read saved review settings:', e);
  }
  return DEFAULT_REVIEW_SETTINGS;
}

const isTypingTarget = (target) => target.tagName === 'TEXTAREA'
  || (target.tagName === 'INPUT' && ['text', 'number', 'search'].includes(target.type))
  || target.isContentEditable;

// goTo's `index` for the last clip of the bin or page that is opening
const LAST_CLIP = -1;
const NO_IDS = [];

function ReviewTab({ drawerOpen = false, isActive = true, taskRequest = null, onPackageChange }) {
  const backendUrl = useBackendUrl();
  const { darkMode, toggle: toggleDarkMode } = useDarkMode();
  const httpLoader = useHttpAudioLoader(backendUrl);
  const { project, classNames } = useProjectContext();
  const { displayName } = classNames;

  const [settings, setSettings] = useState(loadStoredSettings);
  const [task, setTask] = useState(null); // validated review task, or null when a plain CSV is open
  const [packageTask, setPackageTask] = useState(false); // the task is an exported package: annotations are saved to its CSV, not the project database
  const [groupView, setGroupView] = useState(true); // false: ignore the task's bins and page through every clip
  const grouped = task !== null && groupView;
  const hasSpecies = task !== null && task.stratification.species !== null;
  const [speciesCollapsed, setSpeciesCollapsed] = useState(() => localStorage.getItem('review_species_collapsed') === 'true');
  const [headerCollapsed, setHeaderCollapsed] = useState(() => localStorage.getItem('review_header_collapsed') === 'true');
  const toggleHeaderCollapsed = () => setHeaderCollapsed(prev => { localStorage.setItem('review_header_collapsed', String(!prev)); return !prev; });
  const toggleSpeciesCollapsed = () => setSpeciesCollapsed(prev => { localStorage.setItem('review_species_collapsed', String(!prev)); return !prev; });
  const annotationColumn = task ? task.annotation_column : settings.annotation_column;
  // A project annotation task is stored in the project database; a plain CSV or an exported task package is stored in its file
  const csvStore = useAnnotationStore({ annotationColumn });
  const dbStore = useProjectAnnotationStore({ annotationColumn, taskId: task ? task.task_id : null });
  const usesDb = task !== null && !packageTask;
  const store = usesDb ? dbStore : csvStore;

  // Focus view: the clip on the spectrogram of its recording (components/soundscape/TaskFocus.js)
  const [focusView, setFocusView] = useState(false);
  const focusFlushRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (dbStore.writeError) setError(dbStore.writeError); }, [dbStore.writeError]);
  const [toast, setToast] = useState('');
  const [rootAudioPath, setRootAudioPath] = useState('');
  const [csvColumns, setCsvColumns] = useState([]);
  const [columnDialog, setColumnDialog] = useState(null); // {path, headers} while choosing the annotation column
  const [headshotUrls, setHeadshotUrls] = useState({});

  // View position: a bin of the task (species / site / date), and a page of the clips of that bin (all clips of a plain CSV or an unstratified task)
  const [sel, setSel] = useState({ species: '', site: '', date: '' });
  const [page, setPage] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedIdx, setSelectedIdx] = useState(new Set([0]));
  const [isModifierHeld, setIsModifierHeld] = useState(false);

  const [filtersApplied, setFiltersApplied] = useState(null); // Set of visible clip ids, or null for no filter
  const [sort, setSort] = useState(EMPTY_SORT);

  // The clips on screen. It only changes once the next view's spectrograms are loaded and decoded,
  // so moving between bins/pages never shows placeholders or half-drawn cards.
  const [shown, setShown] = useState(EMPTY_SHOWN);
  const [serverInitializing, setServerInitializing] = useState(false);
  const [autoSaveEnabled, setAutoSaveEnabled] = useState(true);

  const [panels, setPanels] = useState({ settings: false, filter: false, help: false, histogram: false, xc: false });
  const [openMenuAnchor, setOpenMenuAnchor] = useState(null);
  const openButtonRef = useRef(null);
  const setPanel = (name, open) => setPanels(prev => ({ ...prev, [name]: open }));

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const clipsRef = useRef(store.clips);
  clipsRef.current = store.clips;
  const clipByIdRef = useRef(store.clipById);
  clipByIdRef.current = store.clipById;
  const serverInitializedRef = useRef(false);
  const loadSeq = useRef(0);
  const activeAudioRef = useRef(null);
  const autoplayNext = useRef(false);
  const pendingActiveRef = useRef(null);
  const requestedSpeciesRef = useRef(null); // species to start on after the requested task loads
  const toastTimer = useRef(null);

  const showToast = useCallback((message, durationMs = 2200) => {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), durationMs);
  }, []);

  // ---------------------------------------------------------------- settings persistence
  const changeSettings = useCallback((next) => {
    const previous = settingsRef.current;
    const perPage = previous.grid_rows * previous.grid_columns;
    const nextPerPage = next.grid_rows * next.grid_columns;
    if (perPage !== nextPerPage && clipsRef.current.length > 0) {
      // Keep the active clip in view when the page size changes
      const absolute = page * perPage + activeIndex;
      pendingActiveRef.current = absolute % nextPerPage;
      setPage(Math.floor(absolute / nextPerPage));
    }
    setSettings(next);
  }, [page, activeIndex]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    try {
      const existing = JSON.parse(localStorage.getItem(VISUALIZATION_KEY)) || {};
      localStorage.setItem(VISUALIZATION_KEY, JSON.stringify({ ...existing, ...pickRenderSettings(settings) }));
    } catch (e) {
      console.warn('Could not update shared visualization settings:', e);
    }
  }, [settings]);

  // The Soundscape tab shares the spectrogram settings: pick up changes made there
  useEffect(() => {
    if (!isActive) return;
    const shared = readSpectrogramSettings();
    setSettings(prev => (Object.entries(shared).every(([key, value]) => JSON.stringify(prev[key]) === JSON.stringify(value))
      ? prev : { ...prev, ...shared }));
  }, [isActive]);

  // Spectrogram colormap follows dark/light mode unless the user picked a custom one
  useEffect(() => {
    const lightDefault = 'paper_forest', darkDefault = 'ember';
    setSettings(prev => {
      const opposite = darkMode ? lightDefault : darkDefault;
      return prev.spectrogram_colormap === opposite ? { ...prev, spectrogram_colormap: darkMode ? darkDefault : lightDefault } : prev;
    });
  }, [darkMode]);

  const saveSettingsToFile = async () => {
    try {
      const filePath = await saveFile('review_settings.json');
      if (filePath) await writeFile(filePath, JSON.stringify({ view_settings: settings }, null, 2));
    } catch (err) {
      setError('Failed to save settings: ' + getErrorMessage(err));
    }
  };

  const loadSettingsFromFile = async () => {
    try {
      const files = await selectJSONFiles();
      if (!files || files.length === 0) return;
      const parsed = JSON.parse(await readFile(files[0]));
      if (!parsed.view_settings || typeof parsed.view_settings !== 'object') {
        throw new Error('Not a settings file: expected a "view_settings" object.');
      }
      const known = Object.fromEntries(Object.entries(parsed.view_settings).filter(([key]) => key in DEFAULT_REVIEW_SETTINGS));
      changeSettings({ ...DEFAULT_REVIEW_SETTINGS, ...known });
    } catch (err) {
      setError('Failed to load settings: ' + err.message);
    }
  };

  // ---------------------------------------------------------------- opening a task or CSV
  const fetchReviewSet = async (csvPath, column) => {
    const response = await fetch(`${backendUrl}/review/load-task`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv_path: csvPath, annotation_column: column }),
    });
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
    return data;
  };

  const resetView = () => {
    setSel({ species: '', site: '', date: '' });
    setPage(0);
    setActiveIndex(0);
    setSelectedIdx(new Set([0]));
    setFiltersApplied(null);
    setSort(EMPTY_SORT);
    setShown(EMPTY_SHOWN);
    setHeadshotUrls({});
  };

  // `packageDir`: the folder of an exported task package, whose clips are relative to it and whose annotations.csv is the save target
  const adoptReviewSet = (data, csvPath, nextTask, packageDir = null) => {
    resetView();
    setTask(nextTask);
    setPackageTask(packageDir !== null);
    if (packageDir === null) onPackageChange(null);
    setRootAudioPath(packageDir ?? (nextTask ? '' : dirname(csvPath))); // project task clips have absolute paths
    setCsvColumns(data.columns);
    if (data.duration !== null && data.duration !== undefined && !Number.isNaN(data.duration)) {
      setSettings(prev => ({ ...prev, clip_duration: data.duration }));
    }
    if (nextTask && packageDir === null) dbStore.load(data.clips, csvPath);
    else csvStore.load(data.clips, csvPath, packageDir && join(packageDir, 'annotations.csv'));
  };

  const fetchHeadshots = async (names) => {
    try {
      const response = await fetch(`${backendUrl}/species/headshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP error ${response.status}`);
      setHeadshotUrls(Object.fromEntries(
        Object.entries(data.headshots).filter(([, file]) => file).map(([name, file]) => [name, `${backendUrl}/species/headshot/${file}`])
      ));
    } catch (err) {
      console.warn('Species headshots unavailable:', err);
    }
  };

  const describeLoadError = (err, what) => (err.message && err.message.includes('Failed to fetch')
    ? 'The backend Python server is not available. It may still be starting (try again in a minute), or Dipper is not launching correctly on this computer.'
    : `Failed to load ${what}: ${err.message}`);

  // Opening another set replaces the current one: save pending edits first, or ask before discarding them
  const settleUnsavedChanges = async () => {
    if (!store.dirty) return true;
    if (autoSaveEnabled) {
      try {
        return await store.save();
      } catch (err) {
        setError('Save failed: ' + getErrorMessage(err));
        return false;
      }
    }
    return window.confirm('Discard unsaved annotation changes?');
  };

  const loadTask = async (taskPath) => {
    if (!(await settleUnsavedChanges())) return;
    const userId = getUserId();
    if (!userId) {
      setError('Set your user ID in the Project tab before opening an annotation task: it is recorded with each annotation you make.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${backendUrl}/project/tasks/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_path: taskPath, user_id: userId }),
      });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
      const parsed = parseReviewTask(data.task, taskPath);
      validateReviewSet(parsed, data.clips);
      adoptReviewSet({ clips: data.clips, columns: Object.keys(data.clips[0]), duration: data.duration }, taskPath, parsed);
      fetchHeadshots([...new Set(data.clips.map(clip => String(clip[parsed.stratification.species.column])))]);
    } catch (err) {
      setError(describeLoadError(err, 'annotation task'));
    } finally {
      setLoading(false);
    }
  };

  // An exported task package (its task.json): needs no project and no user id, annotations go to the package's annotations.csv
  const loadPackage = async (taskPath) => {
    if (!(await settleUnsavedChanges())) return;
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${backendUrl}/package/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_path: taskPath }),
      });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
      const parsed = parseReviewTask(data.task, taskPath);
      validateReviewSet(parsed, data.clips);
      adoptReviewSet({ clips: data.clips, columns: Object.keys(data.clips[0]), duration: data.duration }, taskPath, parsed, dirname(taskPath));
      onPackageChange(data.task.export);
      fetchHeadshots([...new Set(data.clips.map(clip => String(clip[parsed.stratification.species.column])))]);
    } catch (err) {
      setError(describeLoadError(err, 'task package'));
    } finally {
      setLoading(false);
    }
  };

  // Open the task requested from another tab (the Project tab's task list)
  useEffect(() => {
    if (!taskRequest || !backendUrl) return;
    requestedSpeciesRef.current = taskRequest.species;
    loadTask(taskRequest.path);
  }, [taskRequest, backendUrl]);

  const loadCsv = async (csvPath, column) => {
    if (!(await settleUnsavedChanges())) return;
    setLoading(true);
    setError('');
    try {
      const data = await fetchReviewSet(csvPath, column);
      adoptReviewSet(data, csvPath, null);
      setSettings(prev => ({ ...prev, annotation_column: column }));
    } catch (err) {
      setError(describeLoadError(err, 'annotation CSV'));
    } finally {
      setLoading(false);
    }
  };

  // The open project's annotation tasks, offered next to the file-picker options
  const [projectTasks, setProjectTasks] = useState([]);
  const projectFolder = project ? project.folder : null;
  const userId = getUserId();
  // A queued job (e.g. annotation task creation) can finish while this tab is already showing
  const [jobsFinished, setJobsFinished] = useState(0);
  useEffect(() => taskManager.addListener(event => {
    if (event === 'taskCompleted') setJobsFinished(n => n + 1);
  }), []);
  useEffect(() => {
    if (!projectFolder || !userId || !backendUrl || !isActive) {
      setProjectTasks([]);
      return;
    }
    let cancelled = false;
    fetch(`${backendUrl}/project/tasks?user_id=${encodeURIComponent(userId)}`)
      .then(async response => {
        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
        if (!cancelled) setProjectTasks(data.tasks);
      })
      .catch(err => { if (!cancelled) setError(`Could not list the project's annotation tasks: ${err.message}`); });
    return () => { cancelled = true; };
  }, [projectFolder, userId, backendUrl, isActive, task, jobsFinished]);

  const openTask = async () => {
    try {
      const files = await selectJSONFiles();
      if (files && files.length > 0) await loadTask(files[0]);
    } catch (err) {
      if (err.message) setError('Failed to select file: ' + err.message);
    }
  };

  const openPackage = async () => {
    try {
      const files = await selectJSONFiles();
      if (files && files.length > 0) await loadPackage(files[0]);
    } catch (err) {
      if (err.message) setError('Failed to select file: ' + err.message);
    }
  };

  const openCsv = async () => {
    try {
      const files = await selectCSVFiles();
      if (!files || files.length === 0) return;
      const headers = (await readFile(files[0])).split('\n')[0].split(',').map(h => h.trim().replace(/"/g, ''));
      setColumnDialog({ path: files[0], headers });
    } catch (err) {
      if (err.message) setError('Failed to select file: ' + err.message);
    }
  };

  const closeReviewSet = () => {
    store.close();
    setTask(null);
    setPackageTask(false);
    onPackageChange(null);
    setError('');
    resetView();
    setCsvColumns([]);
    setRootAudioPath('');
  };

  const applySort = (next) => {
    // A random order is fixed when applied so clips don't move while being reviewed (Fisher-Yates)
    const order = store.clips.map(clip => clip.id);
    if (next.random) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    }
    setSort({ ...next, order: next.random ? order : null });
    setPage(0);
  };

  const handleSelectRootAudioPath = async () => {
    try {
      const folder = await selectFolder();
      if (folder) setRootAudioPath(folder);
    } catch (err) {
      console.error('Failed to select root audio folder:', err);
    }
  };

  const createColumn = (name) => {
    store.addColumn(name);
    setCsvColumns(prev => [...prev, name]);
    changeSettings({ ...settings, annotation_column: name });
  };

  // ---------------------------------------------------------------- views: bins (task), each paged like a plain CSV
  // Bins and sort order are snapshots taken when a set is loaded or filtered, so clips
  // keep their place while their labels change.
  const visibleClips = useCallback(
    () => (filtersApplied ? clipsRef.current.filter(clip => filtersApplied.has(clip.id)) : clipsRef.current),
    [filtersApplied],
  );

  const binning = useMemo(
    () => (task ? buildBins(task, visibleClips()) : null),
    [task, store.loadVersion, visibleClips],
  );

  const plainOrder = useMemo(() => {
    if (grouped) return [];
    // Species still apply when bins are off: only the selected species' clips are paged through
    const speciesColumn = hasSpecies ? task.stratification.species.column : null;
    const base = visibleClips().filter(clip => speciesColumn === null || String(clip[speciesColumn] ?? '') === sel.species);
    if (sort.random) {
      const position = new Map(sort.order.map((id, i) => [id, i]));
      base.sort((a, b) => position.get(a.id) - position.get(b.id));
    } else if (!sort.column && task && task.sort === 'score_desc') {
      // Without an explicit sort, follow the task's ordering
      const score = (clip) => { const v = parseFloat(clip[task.score_column]); return Number.isNaN(v) ? -Infinity : v; };
      base.sort((a, b) => score(b) - score(a));
    } else if (sort.column) {
      const sign = sort.direction === 'asc' ? 1 : -1;
      base.sort((a, b) => {
        const va = parseFloat(a[sort.column]), vb = parseFloat(b[sort.column]);
        if (!Number.isNaN(va) && !Number.isNaN(vb)) return sign * (va - vb);
        return sign * String(a[sort.column] ?? '').localeCompare(String(b[sort.column] ?? ''));
      });
    }
    return base.map(clip => clip.id);
  }, [grouped, task, hasSpecies, sel.species, store.loadVersion, visibleClips, sort]);

  const itemsPerPage = settings.grid_rows * settings.grid_columns;
  const currentBin = task && binning ? binning.bins.get(binKey(sel)) || null : null;
  // Every clip of the view (the current bin, or all clips when unstratified), of which one page is on screen
  const binIds = grouped ? (currentBin ? currentBin.clipIds : NO_IDS) : plainOrder;
  const totalPages = Math.max(1, Math.ceil(binIds.length / itemsPerPage));
  const navKey = `${binKey(sel)}|${page}|${itemsPerPage}`;

  const viewIds = useMemo(
    () => binIds.slice(page * itemsPerPage, (page + 1) * itemsPerPage),
    [binIds, page, itemsPerPage],
  );
  const binClips = useMemo(
    () => binIds.map(id => store.clipById.get(id)).filter(Boolean),
    [binIds, store.clipById],
  );
  // The clips currently displayed (the target view, once it has loaded)
  const viewClips = useMemo(
    () => shown.ids.map(id => store.clipById.get(id)).filter(Boolean),
    [shown.ids, store.clipById],
  );
  const viewIdsKey = viewIds.join(',');
  const transitioning = shown.key !== viewIdsKey;
  const viewIdsRef = useRef(viewIds);
  viewIdsRef.current = viewIds;

  // Progress of every bin, recomputed as labels change
  const progressByKey = useMemo(() => {
    const map = new Map();
    if (task && binning) {
      binning.bins.forEach((bin, key) => {
        map.set(key, binProgress(task, bin.clipIds.map(id => store.clipById.get(id)).filter(Boolean)));
      });
    }
    return map;
  }, [task, binning, store.clipById]);

  const sites = binning ? binning.sites : NO_AXIS;
  const dates = binning ? binning.dates : NO_AXIS;
  // Species needing work (a bin still in review, or one with only uncertain labels) come first.
  // The list is re-sorted only when a species moves between "needs work" and "done", not on every
  // label, so rows stay put while a species is being worked through.
  const pendingSpecies = useMemo(() => {
    if (!binning) return '';
    return binning.species.filter(species => sites.some(site => dates.some(date => {
      const state = progressByKey.get(binKey({ species, site, date }))?.state;
      return state === 'open' || state === 'unresolved';
    }))).join('\u0001');
  }, [binning, sites, dates, progressByKey]);
  const speciesList = useMemo(() => {
    if (!binning) return NO_AXIS;
    const pending = new Set(pendingSpecies.split('\u0001'));
    return [...binning.species.filter(species => pending.has(species)), ...binning.species.filter(species => !pending.has(species))];
  }, [binning, pendingSpecies]);
  const stateAt = useCallback(
    (species, site, date) => progressByKey.get(binKey({ species, site, date }))?.state ?? 'none',
    [progressByKey],
  );
  const cellAt = useCallback((species, site, date) => {
    const progress = progressByKey.get(binKey({ species, site, date }));
    if (!progress) return { state: 'none', text: '' };
    const total = progress.counts.yes + progress.counts.no + progress.counts.uncertain + progress.counts.unlabeled;
    const mark = { present: '✓ ', absent: '✕ ', unresolved: '? ', open: '', none: '' }[progress.state];
    return { state: progress.state, text: `${mark}${total - progress.counts.unlabeled}/${total}` };
  }, [progressByKey]);
  const speciesSummaries = useMemo(() => Object.fromEntries(speciesList.map(species => (
    [species, summarizeStates(sites.flatMap(site => dates.map(date => stateAt(species, site, date))))]
  ))), [speciesList, sites, dates, stateAt]);

  // Bins of a species in review order: all dates of a site, then the next site
  const cellsOf = useCallback((species) => sites.flatMap(site => dates
    .filter(date => progressByKey.has(binKey({ species, site, date })))
    .map(date => ({ species, site, date }))), [sites, dates, progressByKey]);

  const firstOpenSelection = useCallback(() => {
    for (const species of speciesList) {
      const cells = cellsOf(species);
      const open = cells.find(cell => stateAt(cell.species, cell.site, cell.date) === 'open');
      if (open) return open;
    }
    return cellsOf(speciesList[0])[0] || null;
  }, [speciesList, cellsOf, stateAt]);

  // Pick a starting bin whenever the current one doesn't exist (new task, or the filter removed it)
  useEffect(() => {
    if (!task || !binning || binning.bins.has(binKey(sel))) return;
    const requested = requestedSpeciesRef.current;
    requestedSpeciesRef.current = null;
    const cells = requested ? cellsOf(requested) : [];
    const start = cells.find(cell => stateAt(cell.species, cell.site, cell.date) === 'open') || cells[0] || firstOpenSelection();
    if (start) { setSel(start); setPage(0); }
  }, [task, binning]);

  // Keep the page in range when filtering shrinks the set
  useEffect(() => {
    if (page > totalPages - 1) setPage(totalPages - 1);
  }, [page, totalPages]);

  // A new bin/page appeared on screen: reset the active clip (unless a navigation asked for a specific one)
  useEffect(() => {
    const pending = pendingActiveRef.current ?? 0;
    const index = pending === LAST_CLIP ? Math.max(0, shown.ids.length - 1) : pending;
    pendingActiveRef.current = null;
    setActiveIndex(index);
    setSelectedIdx(new Set([index]));
  }, [shown.key]);

  // `selection`: the bin to open (default: the current one); `toPage`: its page; `index`: the active clip on that page
  const goTo = useCallback(({ selection = null, toPage = 0, index = 0 }) => {
    const changes = (selection !== null && binKey(selection) !== binKey(sel)) || toPage !== page;
    if (changes) pendingActiveRef.current = index;
    else { setActiveIndex(index); setSelectedIdx(new Set([index])); }
    if (selection) setSel(selection);
    setPage(toPage);
  }, [sel, page]);

  const lastPageOf = useCallback(
    (cell) => Math.max(0, Math.ceil(binning.bins.get(binKey(cell)).clipIds.length / itemsPerPage) - 1),
    [binning, itemsPerPage],
  );

  // The bin `delta` away (its first page): {selection}, or null at the end. Without stratification the
  // "bins" are the pages. `acrossSpecies` continues into the next species' bins, as the focus view goes
  // through every clip of the task.
  const binTarget = useCallback((delta, acrossSpecies = false) => {
    if (!grouped) {
      return page + delta >= 0 && page + delta < totalPages ? { toPage: page + delta } : null;
    }
    const cells = cellsOf(sel.species);
    const at = cells.findIndex(cell => binKey(cell) === binKey(sel));
    if (cells[at + delta]) return { selection: cells[at + delta] };
    if (!acrossSpecies) return null;
    const other = cellsOf(speciesList[speciesList.indexOf(sel.species) + delta]);
    const target = delta > 0 ? other[0] : other[other.length - 1];
    return target ? { selection: target } : null;
  }, [grouped, cellsOf, sel, page, totalPages, speciesList]);

  // The page `delta` away: within the bin, else the first page of the next bin or the last page of the previous one
  const pageTarget = useCallback((delta, acrossSpecies = false) => {
    if (page + delta >= 0 && page + delta < totalPages) return { toPage: page + delta };
    if (!grouped) return null;
    const target = binTarget(delta, acrossSpecies);
    return target ? { ...target, toPage: delta > 0 ? 0 : lastPageOf(target.selection) } : null;
  }, [grouped, page, totalPages, binTarget, lastPageOf]);

  // Previous / next bin (its first page); only with stratification
  const navigateBin = useCallback((delta) => {
    if (!grouped) return;
    const target = binTarget(delta);
    if (target) goTo(target);
  }, [grouped, binTarget, goTo]);

  const navigatePage = useCallback((delta) => {
    const target = pageTarget(delta);
    if (target) goTo(target);
  }, [pageTarget, goTo]);

  const navigateSpecies = useCallback((delta) => {
    const at = speciesList.indexOf(sel.species);
    const next = speciesList[at + delta];
    if (next === undefined) return;
    if (!grouped) {
      setPage(0);
      setSel(prev => ({ ...prev, species: next }));
      return;
    }
    const cells = cellsOf(next);
    const open = cells.find(cell => stateAt(cell.species, cell.site, cell.date) === 'open');
    const target = open || cells[0];
    if (target) goTo({ selection: target });
  }, [grouped, speciesList, sel, cellsOf, stateAt, goTo]);

  // Next unfinished bin after the current one: this species first, then the others; wraps around
  const nextOpenBin = useCallback(() => {
    const at = speciesList.indexOf(sel.species);
    const here = cellsOf(sel.species);
    const hereAt = here.findIndex(cell => binKey(cell) === binKey(sel));
    const ordered = [
      ...here.slice(hereAt + 1),
      ...speciesList.slice(at + 1).flatMap(cellsOf),
      ...speciesList.slice(0, at).flatMap(cellsOf),
      ...here.slice(0, Math.max(hereAt, 0)),
    ];
    return ordered.find(cell => stateAt(cell.species, cell.site, cell.date) === 'open') || null;
  }, [speciesList, sel, cellsOf, stateAt]);

  const jumpToNextOpenBin = useCallback(() => {
    if (!grouped) {
      navigatePage(1);
      return true;
    }
    const target = nextOpenBin();
    if (target) goTo({ selection: target });
    return target !== null;
  }, [grouped, nextOpenBin, navigatePage, goTo]);

  // ---------------------------------------------------------------- spectrogram loading
  const resolveAudioPath = (clip) => (rootAudioPath && !isAbsolute(clip.file) ? join(rootAudioPath, clip.file) : clip.file);

  const renderKey = JSON.stringify(pickRenderSettings(settings));
  // Rendered clips are only valid for one set of render settings, audio folder and loaded set
  const cacheRef = useRef({ scope: '', epoch: 0, map: new Map() });
  const cacheScope = `${renderKey}|${rootAudioPath}|${store.loadVersion}`;
  if (cacheRef.current.scope !== cacheScope) {
    cacheRef.current = { scope: cacheScope, epoch: cacheRef.current.epoch + 1, map: new Map() };
  }

  // Fetch (and decode) whichever of these clips are not cached yet
  const fetchMissing = useCallback(async (ids) => {
    const cache = cacheRef.current;
    const missing = ids.filter(id => !cache.map.has(id));
    if (missing.length === 0) return [];
    const current = settingsRef.current;
    const toLoad = missing.map(id => {
      const clip = clipByIdRef.current.get(id);
      return {
        file_path: resolveAudioPath(clip),
        start_time: clip.start_time,
        end_time: clip.end_time ?? clip.start_time + current.clip_duration,
        clip_id: clip.id,
      };
    });
    const results = await httpLoader.loadClipsBatch(toLoad, pickRenderSettings(current));
    const rendered = results.filter(result => result.spectrogram_base64);
    await Promise.all(rendered.map(decodeSpectrogram));
    if (cache.epoch === cacheRef.current.epoch) { // settings didn't change while loading
      rendered.forEach(result => { cache.map.delete(result.clip_id); cache.map.set(result.clip_id, result); });
      while (cache.map.size > MAX_CACHED_CLIPS) cache.map.delete(cache.map.keys().next().value);
    }
    return results.map(result => ({ ...result, file_path: result.file_path || toLoad.find(c => c.clip_id === result.clip_id)?.file_path }));
  }, [httpLoader.loadClipsBatch, rootAudioPath]);

  const reportFailures = (results) => {
    const failed = results.filter(result => !result.spectrogram_base64);
    if (failed.length === 0) return;
    const first = failed[0];
    const message = (first.error || '').toLowerCase();
    if (message.includes('no such file') || message.includes('error opening') || message.includes('not found')) {
      setError(`Audio file not found: ${first.file_path}\nRoot audio folder: ${rootAudioPath || '(not set)'}\n\nSet the audio root in Review settings > General; it is prepended to relative paths in the "file" column.`);
    } else {
      setError(`Could not render ${first.file_path}${first.error ? `: ${first.error}` : ''}\n\nCheck that start_time and end_time are seconds relative to the start of each audio file.`);
    }
  };

  // The score histogram covers the active species only (all clips when the task has no species axis)
  const histogramClips = useMemo(() => {
    if (!hasSpecies) return store.clips;
    const speciesColumn = task.stratification.species.column;
    return store.clips.filter(clip => String(clip[speciesColumn] ?? '') === sel.species);
  }, [store.clips, hasSpecies, task, sel.species]);

  // Rendered clips for the score-histogram sampler (shares the cache with the main view)
  const renderClipsForPopup = useCallback(async (ids) => {
    await fetchMissing(ids);
    const cache = cacheRef.current.map;
    return new Map(ids.filter(id => cache.has(id)).map(id => [id, cache.get(id)]));
  }, [fetchMissing]);

  // Pages the reviewer is most likely to open next, as clip id lists
  const neighborIds = useRef(null);
  neighborIds.current = () => {
    const idsAt = (target) => {
      const key = target.selection ? binKey(target.selection) : binKey(sel);
      const ids = grouped ? binning.bins.get(key).clipIds : plainOrder;
      const at = target.toPage ?? 0;
      return ids.slice(at * itemsPerPage, (at + 1) * itemsPerPage);
    };
    const targets = [pageTarget(1), pageTarget(-1)];
    if (grouped) targets.push(nextOpenBin());
    return targets.filter(target => target !== null).map(idsAt);
  };

  const loadView = useCallback(async (ids) => {
    const seq = ++loadSeq.current;
    if (ids.length === 0) {
      setShown(EMPTY_SHOWN);
      return;
    }
    try {
      if (!serverInitializedRef.current) setServerInitializing(true);
      const results = await fetchMissing(ids);
      serverInitializedRef.current = true;
      setServerInitializing(false);
      if (seq !== loadSeq.current) return; // a newer request superseded this one
      reportFailures(results);
      const cache = cacheRef.current.map;
      setShown({ ids, key: ids.join(','), data: new Map(ids.filter(id => cache.has(id)).map(id => [id, cache.get(id)])) });
      // Warm the cache for the neighbors so the next move is instant
      for (const neighbor of neighborIds.current()) {
        if (seq !== loadSeq.current) break;
        await fetchMissing(neighbor).catch(err => console.warn('Prefetch failed:', err));
      }
    } catch (err) {
      console.error('Failed to load spectrograms:', err);
      serverInitializedRef.current = true;
      setServerInitializing(false);
      setError('Failed to load spectrograms: ' + err.message);
    }
  }, [fetchMissing]);

  useEffect(() => {
    if (store.clips.length > 0) loadView(viewIds);
  }, [viewIdsKey, store.loadVersion, rootAudioPath]);

  // A rendering setting changed: re-render after a pause, keeping the old images on screen until then
  const lastRenderKey = useRef(renderKey);
  useEffect(() => {
    if (renderKey === lastRenderKey.current) return undefined;
    lastRenderKey.current = renderKey;
    const timer = setTimeout(async () => {
      await httpLoader.clearCache();
      if (clipsRef.current.length > 0) loadView(viewIdsRef.current);
    }, 400);
    return () => clearTimeout(timer);
  }, [renderKey]);

  // ---------------------------------------------------------------- annotating
  const labelOf = (clip) => clip[annotationColumn] || '';

  const annotateActive = useCallback((label) => {
    if (viewClips.length === 0) return;
    const multi = selectedIdx.size > 1;
    const targets = multi ? [...selectedIdx].map(i => viewClips[i]).filter(Boolean) : [viewClips[activeIndex]].filter(Boolean);
    if (targets.length === 0) return;
    store.setLabel(targets.map(c => c.id), label);
    if (multi) return;

    if (grouped && settings.next_bin_when_complete && currentBin) {
      const before = binProgress(task, binClips);
      const after = binProgress(task, binClips.map(c => (c.id === targets[0].id ? { ...c, [annotationColumn]: label } : c)));
      if (!before.complete && after.complete && after.state !== 'unresolved') {
        showToast(`${[displayName(currentBin.values.species), currentBin.values.site, currentBin.values.date].filter(Boolean).join(' · ')}: ${STATE_LABEL[after.state]}  (Ctrl/Cmd+Z to undo)`, UNDO_TOAST_MS);
        if (settings.autoplay_on_advance) autoplayNext.current = true;
        const target = nextOpenBin();
        if (target) goTo({ selection: target });
        return;
      }
    }
    if (settings.autoplay_on_advance) autoplayNext.current = true;
    if (activeIndex < viewClips.length - 1) {
      setActiveIndex(activeIndex + 1);
      setSelectedIdx(new Set([activeIndex + 1]));
    } else if (page < totalPages - 1) {
      goTo({ toPage: page + 1 });
    }
  }, [viewClips, binClips, selectedIdx, activeIndex, store, task, grouped, settings.next_bin_when_complete, settings.autoplay_on_advance, currentBin, annotationColumn, nextOpenBin, goTo, page, totalPages, showToast]);

  const bulkLabel = useCallback((label) => {
    // Yes/no/uncertain only touch unlabeled clips; reset clears everything on the page
    const targets = label === '' ? viewClips : viewClips.filter(clip => labelOf(clip) === '');
    store.setLabel(targets.map(c => c.id), label);
  }, [viewClips, store, annotationColumn]);

  const focusClip = useCallback((id) => {
    if (grouped) {
      for (const bin of binning.bins.values()) {
        const at = bin.clipIds.indexOf(id);
        if (at !== -1) { goTo({ selection: bin.values, toPage: Math.floor(at / itemsPerPage), index: at % itemsPerPage }); return; }
      }
    } else {
      const at = plainOrder.indexOf(id);
      if (at !== -1) goTo({ toPage: Math.floor(at / itemsPerPage), index: at % itemsPerPage });
    }
  }, [grouped, binning, plainOrder, itemsPerPage, goTo]);

  const toggleGrouping = useCallback(() => {
    setPage(0);
    if (!groupView && binning && !binning.bins.has(binKey(sel))) {
      // Back to bins: the species may have changed while ungrouped, so land on one of its bins
      const cells = cellsOf(sel.species);
      const target = cells.find(cell => stateAt(cell.species, cell.site, cell.date) === 'open') || cells[0];
      if (target) setSel(target);
    }
    setGroupView(prev => !prev);
  }, [groupView, binning, sel, cellsOf, stateAt]);

  const handleUndo = useCallback(() => {
    const ids = store.undo();
    if (ids) { focusClip(ids[0]); showToast('Undone'); }
  }, [store, focusClip, showToast]);

  const handleCardClick = useCallback((index, event) => {
    const isMac = navigator.userAgent.includes('Mac');
    if (isMac ? event.metaKey : event.ctrlKey) {
      setSelectedIdx(prev => {
        const next = new Set(prev);
        if (next.has(index) && next.size > 1) next.delete(index); else next.add(index);
        return next;
      });
    } else if (event.shiftKey) {
      const range = new Set();
      for (let i = Math.min(activeIndex, index); i <= Math.max(activeIndex, index); i++) range.add(i);
      setSelectedIdx(range);
    } else {
      setActiveIndex(index);
      setSelectedIdx(new Set([index]));
    }
  }, [activeIndex]);

  // ---------------------------------------------------------------- focus view
  const focusAvailable = usesDb && viewClips.length > 0;
  const enterFocus = useCallback(async () => {
    await dbStore.flush(); // the focus view reads the annotations from the database
    setFocusView(true);
  }, [dbStore.flush]);
  const exitFocus = useCallback(() => setFocusView(false), []);
  // The focus view keeps one undo history per recording; when it is empty, Undo continues with the
  // grid store's history (which also holds the focus view's label changes): revert the label, then
  // show that clip, whose recording is loaded from the database after the write.
  const focusUndoPrevious = useCallback(async () => {
    const ids = dbStore.undo();
    if (!ids) return false;
    await dbStore.flush();
    focusClip(ids[0]);
    return true;
  }, [dbStore, focusClip]);

  // Opening a clip from the score histogram: go to its bin, then enter the focus view once that bin
  // is loaded and the clip is the active one.
  const [focusTargetId, setFocusTargetId] = useState(null);
  const openClipInFocus = useCallback((id) => {
    setPanel('histogram', false);
    focusClip(id);
    setFocusTargetId(id);
  }, [focusClip]);
  useEffect(() => {
    if (focusTargetId === null) return;
    if (!focusAvailable) { setFocusTargetId(null); return; }
    if (shown.ids[activeIndex] === focusTargetId) {
      setFocusTargetId(null);
      enterFocus();
    }
  }, [focusTargetId, focusAvailable, shown, activeIndex, enterFocus]);
  useEffect(() => { if (!usesDb) setFocusView(false); }, [usesDb]);

  // Run `move` once the focus view's edits of the current recording are written, when the move leaves it
  const afterWrites = (leaves, move) => {
    if (leaves && focusFlushRef.current) focusFlushRef.current().then(move); else move();
  };
  // Previous / next clip of the task, continuing into the neighboring bin; false at the end of the task
  const focusStep = (dir, unreviewedOnly) => {
    let i = activeIndex + dir;
    while (unreviewedOnly && i >= 0 && i < viewClips.length && labelOf(viewClips[i]) !== '') i += dir;
    if (i >= 0 && i < viewClips.length) {
      afterWrites(viewClips[i].recording_id !== viewClips[activeIndex].recording_id, () => { setActiveIndex(i); setSelectedIdx(new Set([i])); });
      return true;
    }
    const target = pageTarget(dir, true);
    if (!target) return false;
    afterWrites(true, () => goTo({ ...target, index: dir > 0 ? 0 : LAST_CLIP }));
    return true;
  };
  const focusStepBin = (dir) => {
    const target = binTarget(dir);
    if (!target) return false;
    afterWrites(true, () => goTo(target));
    return true;
  };

  // Autoplay after advancing: wait until the next clip's audio has loaded
  useEffect(() => {
    if (!autoplayNext.current || !activeAudioRef.current) return undefined;
    const timer = setTimeout(() => {
      if (activeAudioRef.current?.play) {
        activeAudioRef.current.play();
        autoplayNext.current = false;
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [activeIndex, shown]);

  useEffect(() => {
    document.querySelector('.rv-card-active')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, shown.key]);

  // ---------------------------------------------------------------- saving
  const guardedSave = useCallback(async (action) => {
    try {
      await action();
    } catch (err) {
      setError('Save failed: ' + getErrorMessage(err));
    }
  }, []);

  // Persist when the reviewer moves to another bin or page
  useEffect(() => {
    if (autoSaveEnabled) guardedSave(store.autosave);
  }, [navKey]);

  // The bin progress bar is the first thing to go when the toolbar runs out of room: hide it as soon as
  // the toolbar would wrap, and show it again once the width has grown by what the bar needs.
  const toolbarRef = useRef(null);
  const [progressHidden, setProgressHidden] = useState(false);
  const progressRoom = useRef({ hiddenAt: 0, needed: 0 });
  const hasProgress = store.clips.length > 0 && task !== null;
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !hasProgress) return undefined;
    const check = () => {
      const width = toolbar.clientWidth;
      if (progressHidden) {
        if (width >= progressRoom.current.hiddenAt + progressRoom.current.needed) setProgressHidden(false);
        return;
      }
      const left = toolbar.querySelector('.toolbar-left');
      const center = toolbar.querySelector('.toolbar-center');
      const right = toolbar.querySelector('.toolbar-right');
      const bar = toolbar.querySelector('.rv-tprogress');
      const row = left.offsetHeight;
      const wrapped = center.offsetHeight > row * 1.5 || right.offsetTop - left.offsetTop > row / 2;
      if (wrapped && bar) {
        progressRoom.current = { hiddenAt: width, needed: bar.offsetWidth };
        setProgressHidden(true);
      }
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [hasProgress, progressHidden]);

  // ---------------------------------------------------------------- keyboard
  const keyHandler = useRef(null);
  keyHandler.current = (event) => {
    if (!isActive || focusView) return; // the focus view has its own keys
    const isMac = navigator.userAgent.includes('Mac');
    const cmdOrCtrl = isMac ? event.metaKey : event.ctrlKey;
    const key = event.key.toLowerCase();

    if (cmdOrCtrl && key === 's') {
      event.preventDefault();
      if (store.clips.length > 0) guardedSave(store.save);
      return;
    }
    if (!settings.keyboard_shortcuts_enabled || isTypingTarget(event.target)) return;

    if (cmdOrCtrl) {
      if (key === 'o') { event.preventDefault(); setOpenMenuAnchor(openButtonRef.current); }
      else if (key === ',') { event.preventDefault(); setPanel('settings', true); }
      else if (key === 'z' && !event.shiftKey) { event.preventDefault(); handleUndo(); }
      else if (key === 'c' && event.shiftKey) { event.preventDefault(); changeSettings({ ...settings, show_comments: !settings.show_comments }); }
      else if (['=', '+', '-'].includes(event.key)) {
        event.preventDefault();
        const columns = Math.max(1, Math.min(10, settings.grid_columns + (event.key === '-' ? 1 : -1)));
        if (columns !== settings.grid_columns) changeSettings({ ...settings, grid_columns: columns });
      }
      return;
    }
    const modalOpen = Object.values(panels).some(Boolean) || columnDialog !== null || openMenuAnchor !== null;
    if (event.altKey || modalOpen || store.clips.length === 0) return;

    if (event.key === '?') { setPanel('help', true); return; }
    if (event.key === 'Escape') {
      if (event.defaultPrevented) return; // the focus view just used it to come back here
      if (selectedIdx.size > 1) setSelectedIdx(new Set([activeIndex]));
      else if (focusAvailable) enterFocus();
      return;
    }
    const clipLevel = event.key.length === 1 && 'asdfjk'.includes(key);
    if (transitioning && clipLevel) return; // the new bin's clips are still loading
    if (event.key === ' ') { event.preventDefault(); activeAudioRef.current?.togglePlayPause(); return; }

    const labels = { a: 'yes', s: 'no', d: 'uncertain', f: '' };
    if (key in labels) {
      event.preventDefault();
      if (event.shiftKey) bulkLabel(labels[key]); else annotateActive(labels[key]);
      return;
    }
    if (key === 'j' || key === 'k') {
      event.preventDefault();
      const next = Math.max(0, Math.min(viewClips.length - 1, activeIndex + (key === 'k' ? 1 : -1)));
      setActiveIndex(next);
      setSelectedIdx(new Set([next]));
    } else if (key === 'u' || key === 'i') {
      event.preventDefault();
      if (event.shiftKey && hasSpecies) navigateSpecies(key === 'i' ? 1 : -1); else navigatePage(key === 'i' ? 1 : -1);
    } else if ((key === 'o' || key === 'p') && grouped) {
      event.preventDefault();
      navigateBin(key === 'p' ? 1 : -1);
    } else if (key === 'g' && task) {
      event.preventDefault();
      toggleGrouping();
    } else if (key === 'n') {
      event.preventDefault();
      jumpToNextOpenBin();
    }
  };
  useEffect(() => {
    const onKeyDown = (event) => keyHandler.current(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const isMac = navigator.userAgent.includes('Mac');
    const down = (e) => { if (e.shiftKey || (isMac ? e.metaKey : e.ctrlKey)) setIsModifierHeld(true); };
    const up = (e) => { if (!e.shiftKey && !e.metaKey && !e.ctrlKey) setIsModifierHeld(false); };
    const blur = () => setIsModifierHeld(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  // ---------------------------------------------------------------- rendering
  const hasData = store.clips.length > 0;
  const overall = Object.values(speciesSummaries).reduce((acc, summary) => {
    Object.keys(acc).forEach(key => { acc[key] += summary[key]; });
    return acc;
  }, { present: 0, absent: 0, none: 0, open: 0, unresolved: 0, total: 0, complete: 0 });
  const isMultiSelect = selectedIdx.size > 1;
  const gridStyle = task
    ? { '--cols': settings.grid_columns }
    : { '--rows': Math.max(1, Math.ceil(viewClips.length / settings.grid_columns)), '--cols': settings.grid_columns };
  const annotatedCount = store.clips.filter(clip => labelOf(clip) !== '').length;
  const unlabeledOnView = viewClips.filter(clip => labelOf(clip) === '').length;
  const curProgress = currentBin ? progressByKey.get(binKey(sel)) : null;
  const rankIn = (clip) => {
    const at = binIds.indexOf(clip.id);
    return grouped && at !== -1 ? at + 1 : null;
  };
  const scoreOf = (clip) => {
    if (!task || task.sort !== 'score_desc') return null;
    const v = parseFloat(clip[task.score_column]);
    return Number.isNaN(v) ? null : v;
  };

  const renderCards = () => viewClips.map((clip, index) => {
    const data = shown.data.get(clip.id) || {};
    const isActiveClip = index === activeIndex;
    return (
      <div key={clip.id} className={isActiveClip ? 'rv-card-active' : undefined} style={{ display: 'flex' }}>
        <AnnotationCard
          clipData={{ ...clip, spectrogram_base64: data.spectrogram_base64, audio_base64: data.audio_base64, frequency_range: data.frequency_range, time_range: data.time_range }}
          annotationColumn={annotationColumn}
          rank={settings.show_score ? rankIn(clip) : null}
          placeholderAspect={settings.resize_images ? `${settings.image_width} / ${settings.image_height}` : undefined}
          score={settings.show_score ? scoreOf(clip) : null}
          referenceFrequency={settings.show_reference_frequency ? settings.reference_frequency : null}
          referenceLineLight={settings.reference_line_light}
          showComments={settings.show_comments}
          showFileName={settings.show_file_name}
          showBinaryControls={settings.show_binary_controls}
          isActive={isActiveClip}
          isSelected={selectedIdx.has(index)}
          isMultiSelect={isMultiSelect}
          onAnnotationChange={(label) => {
            if (isMultiSelect) store.setLabel([...selectedIdx].map(i => viewClips[i]?.id).filter(id => id !== undefined), label || '');
            else store.setLabel([clip.id], label || '');
          }}
          onCommentChange={(comment) => store.setComment(clip.id, comment)}
          onCommentCommit={() => store.commitComment(clip.id)}
          onCardClick={(event) => handleCardClick(index, event)}
          onPlayPause={isActiveClip && !isMultiSelect ? (controls) => { activeAudioRef.current = controls; } : undefined}
          audioRootPath={rootAudioPath}
          isDesktop={isLocalMode()}
        />
      </div>
    );
  });

  const toolbarButton = (title, onClick, icon, { active = false, disabled = false } = {}) => (
    <button className={`toolbar-btn ${active ? 'active' : ''}`} onClick={onClick} title={title} disabled={disabled}>{icon}</button>
  );

  const errorBanner = error && (
    <div className="error-message">
      <span style={{ flex: 1, whiteSpace: 'pre-wrap' }}>{error}</span>
      <button onClick={() => setError('')} title="Dismiss error" style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: '0 0 0 8px', fontSize: '1.2rem', lineHeight: 1, flexShrink: 0 }}>×</button>
    </div>
  );

  if (focusView && focusAvailable) {
    const at = Math.min(activeIndex, viewClips.length - 1);
    const count = (label) => binClips.filter(clip => labelOf(clip) === label).length;
    return (
      <TaskFocus
        task={{ path: task.taskPath, id: task.task_id }}
        clip={viewClips[at]}
        position={page * itemsPerPage + at}
        total={binClips.length}
        progress={{ yes: count('yes'), no: count('no'), uncertain: count('uncertain'), total: binClips.length }}
        binLabel={grouped ? [sel.species && displayName(sel.species), sel.site, sel.date].filter(Boolean).join(' · ') : 'All clips'}
        step={focusStep}
        stepBin={focusStepBin}
        canStepBin={(dir) => binTarget(dir) !== null}
        exit={exitFocus}
        onSync={dbStore.applyExternal}
        undoPrevious={focusUndoPrevious}
        flushRef={focusFlushRef}
        userId={userId}
        projectClasses={project.class_labels}
        spec={{ windowSize: settings.spec_window_size, dbRange: settings.dB_range, colormap: settings.spectrogram_colormap }}
        setSpec={(next) => changeSettings({ ...settings, spec_window_size: next.windowSize, dB_range: next.dbRange, spectrogram_colormap: next.colormap })}
        isActive={isActive}
      />
    );
  }

  return (
    <div className="review-tab-layout rv-root">
      {serverInitializing && (
        <div className="loading-overlay">
          <div className="loading-content">
            <p>Initializing audio processing server...</p>
            <p style={{ fontSize: '0.9em', color: '#666', marginTop: 8 }}>This may take a few seconds on first load while Python libraries are loaded.</p>
          </div>
        </div>
      )}

      {/* Settings drawer */}
      <Drawer
        anchor="right" open={panels.settings} onClose={() => setPanel('settings', false)} variant="temporary"
        sx={{ '& .MuiDrawer-paper': { width: 440, boxSizing: 'border-box', fontFamily: 'var(--app-font)' } }}
      >
        <div className="drawer-header">
          <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 600 }}>Review settings</h3>
          <IconButton onClick={() => setPanel('settings', false)}><CloseIcon /></IconButton>
        </div>
        <div className="drawer-content">
          <ReviewSettingsPanel
            classNames={classNames} settings={settings} onChange={changeSettings} taskMode={grouped} hasTask={task !== null} csvColumns={csvColumns}
            audioRoot={rootAudioPath} onAudioRootChange={setRootAudioPath} onBrowseAudioRoot={handleSelectRootAudioPath} audioRootApplies={!usesDb}
            onCreateColumn={createColumn} onSaveSettings={saveSettingsToFile} onLoadSettings={loadSettingsFromFile}
            onReset={changeSettings}
          />
          <HttpServerStatus serverUrl={backendUrl} onClearCache={httpLoader.clearCache} onGetStats={httpLoader.getServerStats} />
        </div>
      </Drawer>

      {/* Filter drawer (kept mounted so pending filter choices survive closing it) */}
      <Drawer
        anchor="right" open={panels.filter} onClose={() => setPanel('filter', false)} variant="temporary" ModalProps={{ keepMounted: true }}
        sx={{ '& .MuiDrawer-paper': { width: 400, boxSizing: 'border-box', fontFamily: 'var(--app-font)' } }}
      >
        <div className="drawer-header">
          <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 600 }}>{grouped ? 'Filter clips' : 'Filter and sort clips'}</h3>
          <IconButton onClick={() => setPanel('filter', false)}><CloseIcon /></IconButton>
        </div>
        <div className="drawer-content">
          <ReviewFilterPanel
            clips={store.clips} annotationColumn={annotationColumn} taskMode={grouped}
            visibleCount={filtersApplied ? filtersApplied.size : store.clips.length} filterActive={filtersApplied !== null}
            onApplyFilters={(ids) => { setFiltersApplied(ids); setPage(0); }}
            onClearFilters={() => { setFiltersApplied(null); setPage(0); }}
            sort={sort} onApplySort={applySort}
          />
        </div>
      </Drawer>

      <XenoCantoPanel open={panels.xc} onClose={() => setPanel('xc', false)} />
      <ScoreHistogram
        open={panels.histogram} onClose={() => setPanel('histogram', false)}
        clips={histogramClips} dataKey={`${store.loadVersion}:${hasSpecies ? sel.species : ''}`} annotationColumn={annotationColumn}
        scoreColumn={task?.score_column || 'score'}
        renderClips={renderClipsForPopup} onLabel={store.setLabel}
        onOpenFocus={focusAvailable ? openClipInFocus : undefined}
        cardProps={{
          referenceFrequency: settings.show_reference_frequency ? settings.reference_frequency : null,
          referenceLineLight: settings.reference_line_light,
          placeholderAspect: settings.resize_images ? `${settings.image_width} / ${settings.image_height}` : undefined,
          audioRootPath: rootAudioPath,
          isDesktop: isLocalMode(),
        }}
      />
      <ShortcutsHelp open={panels.help} onClose={() => setPanel('help', false)} taskMode={grouped} hasTask={task !== null} />
      {columnDialog && (
        <AnnotationColumnDialog
          headers={columnDialog.headers}
          onCancel={() => setColumnDialog(null)}
          onConfirm={(column) => { const { path } = columnDialog; setColumnDialog(null); loadCsv(path, column); }}
        />
      )}
      <Menu anchorEl={openMenuAnchor} open={Boolean(openMenuAnchor)} onClose={() => setOpenMenuAnchor(null)}>
        <MenuItem onClick={() => { setOpenMenuAnchor(null); openTask(); }}>Open annotation task…</MenuItem>
        <MenuItem onClick={() => { setOpenMenuAnchor(null); openPackage(); }}>Open exported task package…</MenuItem>
        <MenuItem onClick={() => { setOpenMenuAnchor(null); openCsv(); }}>Open annotation CSV…</MenuItem>
        {projectTasks.length > 0 && <Divider />}
        {projectTasks.length > 0 && <ListSubheader disableSticky>Project annotation tasks</ListSubheader>}
        {projectTasks.map(t => (
          <MenuItem key={t.task_id} onClick={() => { setOpenMenuAnchor(null); loadTask(t.path); }}>{t.name}</MenuItem>
        ))}
        {hasData && <Divider />}
        {hasData && <MenuItem onClick={() => { setOpenMenuAnchor(null); closeReviewSet(); }}>Close review set</MenuItem>}
      </Menu>

      <div className="review-main-content">
        <div className="review-toolbar" ref={toolbarRef}>
          <div className="toolbar-left">
            <button ref={openButtonRef} className="toolbar-btn" onClick={(e) => setOpenMenuAnchor(e.currentTarget)} title="Open (Ctrl/Cmd+O)" disabled={loading}>
              <FolderOpenIcon fontSize="small" />
            </button>
            {!usesDb && toolbarButton(store.savePath ? `Save to ${basename(store.savePath)} (Ctrl/Cmd+S)` : 'Save (Ctrl/Cmd+S)', () => guardedSave(store.save), <SaveIcon fontSize="small" />, { disabled: !hasData })}
            {!usesDb && toolbarButton('Save as…', () => guardedSave(store.saveAs), <SaveAsIcon fontSize="small" />, { disabled: !hasData })}
            {!usesDb && toolbarButton(`Auto-save ${autoSaveEnabled ? 'ON' : 'OFF'}: saves when you move to another ${grouped ? 'bin' : 'page'}`, () => setAutoSaveEnabled(!autoSaveEnabled),
              autoSaveEnabled ? <SyncIcon fontSize="small" /> : <SyncDisabledIcon fontSize="small" />, { active: autoSaveEnabled, disabled: !hasData })}
            {hasData && !usesDb && (
              <div className="save-status-indicator">
                <span className="save-status-icon" title={store.dirty ? 'Unsaved changes' : 'All changes saved'}>
                  {store.dirty ? <EditIcon fontSize="small" className="unsaved" /> : <CheckCircleIcon fontSize="small" className="saved" />}
                </span>
                {store.dirty && <span className="unsaved-label">Unsaved changes</span>}
                <Tooltip
                  arrow
                  title={`Annotations are being saved to ${store.savePath ? basename(store.savePath) : 'a CSV file'}, not to a project database. They do not appear in the project's progress or exports until the CSV is imported into the project.`}
                >
                  <span className="csv-mode-alert" tabIndex={0} aria-label="Annotations are saved to a CSV file, not the project database">
                    <InfoOutlinedIcon fontSize="small" />
                  </span>
                </Tooltip>
              </div>
            )}
          </div>

          <div className="toolbar-center">
            {hasData && (
              <>
                {toolbarButton('Undo (Ctrl/Cmd+Z)', handleUndo, <UndoIcon fontSize="small" />, { disabled: !store.canUndo })}
                {usesDb && toolbarButton('Focus view: the active clip on its recording\'s spectrogram among all detections (Esc)', enterFocus, <FocusViewIcon fontSize="small" />, { disabled: !focusAvailable })}
                <div className="toolbar-bulk-controls">
                  {[['yes', 'Yes', <CheckCircleIcon fontSize="small" />, 'A'],
                    ['no', 'No', <CancelIcon fontSize="small" />, 'S'],
                    ['uncertain', 'Uncertain', <HelpOutlineIcon fontSize="small" />, 'D']].map(([label, name, icon, key]) => (
                    <button key={label} className={`toolbar-btn bulk-btn bulk-${label}`} onClick={() => bulkLabel(label)}
                      title={`Mark ${unlabeledOnView} unlabeled clip${unlabeledOnView !== 1 ? 's' : ''} on this page as ${name} (Shift+${key})`}>{icon}</button>
                  ))}
                  <button className="toolbar-btn bulk-btn" onClick={() => bulkLabel('')}
                    title={`Reset all ${viewClips.length} clips on this page (Shift+F)`}><RestartAltIcon fontSize="small" /></button>
                </div>
                {task && toolbarButton(groupView ? 'Stratified by site and date: click to page through all clips (G)' : 'Showing all clips: click to stratify into bins (G)', toggleGrouping, <LayersIcon fontSize="small" />, { active: groupView })}
                {toolbarButton('Show comment boxes (Ctrl/Cmd+Shift+C)', () => changeSettings({ ...settings, show_comments: !settings.show_comments }), <CommentIcon fontSize="small" />, { active: settings.show_comments })}
                {toolbarButton(`Autoplay ${settings.autoplay_on_advance ? 'ON' : 'OFF'}: play the next clip after labeling`, () => changeSettings({ ...settings, autoplay_on_advance: !settings.autoplay_on_advance }),
                  settings.autoplay_on_advance ? <PlayCircleIcon fontSize="small" /> : <PauseCircleIcon fontSize="small" />, { active: settings.autoplay_on_advance })}
                <div className="page-navigation">
                  {grouped && toolbarButton('Previous bin (O)', () => navigateBin(-1), <SkipPreviousIcon fontSize="small" />, { disabled: binTarget(-1) === null })}
                  {toolbarButton(grouped ? 'Previous page, or the last page of the previous bin (U)' : 'Previous page (U)', () => navigatePage(-1), <ChevronLeftIcon fontSize="small" />, { disabled: pageTarget(-1) === null })}
                  <span style={{ fontSize: '0.85rem' }}>Page {page + 1} of {totalPages}</span>
                  {toolbarButton(grouped ? 'Next page, or the first page of the next bin (I)' : 'Next page (I)', () => navigatePage(1), <ChevronRightIcon fontSize="small" />, { disabled: pageTarget(1) === null })}
                  {grouped && toolbarButton('Next bin (P)', () => navigateBin(1), <SkipNextIcon fontSize="small" />, { disabled: binTarget(1) === null })}
                  {grouped && toolbarButton('Next unfinished bin (N)', jumpToNextOpenBin, <FastForwardIcon fontSize="small" />)}
                </div>
              </>
            )}
          </div>

          <div className="toolbar-right">
            {hasData && task && !progressHidden && (
              <div className="rv-tprogress" title={`${overall.complete} of ${overall.total} bins resolved`}>
                <div className="rv-sbar">{['present', 'absent', 'none', 'unresolved'].map(k => <i key={k} className={k} style={{ width: `${(overall[k] / overall.total) * 100}%` }} />)}</div>
                <span>{overall.complete}/{overall.total} bins</span>
              </div>
            )}
            {hasData && toolbarButton('Score histogram', () => setPanel('histogram', true), <BarChartIcon fontSize="small" />)}
            {hasData && toolbarButton('Filter and sort', () => setPanel('filter', true), <FilterAltIcon fontSize="small" />, { active: filtersApplied !== null })}
            {toolbarButton('Keyboard shortcuts (?)', () => setPanel('help', true), <KeyboardIcon fontSize="small" />)}
            {toolbarButton(darkMode ? 'Switch to light mode' : 'Switch to dark mode', toggleDarkMode, darkMode ? <LightModeIcon fontSize="small" /> : <DarkModeIcon fontSize="small" />)}
            <button onClick={() => setPanel('xc', true)} className="toolbar-btn" title="Xeno-Canto reference"><img src="/assets/xc_logo.svg" alt="XC" style={{ width: 18, height: 18, borderRadius: 3 }} /></button>
            {toolbarButton('Settings (Ctrl/Cmd+,)', () => setPanel('settings', true), <SettingsIcon fontSize="small" />)}
          </div>
        </div>

        {errorBanner}

        <div className={`review-content ${hasData ? (task ? 'rv-task' : 'grid-mode') : 'placeholder-mode'}`}>
          {!hasData && !loading && !error && (
            <div className="placeholder-container">
              <div className="placeholder-content">
                <div className="placeholder-actions">
                  <button onClick={openTask} className="primary-button load-csv-button">Open annotation task…</button>
                  <button onClick={openCsv} className="secondary-button load-csv-button" style={{ marginLeft: 12 }}>Open annotation CSV…</button>
                  {projectTasks.length > 0 && (
                    <div style={{ marginTop: 16 }}>
                      <div style={{ marginBottom: 6, fontWeight: 600 }}>Project annotation tasks</div>
                      {projectTasks.map(t => (
                        <button key={t.task_id} onClick={() => loadTask(t.path)} className="secondary-button load-csv-button" style={{ margin: '0 8px 8px 0' }}>{t.name}</button>
                      ))}
                    </div>
                  )}
                  <p className="load-button-help"><small>An annotation task (created in the Annotation Tasks tab, or opened from the Project tab) defines the species, site and date bins and when each bin is finished; annotations are saved to the project database as you make them. A plain CSV opens as pages of clips with filtering and sorting.</small></p>
                </div>
                <div className="format-section" style={{ marginTop: 20 }}>
                  <p><strong>Annotation CSV columns:</strong> file, start_time, end_time (optional), plus any metadata. Annotations are yes / no / uncertain in one column.</p>
                </div>
              </div>
            </div>
          )}

          {hasData && task && (
            <div className={`rv-body${hasSpecies ? '' : ' no-species'}`}>
              {hasSpecies && (
                <SpeciesPanel species={speciesList} summaries={speciesSummaries} selected={sel.species} headshotUrls={headshotUrls}
                  collapsed={speciesCollapsed} onToggleCollapsed={toggleSpeciesCollapsed}
                  onSelect={(species) => navigateSpecies(speciesList.indexOf(species) - speciesList.indexOf(sel.species))} />
              )}
              <main className="rv-main">
                {grouped ? (
                  currentBin && curProgress ? (
                    <>
                      <BinHeader task={task} bin={currentBin} progress={curProgress} speciesSummary={speciesSummaries[sel.species]} headshotUrl={headshotUrls[sel.species]}
                        collapsed={headerCollapsed} onToggleCollapsed={toggleHeaderCollapsed} />
                      {!headerCollapsed && sites.length * dates.length > 1 && (
                        <GroupMatrix sites={sites} dates={dates} current={sel} siteName={site => siteName(task, site)}
                          cellAt={(site, date) => cellAt(sel.species, site, date)}
                          onSelect={(site, date) => goTo({ selection: { species: sel.species, site, date } })} />
                      )}
                      {viewClips.length === 0 && <div className="rv-empty">Loading clips…</div>}
                      <div className={`rv-grid${isModifierHeld ? ' multi-select-cursor' : ''}`} style={gridStyle}>{renderCards()}</div>
                    </>
                  ) : (
                    <div className="rv-empty">No clips match the current filter.</div>
                  )
                ) : (
                  <>
                    {hasSpecies && (
                      <div className="rv-head">
                        <SpeciesShot name={sel.species} headshotUrl={headshotUrls[sel.species]} large />
                        <div>
                          <h2>{sel.species}</h2>
                          <div className="sum">{plainOrder.length} clips · page {page + 1} of {totalPages} · all sites and dates</div>
                        </div>
                      </div>
                    )}
                    {plainOrder.length === 0 ? (
                      <div className="rv-empty">No clips match the current filter.</div>
                    ) : (
                      <>
                        {viewClips.length === 0 && <div className="rv-empty">Loading clips…</div>}
                        <div className={`rv-grid${isModifierHeld ? ' multi-select-cursor' : ''}`} style={gridStyle}>{renderCards()}</div>
                      </>
                    )}
                  </>
                )}
              </main>
            </div>
          )}

          {hasData && !task && (
            viewClips.length > 0 ? (
              <div className={`annotation-grid-container${isModifierHeld ? ' multi-select-cursor' : ''}`}>
                <div className="annotation-grid" style={gridStyle}>{renderCards()}</div>
              </div>
            ) : <div className="no-data-message"><p>No clips to display.</p></div>
          )}
        </div>
      </div>

      {toast && <div className="rv-toast">{toast}</div>}

      {hasData && (
        <div className="review-status-bar" style={{ bottom: 'var(--app-statusbar-height)', left: drawerOpen ? '240px' : '65px' }}>
          <div className="status-section">
            <span className="status-label">{grouped ? 'Bin:' : 'Page:'}</span>
            <span className="status-value">{grouped ? `${[sel.species, sel.site, sel.date].filter(Boolean).join(' · ')} · page ${page + 1} of ${totalPages}` : `${page + 1} of ${totalPages}`}</span>
          </div>
          <div className="status-section">
            <span className="status-label">{annotationColumn}:</span>
            <span className="status-value">{annotatedCount} of {store.clips.length} annotated ({Math.round((annotatedCount / store.clips.length) * 100)}%)</span>
          </div>
          {filtersApplied && (
            <div className="status-section"><span className="status-label">Filter:</span><span className="status-value">{filtersApplied.size} clips shown</span></div>
          )}
        </div>
      )}
    </div>
  );
}

export default ReviewTab;
