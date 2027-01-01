/**
 * Confirmation before a project made by an older Dipper is updated to the current project format
 * (backend/project_migrations.py). `migration` is the 409 answer of POST /project/open:
 * `folder`, `from_version`, `to_version` and `steps` ({description}).
 * `onMigrate` updates and opens the project; the dialog closes when it succeeds.
 */
import React, { useState } from 'react';
import { Dialog, DialogTitle, DialogContent, DialogActions } from '@mui/material';

export default function MigrationDialog({ migration, onMigrate, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const migrate = async () => {
    setBusy(true);
    setError('');
    try {
      await onMigrate();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Update this project?</DialogTitle>
      <DialogContent>
        <p style={{ marginTop: 0 }}>
          This project was made with an older version of Dipper (project format {migration.from_version}; this
          version uses {migration.to_version}). It has to be updated before it can be opened.
        </p>
        <p className="muted" style={{ wordBreak: 'break-all' }}>{migration.folder}</p>
        <ul>
          {migration.steps.map((step) => (
            <li key={step.description} style={{ marginBottom: 8 }}>
              {step.description}
            </li>
          ))}
        </ul>
        <p>
          The update changes the project's files and cannot be undone, and older versions of Dipper can no longer open
          the project afterwards. Consider copying the project folder first.
        </p>
        <p>
          It reads all of the project's scores, so a large project can take many minutes (roughly a minute per 10 GB
          of scores, longer on an external drive). <strong>Keep Dipper open until it finishes.</strong> If it is
          interrupted, open the project again and confirm the update again: it continues safely.
        </p>
        {error && <div className="error-message">{error}</div>}
      </DialogContent>
      <DialogActions>
        <button className="button-clear" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="button-primary" onClick={migrate} disabled={busy}>{busy ? 'Updating… keep Dipper open' : 'Update and open'}</button>
      </DialogActions>
    </Dialog>
  );
}
