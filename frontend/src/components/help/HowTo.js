import { HelpLink, TabLink, Topic, Note, Keys } from './parts';

/** The pages that need a longer description than the overview card, and task-oriented how-to guides. */
export function Pages() {
  return (
    <>
      <Topic id="project-page" title="Project page: insights and import" summary="Summary, map, species lists, effort, and importing data.">
        <p>
          The <TabLink tab="project">Project</TabLink> tab creates or opens a project; once one is open it has two views. The <b>New Model Run</b> and
          <b> New Annotation Task</b> buttons are at the top, and the <b>Close project</b> button closes the project (needed before opening another).
        </p>
        <h4>Insights</h4>
        <ul>
          <li>A description box for notes about the project (saved automatically).</li>
          <li>At-a-glance tiles: species confirmed, candidate species, deployments, scored clips and annotations. Annotation progress is shown for the user ID entered at the top.</li>
          <li>A <b>site map</b> and the <b>recording effort</b> of each deployment over time: see <HelpLink to="topic-maps">Explore maps</HelpLink>.</li>
          <li>The <b>species panel</b>: see <HelpLink to="topic-species">Detected and confirmed species</HelpLink>.</li>
        </ul>
        <h4>Import</h4>
        <p>Choose what to import: <b>Scores</b>, <b>Annotations</b> or <b>Site metadata</b>. See <HelpLink to="step-metadata">Import the site metadata</HelpLink>, <HelpLink to="topic-import-project">Import from another project or older version</HelpLink> and <HelpLink to="topic-import-annotator">Import an annotator's labels</HelpLink>.</p>
      </Topic>

      <Topic id="annotation-tasks" title="Annotation Tasks page" summary="Create tasks, follow progress, export labels and packages.">
        <p>
          The <TabLink tab="annotation">Annotation Tasks</TabLink> tab lists the project's tasks in an accordion with per-species progress rings: clips annotated, bins complete,
          and how many species were found. For each task:
        </p>
        <ul>
          <li><b>Review</b> / <b>Continue in Review</b> opens it in the Review tab.</li>
          <li><b>Export…</b> offers a review package with audio, a CSV of labels, or detection histories (<HelpLink to="topic-share-task">share a task</HelpLink>, <HelpLink to="step-export">detection histories</HelpLink>).</li>
          <li><b>Remove…</b> deletes the task definition only; annotations are kept.</li>
          <li>Double-click a task's name to rename it.</li>
        </ul>
        <p>
          At the top, <b>Export…</b> writes all of the project's labels to a CSV, and <b>Import annotation package…</b> adds the labels of a reviewer's returned package.
          <b> New Annotation Task</b> opens the wizard (<HelpLink to="task-settings">its settings</HelpLink>).
        </p>
      </Topic>

      <Topic id="task-queue" title="Task Queue" summary="Progress, estimated time left, logs, cancel and retry.">
        <p>
          Model runs (and training jobs) run in the background. The <TabLink tab="tasks">Task Queue</TabLink> shows each job's status (queued, running, completed,
          failed, cancelled), a progress bar with files done, deployment, clips written and the elapsed and estimated remaining time.
          Use <b>Cancel</b> to stop a job and <b>Retry</b> to start a failed or cancelled one again; a retried model run skips files that already have scores.
          The bar at the bottom of the window shows the running job from any tab. The number of jobs that run at once is set in Settings.
        </p>
      </Topic>

      <Topic id="ml-environment" title="Install the ML environment and check the GPU" summary="Needed once before the first model run; Settings page.">
        <p>
          Models run in a separate Python environment (PyTorch, TensorFlow, OpenSoundscape and the model packages) that Dipper installs for you.
          Open <TabLink tab="settings">Settings</TabLink> → <b>ML Environment</b>:
        </p>
        <ol>
          <li>Wait for <b>Checking GPU…</b> to finish. On Windows and Linux Dipper looks for an NVIDIA GPU and a recent enough driver. On macOS the Apple GPU is used automatically.</li>
          <li>Under <b>PyTorch build</b> leave <i>Auto-detect GPU</i> (uses the GPU build if a compatible NVIDIA driver is found, else CPU), or force the CPU or GPU (CUDA) build.</li>
          <li>Click <b>Download and Install</b>. The download is large: about 3 GB for the CPU build and 6 to 9 GB for the GPU build. It happens once.</li>
        </ol>
        <p>
          The status reads <i>Installed</i> when it is ready. After a Dipper update it may read <i>Update required</i>: click <b>Update</b>. If it reads <i>Broken</i>, use <b>Re-install</b>.
          The <b>System usage</b> card on the same page shows CPU and GPU load (and Dipper's share of it) while a job runs, which is the quickest way to confirm that the GPU is in use.
        </p>
      </Topic>
    </>
  );
}

export function HowTo() {
  return (
    <>
      <Topic id="topic-tune-speed" title="Choose workers and batch size for a model run" summary="Fix crashes and out-of-memory errors, and speed up slow runs.">
        <p>
          Two settings of the <b>New Model Run</b> form decide how fast a run is and whether it crashes: <b>workers</b> (parallel processes that load and prepare
          audio, each with its own gigabytes of memory) and <b>batch size</b> (clips the model scores at once, held in GPU memory).
          Leave both on <i>Auto</i> first. Change them only if a run fails or the GPU is clearly underused, and change one at a time.
          To see what is going on, open <TabLink tab="settings">Settings</TabLink> and watch the <b>System usage</b> card (CPU, memory and GPU load) while the run is in progress.
        </p>
        <table className="help-table">
          <thead>
            <tr><th>What you see</th><th>Change</th></tr>
          </thead>
          <tbody>
            <tr>
              <td>The run fails with a <b>CUDA out of memory</b> error</td>
              <td><b>Lower the batch size</b> (for example halve it)</td>
            </tr>
            <tr>
              <td>The run fails with <b>CUDA error: unknown error</b>, or with a message about the paging file or virtual memory being too small</td>
              <td><b>Lower the number of workers</b></td>
            </tr>
            <tr>
              <td>Dipper crashes or freezes, or the computer slows down, while system memory use is very high (most often on Windows)</td>
              <td><b>Lower the number of workers</b></td>
            </tr>
            <tr>
              <td>GPU utilization stays low although the GPU has memory to spare</td>
              <td><b>Raise the batch size</b></td>
            </tr>
            <tr>
              <td>CPU and memory use are low, and the GPU works only in short spurts with idle gaps in between (it is waiting for audio)</td>
              <td><b>Raise the number of workers</b></td>
            </tr>
          </tbody>
        </table>
        <ul>
          <li>When a run fails for one of these reasons, the error in the <TabLink tab="tasks">Task Queue</TabLink> is followed by a hint that names the batch size and workers that run used and suggests which to lower.</li>
          <li>On a CPU-only computer or a Mac, batch size matters little and workers are 0 by default; these settings matter mainly with an NVIDIA GPU.</li>
          <li>Raise workers slowly (2, 4, 6…) and stop when the GPU is busy or memory use gets high: more workers than the disk can feed, or than memory can hold, makes things slower or crashes.</li>
          <li>A failed run keeps the scores already saved; retry it with the new settings and files that already have scores are skipped.</li>
        </ul>
        <p>
          More detail on each field is in the <HelpLink to="inference-batch-size">batch size</HelpLink> and <HelpLink to="inference-workers">workers</HelpLink> reference.
        </p>
      </Topic>

      <Topic id="topic-share-task" title="Share an annotation task with audio" summary="A package a colleague can review without your project.">
        <ol>
          <li>Annotation Tasks → the task's <b>Export…</b> → <b>Audio and annotations</b>. Choose a folder and the seconds of padding to include around each clip.</li>
          <li>
            Dipper writes a folder with <code>task.json</code>, <code>annotations.csv</code> (one row per clip) and <code>clips/</code> (audio excerpts: each clip plus its padding;
            nearby clips of one recording share a file). Send the folder.
          </li>
          <li>
            The reviewer opens Dipper's <TabLink tab="review">Review</TabLink> tab → <b>Open</b> → <b>Open exported task package…</b> and picks <code>task.json</code>. No project, model or
            ML environment is needed. Their labels are saved to the package's <code>annotations.csv</code>. If the model provides several class naming conventions (BirdNET V3, HawkEars V2), the package carries them for its classes: you choose the names the reviewer sees first when exporting, and they can switch in the Review settings (General → Class names). Labels are always saved as class labels.
          </li>
          <li>They send the folder (or just <code>annotations.csv</code>) back; see the next topic.</li>
        </ol>
      </Topic>

      <Topic id="topic-import-annotator" title="Import an annotator's completed task" summary="Bring the returned annotations.csv into your project as that reviewer.">
        <p>
          Annotation Tasks → <b>Import annotation package…</b>. Choose the returned <code>annotations.csv</code> and enter the <b>reviewer's user ID</b>. Each clip is matched back to your database
          by its recording id and file name, and the reviewer's labels and comments are stored under their ID: a label replaces that reviewer's earlier annotation of the same clip.
          Progress counts and detection histories then include their work.
        </p>
        <Note>When several reviewers labeled the same clip, a species counts as confirmed at a site if <i>any</i> reviewer said yes. Labels from different reviewers are never overwritten by each other.</Note>
      </Topic>

      <Topic id="topic-import-project" title="Import labels or predictions from another project or an older version" summary="Project → Import → Scores or Annotations.">
        <p>Project page → <b>Import</b>, choose <b>Scores</b> or <b>Annotations</b>, choose the source, and check the preview before importing (any error blocks the import).</p>
        <h4>Sources</h4>
        <ul>
          <li><b>Another Dipper project folder</b> (it must not be open in a running Dipper). Scores, deployments and their coordinates come along; annotations keep their reviewer and time stamp. A checkbox copies the source's annotation tasks as well.</li>
          <li><b>A table</b>: the older Dipper v0.3.2 / OpenSoundscape predictions (a wide CSV or pickle with <code>file</code>, <code>start_time</code>, <code>end_time</code> and one column per class), which are imported as <i>scores</i>. The table must hold a score in every cell and cover every class of the project. For labels from a CSV, see below.</li>
        </ul>
        <h4>Matching audio</h4>
        <p>
          Recordings are matched by their <b>full path</b> (never the file name alone, because recorders reuse names across folders). If the audio moved, give the new <b>audio folder</b>
          (relative paths are joined to it) and, for absolute paths from another computer, the <b>old folder prefix</b> that is swapped for it. The preview shows the first file path and where it looks.
          Recordings missing from the project can be added (with a deployment name, or one made from the file path); scoring them is a later model run.
        </p>
        <h4>Classes</h4>
        <p>Source classes that are not project classes are left out unless you map them to a project class in the preview.</p>
        <h4>Annotation tables</h4>
        <p>
          A CSV with <code>file</code>, <code>start_time</code>, <code>end_time</code> and a label column (yes / no / uncertain) can be imported too: say which column is the label, the class (a column or one name),
          the reviewer (one user ID or a column) and optional comment and frequency columns.
        </p>
      </Topic>

      <Topic id="topic-switch-model" title="Switch classifiers or change the class list" summary="Requires closing the project and creating a new one.">
        <p>
          A project's model and classes are fixed, since the database stores one score per class. To use another model, or to add classes: <b>Close project</b> on the Project page,
          create a new project with the new model and class list, run it on the audio, and, if you want, bring your annotations along with
          <HelpLink to="topic-import-project"> Import → Annotations</HelpLink> from the old project (map class names where the models name species differently).
        </p>
      </Topic>

      <Topic id="topic-open-csv" title="Open an annotation task CSV (no project)" summary="Annotations are saved to the CSV, not to a database.">
        <p>
          Review tab → <b>Open</b> (<Keys k="Ctrl/Cmd+O" />) → <b>Open annotation CSV…</b>. The CSV needs <code>file</code>, <code>start_time</code>, <code>end_time</code> and an annotation column
          (<code>annotation</code>, with values yes / no / uncertain or empty; the column can be chosen in Settings → General), and optionally <code>comments</code>. Other numeric columns (for example scores) can be used to filter and sort.
          Without a task there are no bins: the clips are shown in pages.
        </p>
        <ul>
          <li>Relative file paths are resolved with the <b>audio root</b> (Review settings → General).</li>
          <li>Labels are written to the CSV: <Keys k="Ctrl/Cmd+S" /> saves, <b>Save as…</b> writes another file, and <b>auto-save</b> saves whenever you leave a page.</li>
          <li>A warning icon next to the save status reminds you that these labels are <b>not</b> in a project database: they do not count in progress or exports until you import the CSV (Project → Import → Annotations).</li>
        </ul>
      </Topic>

      <Topic id="soundscape-detections" title="All detections above a threshold, reviewed in the Soundscape tab" summary="Verify everything the model found, one recording at a time.">
        <ol>
          <li>Create a task with the recipe <b>All detections</b> and select <b>all species</b>. It selects every clip whose score is at least the model's default detection threshold (0 for logits, 0.5 for scores between 0 and 1), so the task holds every putative detection of the project.</li>
          <li>Open the <TabLink tab="soundscape">Soundscape</TabLink> tab. Choose a deployment and a recording from the list (<kbd>Shift</kbd>+<kbd>J</kbd>/<kbd>K</kbd> go to the previous or next recording).</li>
          <li>The recording appears as a spectrogram, with a lane per species below it and the clips of the task as events. <Keys k="J K" /> step through the events above their thresholds, <Keys k="A S D F" /> label them, <Keys k="Space" /> plays.</li>
          <li>Click a species chip to jump to its best event and set its review threshold (events scoring less are hidden and skipped); the target icon or a double-click focuses on one species.</li>
        </ol>
        <p>
          Events that the model did not predict can be drawn with <kbd>Shift</kbd> + drag, and a prediction's species can be changed: see <HelpLink to="focus-view">Focus view</HelpLink> (the Soundscape tab uses the same workspace).
          The events of <i>all</i> tasks of the project are shown, and a label is saved under the task that holds the clip.
        </p>
      </Topic>

      <Topic id="topic-calibration" title="Score-binned annotation: calibration and call density" summary="Estimate the share of true detections at each score.">
        <p>
          The recipe <b>Binned calibration</b> selects random clips from each score <i>percentile bin</i> (default <code>0, 50, 75, 87.5, 100</code>) for each deployment, plus the top-scoring clips,
          and presents them in random order, all of them. Review them, then open the <HelpLink to="histogram-view">score histogram</HelpLink>.
        </p>
        <ul>
          <li><b>Calibration:</b> within each bin the share of <i>yes</i> labels estimates the probability that a clip of that score range is a true detection. Use it to choose a detection threshold for a target precision.</li>
          <li><b>Call density:</b> since each bin is a random sample of all the clips in its score range, (share of yes) × (clips in the bin) estimates how many true detections that range holds. Summing over bins estimates the total number of clips with the species, which is a measure of vocal activity that does not depend on a single threshold.</li>
        </ul>
        <p>Choose the percentile bins to concentrate sampling where the classifier is uncertain, and use a <b>random seed</b> in the wizard to repeat the selection.</p>
      </Topic>

      <Topic id="topic-maps" title="Explore maps of detections" summary="Insights page: sites, richness, effort.">
        <p>
          The site map in Insights needs deployment coordinates (<HelpLink to="step-metadata">import site metadata</HelpLink>). Choose <b>Colour by</b> <i>Richness</i> (species per site) or <i>Effort</i> (amount of audio).
          Hover a marker for the site's name. The <b>Basemap</b> menu switches between light, dark, satellite and terrain maps (the choice is remembered; markers still work offline),
          and the button under the zoom buttons fits the map to your sites.
        </p>
      </Topic>

      <Topic id="topic-species" title="Detected and confirmed species and their best clips" summary="Species panel in Insights.">
        <p>
          The species panel lists the project's classes. <b>Detected</b> means some clip scores at least the <b>detection threshold</b> (the model's default; change it in the field above the list, the choice is saved for this project and the lists
          stay empty for models without a default until you enter one). <b>Confirmed</b> means somebody labeled a clip of it <i>yes</i> at a site. <b>Unconfirmed</b> candidates are detected without a yes.
          The filters at the top switch between <i>Detected</i>, <i>Confirmed</i>, <i>Unconfirmed</i> and <i>All classes</i>. Hover over a face for its status card and photo credit.
        </p>
        <p>
          Click a species for its card: clips above the threshold, sites confirmed / detected, clips annotated, a <b>score histogram coloured by label</b>, a weekly count of clips and a per-site table. Below are its <b>best clips</b>
          (confirmed ones first): click a spectrogram to play it and use the button to open the recording in the Soundscape tab. <b>Create task for X</b> opens the wizard with the species already chosen.
        </p>
      </Topic>

      <Topic id="task-settings" title="Annotation task settings" summary="Recipes, clip selection, stratification, review rules.">
        <h4 id="annotation-task-recipes">Recipes</h4>
        <ul>
          <li><b>All detections</b>: every clip above the model's default threshold, reviewed in full.</li>
          <li><b>Top clips per species</b>: the best clips of each species over the whole project.</li>
          <li><b>Occupancy modeling</b>: the top clips per species in every deployment × week, each bin finished at the first confirmed detection.</li>
          <li><b>Activity pattern</b>: the top clips per species per day, pooled over deployments.</li>
          <li><b>Binned calibration</b>: score-percentile bins plus top clips, per deployment, in random order.</li>
          <li><b>Custom</b>, or a saved <b>config file</b> (JSON). A new task can also start from an existing task's rules, and the preview step's settings can be saved for reuse.</li>
        </ul>
        <h4 id="annotation-task-classes">Classes</h4>
        <p>Clips are selected separately for each class you choose. Choose several for a species list, or one focal species.</p>
        <h4 id="annotation-task-selection">Clip selection (per species, and per stratum)</h4>
        <ul>
          <li><b>Highest scoring</b> or <b>random</b> clips (a seed repeats a random choice), or <b>score-binned</b> (a random sample from each percentile bin, optionally with the top clips), or <b>all above a score</b> (set the minimum score under filters).</li>
          <li><b>Strata</b>: separate selections per deployment (or per audio file, or per value of an imported site column such as habitat) and per date unit: day, 3 days, week, month, year or custom ranges. The count applies to each stratum.</li>
        </ul>
        <h4 id="annotation-task-review">Review procedure</h4>
        <ul>
          <li><b>Sort</b> within a bin (by score, or random) and a <b>maximum number of clips per bin</b>.</li>
          <li>A <b>stopping rule</b> for a bin: after N <i>yes</i> labels (a confirmed detection settles the bin), after N <i>no</i> labels, or never (review all). Bins can be <i>present</i>, <i>absent</i>, <i>in review</i>, <i>needs expert</i> (all labeled but only uncertain) or have <i>no detections</i>.</li>
        </ul>
        <p>The last step describes the settings and can <b>preview</b> the selection: how many clips, site bins, date bins and review bins it would create, without writing anything.</p>
      </Topic>
    </>
  );
}
