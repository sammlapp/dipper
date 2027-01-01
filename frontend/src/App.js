import React, { useState, useEffect } from 'react';
import { styled, useTheme } from '@mui/material/styles';
import Box from '@mui/material/Box';
import MuiDrawer from '@mui/material/Drawer';
import List from '@mui/material/List';
import CssBaseline from '@mui/material/CssBaseline';
import IconButton from '@mui/material/IconButton';
import MenuIcon from '@mui/icons-material/Menu';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Badge from '@mui/material/Badge';
import SchoolIcon from '@mui/icons-material/School';
import RuleIcon from '@mui/icons-material/Rule';
import HelpIcon from '@mui/icons-material/Help';
import ColorizeIcon from '@mui/icons-material/Colorize';
import SettingsIcon from '@mui/icons-material/Settings';
import ListAltIcon from '@mui/icons-material/PlaylistPlay'
import BubbleChartIcon from '@mui/icons-material/BubbleChart';
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import './App.css';
import ProjectTab from './components/ProjectTab';
import SongSpaceTab from './components/SongSpaceTab';
import ReviewTab from './components/ReviewTab';
import SoundscapeTab from './components/SoundscapeTab';
import HelpTab from './components/HelpTab';
import SettingsTab from './components/SettingsTab';
import TrainingTaskCreationForm from './components/TrainingTaskCreationForm';
import AnnotationTasksTab from './components/AnnotationTasksTab';
import TaskMonitor from './components/TaskMonitor';
import taskManager from './utils/TaskManager';
import { useBackendUrl } from './hooks/useBackendUrl';
import BackendFailureScreen, { useBackendFailure } from './components/BackendFailureScreen';
import { useDarkMode } from './hooks/useDarkMode';
import { ProjectContext, useProject } from './hooks/useProject';
import { useClassNames, usePackageClassNames } from './hooks/useClassNames';
import FolderSpecialIcon from '@mui/icons-material/FolderSpecial';

// ─── Feature flags ────────────────────────────────────────────────────────────
// Set to false to hide a tab from the full app build.
const ENABLE_TRAINING  = false;
const ENABLE_SONGSPACE = false;
// ─────────────────────────────────────────────────────────────────────────────

const drawerWidth = 240;

const openedMixin = (theme) => ({
  width: drawerWidth,
  transition: theme.transitions.create('width', {
    easing: theme.transitions.easing.sharp,
    duration: theme.transitions.duration.enteringScreen,
  }),
  overflowX: 'hidden',
});

const closedMixin = (theme) => ({
  transition: theme.transitions.create('width', {
    easing: theme.transitions.easing.sharp,
    duration: theme.transitions.duration.leavingScreen,
  }),
  overflowX: 'hidden',
  width: `calc(${theme.spacing(7)} + 1px)`,
  [theme.breakpoints.up('sm')]: {
    width: `calc(${theme.spacing(8)} + 1px)`,
  },
});

const DrawerHeader = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  padding: theme.spacing(0, 1),
  ...theme.mixins.toolbar,
}));


const Drawer = styled(MuiDrawer, { shouldForwardProp: (prop) => prop !== 'open' })(
  ({ theme }) => ({
    width: drawerWidth,
    flexShrink: 0,
    whiteSpace: 'nowrap',
    boxSizing: 'border-box',
    variants: [
      {
        props: ({ open }) => open,
        style: {
          ...openedMixin(theme),
          '& .MuiDrawer-paper': openedMixin(theme),
        },
      },
      {
        props: ({ open }) => !open,
        style: {
          ...closedMixin(theme),
          '& .MuiDrawer-paper': closedMixin(theme),
        },
      },
    ],
  }),
);

function App() {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [hoverOpen, setHoverOpen] = useState(false);
  useDarkMode(); // applies body.dark-mode class from persisted preference

  const openProjectState = useProject();
  const projectClassNames = useClassNames(openProjectState.project);
  const [activeTab, setActiveTab] = useState('project');
  // an exported task package open in the Review tab has its own class names (it needs no project)
  const [reviewPackage, setReviewPackage] = useState(null);
  const packageClassNames = usePackageClassNames(reviewPackage);
  const projectState = { ...openProjectState, classNames: reviewPackage && activeTab === 'review' ? packageClassNames : projectClassNames };
  const [reviewTaskRequest, setReviewTaskRequest] = useState(null); // {path, species, ts}
  const [soundscapeRequest, setSoundscapeRequest] = useState(null); // {recordingId, time, item, ts}
  const [taskClassRequest, setTaskClassRequest] = useState(null); // {classes, ts}
  const [currentTask, setCurrentTask] = useState(null);
  const [runningTasks, setRunningTasks] = useState([]);
  const [taskHistory, setTaskHistory] = useState([]);

  const taskQueueDotColor = (() => {
    if (runningTasks.length > 0) return 'var(--task-running-border)';
    const latest = taskHistory[taskHistory.length - 1];
    if (!latest) return null;
    if (latest.status === 'failed') return 'var(--task-failed-border)';
    if (latest.status === 'completed') return 'var(--task-completed-border)';
    return null;
  })();
  const backendUrl = useBackendUrl();
  const backendFailure = useBackendFailure(backendUrl);

  const [envReady, setEnvReady] = useState(false);

  const tabs = [
    { id: 'project',    name: 'Project',     icon: <FolderSpecialIcon /> },
    ENABLE_TRAINING  && { id: 'training',  name: 'Training',    icon: <SchoolIcon /> },
    { id: 'annotation', name: 'Annotation Tasks', icon: <ColorizeIcon /> },
    { id: 'tasks',      name: 'Task Queue',  icon: <ListAltIcon /> },
    { id: 'review',     name: 'Review',      icon: <RuleIcon /> },
    { id: 'soundscape', name: 'Soundscape',  icon: <GraphicEqIcon /> },
    ENABLE_SONGSPACE && { id: 'songspace', name: 'SongSpace',   icon: <BubbleChartIcon /> },
    { id: 'settings',   name: 'Settings',    icon: <SettingsIcon /> },
    { id: 'help',       name: 'Help',        icon: <HelpIcon /> },
  ].filter(Boolean);

  const handleDrawerOpen = () => {
    setOpen(true);
  };

  const handleDrawerClose = () => {
    setOpen(false);
  };

  const handleDrawerHover = () => {
    if (!open) {
      setHoverOpen(true);
    }
  };

  const handleDrawerLeave = () => {
    setHoverOpen(false);
  };

  const isDrawerOpen = open || hoverOpen;

  // Set up task manager listeners
  useEffect(() => {
    const unsubscribe = taskManager.addListener((event, data) => {
      setTaskHistory(taskManager.getAllTasks());
      const queueInfo = taskManager.getQueueInfo();
      setRunningTasks(queueInfo.runningTasks || []);
      setCurrentTask(queueInfo.currentTask);
    });

    const handleTabChange = (event) => {
      if (event.detail && event.detail.tabId) {
        setActiveTab(event.detail.tabId);
      }
    };

    // Initial load
    const allTasks = taskManager.getAllTasks();
    setTaskHistory(allTasks);
    const queueInfo = taskManager.getQueueInfo();
    setRunningTasks(queueInfo.runningTasks || []);
    setCurrentTask(queueInfo.currentTask);

    window.addEventListener('changeTab', handleTabChange);

    return () => {
      unsubscribe();
      window.removeEventListener('changeTab', handleTabChange);
    };
  }, []);

  // ML environment: check on launch so task forms know whether env is ready
  useEffect(() => {
    if (!backendUrl) return;
    fetch(`${backendUrl}/env/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ env_path: null }) })
      .then(r => r.json())
      .then(result => setEnvReady(result.status === 'ready'))
      .catch(() => { });
  }, [backendUrl]);

  // Task handlers
  const handleTaskCreate = (taskConfig, taskName) => {
    const task = taskManager.createTask(taskConfig, taskName);
    console.log('Task created:', task);
  };

  const handleTaskCreateAndRun = (taskConfig, taskName) => {
    const task = taskManager.createTask(taskConfig, taskName);
    taskManager.queueTask(task.id);
    console.log('Task created and queued:', task);
  };

  // Open an annotation task of the project in the Review tab
  // `species` (optional): the class to start on
  const handleOpenTask = (taskPath, species = null) => {
    setReviewTaskRequest({ path: taskPath, species, ts: Date.now() });
    setActiveTab('review');
  };

  // Open a recording of the project in the Soundscape tab at a time ({recordingId, time, item})
  const handleOpenRecording = (request) => {
    setSoundscapeRequest({ ...request, ts: Date.now() });
    setActiveTab('soundscape');
  };

  // Open the New Annotation Task wizard, with the class chosen on the Project page (null: none)
  const handleCreateTaskFor = (className) => {
    setTaskClassRequest({ classes: className === null ? [] : [className], ts: Date.now() });
    setActiveTab('annotation');
  };

  return (
    <ProjectContext.Provider value={projectState}>
    {backendFailure && <BackendFailureScreen failure={backendFailure} />}
    <Box sx={{ display: 'flex' }}>
      <CssBaseline />
      <Drawer
        variant="permanent"
        open={isDrawerOpen}
        onMouseEnter={handleDrawerHover}
        onMouseLeave={handleDrawerLeave}
        sx={{
          fontFamily: 'var(--app-font)',
          '& .MuiDrawer-paper': {
            fontFamily: 'var(--app-font)',
            backgroundColor: 'var(--panel-bg)',
            borderRight: '1px solid var(--border-color)',
            color: 'var(--text-primary)',
          }
        }}
      >
        <DrawerHeader>
          {!open && (
            <IconButton
              onClick={handleDrawerOpen}
              sx={{
                width: '100%',
                justifyContent: 'center',
                color: 'var(--dark)'
              }}
            >
              <MenuIcon />
            </IconButton>
          )}
          {open && (
            <IconButton
              onClick={handleDrawerClose}
              sx={{
                marginLeft: 'auto',
                color: 'var(--dark)'
              }}
            >
              {theme.direction === 'rtl' ? <ChevronRightIcon /> : <ChevronLeftIcon />}
            </IconButton>
          )}
        </DrawerHeader>
        <List>
          {tabs.map((tab) => (
            <ListItem key={tab.id} disablePadding sx={{ display: 'block' }}>
              <ListItemButton
                selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                sx={[
                  {
                    minHeight: 44,
                    px: 2.5,
                    borderLeft: '3px solid transparent',
                    color: 'var(--text-secondary)',
                    '&:hover': { backgroundColor: 'var(--hover-bg)' },
                    '&.Mui-selected, &.Mui-selected:hover': {
                      backgroundColor: 'var(--hover-bg)',
                      borderLeftColor: 'var(--primary-button-bg)',
                      color: 'var(--text-primary)',
                    },
                    '& .MuiListItemIcon-root': { color: 'inherit' },
                    '& .MuiListItemText-primary': { fontWeight: activeTab === tab.id ? 600 : 500 },
                  },
                  isDrawerOpen
                    ? {
                      justifyContent: 'initial',
                    }
                    : {
                      justifyContent: 'center',
                    },
                ]}
              >
                <ListItemIcon
                  sx={[
                    {
                      minWidth: 0,
                      justifyContent: 'center',
                    },
                    isDrawerOpen
                      ? {
                        mr: 3,
                      }
                      : {
                        mr: 'auto',
                      },
                  ]}
                >
                  {tab.id === 'tasks' && taskQueueDotColor ? (
                    <Badge variant="dot" sx={{ '& .MuiBadge-dot': { backgroundColor: taskQueueDotColor, width: 8, height: 8, borderRadius: '50%' } }}>
                      {tab.icon}
                    </Badge>
                  ) : tab.icon}
                </ListItemIcon>
                <ListItemText
                  primary={tab.name}
                  sx={[
                    isDrawerOpen
                      ? {
                        opacity: 1,
                      }
                      : {
                        opacity: 0,
                      },
                  ]}
                />
              </ListItemButton>
            </ListItem>
          ))}
        </List>
      </Drawer>
      <Box component="main" sx={{
        flexGrow: 1,
        // The Review and Soundscape tabs are full-bleed (its toolbar sits flush against the page edge); other tabs are padded
        p: activeTab === 'review' || activeTab === 'soundscape' ? 0 : 3,
        marginLeft: isDrawerOpen ? 0 : 0, // Remove any margin conflicts
        width: '100%', // Ensure full width
        minWidth: 0, // a flex item: without this, wide content (the review grid) makes the page wider than the window
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100vh'
      }}>
        {/* Keep all tabs mounted to preserve state - only hide/show with CSS */}
        <div className="tab-content" style={{ display: activeTab === 'project' ? 'block' : 'none' }}>
          <ProjectTab isActive={activeTab === 'project'} onCreateTask={handleCreateTaskFor} onNewAnnotationTask={() => handleCreateTaskFor(null)} onOpenRecording={handleOpenRecording}
            mlEnvReady={envReady} onTaskCreate={handleTaskCreate} onTaskCreateAndRun={handleTaskCreateAndRun} />
        </div>

        {ENABLE_TRAINING && (
          <div className="tab-content" style={{ display: activeTab === 'training' ? 'block' : 'none' }}>
            <TrainingTaskCreationForm
              onTaskCreate={handleTaskCreate}
              onTaskCreateAndRun={handleTaskCreateAndRun}
              mlEnvReady={envReady}
            />
          </div>
        )}

        <div className="tab-content" style={{ display: activeTab === 'annotation' ? 'block' : 'none' }}>
          <AnnotationTasksTab
            isActive={activeTab === 'annotation'}
            classRequest={taskClassRequest}
            onOpenTask={handleOpenTask}
            onTaskCreateAndRun={handleTaskCreateAndRun}
          />
        </div>

        <div style={{ display: activeTab === 'tasks' ? 'flex' : 'none', flexDirection: 'column', flex: 1, padding: '24px', minHeight: 0 }}>
          <TaskMonitor taskManager={taskManager} onOpenTask={handleOpenTask} />
        </div>

        <div style={{ display: activeTab === 'review' ? 'block' : 'none' }}>
          <ReviewTab drawerOpen={isDrawerOpen} isActive={activeTab === 'review'} taskRequest={reviewTaskRequest} onPackageChange={setReviewPackage} />
        </div>

        <div style={{ display: activeTab === 'soundscape' ? 'block' : 'none' }}>
          <SoundscapeTab isActive={activeTab === 'soundscape'} openRequest={soundscapeRequest} />
        </div>

        {ENABLE_SONGSPACE && (
          <div style={{ display: activeTab === 'songspace' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
            <SongSpaceTab />
          </div>
        )}

        <div style={{ display: activeTab === 'settings' ? 'block' : 'none' }}>
          <SettingsTab onEnvReady={setEnvReady} />
        </div>

        <div style={{ display: activeTab === 'help' ? 'block' : 'none' }}>
          <HelpTab />
        </div>

        {/* Fixed status bar */}
        <div className="status-bar" style={{
          position: 'fixed',
          bottom: 0,
          left: isDrawerOpen ? drawerWidth : `calc(${theme.spacing(8)} + 1px)`,
          right: 0,
          zIndex: 1000, // Ensure it's above other content but below modals
          transition: theme.transitions.create('left', {
            easing: theme.transitions.easing.sharp,
            duration: theme.transitions.duration.leavingScreen,
          })
        }}>
          {process.env.NODE_ENV === 'development' && (
            <span className="status-dev-badge">DEV</span>
          )}
          {runningTasks.length > 0 ? (
            <div className="status-running" onClick={() => setActiveTab('tasks')} style={{ cursor: 'pointer' }}>
              <span className="status-dot running" />
              {runningTasks.length === 1 ? (
                <>
                  <span>Running: {runningTasks[0].name}</span>
                  <span className="status-progress">{runningTasks[0].progress}</span>
                </>
              ) : (
                <span>Running {runningTasks.length} tasks: {runningTasks.map(t => t.name).join(', ').substring(0, 80)}...</span>
              )}
            </div>
          ) : (
            <div className="status-idle" onClick={() => setActiveTab('tasks')} style={{ cursor: 'pointer' }}>
              <span className="status-dot" />
              <span>Ready • {taskHistory.filter(t => t.status === 'completed').length} completed tasks</span>
              {taskHistory.filter(t => t.status === 'queued').length > 0 && (
                <span className="queue-count">
                  • {taskHistory.filter(t => t.status === 'queued').length} queued
                </span>
              )}
            </div>
          )}
        </div>
      </Box>

    </Box >
    </ProjectContext.Provider>
  );
}

export default App;