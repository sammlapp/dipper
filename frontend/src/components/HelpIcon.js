import { useState, useRef } from 'react';

const HELP_TOOLTIPS = {
  // Inference
  'inference-file-selection': 'Select audio files, a folder, glob patterns, or a file list to process.',
  'inference-time-filter': 'Process only files whose start time (read from the file name) falls in a date range and/or time of day. Give the time zone of the file names and of the ranges; they can differ.',
  'inference-overlap': 'How much consecutive analysis windows overlap (0 = none). Overlapping clips can improve detection at window edges.',
  'inference-batch-size': 'Audio segments processed at once. Use 1 for CPU; 64–1024 for GPU. Default auto-selects batch size based on your hardware and the selected model.',
  'inference-workers': 'Parallel CPU threads for data loading. 0 is safest and often best on MacOS; 5-16 is optimal for most servers. Default auto-selects the number of workers based on your hardware and the selected model.',
  'inference-python-env': 'Use a custom conda/Python environment instead of the bundled one.',
  'inference-testing-mode': 'Run on a small subset to verify configuration before full processing.',
  'inference-tasks': 'Create a task to queue it, or Create and Run to start immediately.',

  'inference-deployment': 'A deployment is a recorder at a place (e.g. one SD card). Scores are stored per deployment, so choose names you can tell apart later. "From file path" uses a folder or file-name part of each audio file path.',
  'inference-db-write': 'Scores go straight into the project database in batches; nothing is held in memory for the whole run. Larger batches are faster but use more memory.',

  // Project
  'project-model': 'The model and class list are fixed for the life of the project: the database stores one score per class for every clip.',
  'project-class-list': 'Only these classes are stored. Choose the species you care about to keep the database small; the class list cannot be changed after creating the project.',
  'project-user-id': 'Your name or initials. It is saved with each annotation you make, so annotations from different people can be told apart.',

  // Annotation tasks
  'annotation-task-recipes': 'Presets for common workflows: they fill in the selection, stratification and review settings. You still choose the species, and can change any setting afterwards.',
  'annotation-task-classes': 'Clips are selected separately for each class you choose.',
  'annotation-task-selection': 'Highest scoring: the top clips. Random: random clips (set a seed to repeat). Score-binned: a random sample of clips from each score percentile bin, e.g. to estimate precision across score ranges (a seed makes it repeatable). All above a score: every clip scoring at least the minimum score (set under Filters). Otherwise the count applies to each stratum below.',
  'annotation-task-review': 'How the Review tab presents the task: clips are grouped into bins (class, deployment, date); a bin is finished when enough clips are labeled "yes" or "no", or all are labeled.',

  // RIBBIT
  'ribbit-overview': 'RIBBIT detects species with periodic, pulsed vocalizations (frogs, toads, insects) by searching for rhythmic energy fluctuations at a target pulse rate.',
  'ribbit-class-name': 'Label for the output score column in the CSV. Use the species name or a short identifier.',
  'ribbit-signal-band': 'Frequency range (Hz) where the target vocalization is loudest. Choose a narrow band centered on the call energy.',
  'ribbit-pulse-rate': 'Expected range of pulses per second (repetition rate) for the target species. Check a spectrogram to measure this.',
  'ribbit-clip-duration': 'Length of each analysis window (sec). Should be ~2× the call duration, or long enough to contain at least 5 pulses.',
  'ribbit-clip-overlap': 'Overlap between consecutive windows (sec). Increasing overlap reduces the chance of a call being split across two windows.',
  'ribbit-spec-window-samples': 'FFT window size (samples) used to compute the spectrogram. Larger values give finer frequency resolution but coarser time resolution; smaller values do the opposite. Default is 512.',
  'ribbit-audio-sample-rate': 'Audio is resampled to this rate (Hz) before spectrogram computation. Choose ≥2× the highest frequency of interest (signal band or noise bands). Default is 32000.',
  'ribbit-noise-bands': 'Frequency ranges to subtract from the signal band. Use low-frequency bands (0–200 Hz) to suppress mic pops/clicks. Add bands around confusion species.',

  // CWT Detector
  'cwt-overview': 'Detects accelerating sequences of peaks via continuous wavelet transform. Designed for Ruffed Grouse drumming; customisable for other species with similar accelerating pulse patterns.',
  'cwt-class-name': 'Label for the output score column in the CSV. Use the species name or a short identifier.',
  'cwt-sample-rate': 'Audio is resampled to this rate (Hz) before analysis. Choose ≥2× the target frequency. Lower values (e.g. 400 Hz) speed up the CWT dramatically for low-frequency sounds.',
  'cwt-window-len': 'Length of each analysis window (sec). The CWT is computed independently on each window. Incomplete final windows are discarded.',
  'cwt-center-frequency': 'Target frequency (Hz) for the wavelet transform — should match the dominant frequency of the sound being detected.',
  'cwt-wavelet': 'PyWavelets wavelet name (e.g. "morl" for Morlet). See pywt.wavelist() for options.',
  'cwt-peak-threshold': 'Minimum normalised CWT amplitude (0–1) for a time point to be considered a peak.',
  'cwt-peak-separation': 'Minimum time (sec) between successive peaks. Prevents double-counting a single impulse.',
  'cwt-dt-range': 'Allowed time interval (sec) between consecutive points in a candidate sequence. Points outside this range are rejected.',
  'cwt-dy-range': 'Allowed change in inter-pulse interval between consecutive points. Negative upper bound enforces acceleration.',
  'cwt-d2y-range': 'Allowed change in acceleration between consecutive points. Constrains how smoothly the sequence must accelerate.',
  'cwt-max-skip': 'Maximum number of consecutive invalid points allowed before a sequence is terminated.',
  'cwt-duration-range': 'Minimum and maximum total duration (sec) of a valid detected sequence.',
  'cwt-points-range': 'Minimum and maximum number of peaks in a valid detected sequence.',

  // Training
  'training-mode': 'Choose between fine-tuning a pre-trained model or training from scratch.',
  'training-model-source': 'Use a model from the zoo or load a locally saved model file.',
  'training-model-selection': 'Pre-trained base model whose feature extractor will be reused.',
  'training-local-model': 'Path to a locally saved .pt model to continue training from.',
  'training-cnn-architecture': 'CNN backbone architecture when training from scratch.',
  'training-clip-duration': 'Duration (seconds) of each audio clip fed to the model.',
  'training-sample-rate': 'Audio sample rate in Hz used during training.',
  'training-spec-window': 'STFT window size (samples) for spectrogram generation.',
  'training-low-freq': 'Low-pass frequency cutoff for the spectrogram (Hz).',
  'training-high-freq': 'High-pass frequency cutoff for the spectrogram (Hz).',
  'training-fully-annotated': 'CSVs where every clip is labeled for all target classes (one-hot or list format).',
  'training-single-class': 'CSVs from binary review sessions (yes/no/uncertain) for a single species each.',
  'training-background': 'Optional CSV of noise/ambient segments used as explicit negatives during training.',
  'training-class-list': 'Target class names (comma or newline separated). Auto-detected from fully annotated files if left empty.',
  'training-root-folder': 'Base directory for resolving relative file paths in annotation CSVs.',
  'training-evaluation': 'Optional held-out dataset for unbiased evaluation. Uses 80/20 split if omitted.',
  'training-batch-size': 'Samples per training step. 128–512 for GPU; 32–64 for CPU.',
  'training-workers': 'Parallel data-loading processes. 2–4 is good for most systems.',
  'training-freeze': 'Keep pre-trained feature extractor weights fixed; only trains the classifier. Recommended for small datasets.',
  'training-augmentation-variants': 'Augmented copies created per sample when feature extractor is frozen. More variants help small datasets.',
  'training-feature-extractor-lr': 'Learning rate for the feature extractor when unfrozen. Keep very small (e.g. 0.00001).',
  'training-classifier-lr': 'Learning rate for the final classification layers (e.g. 0.001).',
  'training-multi-layer': 'Add hidden layers to the classifier head for more complex decision boundaries.',
  'training-output': 'Where the trained model, config, and logs will be saved.',
  'training-python-env': 'Use a custom conda/Python environment instead of the bundled one.',
  'training-testing-mode': 'Run a quick test pass on a small subset to verify setup.',

  // Extraction
};

function HelpIcon({ section, className = '' }) {
  const [visible, setVisible] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const iconRef = useRef(null);
  const tooltip = HELP_TOOLTIPS[section];

  const handleMouseEnter = () => {
    if (!tooltip) return;
    const rect = iconRef.current?.getBoundingClientRect();
    if (rect) {
      setPos({ top: rect.bottom + 6, left: rect.left });
    }
    setVisible(true);
  };

  const handleMouseLeave = () => setVisible(false);

  const handleClick = () => {
    setVisible(false);
    const tabChangeEvent = new CustomEvent('changeTab', { detail: { tabId: 'help' } });
    window.dispatchEvent(tabChangeEvent);
    setTimeout(() => {
      const helpNavEvent = new CustomEvent('navigateToHelp', { detail: { section } });
      window.dispatchEvent(helpNavEvent);
    }, 100);
  };

  return (
    <>
      <span
        ref={iconRef}
        className={`help-icon ${className}`}
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleClick();
          }
        }}
      >
        ?
      </span>
      {visible && tooltip && (
        <div
          className="help-icon-tooltip"
          style={{ top: pos.top, left: pos.left }}
        >
          {tooltip}
          <span className="help-icon-tooltip-hint">Click for full details</span>
        </div>
      )}
    </>
  );
}

export default HelpIcon;
