import { HelpLink, TabLink, Topic, Step, Note, Keys, useHelpMode } from './parts';

const PAGES = [
  ['project', 'Project', <>Create or open a project. <b>Insights</b>: summary tiles, a map of your sites, recording effort and the species detected and confirmed. <b>Import</b>: scores, annotations and site metadata from files or other projects. Start model runs here (<b>New Model Run</b>).</>, 'project-page'],
  ['annotation', 'Annotation Tasks', <>Create annotation tasks (which clips to review and how), follow their progress, and export labels, review packages and detection histories.</>, 'annotation-tasks'],
  ['tasks', 'Task Queue', <>Model runs and other background jobs: progress, time remaining, logs, cancel and retry.</>, 'task-queue'],
  ['review', 'Review', <>Annotate the clips of a task (grid view), inspect a clip in its recording (focus view), check labels with the score histogram, filter and sort, and compare with Xeno-canto.</>, 'grid-view'],
  ['soundscape', 'Soundscape', <>Review one recording at a time with every putative detection of the project laid out in lanes, one per species.</>, 'soundscape-detections'],
  ['settings', 'Settings', <>Install the machine-learning environment, check the GPU, set how many jobs run at once, and light / dark mode.</>, 'ml-environment'],
];

export function Overview() {
  const inApp = useHelpMode() === 'app';
  return (
    <>
      <Topic id="overview" title="What Dipper does" summary="Run a bioacoustic classifier on your recordings, review what it found, and export results for analysis." defaultOpen>
        <p>
          Dipper takes a large set of field recordings and a species classifier (BirdNET, Perch, HawkEars, a pulse detector, or your own model),
          scores every few-second window of audio for every species you care about, and then helps you <b>verify</b> those scores by listening and looking
          at spectrograms. The verified labels are what you analyze: species lists, occupancy models, activity patterns, or the precision of the
          classifier itself.
        </p>
        <h4>The pages</h4>
        <div className="help-cards">
          {PAGES.map(([tab, name, text, topic]) => (
            <div className="help-card" key={tab}>
              <h3>{name}</h3>
              <p>{text}</p>
              {inApp && <><TabLink tab={tab}>Open {name}</TabLink> · </>}{topic && <HelpLink to={topic}>Learn more</HelpLink>}
            </div>
          ))}
        </div>
        <p>Each page also has small <b>?</b> icons next to form fields: hover for a hint, click to jump to the details here.</p>
      </Topic>

      <Topic id="project-concept" title="The idea of a project" summary="A folder that holds one model's scores, your annotations and your tasks." defaultOpen>
        <p>
          Everything in Dipper happens inside a <b>project</b>: a folder you choose when you create it. It contains
        </p>
        <ul>
          <li><code>project.dipper</code>: the project's name, model and class list;</li>
          <li><code>db/</code>: the project database, with one score per recording window and class, the recordings and their deployments, and all annotations;</li>
          <li><code>annotation_tasks/</code>: the annotation tasks you created;</li>
          <li><code>inference_jobs/</code>: a log folder per model run.</li>
        </ul>
        <p>Three terms come back everywhere:</p>
        <ul>
          <li><b>Deployment</b>: one recorder at one place, usually one folder of audio. Sites, dates and effort are organized by deployment.</li>
          <li><b>Scores</b>: the model's output for every window of every recording and every class of the project. They are stored once and reused for every task.</li>
          <li><b>Annotation</b>: your yes / no / uncertain label for a clip and a class, stored with your <b>user ID</b> (set at the top of the Project page) so several reviewers can work in one project.</li>
        </ul>
        <Note title="The model and class list are fixed.">
          A project has one model and one list of classes for its whole life. To use another model or add species, create a new project (you can import scores
          and annotations from the old one, see <HelpLink to="topic-switch-model">Switch classifiers or class list</HelpLink>).
          So choose the class list generously when you create the project.
        </Note>
        <p>
          A project folder can be moved or copied to another computer. It can only be open in one Dipper window at a time. Scores are written while a model
          runs, and you can already review and annotate while it is still running.
        </p>
      </Topic>

      <Topic id="getting-help" title="Getting help" summary="What to send the developer when something goes wrong.">
        <ol>
          <li><b>Download the debug log:</b> <TabLink tab="settings">Settings</TabLink> → <b>Download Debug Log</b>. The file is saved to your Downloads folder.</li>
          <li>
            <b>Collect the config files:</b> the JSON configuration files from the output folders of the jobs that failed: the job folders under
            <code> &lt;project&gt;/inference_jobs/</code> for a model run (and the output folder you chose for a training job). The job's own log file in the same folder helps too.
          </li>
          <li>
            <b>Email them to the developer</b> (or <a className="help-link" href="https://github.com/sammlapp/dipper/issues" target="_blank" rel="noreferrer">open an issue on GitHub</a>), with the debug log and config files attached, and describe
            <b> what you were trying to do</b> and <b>what went wrong</b>: the steps you took, any error message you saw, your operating system, and the Dipper version.
          </li>
        </ol>
        <Note>A screenshot of the error and the project's model name are often the quickest way to a fix. Do not attach audio unless asked.</Note>
      </Topic>
    </>
  );
}

export function Workflow() {
  return (
    <>
      <p style={{ margin: '0 0 8px' }}>
        A typical project, from folders of audio to a table for an occupancy model. Open any step for the details.
      </p>
      <ol className="help-steps">
        <Step n={1} title={<HelpLink to="step-organize">Organize your audio and metadata</HelpLink>} />
        <Step n={2} title={<HelpLink to="step-create-project">Create a project</HelpLink>} />
        <Step n={3} title={<HelpLink to="step-run-model">Run a model on the audio</HelpLink>} />
        <Step n={4} title={<HelpLink to="step-metadata">Import the site metadata</HelpLink>} />
        <Step n={5} title={<HelpLink to="step-create-task">Create annotation tasks</HelpLink>} />
        <Step n={6} title={<HelpLink to="step-annotate">Annotate the clips</HelpLink>} />
        <Step n={7} title={<HelpLink to="step-check">Check the annotations</HelpLink>} />
        <Step n={8} title={<HelpLink to="step-export">Export detection histories</HelpLink>} />
      </ol>

      <Topic id="step-organize" title="1. Organize your audio and metadata" summary="One folder per recorder, plus one table of sites.">
        <ul>
          <li>
            <b>Audio:</b> one folder per deployed recorder (ARU), holding that recorder's recordings. Use a parent folder for the whole survey.
            Keep the timestamp in the file names the recorder wrote (AudioMoth, Song Meter and similar names are understood): Dipper reads
            recording dates from the file names, and dates are what tasks stratify by week, month and so on.
            WAV, FLAC, MP3, OGG and similar formats work.
          </li>
          <li>
            <b>Metadata:</b> one table (CSV) with <i>one row per deployment</i>: a column with the <b>folder name</b> of the recorder, <b>latitude</b>,
            <b> longitude</b>, and any other columns describing the site that you may want to group by later: habitat, elevation, treatment, observer.
          </li>
        </ul>
        <pre>{`deployment,latitude,longitude,habitat,elevation_m
ARU_01,44.512,-71.114,spruce-fir,640
ARU_02,44.530,-71.098,northern hardwood,512`}</pre>
        <p>The folder names must match the deployment names Dipper makes from your file paths (next steps), and each deployment must appear once.</p>
      </Topic>

      <Topic id="step-create-project" title="2. Create a project" summary="Pick the model, the species list, and where to keep the project.">
        <p>In the <TabLink tab="project">Project</TabLink> tab, <b>Create a project</b>:</p>
        <ol>
          <li id="project-name">Enter a <b>project name</b> and choose the folder to create it in.</li>
          <li id="project-model">Choose the <b>model</b> (for example Perch 2 or BirdNET). Dipper stores this model's scores for the project's lifetime. The Project page shows the model, and for models that provide several naming conventions (BirdNET V3, HawkEars V2) the <b>Class names</b> setting (Review tab → settings → General) chooses the names shown throughout Dipper, for example common or scientific names. Saved labels and exports always use the model's class labels.</li>
          <li id="project-class-list">
            Choose the <b>classes</b> to store. Be generous: include every species you might conceivably analyze, because the list cannot be changed later.
            Scores are small (two bytes per window and class), so a long list costs little disk space but saves you from starting over.
            You can use all of the model's classes, or filter by region or species group.
          </li>
          <li id="project-geomodel">
            To filter by region, use <b>Load species list by location &amp; optional week</b>: click the map or enter a latitude and longitude, and the
            BirdNET GeoModel lists the species likely to occur there. Leave the <b>week</b> empty for year-round occurrence, or enter a week from 1 to 48
            (four per month) for that time of year. <b>Min occurrence probability</b> sets the cutoff (0.1 is the BirdNET team's recommended value).
            The result is a starting point: you can add or remove classes before creating the project.
            Powered by BirdNET: the BirdNET+ GeoModel V4.0 was developed by the BirdNET team (Kahl, Mauermann, Lasseck, Wood and Klinck) and is licensed CC BY-SA 4.0
            (it must not be used for poaching or military purposes); see <a href="https://github.com/birdnet-team/geomodel" target="_blank" rel="noreferrer">github.com/birdnet-team/geomodel</a>
            and the <HelpLink to="ref-model-attribution">model attribution table</HelpLink> for the citation.
          </li>
          <li id="project-user-id">Click <b>Create project</b>. Set your <b>user ID</b> on the project page: it is saved with every label you make.</li>
        </ol>
        <p>The first time you run a model, the machine-learning environment must be installed: see <HelpLink to="ml-environment">Install the ML environment</HelpLink>.</p>
      </Topic>

      <Topic id="step-run-model" title="3. Run a model on the audio" summary="New Model Run on the Project page; watch it in the Task Queue.">
        <ol>
          <li>On the Project page click <b>New Model Run</b>.</li>
          <li>Choose the audio: usually <b>Select Folder</b> on the survey's parent folder (all audio files below it are found).</li>
          <li>
            Name the <b>deployments</b>. Choose <b>from file path</b> and pick the part of the path that names the recorder, usually <i>Parent folder</i>.
            The form shows how many deployments this gives and how many already exist in the project.
          </li>
          <li>Create and run. The run appears in the <TabLink tab="tasks">Task Queue</TabLink> with progress and the estimated time left.</li>
        </ol>
        <p>
          Scores are written to the project as each batch finishes, so a cancelled or crashed run keeps what it finished, and running again skips files that
          already have scores. Settings such as overlap, batch size and workers are explained under <HelpLink to="ref-model-run">Model run settings</HelpLink>.
        </p>
      </Topic>

      <Topic id="step-metadata" title="4. Import the site metadata" summary="Locations on the map, and columns to group sites by.">
        <ol>
          <li>Project page → <b>Import</b> → <b>Site metadata</b>, then choose your CSV.</li>
          <li>Choose the column that holds the deployment name. Dipper shows how many rows match deployments of the project and how many do not.</li>
          <li>Choose which columns to import: <b>latitude</b> and <b>longitude</b>, and any other columns (stored as site attributes).</li>
          <li>To correct a few values afterwards, open the project's <b>Deployments</b> view: it shows the sites as a table you can edit, and stores your changes only when you click <b>Save changes</b>. <b>Export CSV…</b> writes the table to a file you can edit in another program and bring back with <b>Import → Site metadata</b>.</li>
          <li>If the project already holds values for the columns you chose (for example from an earlier import), Dipper says how many and asks whether to <b>overwrite</b> them with the file's values or <b>keep</b> them and only fill in the empty ones.</li>
          <li>Import. The sites now appear on the map in <b>Insights</b>, and a task can group sites by any imported column (for example habitat).</li>
        </ol>
      </Topic>

      <Topic id="step-create-task" title="5. Create annotation tasks" summary="Choose which clips to verify, per species, site and week.">
        <p>
          An <b>annotation task</b> is a selection of clips from the scores, plus a plan for reviewing them.
          Click <b>New Annotation Task</b> (Project page or <TabLink tab="annotation">Annotation Tasks</TabLink>); the wizard asks for a name and a starting
          recipe, the species, how to select and stratify clips, and how to review them. Its last step can preview the selection (clips, site bins, date bins)
          without creating anything.
        </p>
        <p>A common combination for a multi-species survey is <b>two tasks</b>:</p>
        <ul>
          <li>
            <b>Species richness.</b> Recipe <i>Top clips per species</i>, with <b>all</b> species you want a list for and the <b>top 5</b> clips of each over the
            whole project (no stratification). Confirming one good clip per species gives the species list; the extra clips guard against a bad first clip.
          </li>
          <li>
            <b>Focal-species occupancy.</b> Recipe <i>Occupancy modeling</i> with your focal species: the <b>top 3</b> clips for every
            <b> deployment × week</b> (<i>point × week</i>). A bin is finished as soon as a clip is confirmed, so strong detections are quick to settle.
          </li>
        </ul>
        <p>Other designs (all detections above a threshold, score-binned calibration) are covered in the how-to section; the wizard's settings are described under <HelpLink to="task-settings">Annotation task settings</HelpLink>.</p>
      </Topic>

      <Topic id="step-annotate" title="6. Annotate the clips" summary="Grid view with the keyboard; focus view when a clip needs context.">
        <p>
          Click <b>Review</b> next to a task (Annotation Tasks tab) to open it in the <TabLink tab="review">Review</TabLink> tab. The task's clips are shown as a grid
          of spectrograms, a bin at a time (one species at one site and date).
        </p>
        <ul>
          <li>Press <Keys k="A" /> for <b>yes</b>, <Keys k="S" /> for <b>no</b>, <Keys k="D" /> for <b>uncertain</b>; the next clip becomes active and can play automatically.</li>
          <li><Keys k="J" /> / <Keys k="K" /> move between clips, <Keys k="U" /> / <Keys k="I" /> between bins, <Keys k="N" /> jumps to the next unfinished bin, <Keys k="Space" /> plays.</li>
          <li><Keys k="Esc" /> opens the <b>focus view</b>: the clip on its whole recording, to hear and see context. Press <Keys k="Esc" /> again to return.</li>
          <li>Every label is saved to the project database immediately.</li>
        </ul>
        <p>Press <b>?</b> in the Review tab for the shortcut list. Details: <HelpLink to="grid-view">Grid view</HelpLink>, <HelpLink to="focus-view">Focus view</HelpLink>, <HelpLink to="keyboard">All keyboard shortcuts</HelpLink>.</p>
      </Topic>

      <Topic id="step-check" title="7. Check the annotations" summary="The score histogram shows labels against scores and exposes mistakes.">
        <p>
          Before exporting, open the <b>score histogram</b> (bar-chart button in the Review toolbar). It colors every clip's score bar by its label.
          Look for clips that do not fit: a <i>no</i> among the highest scores, or a <i>yes</i> among the lowest. Select that score range, and a random
          sample of its clips appears below, ready to be re-listened to and relabeled, or opened in the focus view. See <HelpLink to="histogram-view">Histogram view</HelpLink>.
        </p>
        <p>The Project page also shows, per species, the sites detected and confirmed and the best clips, a second place to spot something odd.</p>
      </Topic>

      <Topic id="step-export" title="8. Export detection histories for occupancy models" summary="detection / non-detection tables per species, ready for unmarked.">
        <p>
          On the Annotation Tasks tab click <b>Export…</b> on a task and choose <b>Detection histories</b>. The dialog first reports, per species, the sites,
          repeat visits and the naive occupancy (sites with a detection ÷ sites with audio), and warns about bins that are incomplete or fully annotated
          but unresolved. It writes a folder with
        </p>
        <ul>
          <li><code>detection_history_&lt;species&gt;.csv</code>: one row per site (the task's site axis), one column per period (the task's date strata). <b>1</b> = a reviewer confirmed the species there and then; <b>0</b> = audio, but no confirmed detection (uncertain labels and unreviewed predictions count as 0); <b>empty</b> = no audio.</li>
          <li><code>effort.csv</code>: the minutes of audio in each cell, in the same layout.</li>
          <li><code>site_metadata.csv</code>: your site table (only if the sites are deployments and you imported site metadata).</li>
        </ul>
        <p>
          All the tables have the same rows in the same order (the first column, <code>deployment</code>, names the site), and the effort table has the same columns as the histories,
          so they can be passed to <code>unmarked</code> as they are. Site covariates go into the occupancy part of the model, effort into the detection part:
        </p>
        <pre>{`library(unmarked)
dh   <- read.csv("detection_history_<species>.csv")
eff  <- read.csv("effort.csv")
site <- read.csv("site_metadata.csv")   # only written when site metadata was imported
stopifnot(identical(dh$deployment, site$deployment))

# numeric covariates: standardize them; text columns (habitat) become factors
site$elevation_m <- as.numeric(scale(site$elevation_m))
site$habitat     <- factor(site$habitat)

umf <- unmarkedFrameOccu(
  y        = as.matrix(dh[, -1]),
  siteCovs = site[, -1],                       # drop the deployment column
  obsCovs  = list(effort = as.matrix(eff[, -1]))
)

#            detection       occupancy
fit <- occu(~ effort ~ elevation_m + habitat, data = umf)
summary(fit)`}</pre>
        <p>
          Replace <code>elevation_m</code> and <code>habitat</code> with the columns of your own table (<code>latitude</code> and <code>longitude</code> are in it too).
          Without site metadata, drop <code>siteCovs</code> and fit <code>occu(~ effort ~ 1, umf)</code>. Sites with no audio in a period have an empty (<code>NA</code>) cell, which <code>unmarked</code> handles.
        </p>
        <Note>Only a task whose site axis is deployments (or the values of an imported site column) can be exported this way. The occupancy recipe is built for it.</Note>
      </Topic>
    </>
  );
}
