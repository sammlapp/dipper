import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';

const isTauri = () =>
  typeof window !== 'undefined' && (window.__TAURI__ || window.__TAURI_INTERNALS__);

async function healthOk(backendUrl) {
  if (!backendUrl) return false;
  try {
    const resp = await fetch(`${backendUrl}/health`);
    return resp.ok;
  } catch {
    return false;
  }
}

// Polls the desktop shell for the backend's state. Returns null while the backend is fine,
// otherwise {exitCode, spawnError, logTail, timedOut}.
export function useBackendFailure(backendUrl) {
  const [failure, setFailure] = useState(null);

  useEffect(() => {
    if (!isTauri()) return undefined;
    let cancelled = false;
    const check = async () => {
      try {
        const s = await invoke('get_backend_status');
        // A slow start is not a failure once the backend answers
        const down = s.failed || (s.startup_timed_out && !(await healthOk(backendUrl)));
        if (cancelled) return;
        setFailure(down ? {
          exitCode: s.exit_code,
          spawnError: s.spawn_error,
          logTail: s.log_tail || [],
          timedOut: s.startup_timed_out && !s.failed,
        } : null);
      } catch (e) {
        console.error('Failed to read backend status:', e);
      }
    };
    check();
    const id = setInterval(check, 2000);
    return () => { cancelled = true; clearInterval(id); };
  }, [backendUrl]);

  return failure;
}

export default function BackendFailureScreen({ failure }) {
  const [copied, setCopied] = useState(false);

  const details = [
    failure.spawnError && `Could not start the backend: ${failure.spawnError}`,
    failure.exitCode != null && `Backend exited with code ${failure.exitCode}`,
    failure.timedOut && 'Backend did not respond within 30 seconds',
    ...failure.logTail,
  ].filter(Boolean).join('\n');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details);
      setCopied(true);
    } catch (e) {
      console.error('Copy failed:', e);
    }
  };

  return (
    <Box
      role="alert"
      sx={{
        position: 'fixed', inset: 0, zIndex: 2000, overflowY: 'auto',
        display: 'flex', justifyContent: 'center', p: 4,
        backgroundColor: 'var(--panel-bg, #fff)', color: 'var(--text-primary, #111)',
      }}
    >
      <Box sx={{ maxWidth: 680, width: '100%', mt: 6 }}>
        <Typography variant="h5" gutterBottom>
          Dipper couldn't start its background service
        </Typography>
        <Typography paragraph>
          Dipper needs a background program (the "backend") to read audio and run
          models. It isn't running, so nothing in the app will work until this is fixed.
        </Typography>
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>Things to try</Typography>
        <Box component="ol" sx={{ mt: 0.5, pl: 3 }}>
          <li>Close Dipper completely and open it again.</li>
          <li>
            Check whether your antivirus or Windows Security blocked part of Dipper
            (Windows Security → Virus &amp; threat protection → Protection history).
            If it did, restore the file, add the Dipper folder as an exclusion, and
            reinstall Dipper.
          </li>
          <li>Make sure your computer has free disk space, then reinstall Dipper from the official download.</li>
        </Box>
        <Typography paragraph>
          If it still doesn't work, please copy the details below and send them to us
          along with your Dipper version and operating system version.
        </Typography>
        <Box
          component="pre"
          sx={{
            p: 1.5, maxHeight: 260, overflow: 'auto', fontSize: 12, borderRadius: 1,
            border: '1px solid var(--border-color, #ccc)', whiteSpace: 'pre-wrap',
          }}
        >
          {details || 'No error output was captured.'}
        </Box>
        <Box sx={{ mt: 2, display: 'flex', gap: 1 }}>
          <Button variant="contained" onClick={copy}>
            {copied ? 'Copied' : 'Copy details'}
          </Button>
        </Box>
      </Box>
    </Box>
  );
}
