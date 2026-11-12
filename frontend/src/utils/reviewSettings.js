/** Default Review tab settings and the spectrogram-rendering subset of them. */

export const DEFAULT_REVIEW_SETTINGS = {
  // Spectrogram rendering (these change the images the backend renders)
  spec_window_size: 512,
  spectrogram_colormap: 'greys_r',
  dB_range: [-110, -30],
  use_bandpass: false,
  bandpass_range: [500, 8000],
  normalize_audio: false,
  resize_images: true,
  image_width: 400,
  image_height: 200,
  // Drawn by the UI over the spectrogram; never re-renders
  show_reference_frequency: false,
  reference_frequency: 1000,
  reference_line_light: false, // near-white line instead of near-black (for dark colormaps)
  // Layout
  grid_rows: 3,
  grid_columns: 4,
  show_comments: false,
  show_file_name: false,
  show_binary_controls: true,
  enable_bounding_boxes: false,
  // Behavior
  keyboard_shortcuts_enabled: true,
  autoplay_on_advance: false,
  next_bin_when_complete: true,
  // Plain-CSV view
  annotation_column: 'annotation',
  clip_duration: 3.0,
};

export const RENDER_KEYS = [
  'spec_window_size', 'spectrogram_colormap', 'dB_range', 'use_bandpass', 'bandpass_range',
  'normalize_audio', 'resize_images', 'image_width', 'image_height',
];

/** The settings the backend's /clips/batch endpoint needs (also shared with the Explore tab). */
export const pickRenderSettings = (settings) => Object.fromEntries(RENDER_KEYS.map(key => [key, settings[key]]));

/** Throws a readable message if the dB range is unusable. */
export function validateDbRange([min, max]) {
  if (!(min < max)) throw new Error('dB min must be below dB max');
  if (min < -200 || max > 50) throw new Error('dB range must stay between -200 and 50');
  if (max - min < 5) throw new Error('dB range must span at least 5 dB');
}
