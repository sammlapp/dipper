import { useState, useEffect } from 'react';
import { Slider, Switch } from '@mui/material';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const snap = (value, min, step) => Math.round((value - min) / step) * step + min;

/**
 * A number you can type into: no spinner arrows, committed on Enter or blur, and clamped to
 * the allowed range (and snapped to the step) instead of rejected. Escape restores the old value.
 */
function ValueInput({ value, min, max, step, unit, disabled, onCommit, width = 64 }) {
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setDraft(String(value)); }, [value, focused]);

  const commit = () => {
    const parsed = parseFloat(draft);
    if (Number.isNaN(parsed)) { setDraft(String(value)); return; }
    const next = clamp(snap(parsed, min, step), min, max);
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <span className="rv-value">
      <input
        type="text" inputMode="decimal" value={draft} disabled={disabled} style={{ width }}
        onFocus={(e) => { setFocused(true); e.target.select(); }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => { setFocused(false); commit(); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.target.blur();
          if (e.key === 'Escape') { setDraft(String(value)); e.target.blur(); }
        }}
      />
      {unit && <span className="rv-unit">{unit}</span>}
    </span>
  );
}

function Row({ label, hint, children, stacked }) {
  return (
    <div className={`rv-row${stacked ? ' stacked' : ''}`}>
      <div className="rv-row-head"><span className="rv-row-label">{label}</span>{children}</div>
      {hint && <div className="rv-hint">{hint}</div>}
    </div>
  );
}

export function SwitchField({ label, hint, checked, disabled, onChange }) {
  return (
    <Row label={label} hint={hint}>
      <Switch size="small" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </Row>
  );
}

/** Slider with an editable value; typing may go beyond nothing: values clamp to [min, max]. */
export function SliderField({ label, hint, value, min, max, step = 1, unit, disabled, onChange }) {
  return (
    <Row label={label} hint={hint} stacked>
      <ValueInput value={value} min={min} max={max} step={step} unit={unit} disabled={disabled} onCommit={onChange} />
      <Slider size="small" className="rv-slider" value={value} min={min} max={max} step={step} disabled={disabled} onChange={(_, v) => onChange(v)} />
    </Row>
  );
}

/** Two-thumb slider with an editable low and high value. */
export function RangeField({ label, hint, value, min, max, step = 1, unit, disabled, minGap = 0, onChange }) {
  const [low, high] = value;
  return (
    <Row label={label} hint={hint} stacked>
      <span className="rv-range-values">
        <ValueInput value={low} min={min} max={high - minGap} step={step} disabled={disabled} onCommit={(v) => onChange([v, high])} />
        <span className="rv-unit">to</span>
        <ValueInput value={high} min={low + minGap} max={max} step={step} unit={unit} disabled={disabled} onCommit={(v) => onChange([low, v])} />
      </span>
      <Slider size="small" className="rv-slider" value={value} min={min} max={max} step={step} disabled={disabled} disableSwap
        onChange={(_, v) => { if (v[1] - v[0] >= minGap) onChange(v); }} />
    </Row>
  );
}

/** − value + for small whole numbers. */
export function StepperField({ label, hint, value, min, max, onChange }) {
  return (
    <Row label={label} hint={hint}>
      <span className="rv-stepper">
        <button onClick={() => onChange(clamp(value - 1, min, max))} disabled={value <= min} aria-label={`Decrease ${label}`}>−</button>
        <ValueInput value={value} min={min} max={max} step={1} width={36} onCommit={onChange} />
        <button onClick={() => onChange(clamp(value + 1, min, max))} disabled={value >= max} aria-label={`Increase ${label}`}>+</button>
      </span>
    </Row>
  );
}

export function SettingsSection({ title, children }) {
  return (
    <section className="rv-section">
      <h4>{title}</h4>
      <div className="rv-section-body">{children}</div>
    </section>
  );
}
