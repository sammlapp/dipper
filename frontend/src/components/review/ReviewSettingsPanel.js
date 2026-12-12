import { useState } from 'react';
import { Tabs, Tab, FormControl, Select, MenuItem } from '@mui/material';
import { SwitchField, SliderField, RangeField, StepperField, SettingsSection } from './SettingControls';
import { DEFAULT_REVIEW_SETTINGS } from '../../utils/reviewSettings';
import { COLORMAP_LABELS } from '../../utils/spectrogramTiles';
import { nameTypeLabel } from '../../hooks/useClassNames';


/**
 * Review settings, grouped by what they affect. Changes apply immediately; the Review tab
 * re-renders spectrograms (debounced) only for the keys that change the rendered image.
 */
function ReviewSettingsPanel({
  classNames, settings, onChange, taskMode, hasTask, csvColumns, audioRoot, onAudioRootChange, onBrowseAudioRoot, audioRootApplies, onCreateColumn, onSaveSettings, onLoadSettings, onReset,
}) {
  const [tab, setTab] = useState(0);
  const [newColumn, setNewColumn] = useState('');
  const set = (key, value) => onChange({ ...settings, [key]: value });
  return (
    <div className="rv-settings">
      <Tabs value={tab} onChange={(_, v) => setTab(v)} variant="scrollable" scrollButtons="auto">
        <Tab label="Spectrogram" /><Tab label="Layout" /><Tab label="General" />
      </Tabs>

      {tab === 0 && (
        <>
          <SettingsSection title="Rendering">
            <div className="rv-row">
              <div className="rv-row-head">
                <span className="rv-row-label">Window size</span>
                <FormControl size="small"><Select value={settings.spec_window_size} onChange={(e) => set('spec_window_size', e.target.value)}>
                  {[256, 512, 1024, 2048].map(n => <MenuItem key={n} value={n}>{n}</MenuItem>)}
                </Select></FormControl>
              </div>
            </div>
            <div className="rv-row">
              <div className="rv-row-head">
                <span className="rv-row-label">Colormap</span>
                <FormControl size="small"><Select value={settings.spectrogram_colormap} onChange={(e) => set('spectrogram_colormap', e.target.value)}>
                  {Object.entries(COLORMAP_LABELS).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
                </Select></FormControl>
              </div>
            </div>
            <RangeField label="dB range" unit="dB" value={settings.dB_range} min={-120} max={0} step={5} minGap={5}
              hint="Raising the range brightens the image; narrowing it adds contrast." onChange={(v) => set('dB_range', v)} />
            <SwitchField label="Normalize audio" checked={settings.normalize_audio} onChange={(v) => set('normalize_audio', v)} />
          </SettingsSection>

          <SettingsSection title="Frequency range">
            <SwitchField label="Crop frequencies (bandpass)" checked={settings.use_bandpass} onChange={(v) => set('use_bandpass', v)} />
            <RangeField label="Shown range" unit="Hz" value={settings.bandpass_range} min={0} max={24000} step={100} minGap={100}
              disabled={!settings.use_bandpass} onChange={(v) => set('bandpass_range', v)} />
          </SettingsSection>

          <SettingsSection title="Image size">
            <SwitchField label="Resize images" checked={settings.resize_images} onChange={(v) => set('resize_images', v)} />
            <SliderField label="Width" unit="px" value={settings.image_width} min={100} max={1600} step={50} disabled={!settings.resize_images} onChange={(v) => set('image_width', v)} />
            <SliderField label="Height" unit="px" value={settings.image_height} min={50} max={800} step={50} disabled={!settings.resize_images} onChange={(v) => set('image_height', v)} />
          </SettingsSection>

          <SettingsSection title="Reference line">
            <SwitchField label="Show reference frequency" checked={settings.show_reference_frequency} onChange={(v) => set('show_reference_frequency', v)}
              hint="Drawn over the spectrogram, so changing it is instant." />
            <SwitchField label="Light line" checked={settings.reference_line_light} disabled={!settings.show_reference_frequency}
              hint="Near-white instead of near-black; use it with dark colormaps." onChange={(v) => set('reference_line_light', v)} />
            <SliderField label="Frequency" unit="Hz" value={settings.reference_frequency} min={100} max={20000} step={100}
              disabled={!settings.show_reference_frequency} onChange={(v) => set('reference_frequency', v)} />
          </SettingsSection>
        </>
      )}

      {tab === 1 && (
        <>
          <SettingsSection title="Grid">
            <StepperField label="Columns" value={settings.grid_columns} min={1} max={10} hint="Ctrl/Cmd + and − also change this." onChange={(v) => set('grid_columns', v)} />
            <StepperField label="Rows per page" value={settings.grid_rows} min={1} max={10} onChange={(v) => set('grid_rows', v)} />
          </SettingsSection>
          <SettingsSection title="Cards">
            <SwitchField label="Comment boxes" checked={settings.show_comments} onChange={(v) => set('show_comments', v)} hint="Ctrl/Cmd + Shift + C toggles." />
            <SwitchField label="File name and time" checked={settings.show_file_name} onChange={(v) => set('show_file_name', v)} />
            <SwitchField label="Yes / no / uncertain buttons" checked={settings.show_binary_controls} onChange={(v) => set('show_binary_controls', v)} />
            <SwitchField label="Score bar & rank" checked={settings.show_score} onChange={(v) => set('show_score', v)} hint="The clip's #rank in its bin and its model score. Hiding them leaves less space around the spectrogram." />
          </SettingsSection>
        </>
      )}

      {tab === 2 && (
        <>
          {classNames.nameTypes.length > 0 && (
            <SettingsSection title="Class names">
              <div className="rv-row">
                <div className="rv-row-head">
                  <span className="rv-row-label">Names shown</span>
                  <FormControl size="small"><Select value={classNames.nameType ?? ''} displayEmpty onChange={(e) => classNames.setNameType(e.target.value || null)}>
                    <MenuItem value="">Class labels</MenuItem>
                    {classNames.nameTypes.map(type => <MenuItem key={type} value={type}>{nameTypeLabel(type)}</MenuItem>)}
                  </Select></FormControl>
                </div>
                <div className="rv-hint">The model's own names for its classes, shown throughout Dipper. Labels are always saved as class labels.</div>
              </div>
            </SettingsSection>
          )}
          <SettingsSection title="Behavior">
            <SwitchField label="Keyboard shortcuts" checked={settings.keyboard_shortcuts_enabled} onChange={(v) => set('keyboard_shortcuts_enabled', v)} hint="Ignored while typing in a text field." />
            <SwitchField label="Autoplay the next clip after labeling" checked={settings.autoplay_on_advance} onChange={(v) => set('autoplay_on_advance', v)} />
            {taskMode && <SwitchField label="Go to the next unfinished bin when one is resolved" checked={settings.next_bin_when_complete} onChange={(v) => set('next_bin_when_complete', v)} />}
          </SettingsSection>

          {audioRootApplies && (
            <SettingsSection title="Audio root">
              <div className="rv-row">
                <div className="rv-row-head">
                  <input type="text" value={audioRoot} onChange={(e) => onAudioRootChange(e.target.value)} placeholder="Leave empty for absolute paths" className="rv-text" />
                  <button onClick={onBrowseAudioRoot} type="button">Choose…</button>
                </div>
                <div className="rv-hint">Base folder for relative paths in the “file” column of a CSV. Defaults to the CSV's folder.</div>
              </div>
            </SettingsSection>
          )}

          {!hasTask && (
            <SettingsSection title="Annotation column">
              <div className="rv-row">
                <div className="rv-row-head">
                  <span className="rv-row-label">Column</span>
                  <FormControl size="small"><Select value={settings.annotation_column} onChange={(e) => set('annotation_column', e.target.value)}>
                    {csvColumns.map(col => <MenuItem key={col} value={col}>{col}</MenuItem>)}
                  </Select></FormControl>
                </div>
                <div className="rv-hint">Holds yes / no / uncertain.</div>
              </div>
              <div className="rv-row">
                <div className="rv-row-head">
                  <input type="text" placeholder="New column name" value={newColumn} onChange={(e) => setNewColumn(e.target.value)} className="rv-text" />
                  <button disabled={!newColumn.trim() || csvColumns.includes(newColumn.trim())} onClick={() => { onCreateColumn(newColumn.trim()); setNewColumn(''); }}>Create and use</button>
                </div>
              </div>
            </SettingsSection>
          )}
        </>
      )}

      <SettingsSection title="Settings file">
      <div className="rv-buttons">
        <button onClick={onSaveSettings}>Save to file…</button>
        <button onClick={onLoadSettings}>Load from file…</button>
        <button onClick={() => { if (window.confirm('Reset all review settings to their defaults?')) onReset(DEFAULT_REVIEW_SETTINGS); }}>Reset</button>
      </div>
      </SettingsSection>
    </div>
  );
}

export default ReviewSettingsPanel;
