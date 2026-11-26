import { useEffect, useState } from 'react';
import { fetchHeadshotUrls } from '../utils/soundscapeApi';

/** Headshot URLs of the given class names (only those that have one), loaded as names appear. */
export function useHeadshots(names) {
  const [urls, setUrls] = useState({});
  const key = names.join('\n');
  useEffect(() => {
    if (names.length === 0) return undefined;
    let cancelled = false;
    fetchHeadshotUrls(names)
      .then(found => { if (!cancelled) setUrls(prev => ({ ...prev, ...found })); })
      .catch(err => console.warn('Headshots unavailable:', err.message));
    return () => { cancelled = true; };
  }, [key]);
  return urls;
}
