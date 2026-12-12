import React, { useState, useEffect } from 'react';
import { basename } from 'pathe';
import { Tabs, Tab, Box, Checkbox, Autocomplete, TextField } from '@mui/material';
import CalendarMonthIcon from '@mui/icons-material/CalendarMonth';
import HelpIcon from './HelpIcon';
import { selectFiles, selectFolder, selectTextFiles, saveFile, selectJSONFiles } from '../utils/fileOperations';
import { getBackendUrl } from '../utils/backendConfig';
import { useProjectContext } from '../hooks/useProject';
import { projectModelLabel } from '../utils/projectModel';
import { DEPLOYMENT_GROUPINGS } from '../utils/deploymentGroupings';

// Audio file extensions the backend supports (scripts/file_selection.py AUDIO_EXTENSIONS)
const AUDIO_EXTENSIONS = ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac', 'wma', 'aiff'];

// IANA time zone names for the date/time filter's pickers
const TIME_ZONES = (() => {
  const names = Intl.supportedValuesOf('timeZone');
  return names.includes('UTC') ? names : ['UTC', ...names];
})();

// Default values for the date/time filter fields. Files are filtered by the start time in their name:
// `file_timezone` is the zone those names were recorded in, `filter_timezone` the zone the ranges are in.
const DEFAULT_TIME_FILTER = {
  enabled: false,
  file_timezone: 'UTC',
  filter_timezone: 'UTC',
  use_dates: true,
  first_date: '',
  last_date: '',
  use_times: false,
  earliest_time: '',
  latest_time: '',
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isRealDate = (text) => {
  if (!ISO_DATE.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
};

// A date as three boxes, yyyy - mm - dd, whatever the user's locale, plus a calendar button: an invisible
// native date input over an icon, so the browser's own picker opens and closes (its display follows the
// locale; only its value, yyyy-mm-dd, is used).
// `value` is 'yyyy-mm-dd' text (parts may be empty or incomplete while typing); month and day are
// zero-padded when a box loses focus.
function DateFields({ value, onChange, disabled }) {
  const parts = value ? value.split('-') : ['', '', ''];
  const setPart = (index, text, length) => {
    const next = [...parts];
    next[index] = text.replace(/\D/g, '').slice(0, length);
    onChange(next.every(p => p === '') ? '' : next.join('-'));
  };
  const pad = (index) => {
    if (parts[index] === '') return;
    const next = [...parts];
    next[index] = next[index].padStart(2, '0');
    onChange(next.join('-'));
  };
  const box = (index, length, placeholder) => (
    <input
      type="text"
      inputMode="numeric"
      disabled={disabled}
      value={parts[index]}
      placeholder={placeholder}
      aria-label={placeholder}
      maxLength={length}
      onChange={(e) => setPart(index, e.target.value, length)}
      onBlur={index === 0 ? undefined : () => pad(index)}
      style={{ width: `${length + 3}ch`, textAlign: 'center' }}
    />
  );
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      {box(0, 4, 'yyyy')}-{box(1, 2, 'mm')}-{box(2, 2, 'dd')}
      <span className="date-picker-button" style={{ opacity: disabled ? 0.4 : 1 }}>
        <CalendarMonthIcon fontSize="small" />
        <input
          type="date"
          disabled={disabled}
          aria-label="Open calendar"
          value={isRealDate(value) ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      </span>
    </span>
  );
}

// A file path with the character spans that become the deployment name highlighted. A long path is cut at a
// folder boundary: the start is replaced by "…" and some context before the first highlight is kept.
const MAX_PATH_CHARS = 70;
const CONTEXT_BEFORE_HIGHLIGHT = 24;
function HighlightedPath({ path, spans }) {
  let cut = 0;
  if (path.length > MAX_PATH_CHARS) {
    const separator = path.slice(Math.max(0, spans[0][0] - CONTEXT_BEFORE_HIGHLIGHT)).search(/[/\\]/);
    if (separator !== -1) cut = Math.max(0, spans[0][0] - CONTEXT_BEFORE_HIGHLIGHT) + separator;
  }
  const pieces = cut > 0 ? ['…'] : [];
  let position = cut;
  spans.forEach(([start, end], i) => {
    pieces.push(path.slice(position, start));
    pieces.push(<mark key={i} className="deployment-name-highlight">{path.slice(start, end)}</mark>);
    position = end;
  });
  pieces.push(path.slice(position));
  return <span title={path}>{pieces}</span>;
}

// The time_filter sent to the backend (see filepath_grouping.TimeFilter) from the form's fields:
// {spec} (null when the filter is off) or {problem} (a message) when the fields are incomplete
const buildTimeFilter = (f) => {
  if (!f.enabled) return { spec: null };
  if (!f.use_dates && !f.use_times) return { problem: 'Choose a date range, a time-of-day range, or both.' };
  if (f.use_dates && !(isRealDate(f.first_date) && isRealDate(f.last_date))) {
    return { problem: 'Enter the first and last date as yyyy - mm - dd.' };
  }
  if (f.use_dates && f.first_date > f.last_date) return { problem: 'The first date is after the last date.' };
  if (f.use_times && (!f.earliest_time || !f.latest_time)) return { problem: 'Enter the earliest and latest time of day.' };
  return {
    spec: {
      file_timezone: f.file_timezone,
      filter_timezone: f.filter_timezone,
      first_date: f.use_dates ? f.first_date : null,
      last_date: f.use_dates ? f.last_date : null,
      earliest_time: f.use_times ? f.earliest_time : null,
      latest_time: f.use_times ? f.latest_time : null,
    },
  };
};

// Default values for inference form
const DEFAULT_VALUES = {
  taskName: '',
  fileSelectionMode: 'folder',
  globPatterns: '',
  fileCount: 0,
  selectedExtensions: AUDIO_EXTENSIONS,
  timeFilter: DEFAULT_TIME_FILTER,
  config: {
    files: [],
    file_globbing_patterns: [],
    file_list: '',
    overlap: 0.0,
    batch_size: null,
    worker_count: null,
    use_custom_python_env: false,
    custom_python_env_path: '',
    testing_mode_enabled: false,
    subset_size: 10,
    deployment: {
      mode: 'grouping', // 'grouping': derive from each file's path | 'single': one name for all files
      grouping: 'parent_folder',
      name: '',
    },
    // Scores are sent to the project database in batches of files; every `batches_per_commit`
    // batches they are written to disk. Not exposed in the form: inference.py requires them.
    db_write: {
      files_per_batch: 20,
      batches_per_commit: 5,
    },
  }
};

function TaskCreationForm({ onTaskCreate, onTaskCreateAndRun, mlEnvReady, onClose }) {
  const [taskName, setTaskName] = useState(DEFAULT_VALUES.taskName);
  const [settingsTab, setSettingsTab] = useState(0);
  const [fileSelectionMode, setFileSelectionMode] = useState(DEFAULT_VALUES.fileSelectionMode);
  const [globPatterns, setGlobPatterns] = useState(DEFAULT_VALUES.globPatterns);
  const [fileCount, setFileCount] = useState(DEFAULT_VALUES.fileCount);
  const [firstFile, setFirstFile] = useState('');
  const [isCountingFiles, setIsCountingFiles] = useState(false);
  const [selectedFolder, setSelectedFolder] = useState(null);

  // Extensions of the audio files to include (Advanced settings)
  const [selectedExtensions, setSelectedExtensions] = useState(DEFAULT_VALUES.selectedExtensions);

  // Date / time filter of the selected files
  const [timeFilter, setTimeFilter] = useState(DEFAULT_VALUES.timeFilter);
  const [timeFilterPreview, setTimeFilterPreview] = useState(null); // {n_files, n_selected} | {error}
  const { spec: timeFilterSpec, problem: timeFilterProblem } = buildTimeFilter(timeFilter);
  const timeFilterKey = JSON.stringify(timeFilterSpec);
  const updateTimeFilter = (changes) => setTimeFilter(prev => ({ ...prev, ...changes }));

  const [config, setConfig] = useState(DEFAULT_VALUES.config);
  const { project } = useProjectContext();
  const [deploymentPreview, setDeploymentPreview] = useState(null); // {n_deployments, first, last} | {error}

  const hasFileSelection = config.files.length > 0 || config.file_globbing_patterns.length > 0 || config.file_list.trim() !== '';

  // Show which deployments the chosen grouping would create
  useEffect(() => {
    if (config.deployment.mode !== 'grouping' || !hasFileSelection || typeof fileCount !== 'number' || fileCount === 0) {
      setDeploymentPreview(null);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const backendUrl = await getBackendUrl();
        const response = await fetch(`${backendUrl}/project/deployment-preview`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            files: config.files,
            file_globbing_patterns: config.file_globbing_patterns,
            file_list: config.file_list,
            time_filter: timeFilterSpec,
            grouping: config.deployment.grouping,
          }),
        });
        const data = await response.json();
        if (!cancelled) setDeploymentPreview(response.ok ? data : { error: data.error });
      } catch (err) {
        if (!cancelled) setDeploymentPreview({ error: err.message });
      }
    })();
    return () => { cancelled = true; };
  }, [config.deployment.mode, config.deployment.grouping, config.files, config.file_globbing_patterns, config.file_list, fileCount, hasFileSelection, timeFilterKey]);

  // Show how many of the selected files pass the date/time filter
  useEffect(() => {
    setTimeFilterPreview(null);
    if (!timeFilterSpec || !hasFileSelection || typeof fileCount !== 'number' || fileCount === 0) {
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const backendUrl = await getBackendUrl();
        const response = await fetch(`${backendUrl}/files/time-filter-preview`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            files: config.files,
            file_globbing_patterns: config.file_globbing_patterns,
            file_list: config.file_list,
            time_filter: timeFilterSpec,
          }),
        });
        const data = await response.json();
        if (!cancelled) setTimeFilterPreview(response.ok ? data : { error: data.error });
      } catch (err) {
        if (!cancelled) setTimeFilterPreview({ error: err.message });
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [timeFilterKey, config.files, config.file_globbing_patterns, config.file_list, fileCount, hasFileSelection]);

  // The filter is off, or it is complete and its preview found files
  const timeFilterReady = !timeFilter.enabled
    || (!timeFilterProblem && timeFilterPreview !== null && !timeFilterPreview.error && timeFilterPreview.n_selected > 0);

  const deploymentValid = config.deployment.mode === 'single'
    ? config.deployment.name.trim() !== ''
    : deploymentPreview !== null && !deploymentPreview.error;

  // Extensions are lowercase without the dot; changing them re-searches a selected folder
  const handleExtensionsChange = (values) => {
    const next = [...new Set(values.map(v => v.trim().toLowerCase().replace(/^\./, '')).filter(v => v !== ''))];
    setSelectedExtensions(next);
    if (fileSelectionMode === 'folder' && selectedFolder) {
      const patterns = generatePatternsForExtensions(selectedFolder, next);
      setConfig(prev => ({ ...prev, file_globbing_patterns: patterns }));
      if (patterns.length > 0) {
        countFilesFromPatterns(patterns);
      } else {
        setFileCount(0);
        setFirstFile('');
      }
    }
  };

  const generatePatternsForExtensions = (basePath, extensions) => {
    return extensions.flatMap(ext => [
      `${basePath}/**/*.${ext}`,
      `${basePath}/**/*.${ext.toUpperCase()}`
    ]);
  };

  const handleFileSelection = async () => {
    try {
      const files = await selectFiles();
      if (files && files.length > 0) {
        setConfig(prev => ({
          ...prev,
          files,
          file_globbing_patterns: [],
          file_list: ''
        }));
        setFileCount(files.length);
        setFirstFile(files[0] || '');
      }
    } catch (error) {
      console.error('Failed to select files:', error);
    }
  };

  const handleFolderSelection = async () => {
    try {
      const folder = await selectFolder();
      if (folder && selectedExtensions.length > 0) {
        setSelectedFolder(folder);
        // Create globbing patterns for selected extensions
        const patterns = generatePatternsForExtensions(folder, [...new Set(selectedExtensions)]);

        setConfig(prev => ({
          ...prev,
          files: [],
          file_globbing_patterns: patterns,
          file_list: ''
        }));

        // Count files using backend
        await countFilesFromPatterns(patterns);
      } else if (folder && selectedExtensions.length === 0) {
        console.log('Please select at least one file extension to search for.');
      }
    } catch (error) {
      console.error('Failed to select folder:', error);
    }
  };

  const handleFileListSelection = async () => {
    try {
      const files = await selectTextFiles();
      if (files && files.length > 0) {
        const filePath = files[0]; // Should be a text file (.txt or .csv)
        setConfig(prev => ({
          ...prev,
          files: [],
          file_globbing_patterns: [],
          file_list: filePath
        }));

        // Count files in the list using backend
        await countFilesFromList(filePath);
      }
    } catch (error) {
      console.error('Failed to select file list:', error);
    }
  };

  const handlePatternChange = (e) => {
    setGlobPatterns(e.target.value);
  };

  const handleFindFiles = async () => {
    const patterns = globPatterns.split('\n').filter(p => p.trim()).map(p => p.trim());
    if (patterns.length > 0) {
      setConfig(prev => ({
        ...prev,
        files: [],
        file_globbing_patterns: patterns,
        file_list: ''
      }));

      await countFilesFromPatterns(patterns);
    }
  };

  const countFilesFromPatterns = async (patterns) => {
    setIsCountingFiles(true);
    setFileCount(0);
    setFirstFile('');

    try {
      const backendUrl = await getBackendUrl();
      const response = await fetch(`${backendUrl}/files/count-glob`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          patterns
        })
      });

      const result = await response.json();
      if (result.status === 'success') {
        setFileCount(result.count);
        setFirstFile(result.first_file || '');
      } else {
        console.error('Failed to count files:', result.error);
        setFileCount(0);
        setFirstFile('');
      }
    } catch (error) {
      console.error('Failed to count files:', error);
      // Fallback: show estimated count message
      setFileCount('? (Server not available)');
      setFirstFile('');
      console.log('Cannot count files - backend not available. Files will be counted during inference.');
    } finally {
      setIsCountingFiles(false);
    }
  };

  const countFilesFromList = async (filePath) => {
    setIsCountingFiles(true);
    setFileCount(0);
    setFirstFile('');

    try {
      const backendUrl = await getBackendUrl();
      const response = await fetch(`${backendUrl}/files/count-list`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ file_path: filePath })
      });

      const result = await response.json();
      if (result.status === 'success') {
        setFileCount(result.count);
        setFirstFile(result.first_file || '');
      } else {
        console.error('Failed to count files:', result.error);
        setFileCount(0);
        setFirstFile('');
      }
    } catch (error) {
      console.error('Failed to count files:', error);
      // Fallback: show estimated count message
      setFileCount('? (Server not available)');
      setFirstFile('');
      console.log('Cannot count files - backend not available. Files will be counted during inference.');
    } finally {
      setIsCountingFiles(false);
    }
  };

  const handleCustomPythonEnvSelection = async () => {
    try {
      const folder = await selectFolder();
      if (folder) {
        setConfig(prev => ({ ...prev, custom_python_env_path: folder }));
      }
    } catch (error) {
      console.error('Failed to select Python environment folder:', error);
    }
  };

  const handleSubmit = (createAndRun = false) => {
    // Validate file selection based on mode
    const hasFiles = config.files.length > 0 ||
      config.file_globbing_patterns.length > 0 ||
      config.file_list.trim() !== '';

    if (!hasFiles) {
      console.log('Please select audio files, folder, patterns, or file list first');
      return;
    }

    if (fileCount === 0) {
      console.log('No audio files found with current selection');
      return;
    }

    // Allow proceeding if server is not available (fileCount is string)
    if (typeof fileCount === 'string') {
      const proceed = confirm('File count could not be verified (server not available). Proceed anyway?');
      if (!proceed) return;
    }

    if (!project) {
      console.log('Open or create a project first');
      return;
    }
    if (!deploymentValid) {
      console.log('Define the deployment first');
      return;
    }
    if (!timeFilterReady) {
      console.log('Complete the date/time filter first');
      return;
    }

    const { model_source, model, ribbit_settings, cwt_settings } = project.model_config;
    const taskConfig = {
      ...config,
      // Add form-level state that isn't in config object
      file_selection_mode: fileSelectionMode,
      selected_extensions: selectedExtensions,
      glob_patterns_text: globPatterns,
      time_filter: timeFilterSpec,
      time_filter_form: timeFilter,
      // The model and class list come from the project
      project_folder: project.folder,
      class_labels: project.class_labels,
      model_source,
      model,
      ribbit_settings,
      cwt_settings,
      deployment: config.deployment.mode === 'single'
        ? { mode: 'single', name: config.deployment.name.trim() }
        : { mode: 'grouping', grouping: config.deployment.grouping },
    };
    const finalTaskName = taskName.trim() || null; // Let TaskManager generate name if empty

    if (createAndRun) {
      onTaskCreateAndRun(taskConfig, finalTaskName);
    } else {
      onTaskCreate(taskConfig, finalTaskName);
    }
  };

  const resetForm = () => {
    setTaskName(DEFAULT_VALUES.taskName);
    setSettingsTab(0);
    setFileSelectionMode(DEFAULT_VALUES.fileSelectionMode);
    setGlobPatterns(DEFAULT_VALUES.globPatterns);
    setFileCount(DEFAULT_VALUES.fileCount);
    setFirstFile('');
    setSelectedExtensions([...DEFAULT_VALUES.selectedExtensions]);
    setTimeFilter(DEFAULT_VALUES.timeFilter);
    setSelectedFolder(null);
    setConfig({ ...DEFAULT_VALUES.config, deployment: { ...DEFAULT_VALUES.config.deployment }, db_write: { ...DEFAULT_VALUES.config.db_write } });
  };

  const saveInferenceConfig = async () => {
    try {
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const defaultName = `inference_config_${timestamp}.json`;
      const configPath = await saveFile(defaultName);

      if (configPath) {
        const configData = {
          task_name: taskName,
          file_selection_mode: fileSelectionMode,
          selected_extensions: selectedExtensions,
          time_filter_form: timeFilter,
          files: config.files,
          file_globbing_patterns: config.file_globbing_patterns,
          file_list: config.file_list,
          glob_patterns_text: globPatterns,
          deployment: config.deployment,
          db_write: config.db_write,
          inference_settings: {
            clip_overlap: config.overlap,
            batch_size: config.batch_size,
            num_workers: config.worker_count
          },
          python_environment: {
            use_custom: config.use_custom_python_env,
            custom_path: config.custom_python_env_path
          },
          testing_mode: {
            enabled: config.testing_mode_enabled,
            subset_size: config.testing_mode_enabled ? config.subset_size : null
          },
        };

        // Use HTTP API to save config
        const backendUrl = await getBackendUrl();
        const response = await fetch(`${backendUrl}/config/save`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            config_data: configData,
            output_path: configPath
          })
        });

        const result = await response.json();
        if (result.status === 'success') {
          console.log(`Config saved to: ${basename(configPath)}`);
        } else {
          console.error(`Failed to save config: ${result.error}`);
        }
      }
    } catch (err) {
      console.error('Failed to save config: ' + err.message);
    }
  };

  const loadInferenceConfig = async () => {
    try {
      const configFile = await selectJSONFiles();
      if (configFile && configFile.length > 0) {
        // Use HTTP API to load config
        const backendUrl = await getBackendUrl();
        const response = await fetch(`${backendUrl}/config/load`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            config_path: configFile[0]
          })
        });

        const result = await response.json();
        if (result.status === 'success') {
          const configData = result.config;
          setTaskName(configData.task_name || '');
          setFileSelectionMode(configData.file_selection_mode || DEFAULT_VALUES.fileSelectionMode);
          setGlobPatterns(configData.glob_patterns_text || '');
          setSelectedExtensions(configData.selected_extensions || DEFAULT_VALUES.selectedExtensions);
          setTimeFilter(configData.time_filter_form || DEFAULT_VALUES.timeFilter);

          setConfig(prev => ({
            ...prev,
            files: configData.files || [],
            file_globbing_patterns: configData.file_globbing_patterns || [],
            file_list: configData.file_list || '',
            deployment: configData.deployment || DEFAULT_VALUES.config.deployment,
            db_write: configData.db_write || DEFAULT_VALUES.config.db_write,
            overlap: configData.inference_settings?.clip_overlap || 0.0,
            batch_size: configData.inference_settings?.batch_size ?? null,
            worker_count: configData.inference_settings?.num_workers !== undefined ? configData.inference_settings.num_workers : null,
            use_custom_python_env: configData.python_environment?.use_custom || false,
            custom_python_env_path: configData.python_environment?.custom_path || '',
            testing_mode_enabled: configData.testing_mode?.enabled || false,
            subset_size: configData.testing_mode?.subset_size || 10,
          }));

          // Update file count based on loaded config
          if (configData.files && configData.files.length > 0) {
            setFileCount(configData.files.length);
            setFirstFile(configData.files[0] || '');
          } else if (configData.file_globbing_patterns && configData.file_globbing_patterns.length > 0) {
            await countFilesFromPatterns(configData.file_globbing_patterns);
          } else if (configData.file_list) {
            await countFilesFromList(configData.file_list);
          }

          console.log(`Config loaded from: ${basename(configFile[0])}`);
        } else {
          console.error(`Failed to load config: ${result.error}`);
        }
      }
    } catch (err) {
      console.error('Failed to load config: ' + err.message);
    }
  };

  return (
    <div className="task-creation-form inference-task-form">
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '0 0 8px' }}>
        <h3 style={{ margin: 0, whiteSpace: 'nowrap' }}>New model run</h3>
        <input
          type="text"
          value={taskName}
          onChange={(e) => setTaskName(e.target.value)}
          placeholder="Task name (optional; leave empty for an auto-generated name)"
          aria-label="Task name"
          style={{ flex: 1, minWidth: 0 }}
        />
      </div>
      {project ? (
        <p style={{ marginTop: 0, color: 'var(--medium-gray)' }}>
          Model: <strong>{projectModelLabel(project)}</strong>. Scores are added to project <strong>{project.name}</strong> ({project.class_labels.length} classes).
          To use a different model or class set, or to send outputs to a different folder, create a new project.
        </p>
      ) : (
        <div className="error-message">Open or create a project in the Project tab before running a model.</div>
      )}

      <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 2 }}>
        <Tabs
          value={settingsTab}
          onChange={(_event, newValue) => setSettingsTab(newValue)}
          variant="fullWidth"
        >
          <Tab label="Audio Files" />
          <Tab label="Advanced Settings" />
        </Tabs>
      </Box>

      <div className="task-settings-outline">
        {settingsTab === 0 && (
          <div className="form-grid inference-tab-grid">
            {/* Left column: file selection and deployment */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
            {/* File Selection Mode */}
            <div className="form-group">
              <label>Audio File Selection <HelpIcon section="inference-file-selection" /></label>
              <div className="segmented-control not-too-big">
                <button
                  type="button"
                  className={`segment ${fileSelectionMode === 'folder' ? 'active' : ''}`}
                  onClick={() => setFileSelectionMode('folder')}
                >
                  Select Folder
                </button>
                <button
                  type="button"
                  className={`segment ${fileSelectionMode === 'files' ? 'active' : ''}`}
                  onClick={() => setFileSelectionMode('files')}
                >
                  Select Files
                </button>
                <button
                  type="button"
                  className={`segment ${fileSelectionMode === 'patterns' ? 'active' : ''}`}
                  onClick={() => setFileSelectionMode('patterns')}
                >
                  Glob Patterns
                </button>
                <button
                  type="button"
                  className={`segment ${fileSelectionMode === 'filelist' ? 'active' : ''}`}
                  onClick={() => setFileSelectionMode('filelist')}
                >
                  File List
                </button>
              </div>

              {/* Dynamic file selection UI based on mode */}
              <div className="file-selection-content">
                {fileSelectionMode === 'files' && (
                  <div className="file-selection">
                    <div className="file-selection-buttons">
                      <button onClick={handleFileSelection}>
                        Select Audio Files
                      </button>
                      {config.files.length > 0 && (
                        <button
                          onClick={() => {
                            setConfig(prev => ({ ...prev, files: [] }));
                            setFileCount(0);
                            setFirstFile('');
                          }}
                          className="button-clear"
                          title="Clear selected files"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {config.files.length > 0 && (
                      <span className="file-count">
                        {config.files.length} files selected
                      </span>
                    )}
                  </div>
                )}

                {fileSelectionMode === 'folder' && (
                  <div className="file-selection">
                    <div className="file-selection-buttons">
                      <button onClick={handleFolderSelection}>
                        Select Folder (Recursive)
                      </button>
                      {config.file_globbing_patterns.length > 0 && (
                        <button
                          onClick={() => {
                            setConfig(prev => ({ ...prev, file_globbing_patterns: [] }));
                            setFileCount(0);
                            setFirstFile('');
                            setSelectedFolder(null);
                          }}
                          className="button-clear"
                          title="Clear selected folder"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {config.file_globbing_patterns.length > 0 && (
                      <span className="file-count">
                        {isCountingFiles ? 'Searching for files...' : `Searching in folder - ${fileCount} files found`}
                      </span>
                    )}
                  </div>
                )}

                {fileSelectionMode === 'patterns' && (
                  <div className="glob-patterns">
                    <small style={{ display: 'block', marginBottom: 6, color: 'var(--medium-gray)' }}>
                      One pattern per line. Every file a pattern matches is used, so include the extension in the pattern (e.g. /data/site1/**/*.wav).
                    </small>
                    <textarea
                      value={globPatterns}
                      onChange={handlePatternChange}
                      placeholder="Use * for wildcard in folder/file name and ** for all subfolders (recursive)&#10;/Users/name/data/project1/**/*.WAV&#10;/Users/name/data/project2/**/*.mp3&#10;/path/to/audio/*_103000.wav"
                      rows={4}
                      style={{ width: '100%', marginBottom: '8px' }}
                    />
                    <div className="pattern-actions">
                      <button onClick={handleFindFiles}>
                        Find Files
                      </button>
                      {config.file_globbing_patterns.length > 0 && (
                        <button
                          onClick={() => {
                            setConfig(prev => ({ ...prev, file_globbing_patterns: [] }));
                            setGlobPatterns('');
                            setFileCount(0);
                            setFirstFile('');
                          }}
                          className="button-clear"
                          title="Clear patterns and found files"
                        >
                          Clear
                        </button>
                      )}
                      {config.file_globbing_patterns.length > 0 && (
                        <span className="file-count">
                          {isCountingFiles ? 'Searching for files...' : `${fileCount} files found`}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {fileSelectionMode === 'filelist' && (
                  <div className="file-selection">
                    <div className="file-selection-buttons">
                      <button onClick={handleFileListSelection}>
                        Select Text File (One File Per Line)
                      </button>
                      {config.file_list && (
                        <button
                          onClick={() => {
                            setConfig(prev => ({ ...prev, file_list: '' }));
                            setFileCount(0);
                            setFirstFile('');
                          }}
                          className="button-clear"
                          title="Clear selected file list"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {config.file_list && (
                      <div>
                        <span className="selected-path">
                          {basename(config.file_list)}
                        </span>
                        <span className="file-count">
                          {isCountingFiles ? 'Counting files...' : `${fileCount} files listed`}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* File count display */}
                {fileCount > 0 && (
                  <div className="total-file-count">
                    Total files: <strong>{fileCount}</strong>
                    {firstFile && (
                      <div style={{ marginTop: '4px', fontSize: '0.9em', color: 'var(--medium-gray)' }}>
                        First file: {basename(firstFile)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Deployment */}
            <div className="form-group">
              <label>Deployment <HelpIcon section="inference-deployment" /></label>
              <small style={{ display: 'block', marginBottom: 6, color: 'var(--medium-gray)' }}>
                Scores are stored per deployment (e.g. a recorder at a site). Choose how each audio file is assigned to one.
              </small>
              <div className="segmented-control not-too-big">
                <button
                  type="button"
                  className={`segment ${config.deployment.mode === 'grouping' ? 'active' : ''}`}
                  onClick={() => setConfig(prev => ({ ...prev, deployment: { ...prev.deployment, mode: 'grouping' } }))}
                >
                  From file path
                </button>
                <button
                  type="button"
                  className={`segment ${config.deployment.mode === 'single' ? 'active' : ''}`}
                  onClick={() => setConfig(prev => ({ ...prev, deployment: { ...prev.deployment, mode: 'single' } }))}
                >
                  Single deployment
                </button>
              </div>
              {config.deployment.mode === 'single' ? (
                <input
                  type="text"
                  style={{ marginTop: 8 }}
                  placeholder="Deployment name for all files"
                  value={config.deployment.name}
                  onChange={(e) => setConfig(prev => ({ ...prev, deployment: { ...prev.deployment, name: e.target.value } }))}
                />
              ) : (
                <div style={{ marginTop: 8 }}>
                  <select
                    value={config.deployment.grouping}
                    onChange={(e) => setConfig(prev => ({ ...prev, deployment: { ...prev.deployment, grouping: e.target.value } }))}
                  >
                    {DEPLOYMENT_GROUPINGS.map(g => <option key={g.value} value={g.value}>{g.label}</option>)}
                  </select>
                  {deploymentPreview && !deploymentPreview.error && (
                    <div style={{ marginTop: 8, fontSize: '0.85em' }}>
                      <div style={{ color: 'var(--medium-gray)' }}>Example, first selected file:</div>
                      <code style={{ display: 'block', wordBreak: 'break-all', margin: '2px 0' }}>
                        <HighlightedPath path={deploymentPreview.example.path} spans={deploymentPreview.example.spans} />
                      </code>
                      <div>Deployment name: <strong>{deploymentPreview.example.name}</strong></div>
                    </div>
                  )}
                  <div style={{ marginTop: 6, fontSize: '0.9em' }}>
                    {deploymentPreview === null && <span style={{ color: 'var(--medium-gray)' }}>Select audio files to preview the deployments.</span>}
                    {deploymentPreview && deploymentPreview.error && <span style={{ color: 'var(--error, #f44336)' }}>{deploymentPreview.error}</span>}
                    {deploymentPreview && !deploymentPreview.error && (
                      <span>
                        <strong>{deploymentPreview.n_deployments}</strong> deployment{deploymentPreview.n_deployments === 1 ? '' : 's'}
                        {deploymentPreview.n_deployments > 1
                          ? <>: first “{deploymentPreview.first}”, last “{deploymentPreview.last}” (alphabetical)</>
                          : <>: “{deploymentPreview.first}”</>}
                        <br />
                        {deploymentPreview.n_existing} of {deploymentPreview.n_deployments} match existing deployments in this project
                        (which has {deploymentPreview.n_project_deployments}).
                        {' '}{deploymentPreview.n_deployments - deploymentPreview.n_existing} new deployment{deploymentPreview.n_deployments - deploymentPreview.n_existing === 1 ? '' : 's'} will be added.
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
            </div>

            {/* Date / time filter */}
            <div className="form-group">
              <label>
                <Checkbox
                  size="small"
                  checked={timeFilter.enabled}
                  onChange={(e) => updateTimeFilter({ enabled: e.target.checked })}
                  sx={{ p: 0.25, mr: 0.5 }}
                />
                Only files recorded in a date range or time of day <HelpIcon section="inference-time-filter" />
              </label>
              <small style={{ display: 'block', marginTop: 4, color: 'var(--medium-gray)' }}>
                Uses the recording start time in each file name. Files whose names have no timestamp cannot be filtered.
              </small>
              {timeFilter.enabled && (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                    <Autocomplete
                      size="small"
                      disableClearable
                      options={TIME_ZONES}
                      value={timeFilter.file_timezone}
                      onChange={(_e, value) => updateTimeFilter({ file_timezone: value })}
                      sx={{ width: 280 }}
                      renderInput={(params) => <TextField {...params} label="Time zone of the file names" />}
                    />
                    <Autocomplete
                      size="small"
                      disableClearable
                      options={TIME_ZONES}
                      value={timeFilter.filter_timezone}
                      onChange={(_e, value) => updateTimeFilter({ filter_timezone: value })}
                      sx={{ width: 280 }}
                      renderInput={(params) => <TextField {...params} label="Time zone of the ranges below" />}
                    />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Checkbox
                      size="small"
                      checked={timeFilter.use_dates}
                      onChange={(e) => updateTimeFilter({ use_dates: e.target.checked })}
                      sx={{ p: 0.25 }}
                    />
                    <span style={{ minWidth: 80 }}>Dates from</span>
                    <DateFields
                      disabled={!timeFilter.use_dates}
                      value={timeFilter.first_date}
                      onChange={(first_date) => updateTimeFilter({ first_date })}
                    />
                    <span>to</span>
                    <DateFields
                      disabled={!timeFilter.use_dates}
                      value={timeFilter.last_date}
                      onChange={(last_date) => updateTimeFilter({ last_date })}
                    />
                    <small style={{ color: 'var(--medium-gray)' }}>(both inclusive)</small>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Checkbox
                      size="small"
                      checked={timeFilter.use_times}
                      onChange={(e) => updateTimeFilter({ use_times: e.target.checked })}
                      sx={{ p: 0.25 }}
                    />
                    <span style={{ minWidth: 80 }}>Start time from</span>
                    <input
                      type="time"
                      disabled={!timeFilter.use_times}
                      value={timeFilter.earliest_time}
                      onChange={(e) => updateTimeFilter({ earliest_time: e.target.value })}
                    />
                    <span>to</span>
                    <input
                      type="time"
                      disabled={!timeFilter.use_times}
                      value={timeFilter.latest_time}
                      onChange={(e) => updateTimeFilter({ latest_time: e.target.value })}
                    />
                    <small style={{ color: 'var(--medium-gray)' }}>(inclusive; an end before the start wraps midnight, e.g. 22:00 to 04:00)</small>
                  </div>
                  <div style={{ fontSize: '0.9em' }}>
                    {timeFilterProblem && <span style={{ color: 'var(--error, #f44336)' }}>{timeFilterProblem}</span>}
                    {!timeFilterProblem && fileCount === 0 && <span style={{ color: 'var(--medium-gray)' }}>Select audio files to preview the filter.</span>}
                    {!timeFilterProblem && fileCount !== 0 && timeFilterPreview === null && <span style={{ color: 'var(--medium-gray)' }}>Checking files...</span>}
                    {timeFilterPreview && timeFilterPreview.error && <span style={{ color: 'var(--error, #f44336)' }}>{timeFilterPreview.error}</span>}
                    {timeFilterPreview && !timeFilterPreview.error && (
                      <span>
                        <strong>{timeFilterPreview.n_selected}</strong> of {timeFilterPreview.n_files} files match the filter.
                        {timeFilterPreview.n_selected === 0 && <span style={{ color: 'var(--error, #f44336)' }}> Nothing would be processed.</span>}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

          </div>
        )}

        {settingsTab === 1 && (
          <div className="form-grid inference-tab-grid">
            {/* Audio file extensions */}
            <div className="form-group full-width">
              <label>Audio file extensions</label>
              <small style={{ display: 'block', marginBottom: 6, color: 'var(--medium-gray)' }}>
                Files with these extensions are included when searching a folder (case-insensitive). Glob patterns are not filtered: write the extension in the pattern.
                Type another extension and press Enter to add it.
              </small>
              <Autocomplete
                multiple
                freeSolo
                autoSelect
                size="small"
                options={AUDIO_EXTENSIONS}
                value={selectedExtensions}
                onChange={(_e, values) => handleExtensionsChange(values)}
                renderInput={(params) => <TextField {...params} placeholder="e.g. opus" />}
              />
            </div>

            {/* Batch size / workers */}
            <div className="form-group">
              <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', alignItems: 'flex-end' }}>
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

            {/* Python Environment */}
            <div className="form-group">
              <label>
                <Checkbox
                  size="small"
                  checked={config.use_custom_python_env}
                  onChange={(e) => setConfig(prev => ({ ...prev, use_custom_python_env: e.target.checked }))}
                  sx={{ p: 0.25, mr: 0.5 }}
                />
                Use Custom Python Environment <HelpIcon section="inference-python-env" />
              </label>
              <div style={{ fontSize: '0.8rem', color: 'var(--medium-gray)', marginTop: '4px' }}>
                Use a custom Python environment instead of the default dipper_ml_env
              </div>
              {config.use_custom_python_env && (
                <div className="file-selection" style={{ marginTop: '8px', marginLeft: '24px' }}>
                  <div className="file-selection-buttons">
                    <button onClick={handleCustomPythonEnvSelection}>
                      Select Python Environment Folder
                    </button>
                    {config.custom_python_env_path && (
                      <button
                        onClick={() => setConfig(prev => ({ ...prev, custom_python_env_path: '' }))}
                        className="button-clear"
                        title="Clear selected Python environment"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  {config.custom_python_env_path && (
                    <span className="selected-path" style={{ marginTop: '4px', display: 'block' }}>
                      {config.custom_python_env_path}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Testing Mode */}
            <div className="form-group">
              <label>
                <Checkbox
                  size="small"
                  checked={config.testing_mode_enabled}
                  onChange={(e) => setConfig(prev => ({ ...prev, testing_mode_enabled: e.target.checked }))}
                  sx={{ p: 0.25, mr: 0.5 }}
                />
                Testing Mode <HelpIcon section="inference-testing-mode" />
              </label>
              <div style={{ fontSize: '0.8rem', color: 'var(--medium-gray)', marginTop: '4px' }}>
                Run inference on a small subset of files for quick testing
              </div>
              {config.testing_mode_enabled && (
                <div className="form-group" style={{ marginTop: '8px', marginLeft: '24px' }}>
                  <label>Subset Size</label>
                  <input
                    className="compact-input"
                    type="number"
                    min="1"
                    max="1000"
                    value={config.subset_size}
                    onChange={(e) => setConfig(prev => ({ ...prev, subset_size: parseInt(e.target.value) }))}
                  />
                  <div style={{ fontSize: '0.8rem', color: 'var(--medium-gray)', marginTop: '4px' }}>
                    Number of files to process (default: 10)
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Config Management and Task Launch Buttons */}
      <div className="config-actions inference-config-actions task-form-actions" style={{ marginBottom: '16px' }}>
        <div className="button-group" style={{ display: 'flex', gap: '8px', justifyContent: 'flex-start' }}>
          <button
            type="button"
            className="button-secondary"
            onClick={saveInferenceConfig}
            style={{ fontSize: '0.8rem', padding: '6px 12px' }}
          >
            Save Config
          </button>
          <button
            type="button"
            className="button-secondary"
            onClick={loadInferenceConfig}
            style={{ fontSize: '0.8rem', padding: '6px 12px' }}
          >
            Load Config
          </button>
          <button
            type="button"
            className="button-clear"
            onClick={resetForm}
            style={{ fontSize: '0.8rem', padding: '6px 12px' }}
            title="Reset form to default values"
          >
            Reset Form
          </button>

          <button
            className="button-secondary"
            onClick={() => handleSubmit(false)}
            disabled={(fileCount === 0) || !project || !deploymentValid || !timeFilterReady}
            style={{ fontSize: '0.8rem', padding: '6px 12px' }}
          >
            Create Task
          </button>
          <button
            className="button-primary"
            onClick={() => handleSubmit(true)}
            disabled={(fileCount === 0) || !project || !deploymentValid || !timeFilterReady || !mlEnvReady}
            title={!project ? 'Open or create a project first' : !mlEnvReady ? 'ML environment not installed — install from Settings tab' : undefined}
            style={{ fontSize: '0.8rem', padding: '6px 12px' }}
          >
            Create and Run Task
          </button>
          <HelpIcon section="inference-tasks" />
          <span style={{ flex: 1 }} />
          <button type="button" className="button-clear" onClick={onClose} style={{ fontSize: '0.8rem', padding: '6px 12px' }}>Cancel</button>

        </div>
      </div>

      {/* Action Buttons
      <div className="form-actions">
        
      </div> */}
    </div>
  );
}

// Separate component for resuming incomplete tasks

export default TaskCreationForm;
