export const NEAR_BLACK = 'rgba(15, 15, 15, 0.85)';
export const NEAR_WHITE = 'rgba(245, 245, 245, 0.9)';

/**
 * Horizontal reference-frequency line drawn over a spectrogram image.
 *
 * Positioned from the clip's `frequency_range` ([lowest, highest] Hz), which the backend
 * returns with every rendered spectrogram. The image's frequency axis is linear with the
 * highest frequency at the top, so the line needs no re-render when its frequency changes.
 * Must be placed inside a `position: relative` container that is the size of the image.
 */
function FrequencyLine({ frequency, frequencyRange, color = NEAR_BLACK }) {
  if (!frequencyRange || frequencyRange.length !== 2) return null;
  const [low, high] = frequencyRange;
  if (!(frequency >= low && frequency <= high) || high <= low) return null;
  const topPercent = ((high - frequency) / (high - low)) * 100;
  return (
    <div
      className="frequency-line"
      title={`${frequency} Hz`}
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: `${topPercent}%`,
        height: 0,
        borderTop: `1px solid ${color}`,
        pointerEvents: 'none',
      }}
    />
  );
}

export default FrequencyLine;
