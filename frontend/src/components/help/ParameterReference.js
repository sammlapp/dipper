import { HelpLink } from './parts';

// Reference for the settings of the model-run form (and of the RIBBIT / CWT detectors) and of the Training form.
// The ids are the targets of the ? icons next to those fields (HelpIcon.js).
export function ModelRunReference() {
  return (
    <div>
          <h4 id="inference-file-selection">Audio File Selection</h4>
          <p><strong>Select Files:</strong> Choose individual audio files to process. Use this for small datasets or when you need precise control over which files to analyze.</p>

          <p><strong>Select Folder (default):</strong> Choose a folder and the system will recursively find all audio files of the selected extensions. This is the most common option for processing entire datasets. The extensions to include (all supported audio formats by default) are a list under <em>Advanced Settings</em>, where you can also type other extensions to add.</p>

          <p><strong>Glob Patterns:</strong> Use advanced pattern matching for complex file selection across multiple directories, one pattern per line. Every file a pattern matches is used and no extension filtering is applied, so write the extension in the pattern (the Advanced Settings extension list does not apply). Examples:</p>
          <ul>
            <li><code>/Users/name/recordings/**/*.wav</code> - All WAV files in recordings and subdirectories</li>
            <li><code>/data/project_&#123;2023,2024&#125;/**/*.&#123;wav,mp3&#125;</code> - WAV and MP3 files from specific years</li>
            <li><code>/recordings/site_*/morning_*.wav</code> - Specific naming patterns</li>
          </ul>

          <p><strong>File List:</strong> Provide a text file with one audio file path per line. Useful when you have a pre-defined list of files to process.</p>
          <div className="help-code-block">
            <strong>Example file list (filelist.txt):</strong><br />
            <code>/Users/name/audio/recording1.wav<br />
              /Users/name/audio/recording2.wav<br />
              /Users/name/audio/subfolder/recording3.mp3</code>
          </div>

          <h4 id="inference-time-filter">Date and Time Filter</h4>
          <p>
            Tick <em>Only files recorded in a date range or time of day</em> to process only some of the selected files, for example one season,
            or only the dawn chorus. The recording start time is read from the timestamp in each file name, and the form shows how many of the selected files match.
            Scores are only produced for matching files, and the deployment preview counts only those files.
          </p>
          <ul>
            <li><strong>Time zone of the file names:</strong> the zone the recorder's clock (and so the file names) used. Many recorders use local time, others UTC.</li>
            <li><strong>Time zone of the ranges:</strong> the zone in which you write the dates and times below. Start times are converted from the file-name zone to this one before comparing, so the two can differ (for example file names in UTC and a dawn window in local time).</li>
            <li><strong>Dates:</strong> first and last date, both included. A file belongs to the date its recording starts on, in the zone of the ranges.</li>
            <li><strong>Start time:</strong> earliest and latest time of day, both included. If the end is earlier than the start the range wraps midnight (22:00 to 04:00 keeps night recordings).</li>
          </ul>
          <p>
            Use dates, times, or both; a file must satisfy both. Only the start of each recording is checked, not its length. Every selected file must have a
            timestamp in its name: if some do not, the form and the run report an error naming examples, so restrict the selection (for example with a glob pattern) to files that do.
            Times that do not exist or occur twice at a daylight-saving change are not flagged. The filter only chooses files; the recording times stored in the project
            are still the clock times in the file names, labeled UTC.
          </p>

          <h4 id="inference-models">Model Selection</h4>
          <p>
            The model is chosen when the project is created and cannot change afterwards (a run scores audio with the project's model). Supported models:
            <strong> BirdNET V2.4</strong> and <strong>BirdNET V3.0.1</strong> (global bird classifiers), <strong>Perch</strong> and <strong>Perch 2</strong> (global classifiers),
            <strong> HawkEars v1.0.8</strong> and <strong>HawkEars v2.3</strong> (North American birds; a low-band version of v1 covers Ruffed and Spruce Grouse), <strong>BirdSet</strong> models, the <strong>RIBBIT</strong> and <strong>CWT</strong> pulse detectors (below),
            and a local model file you trained. BirdNET V2.4, Perch, BirdSet and HawkEars v1 scores are logits (any real number, 0 = 50% confidence); BirdNET V3 and HawkEars v2 score 0 to 1. Developers, licenses and citations of these models are listed under <HelpLink to="ref-model-attribution">Model attribution and licenses</HelpLink>.
          </p>

          <h4 id="inference-overlap">Overlap Setting</h4>
          <p><strong>Overlap (0.0-1.0):</strong> Controls how much consecutive analysis windows overlap. Typically we pass non-overlapping clips, but overlap can be used to increase the probability of detecting sounds that would otherwise be split across clips.</p>
          <ul>
            <li><strong>0 (No overlap):</strong> Fastest processing, but may miss calls at window edges</li>
            <li><strong>1:</strong> Overlap sequential clips by 1.0 seconds</li>
            <li><strong>Other</strong> </li>

          </ul>
          <p><em>Recommendation:</em> Start with 0 overlap for general use, increase to 50% or more for critical surveys where missing detections is costly. Take note of the clip duration of the selected model (eg 3 sec for BirdNET, 5 sec for Perch)</p>

          <h4 id="inference-batch-size">Batch Size Setting</h4>
          <p><strong>Batch Size:</strong> Number of audio segments processed simultaneously in GPU memory. When using CPU, set to 1. With Auto, a conservative size is chosen for the model and scaled down to the free memory of the GPU (for example 8 GB GPUs get a quarter to a half of the 24 GB defaults). Larger values can be faster if your GPU has memory to spare, depending on the size of the model and spectrogram.</p>
          <ul>
            <li><strong>Small batch (1-4):</strong> Safe for limited CPU inference, slower but stable</li>
            <li><strong>Medium batch (32-128):</strong>If you experience issues with GPU CUDA memory errors</li>
            <li><strong>Large batch (256, 512, 1024):</strong>Recommended when using GPUs and typical models</li>
          </ul>
          <p><em>Troubleshooting:</em> see <HelpLink to="topic-tune-speed">Choose workers and batch size</HelpLink>.</p>
          <p><em>Memory usage:</em> Larger batches require more GPU memory. If you get CUDA out-of-memory errors, reduce batch size.</p>
          <p><em>Performance:</em> Larger batches are more efficient due to parallel processing, but benefit plateaus after optimal size for your hardware.</p>

          <h4 id="inference-workers">Workers Setting</h4>
          <p><strong>Workers (1-8):</strong> Number of parallel CPU threads for data loading and preprocessing. This is PyTorch's num_workers parameter for DataLoader.</p>
          <ul>
            <li><strong>0 workers:</strong> Uses root process for preprocessing. Safe default, sequential processing, minimal CPU usage</li>
            <li><strong>4-8 workers:</strong> Good for most personal computers, balances speed and stability</li>
            <li><strong>10+ workers:</strong> Maximum performance on high-end multi-core computers or clusters</li>
          </ul>
          <p><em>Automatic setting:</em> On Windows with an NVIDIA GPU, Dipper starts with just 2 workers, because every worker needs its own gigabytes of memory and a laptop can run out ("paging file too small", "CUDA error: unknown error"). On a desktop with many cores and plenty of RAM you can raise it to speed up loading, as long as the GPU stays busy.</p>
          <p><em>CPU consideration:</em> More workers use more CPU cores. </p>
          <p><em>I/O bottleneck:</em> Using many workers sometimes causes 'traffic jams' when reading from slow storage like traditional HDD hard drives.</p>

          <h4 id="inference-deployment">Deployment</h4>
          <p>Scores are stored in the project database per <em>deployment</em>, for example a recorder at a site. Either give every file the same deployment name, or derive the name from each file's path (parent folder, grandparent folder, both, or the part of the file name before the first underscore). The form shows how many deployments result, with the first and last names alphabetically.</p>

          <h4 id="inference-db-write">Database Writes</h4>
          <p>Scores are added to the project database as each batch of files finishes and saved to disk every few batches, so a cancelled or crashed run keeps what was saved. Running the same task again skips files that already have scores.</p>

          <h4 id="inference-tasks">Task Management</h4>
          <p><strong>Create Task:</strong> Creates a task but does not start it. Can be started from the task queue.</p>
          <p><strong>Create and Run:</strong> Immediately starts processing with the current configuration.</p>
          <p>Tasks are queued and processed sequentially. You can monitor progress, cancel running tasks, and retry failed tasks in the task queue.</p>

          <h3 id="ribbit-overview">RIBBIT — Pulse Rate Detector</h3>
          <p>
            RIBBIT (Repeat-Interval Based Bioacoustic Identification Tool) detects species with periodic, pulsed
            vocalizations — frogs, toads, insects, and other animals that call with a regular rhythm. It works by
            measuring how much energy fluctuates at a target pulse rate within a user-defined frequency band.
            See: <em>Lapp et al. 2021, Conservation Biology</em>.
          </p>
          <p>
            Unlike neural network models, RIBBIT requires no training data. You configure it by describing your
            target species' call rather than by showing examples. The output is a score per analysis window —
            higher scores indicate stronger periodic energy at the target pulse rate.
          </p>

          <h4 id="ribbit-class-name">Output Class Name</h4>
          <p>The name of the project's single class. Use the species name (e.g. <code>Great Plains Toad</code>); it is what the Project page and annotation tasks call this class.</p>

          <h4 id="ribbit-signal-band">Signal Band</h4>
          <p>The frequency range (Hz) where the target vocalization has its strongest energy. Choose a narrow band centered on the dominant call frequency — the narrower the band, the less chance of including noise from other species.</p>
          <p><em>Example:</em> For Great Plains Toad (~2000–2500 Hz), set <code>[2000, 2500]</code>. Check a spectrogram of a known recording to identify the best range.</p>

          <h4 id="ribbit-pulse-rate">Pulse Rate Range</h4>
          <p>The expected range of pulses per second (repetition rate) for the target species. RIBBIT scores each window based on how much energy fluctuates within this rate range.</p>
          <p><em>How to measure:</em> Open a known recording in a spectrogram viewer and count pulses over a few seconds. Vary the range slightly to account for temperature or individual variation.</p>
          <p><em>Example:</em> Great Plains Toad at ~15 pulses/sec → set <code>[10, 20]</code> to allow some variation.</p>

          <h4 id="ribbit-clip-duration">Clip Duration</h4>
          <p>Length of each analysis window in seconds. Each window is analyzed independently and receives its own score.</p>
          <ul>
            <li>Should be roughly 2× the call duration, or long enough to contain at least 5 pulses.</li>
            <li>For slowly pulsing species (0.5 pulses/sec), use a longer window (≥10 sec) so enough pulses fit.</li>
            <li>Typical range: 0.3–10 sec.</li>
          </ul>

          <h4 id="ribbit-clip-overlap">Clip Overlap</h4>
          <p>How much consecutive windows overlap (seconds). Zero overlap is fastest. Overlap reduces the chance of a call being split across two window boundaries, at the cost of more computation.</p>

          <h4 id="ribbit-spec-window-samples">Spectrogram Window Size</h4>
          <p>The FFT window size (in samples) used to compute the spectrogram that RIBBIT analyzes. This trades off frequency resolution against time resolution:</p>
          <ul>
            <li>Larger values give finer frequency resolution (helpful for narrow signal/noise bands) but coarser time resolution.</li>
            <li>Smaller values give finer time resolution (helpful for fast pulse rates) but coarser frequency resolution.</li>
            <li>Default is 512 samples, which works well for most species.</li>
          </ul>

          <h4 id="ribbit-audio-sample-rate">Audio Sample Rate</h4>
          <p>All audio is resampled to this rate (Hz) before RIBBIT processing. Choose a rate at least 2× the highest frequency of interest — including any noise bands, not just the signal band. Default is 32000 Hz.</p>

          <h4 id="ribbit-noise-bands">Noise Bands</h4>
          <p>Frequency ranges to subtract from the signal band energy. Sounds in these bands are treated as noise and reduce the score. Use noise bands to suppress:</p>
          <ul>
            <li><strong>Microphone artefacts:</strong> A band at 0–200 Hz removes rain drops, wind pops, and digital clicks.</li>
            <li><strong>Confusion species:</strong> Add bands covering other species that call simultaneously.</li>
            <li><strong>Flanking bands:</strong> Two narrow bands directly above and below the signal band help isolate it.</li>
          </ul>

          <h3 id="cwt-overview">CWT Detector — Accelerating Pulse Sequence Detector</h3>
          <p>
            Uses a continuous wavelet transform (CWT) to find sequences of peaks that accelerate over time —
            the characteristic pattern of Ruffed Grouse drumming. Default parameters are tuned for RUGR detection
            as described in <em>Lapp et al. 2023, Wildlife Society Bulletin</em>. The algorithm can be applied to
            any species with a similar accelerating pulse structure by adjusting the parameters.
          </p>
          <p>
            Each detected sequence is stored as a score for the window it falls in (score = sequence length, i.e. number of detected peaks).
            Longer sequences indicate higher confidence detections.
          </p>
          <p><strong>Tip:</strong> Use "Load Default RUGR Parameters" to populate all fields with the published manuscript values.</p>

          <h4 id="cwt-sample-rate">Sample Rate</h4>
          <p>Audio is resampled to this rate before analysis. Choose at least 2× the target frequency. For low-pitched sounds like RUGR drumming (~50 Hz), resampling to 400 Hz dramatically speeds up the CWT while retaining all relevant information.</p>

          <h4 id="cwt-window-len">Window Length</h4>
          <p>Each audio file is analyzed in non-overlapping windows of this length. The CWT signal is normalized within each window, so changing this value can affect detection results. Detections from all windows are aggregated. Incomplete final windows are discarded.</p>

          <h4 id="cwt-center-frequency">Center Frequency</h4>
          <p>The target audio frequency (Hz) for the wavelet transform. Should match the dominant frequency of the sound being detected. For RUGR drumming, 50 Hz captures the low-frequency thump.</p>

          <h4 id="cwt-wavelet">Wavelet</h4>
          <p>The PyWavelets wavelet name to use. <code>morl</code> (Morlet) is appropriate for most bioacoustic pulse detection. See the <a href="https://pywavelets.readthedocs.io" target="_blank" rel="noreferrer">PyWavelets documentation</a> for other options.</p>

          <h4 id="cwt-peak-threshold">Peak Threshold</h4>
          <p>Minimum normalised CWT amplitude (0–1) for a time point to be treated as a peak. The CWT signal is normalised per window before peak finding. Higher values are more selective; lower values are more sensitive.</p>

          <h4 id="cwt-peak-separation">Peak Separation</h4>
          <p>Minimum time (seconds) between successive detected peaks. Prevents a single broad impulse from generating multiple peaks. Default (15/400 ≈ 0.0375 sec) is calibrated for RUGR drumming.</p>

          <h4>Sequence Detection Criteria</h4>
          <p>After peaks are detected, the algorithm searches for accelerating sequences. The following criteria must all be satisfied for a sequence of points to be considered a valid detection:</p>

          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.85rem', marginBottom: 12 }}>
            <thead>
              <tr style={{ background: 'var(--surface-secondary)' }}>
                <th style={{ padding: '6px 10px', textAlign: 'left', border: '1px solid var(--border, #ddd)' }}>Parameter</th>
                <th style={{ padding: '6px 10px', textAlign: 'left', border: '1px solid var(--border, #ddd)' }}>RUGR default</th>
                <th style={{ padding: '6px 10px', textAlign: 'left', border: '1px solid var(--border, #ddd)' }}>Description</th>
              </tr>
            </thead>
            <tbody>
              <tr><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }} id="cwt-dt-range"><strong>&delta;t range</strong></td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>[0.05, 0.8] sec</td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>Allowed time interval between consecutive sequence points. The upper bound also terminates a sequence after a long gap.</td></tr>
              <tr><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }} id="cwt-dy-range"><strong>&delta;y range</strong></td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>[−0.2, 0.0]</td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>Allowed change in inter-pulse interval between consecutive points. A negative upper bound enforces acceleration (intervals must shorten).</td></tr>
              <tr><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }} id="cwt-d2y-range"><strong>&delta;²y range</strong></td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>[−0.05, 0.15]</td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>Allowed change in acceleration between consecutive points. Constrains how smoothly the sequence must accelerate.</td></tr>
              <tr><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }} id="cwt-max-skip"><strong>Max Skip</strong></td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>3 points</td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>Maximum consecutive invalid peaks that can be skipped before a sequence is terminated. Allows the sequence to continue past occasional missed peaks.</td></tr>
              <tr><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }} id="cwt-duration-range"><strong>Duration Range</strong></td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>[1, 15] sec</td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>Minimum and maximum total duration of a valid sequence. Rejects very short noise bursts and unrealistically long sequences.</td></tr>
              <tr><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }} id="cwt-points-range"><strong>Points Range</strong></td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>[9, 100] points</td><td style={{ padding: '5px 10px', border: '1px solid var(--border, #ddd)' }}>Minimum and maximum number of peaks in a valid sequence. The minimum (9) ensures enough points to confirm an accelerating pattern.</td></tr>
            </tbody>
          </table>
    </div>
  );
}

export function TrainingReference() {
  return (
    <div>

          <h4 id="training-model-selection">Base Model Selection</h4>
          <p>Choose a pre-trained model to use as the starting point for training. The model's feature extraction layers will be used, and new classification layers will be trained on your data.</p>

          <h4 id="training-fully-annotated">Fully Annotated Files</h4>
          <p><strong>Fully Annotated Files:</strong> CSV files where every audio clip has been completely labeled for all target classes. These provide the highest quality training data.</p>

          <p><strong>Format 1 - One-hot encoding (recommended):</strong></p>
          <div className="help-code-block">
            file,start_time,end_time,robin,cardinal,blue_jay<br />
            recording1.wav,0.0,3.0,1,0,0<br />
            recording1.wav,3.0,6.0,0,1,1<br />
            recording2.wav,10.0,13.0,0,0,0
          </div>

          <p><strong>Format 2 - List format:</strong></p>
          <div className="help-code-block">
            file,start_time,end_time,labels,complete<br />
            recording1.wav,0.0,3.0,"['robin']",complete<br />
            recording1.wav,3.0,6.0,"['cardinal','blue_jay']",complete<br />
            recording2.wav,10.0,13.0,"[]",complete
          </div>

          <p><em>Best practice:</em> Use Format 1 for simpler processing. Each class column should contain 1 (present) or 0 (absent).</p>

          <h4 id="training-single-class">Single Class Annotations</h4>
          <p><strong>Single Class Annotations:</strong> CSV files from binary review sessions where you've labeled clips for presence/absence of a single species. These are combined to create multi-class training data.</p>

          <div className="help-code-block">
            <strong>Example robin_annotations.csv:</strong><br />
            file,start_time,end_time,annotation<br />
            recording1.wav,0.0,3.0,yes<br />
            recording1.wav,3.0,6.0,no<br />
            recording1.wav,6.0,9.0,uncertain<br />
            recording2.wav,0.0,3.0,no
          </div>

          <p><strong>Usage:</strong> After selecting files, assign each CSV to its corresponding class (e.g., robin_annotations.csv → "robin"). The system treats:</p>
          <ul>
            <li><strong>"yes":</strong> Positive example for that class</li>
            <li><strong>"no":</strong> Negative example for that class</li>
            <li><strong>"uncertain":</strong> Excluded from training (ambiguous)</li>
          </ul>

          <p><em>Note:</em> Other classes are treated as weak negatives (assumed absent but not explicitly labeled).</p>

          <h4 id="training-background">Background Samples</h4>
          <p><strong>Background Samples:</strong> Optional CSV file containing environmental noise or audio segments without any target species. These improve model discrimination by providing explicit negative examples.</p>

          <div className="help-code-block">
            <strong>Example background_samples.csv:</strong><br />
            file,start_time,end_time<br />
            wind_noise.wav,0.0,3.0<br />
            rain_ambient.wav,5.0,8.0<br />
            urban_noise.wav,10.0,13.0<br />
            forest_ambient.wav,0.0,3.0
          </div>

          <p><strong>Usage in training:</strong> Background samples are mixed with training data using "overlay" augmentation at 75% probability, helping the model learn to distinguish target species from environmental sounds.</p>

          <p><em>Best practice:</em> Include 1000-5000 background samples representing the acoustic environments where your model will be deployed.</p>

          <h4 id="training-class-list">Class Configuration</h4>
          <p><strong>Class List:</strong> Defines the target species or sound classes for your model. This determines the model's output structure.</p>

          <div className="help-info-box">
            <strong>Example formats:</strong><br />
            <strong>Comma-separated:</strong> robin, cardinal, blue_jay, wood_thrush<br />
            <strong>Line-separated:</strong><br />
            robin<br />
            cardinal<br />
            blue_jay<br />
            wood_thrush
          </div>

          <p><strong>Auto-population:</strong> If left empty, the system extracts class names from the first fully annotated file using column headers (after file, start_time, end_time).</p>

          <p><strong>Important considerations:</strong></p>
          <ul>
            <li>Class names must exactly match those used in annotation files</li>
            <li>Order affects model output structure but not performance</li>
            <li>More classes require more training data for good performance</li>
            <li>Consider grouping rare species or using hierarchical classification</li>
          </ul>

          <h4 id="training-root-folder">Root Audio Folder</h4>
          <p><strong>Root Audio Folder:</strong> Base directory for resolving relative file paths in your annotation CSVs. This enables portable annotation files that work across different systems.</p>

          <p><strong>Example usage:</strong></p>
          <div className="help-info-box">
            <strong>If your CSV contains:</strong><br />
            <code>site1/morning.wav,0.0,3.0,1,0,0</code><br /><br />
            <strong>And root folder is:</strong><br />
            <code>/Users/researcher/audio_data/</code><br /><br />
            <strong>System looks for:</strong><br />
            <code>/Users/researcher/audio_data/site1/morning.wav</code>
          </div>

          <p><strong>When to use:</strong></p>
          <ul>
            <li>CSV files contain relative paths (recommended for portability)</li>
            <li>Sharing annotation files between team members</li>
            <li>Moving datasets between different computers/servers</li>
          </ul>

          <p><em>Alternative:</em> Use absolute paths in CSV files if you prefer, then leave this field empty.</p>

          <h4 id="training-evaluation">Evaluation File</h4>
          <p><strong>Evaluation File:</strong> Optional separate dataset for unbiased model evaluation. Uses same format as fully annotated training files.</p>

          <p><strong>Purpose:</strong> Provides independent test set for assessing true model performance. Without this, the system uses 80/20 train/validation split from your training data.</p>

          <div className="help-code-block">
            <strong>Example evaluation.csv:</strong><br />
            file,start_time,end_time,robin,cardinal,blue_jay<br />
            test_site1.wav,0.0,3.0,1,0,0<br />
            test_site1.wav,3.0,6.0,0,1,0<br />
            test_site2.wav,10.0,13.0,0,0,1
          </div>

          <p><strong>Best practices:</strong></p>
          <ul>
            <li>When possible, select evaluation data that represents the same conditions as deployment (especially if your training data looks different from your deployment data)</li>
            <li>Include all target classes in evaluation set</li>
            <li>Consider geographic or temporal separation from training data</li>
          </ul>

          <h4 id="training-batch-size">Batch Size Setting</h4>
          <p><strong>Batch Size (8-64):</strong> Number of audio samples processed together in each training step. This is a fundamental PyTorch hyperparameter affecting both performance and model behavior.</p>

          <p><strong>Size recommendations:</strong></p>
          <ul>
            <li><strong>128-512:</strong>GPU Training</li>
            <li><strong>32-64:</strong>CPU Training (slow)</li>
          </ul>

          <p><strong>Trade-offs:</strong></p>
          <ul>
            <li><strong>Larger batches:</strong> More stable gradients, faster training, need more memory</li>
            <li><strong>Smaller batches:</strong> More noise in gradients (can help escape local minima), less memory</li>
          </ul>

          <p><em>Rule of thumb:</em> Start with 128, reduce if you get out-of-memory errors, increase if training is slow and you have spare GPU memory.</p>

          <h4 id="training-workers">Workers Setting</h4>
          <p><strong>Workers (0-8):</strong> Number of parallel processes for loading and preprocessing training data. This is PyTorch's DataLoader num_workers parameter.</p>

          <ul>
            <li><strong>0:</strong> Single-threaded data loading, safest but slowest</li>
            <li><strong>2-4:</strong> Good balance for most systems</li>
            <li><strong>4-8:</strong> High-performance systems with fast storage</li>
          </ul>

          <p><strong>Optimization guidelines:</strong></p>
          <ul>
            <li>Set to number of CPU cores available for training (typically total cores - 2)</li>
            <li>Reduce if you experience system instability or memory issues</li>
            <li>Increase if GPU utilization is low (GPU waiting for data)</li>
          </ul>

          <p><em>Performance tip:</em> Monitor GPU utilization during training. If it's below 90%, try increasing workers.</p>

          <h4 id="training-freeze">Freeze Feature Extractor</h4>
          <p><strong>Freeze Feature Extractor:</strong> Controls which parts of the neural network are updated during training. This is a crucial transfer learning decision.</p>

          <p><strong>Enabled (Recommended for most users):</strong></p>
          <ul>
            <li>Only trains the final classification layers</li>
            <li>Preserves pre-trained feature representations</li>
            <li>Faster training, less GPU memory, prevents overfitting</li>
            <li>Best for small datasets (&lt;5000 samples)</li>
          </ul>

          <p><strong>Disabled (Advanced users):</strong></p>
          <ul>
            <li>Fine-tunes the entire network including feature extractor</li>
            <li>Can achieve better performance with sufficient data</li>
            <li>Requires large datasets (&gt;10000 samples) to avoid overfitting</li>
            <li>Much slower training, needs more GPU memory</li>
          </ul>

          <p><em>Decision guide:</em> Keep enabled unless you have &gt;10,000 labeled samples and understand the risks of overfitting.</p>

          <h4 id="training-augmentation-variants">Augmentation Variants</h4>
          <p><strong>Augmentation Variants:</strong> Number of augmented versions created for each training sample when the feature extractor is frozen. Only appears when "Freeze Feature Extractor" is enabled.</p>
          <ul>
            <li><strong>Purpose:</strong> Increases training data diversity without requiring more labeled samples</li>
            <li><strong>How it works:</strong> Each audio sample is processed to create multiple augmented versions (time shifts, noise overlay, etc.)</li>
            <li><strong>Default value:</strong> 5 variants per sample</li>
            <li><strong>Range:</strong> 0-20 variants</li>
          </ul>
          <p><strong>Choosing the right value:</strong></p>
          <ul>
            <li><strong>Small datasets (&lt;1000 samples):</strong> Use 8-15 variants for maximum data augmentation</li>
            <li><strong>Medium datasets (1000-5000 samples):</strong> Use 3-8 variants</li>
            <li><strong>Large datasets (&gt;5000 samples):</strong> Use 1-3 variants</li>
          </ul>
          <p><em>Note:</em> More variants increase training time but can improve model generalization, especially with limited training data.</p>

          <h4 id="training-feature-extractor-lr">Feature Extractor Learning Rate</h4>
          <p><strong>Feature Extractor Learning Rate:</strong> Controls how much the pre-trained feature extractor weights are updated during training. Only appears when "Freeze Feature Extractor" is disabled.</p>
          <ul>
            <li><strong>Purpose:</strong> Fine-tunes the feature extraction layers for your specific data</li>
            <li><strong>Default value:</strong> 0.00001 (very small to preserve pre-trained features)</li>
            <li><strong>Range:</strong> 0.000001 - 0.01</li>
            <li><strong>Typical values:</strong> 0.00001 - 0.0001</li>
          </ul>
          <p><strong>Guidelines:</strong></p>
          <ul>
            <li><strong>Conservative approach:</strong> Start with 0.00001 to minimally adjust pre-trained features</li>
            <li><strong>Your data differs from training data:</strong> Try 0.00005 - 0.0001 for more adaptation</li>
            <li><strong>Warning:</strong> Values above 0.001 risk destroying pre-trained representations</li>
          </ul>
          <p><em>Best practice:</em> Use 10-100x smaller learning rate than the classifier to preserve feature quality.</p>

          <h4 id="training-classifier-lr">Classifier Learning Rate</h4>
          <p><strong>Classifier Learning Rate:</strong> Controls how quickly the final classification layers learn. Only appears when "Freeze Feature Extractor" is disabled.</p>
          <ul>
            <li><strong>Purpose:</strong> Adjusts the classification head for your specific classes</li>
            <li><strong>Default value:</strong> 0.001 (standard for classification layers)</li>
            <li><strong>Range:</strong> 0.0001 - 0.1</li>
            <li><strong>Typical values:</strong> 0.0005 - 0.005</li>
          </ul>
          <p><strong>Tuning guidelines:</strong></p>
          <ul>
            <li><strong>Stable training:</strong> 0.001 - 0.003 works well for most cases</li>
            <li><strong>Slow convergence:</strong> Increase to 0.005 - 0.01</li>
            <li><strong>Training instability:</strong> Decrease to 0.0005 - 0.001</li>
            <li><strong>Many classes (&gt;50):</strong> Consider lower values (0.0005 - 0.002)</li>
          </ul>
          <p><em>Relationship:</em> Should be 10-100x higher than feature extractor learning rate for balanced training.</p>

          <h4 id="training-multi-layer">Multi-layer Classifier</h4>
          <p><strong>Multi-layer Classifier:</strong> Controls the architecture of the final classification head. This affects model capacity and learning ability.</p>

          <p><strong>Disabled (Single layer, default):</strong></p>
          <ul>
            <li>Simple linear layer: features → classes</li>
            <li>Fastest training, least overfitting risk</li>
            <li>Sufficient for most bioacoustic classification tasks</li>
          </ul>

          <p><strong>Enabled (Multi-layer):</strong></p>
          <ul>
            <li>Deep classifier: features → hidden layers → classes</li>
            <li>More expressive, can learn complex decision boundaries</li>
            <li>Useful for difficult discrimination tasks</li>
          </ul>

          <p><strong>Hidden Layer Sizes:</strong> Comma-separated numbers defining the architecture. Examples:</p>
          <ul>
            <li><strong>"100":</strong> Single hidden layer with 100 neurons</li>
            <li><strong>"100,50":</strong> Two layers: 100 → 50 → classes</li>
            <li><strong>"200,100,50":</strong> Three layers with decreasing size</li>
          </ul>

          <p><em>Guideline:</em> Start with single layer. Try "100" if single layer performance plateaus. <p>
          </p>
            <p><em>Overfitting:</em> Multi-layer networks are much more prone to over-fitting on small training datasets. If you see performance on the validation set decreasing as training proceeds, that is a clear sign of over-fitting and you should try reducing the number of layers.</p></p>

          <h4 id="training-output">Model Output</h4>
          <p><strong>Save Location:</strong> Directory where the trained model, configuration, and training logs will be saved. The system creates a job folder with:</p>
          <ul>
            <li><strong>trained_model.pth:</strong> PyTorch model file for inference</li>
            <li><strong>training_config.json:</strong> Complete training configuration backup</li>
            <li><strong>Training logs:</strong> Loss curves, validation metrics, debugging info</li>
          </ul>
    </div>
  );
}
