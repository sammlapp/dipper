/**
 * What the Project page shows: the project dashboard (polled, since inference and review change it)
 * and the per-species summary (reloaded when the scores or annotations change).
 */
import { useCallback, useEffect, useState } from 'react';
import { fetchDashboard, fetchSpeciesSummary } from '../utils/projectApi';

const DASHBOARD_REFRESH_MS = 10000;

/** `threshold`: the detection threshold of the species summary (null: none yet; undefined: the species summary is not needed). */
export function useProjectSummary({ isActive, userId, threshold }) {
  const [dashboard, setDashboard] = useState(null);
  const [species, setSpecies] = useState(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      setDashboard(await fetchDashboard(userId));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [userId]);

  useEffect(() => {
    if (!isActive || !userId) return undefined;
    refresh();
    const timer = setInterval(refresh, DASHBOARD_REFRESH_MS);
    return () => clearInterval(timer);
  }, [isActive, userId, refresh]);

  // The species summary reads the score files, so it is only reloaded when the totals change
  const windows = dashboard?.totals.windows;
  const annotations = dashboard?.annotations.total;
  useEffect(() => {
    if (windows === undefined || threshold === undefined) return undefined;
    if (threshold === null) { setSpecies(null); return undefined; }
    let cancelled = false;
    fetchSpeciesSummary(threshold)
      .then(data => { if (!cancelled) setSpecies(data.species); })
      .catch(err => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [windows, annotations, threshold]);

  return { dashboard, species, error, refresh };
}
