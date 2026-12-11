/** Photo credit of a species headshot, shown as its tooltip (data: backend/data/headshots/attribution.json). */
import { useSyncExternalStore } from 'react';
import { getBackendUrl } from './backendConfig';

let credits = null; // headshot file stem -> { photographer, license, ... }
let requested = false;
const listeners = new Set();

async function loadCredits() {
  try {
    const backendUrl = await getBackendUrl();
    const response = await fetch(`${backendUrl}/species/headshot-credits`);
    if (!response.ok) throw new Error(`HTTP error ${response.status}`);
    credits = await response.json();
    listeners.forEach(notify => notify());
  } catch (err) {
    console.warn('Headshot credits unavailable:', err.message);
  }
}

function subscribe(notify) {
  listeners.add(notify);
  if (!requested) {
    requested = true;
    loadCredits();
  }
  return () => listeners.delete(notify);
}

/** Tooltip text for a headshot URL (`.../species/headshot/<stem>.svg`); undefined until the credits have loaded. */
export function useHeadshotCredit(url) {
  const all = useSyncExternalStore(subscribe, () => credits);
  const file = url && url.split('/').pop();
  // Only the stylized photos (.svg) have a credit; the illustrations (.jpg) are our own.
  const credit = file && file.endsWith('.svg') && all && all[file.replace(/\.svg$/, '')];
  return credit ? `Photo: ${credit.photographer} (${credit.license}), via Avicommons. Stylized.` : undefined;
}
