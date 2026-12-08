import React from 'react';
import { Dialog, DialogContent } from '@mui/material';
import TaskCreationForm from './TaskCreationForm';

/**
 * Pop-up that creates a model run (inference task) for the open project. The form's state lives
 * only while the dialog is open; submitting a task closes it.
 */
export default function ModelRunDialog({ mlEnvReady, onTaskCreate, onTaskCreateAndRun, onClose }) {
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="lg" PaperProps={{ sx: { height: 'min(760px, 94vh)' } }}>
      <DialogContent sx={{ pt: 1 }}>
        <TaskCreationForm
          mlEnvReady={mlEnvReady}
          onClose={onClose}
          onTaskCreate={(config, name) => { onTaskCreate(config, name); onClose(); }}
          onTaskCreateAndRun={(config, name) => { onTaskCreateAndRun(config, name); onClose(); }}
        />
      </DialogContent>
    </Dialog>
  );
}
