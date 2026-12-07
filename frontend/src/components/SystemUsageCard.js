import React, { useState, useEffect } from 'react';
import { Box, Card, CardContent, Typography, LinearProgress, Alert } from '@mui/material';
import { useBackendUrl } from '../hooks/useBackendUrl';

const POLL_INTERVAL_MS = 2000;
// above these a bar turns from "ok" to a warning color
const BUSY_PERCENT = 85;

function UsageRow({ label, percent, detail }) {
  const color = percent >= BUSY_PERCENT ? 'warning' : 'primary';
  return (
    <Box sx={{ mb: 1.5 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="body2" color="text.secondary">{detail}</Typography>
      </Box>
      <LinearProgress variant="determinate" value={Math.min(percent, 100)} color={color} />
    </Box>
  );
}

const formatMb = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);

function GpuRows({ gpu }) {
  const memoryPercent = (100 * gpu.memory_used_mb) / gpu.memory_total_mb;
  return (
    <Box sx={{ mb: 2 }}>
      <Typography variant="caption" color="text.secondary">{gpu.name}</Typography>
      <UsageRow
        label="GPU utilization (system)"
        percent={gpu.utilization_percent ?? 0}
        detail={gpu.utilization_percent === null ? 'not reported' : `${Math.round(gpu.utilization_percent)}%`}
      />
      <UsageRow
        label="GPU memory (system)"
        percent={memoryPercent}
        detail={`${formatMb(gpu.memory_used_mb)} of ${formatMb(gpu.memory_total_mb)}`}
      />
      <Typography variant="body2" color="text.secondary">
        {gpu.dipper_memory_mb === null
          ? `GPU memory used by Dipper tasks: unavailable (${gpu.dipper_note || 'the driver does not report it per process'})`
          : `GPU memory used by Dipper tasks: ${formatMb(gpu.dipper_memory_mb)}`}
      </Typography>
    </Box>
  );
}

function SystemUsageCard() {
  const backendUrl = useBackendUrl();
  const [usage, setUsage] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!backendUrl) return undefined;
    let cancelled = false;
    const poll = () => {
      fetch(`${backendUrl}/system/usage`)
        .then(r => r.json().then(body => (r.ok ? body : Promise.reject(new Error(body.error)))))
        .then(body => { if (!cancelled) { setUsage(body); setError(null); } })
        .catch(e => { if (!cancelled) setError(String(e.message || e)); });
    };
    poll();
    const timer = setInterval(poll, POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [backendUrl]);

  const cpu = usage && usage.cpu;
  return (
    <Card sx={{ mb: 3 }}>
      <CardContent>
        <Typography variant="h6" gutterBottom>System load</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Live CPU and GPU use of this computer, and the part used by Dipper's running tasks. Use it to
          decide whether to start another task or raise the concurrent task limit.
        </Typography>
        {error && <Alert severity="warning" sx={{ mb: 2 }}>Could not read system usage: {error}</Alert>}
        {cpu && (
          <>
            <UsageRow
              label="CPU (system)"
              percent={cpu.system_percent}
              detail={`${Math.round(cpu.system_percent)}% of ${cpu.cores} cores`}
            />
            <UsageRow
              label="CPU used by Dipper tasks"
              percent={cpu.dipper_percent}
              detail={`${Math.round(cpu.dipper_percent)}% (${cpu.dipper_processes} process${cpu.dipper_processes === 1 ? '' : 'es'})`}
            />
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              CPU pressure (load per core): {cpu.load_per_core.toFixed(2)}
              {cpu.load_per_core > 1 ? ' — tasks are waiting for a core' : ''}
            </Typography>
            {usage.gpus.map(gpu => <GpuRows key={gpu.name} gpu={gpu} />)}
            {usage.gpu_problem && (
              <Typography variant="body2" color="text.secondary">GPU: {usage.gpu_problem}</Typography>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default SystemUsageCard;
