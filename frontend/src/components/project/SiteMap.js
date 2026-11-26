import React, { useEffect, useState } from 'react';
import L from 'leaflet';
import { MapContainer, TileLayer, CircleMarker, Tooltip, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';

const ESRI_BASE = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const esri = (service) => `${ESRI_BASE}/${service}/MapServer/tile/{z}/{y}/{x}`;
const esriCredit = (sources) => `Tiles &copy; Esri &mdash; ${sources}`;

const ESRI_SOURCES = 'Esri, HERE, Garmin, OpenStreetMap contributors';
const LIGHT = { id: 'light', url: esri('Canvas/World_Light_Gray_Base'), maxZoom: 16, attribution: esriCredit(ESRI_SOURCES) };
const DARK = { id: 'dark', url: esri('Canvas/World_Dark_Gray_Base'), maxZoom: 16, attribution: esriCredit(ESRI_SOURCES) };

/**
 * Basemaps the user can choose; all are free and need no account or key (CARTO's now do). The
 * map still works without tiles (offline): markers only. 'theme' is light or dark gray to match
 * the app theme (see `resolveBasemap`).
 */
export const BASEMAPS = [
  { id: 'theme', label: 'Light / dark (theme)' },
  { id: 'satellite', label: 'Satellite', url: esri('World_Imagery'), maxZoom: 18,
    attribution: esriCredit('Esri, Maxar, Earthstar Geographics, and the GIS User Community') },
  { id: 'terrain', label: 'Terrain (OpenTopoMap)', url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', maxZoom: 17,
    attribution: 'Map &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA), data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' },
];
export const DEFAULT_BASEMAP = 'theme';

/** The tile layer of a basemap id; 'theme' follows the app's dark mode. */
export const resolveBasemap = (id, dark) => {
  const choice = BASEMAPS.find(b => b.id === id) ?? BASEMAPS.find(b => b.id === DEFAULT_BASEMAP); // a stored id may be from an older version
  return choice.id === 'theme' ? (dark ? DARK : LIGHT) : choice;
};

/** Whether the app is in dark mode (the `dark-mode` class on <body>, which changes when the theme is toggled). */
export function useAppDarkMode() {
  const [dark, setDark] = useState(() => document.body.classList.contains('dark-mode'));
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(document.body.classList.contains('dark-mode')));
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

const FIT_PADDING = 40;
const FIT_MAX_ZOOM = 12;
const MAX_PERMANENT_LABELS = 25;

const STATUS_FILL = { confirmed: '#91b487', absent: '#ffffff', unreviewed: '#eddfb1', none: '#cfcfcf' };
const STATUS_STROKE = { absent: '#cf7a6b' };

function fitToPositions(map, positions) {
  if (positions.length === 1) map.setView(positions[0], FIT_MAX_ZOOM);
  else if (positions.length > 1) map.fitBounds(positions, { padding: [FIT_PADDING, FIT_PADDING], maxZoom: FIT_MAX_ZOOM });
}

/** Fits the view to the sites when they change, and adds a "zoom to sites" button under the zoom control. */
function FitToPoints({ positions }) {
  const map = useMap();
  const key = positions.map(p => p.join(',')).join(';');
  useEffect(() => { fitToPositions(map, positions); }, [key]);

  useEffect(() => {
    const control = L.control({ position: 'topleft' });
    control.onAdd = () => {
      const bar = L.DomUtil.create('div', 'leaflet-bar leaflet-control');
      const button = L.DomUtil.create('a', '', bar);
      button.href = '#';
      button.role = 'button';
      button.title = 'Zoom to sites';
      button.setAttribute('aria-label', 'Zoom to sites');
      button.innerHTML = '&#10530;';
      button.style.cssText = 'font-size:18px;line-height:30px;text-align:center;cursor:pointer';
      L.DomEvent.disableClickPropagation(bar);
      L.DomEvent.on(button, 'click', (e) => { L.DomEvent.preventDefault(e); fitToPositions(map, positions); });
      return bar;
    };
    control.addTo(map);
    return () => control.remove();
  }, [map, key]);
  return null;
}

/**
 * Deployments on a map. `points`: [{id, name, latitude, longitude, radius, fill, stroke?, opacity?}].
 * Markers are drawn only for deployments with coordinates.
 */
export default function SiteMap({ points, selectedId, onSelect, basemap }) {
  const placed = points.filter(p => p.latitude !== null && p.longitude !== null);
  const labels = placed.length <= MAX_PERMANENT_LABELS;
  return (
    <MapContainer center={[0, 0]} zoom={2} style={{ height: '100%', width: '100%' }} scrollWheelZoom={false}>
      <TileLayer key={basemap.id} url={basemap.url} attribution={basemap.attribution} maxZoom={basemap.maxZoom} />
      <FitToPoints positions={placed.map(p => [p.latitude, p.longitude])} />
      {placed.map(p => (
        <CircleMarker
          key={p.id}
          center={[p.latitude, p.longitude]}
          radius={p.radius}
          pathOptions={{
            fillColor: p.fill, fillOpacity: p.opacity ?? 0.9,
            color: p.id === selectedId ? '#1f2a2a' : (p.stroke ?? '#ffffff'), weight: p.id === selectedId ? 3 : 2,
          }}
          eventHandlers={{ click: () => onSelect(p.id) }}
        >
          <Tooltip permanent={labels} direction="right" offset={[p.radius, 0]}>{p.name}</Tooltip>
        </CircleMarker>
      ))}
    </MapContainer>
  );
}

export { STATUS_FILL, STATUS_STROKE };
