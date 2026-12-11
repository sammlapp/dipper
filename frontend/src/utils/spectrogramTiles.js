/**
 * Client side of the spectrogram of a long recording: tiles requested as the view moves.
 *
 * The backend (recording_view.spectrogram_tile) sends each tile as 8-bit dB values. Colouring
 * happens here, so the dB range and colormap can change without asking for anything again; only
 * a new window size needs new tiles. Tiles of the same recording and window size are joined
 * without gaps: tile k starts at k * columns-per-tile columns.
 */
import { fetchSpectrogramTile } from './soundscapeApi';

const MAX_CACHED_TILES = 12;

/**
 * The grid view's colormaps (backend spec_to_image): color stops from the quietest to the loudest
 * level of the dB range. 'greys_r' is the inverse greyscale, white where it is quiet.
 */
export const COLORMAPS = {
  greys_r: ['#ffffff', '#000000'],
  greys: ['#000000', '#ffffff'],
  viridis: ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'],
  plasma: ['#0d0887', '#4b03a1', '#7d03a8', '#a82296', '#cb4679', '#e56b5d', '#f89441', '#fdc328', '#f0f921'],
  inferno: ['#000004', '#1b0c41', '#4a0c6b', '#781c6d', '#a52c60', '#cf4446', '#ed6925', '#fb9b06', '#f7d13d', '#fcffa4'],
  magma: ['#000004', '#180f3d', '#440f76', '#721f81', '#9e2f7f', '#cd4071', '#f1605d', '#fd9567', '#feca8d', '#fcfdbf'],
  cividis: ['#00204d', '#00336f', '#39486b', '#575c6e', '#707173', '#8a8779', '#a69d75', '#c4b56a', '#e4cf5b', '#ffea46'],
  hot: ['#0b0000', '#550000', '#aa0000', '#ff0000', '#ff5500', '#ffaa00', '#ffff00', '#ffff80', '#ffffff'],
  cool: ['#00ffff', '#ff00ff'],
  // Dipper's own; the same stops are in backend/custom_colormaps.py (grid view): keep identical
  paper_forest: ['#f8f7f3', '#0d1816'],
  moss_umber: ['#f8f7f3', '#cfd8cc', '#7f9a8b', '#4a4a3a', '#17110c'],
  night_mist: ['#10121a', '#e6ebf2'],
  ember: ['#10121a', '#2a2640', '#7a4a52', '#c98a5e', '#f6e6c4'],
  dusk: ['#10121a', '#1d2a4a', '#3f6b68', '#c6ac8f', '#fbf3df'],
};
export const COLORMAP_LABELS = {
  greys_r: 'Inverse grayscale', greys: 'Grayscale', viridis: 'Viridis', plasma: 'Plasma', inferno: 'Inferno',
  magma: 'Magma', cividis: 'Cividis', hot: 'Hot', cool: 'Cool',
  paper_forest: 'Paper & forest', moss_umber: 'Moss to umber', night_mist: 'Night & mist', ember: 'Ember', dusk: 'Dusk',
};

/** 256 RGB triplets interpolated between hex color stops. */
function colorTable(stops) {
  const rgb = stops.map(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));
  const table = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const x = (i / 255) * (rgb.length - 1);
    const k = Math.min(rgb.length - 2, Math.floor(x));
    const f = x - k;
    for (let c = 0; c < 3; c++) table[i * 3 + c] = rgb[k][c] + (rgb[k + 1][c] - rgb[k][c]) * f;
  }
  return table;
}

function parseTile(buffer) {
  const headerLength = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)));
  const pixels = new Uint8Array(buffer, 4 + headerLength);
  return { ...header, pixels, canvas: null, paintedWith: null };
}

export class TileCache {
  /**
   * recording: {id, duration, sample_rate, tile_seconds}; `onTile` is called when a tile arrived
   * (to redraw) and `onError(message)` when one could not be loaded.
   */
  constructor({ recording, windowSize, dbRange, colormap, onTile, onError }) {
    this.recording = recording;
    this.windowSize = windowSize;
    this.onTile = onTile;
    this.onError = onError;
    const hop = windowSize / 2;
    const columnsPerTile = Math.ceil((recording.tile_seconds * recording.sample_rate) / hop);
    this.tileSeconds = (columnsPerTile * hop) / recording.sample_rate;
    this.tiles = new Map(); // index -> parsed tile, in order of use
    this.requested = new Set();
    this.disposed = false;
    this.setAppearance(dbRange, colormap);
  }

  /** New dB range / colormap: tiles are recoloured when next drawn. */
  setAppearance(dbRange, colormap) {
    this.appearance = `${dbRange.join(',')}|${colormap}`;
    this.dbRange = dbRange;
    this.colormap = colormap;
    this.colorLookup = null; // built on the first tile drawn, as a tile says which dB its 8 bits span
  }

  tileIndices(t0, t1) {
    const first = Math.max(0, Math.floor(t0 / this.tileSeconds));
    const last = Math.floor(Math.min(t1, this.recording.duration - 1e-6) / this.tileSeconds);
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
  }

  /** Whether every tile covering [t0, t1] has arrived. */
  covers(t0, t1) {
    return this.tileIndices(t0, t1).every(k => this.tiles.has(k));
  }

  /** Request the tiles of [t0, t1] and one more on each side. */
  prefetch(t0, t1) {
    const wanted = this.tileIndices(t0 - this.tileSeconds, t1 + this.tileSeconds);
    for (const k of wanted) {
      if (this.tiles.has(k) || this.requested.has(k)) continue;
      this.requested.add(k);
      fetchSpectrogramTile(this.recording.id, k, this.windowSize)
        .then(buffer => {
          if (this.disposed) return;
          this.tiles.set(k, parseTile(buffer));
          this.evict(this.tileIndices(t0, t1));
          this.onTile();
        })
        .catch(err => { if (!this.disposed) this.onError(`Spectrogram tile ${k}: ${err.message}`); })
        .finally(() => this.requested.delete(k));
    }
  }

  evict(keep) {
    for (const k of this.tiles.keys()) {
      if (this.tiles.size <= MAX_CACHED_TILES) break;
      if (!keep.includes(k)) this.tiles.delete(k);
    }
  }

  paint(tile) {
    if (tile.paintedWith === this.appearance && tile.canvas) return tile.canvas;
    if (!tile.cols) return null;
    if (!this.colorLookup) {
      // 8-bit value -> position in the colormap, for the dB range being displayed
      const [lo, hi] = this.dbRange;
      const colors = colorTable(COLORMAPS[this.colormap]);
      this.colorLookup = new Uint8ClampedArray(256 * 3);
      for (let v = 0; v < 256; v++) {
        const db = tile.db_floor + (v / 255) * (tile.db_ceiling - tile.db_floor);
        const k = Math.round(255 * Math.min(1, Math.max(0, (db - lo) / (hi - lo)))) * 3;
        this.colorLookup.set(colors.subarray(k, k + 3), v * 3);
      }
    }
    const canvas = tile.canvas || document.createElement('canvas');
    canvas.width = tile.cols;
    canvas.height = tile.rows;
    const context = canvas.getContext('2d');
    const image = context.createImageData(tile.cols, tile.rows);
    const out = image.data;
    for (let i = 0; i < tile.pixels.length; i++) {
      const v = tile.pixels[i] * 3;
      out[i * 4] = this.colorLookup[v];
      out[i * 4 + 1] = this.colorLookup[v + 1];
      out[i * 4 + 2] = this.colorLookup[v + 2];
      out[i * 4 + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    tile.canvas = canvas;
    tile.paintedWith = this.appearance;
    return canvas;
  }

  /**
   * Draw seconds [t0, t1] and frequencies [f0, f1] (Hz) into a width x height canvas context.
   * Time not covered by a loaded tile is left as it was.
   */
  draw(context, t0, t1, f0, f1, width, height) {
    const fmax = this.recording.sample_rate / 2;
    for (const k of this.tileIndices(t0, t1)) {
      const tile = this.tiles.get(k);
      if (!tile) continue;
      const canvas = this.paint(tile);
      if (!canvas) continue;
      const tileEnd = tile.t0 + tile.cols * tile.column_seconds;
      const a = Math.max(t0, tile.t0), b = Math.min(t1, tileEnd);
      if (b <= a) continue;
      context.drawImage(
        canvas,
        (a - tile.t0) / tile.column_seconds, (1 - f1 / fmax) * tile.rows,
        (b - a) / tile.column_seconds, ((f1 - f0) / fmax) * tile.rows,
        ((a - t0) / (t1 - t0)) * width, 0, ((b - a) / (t1 - t0)) * width, height,
      );
    }
  }

  dispose() {
    this.disposed = true;
    this.tiles.clear();
  }
}
