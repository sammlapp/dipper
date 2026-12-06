Syntax:

> requested to agent

## Projects

- one model per project is awkward. Multiple per project could be an adaptation to the hoplite fork? Not sure about this yet
- Similarly, static species list per project is awkward. I'm considering allowing addition. Removal is simple. The trick with addition is that classes previously not included don't have ML detections. 
- requiring project for inference or extraction is awkward. Need to re-enable inference and extraction tasks without being in an active project. For inference, this means choosing an output folder (may be an existing project+database or may create a new database). For extraction, it means selecting a folder that contains a hoplite database OR (backwards compatability) scores csv/parquet files of the style produced by Dipper v0.3.2
- extraction should work across multiple projects? or multiple models? (multiple models requires class and taxonomy cross-walk which is too complicated to maintain)

> deployment metadata ingestion: ingests a csv with a 'deployment_name' column, coordinates

## Label I/O

Add feature to export an annotation set, or all annotations from a project, to these formats:

- csv of annotations (following older Dipper format)

- annotaJSON defined by xeno canto [https://xeno-canto.org/article/318](https://xeno-canto.org/article/318) 
- Raven .txt table format (one per audio file, plus csv mapping audio file to label file)

## Nov 13 2026 notes:

settings panel: add displays of system-wide GPU pressure, CPU pressure, plus GPU usage specifically by dipper tasks

> create annotation task lost the ability to create and export the task + audio clips. This is important for sending review tasks to other users. User gets a folder containing audio clips, the review configuration json, and a portable labels format (likely csv to enable manual inspection) that can be ingested back into the sender's project database. User decides how much audio context to send, [request sent to agent 11/13; implemented but I haven't tried it]

Inference was **slowing down** dramatically over a hawkears run on PNRE; memory pressure; try again, lower batch size

> **Next**: integrate the project panel mock-up; add focus view back into the annotation pane;

Annotation task creation: informative automatic naming (based on recipe if recipe selected)

Project panel: allow re-naming annotation tasks and removing annotation tasks (labels are not deleted)

Import scores/detections/annotations from another project or from csv

"Danger zone" project control: remove all site metadata; remove all annotations from project; remove all classifier scores from project; remove all classifier detections from project;

Review tab: cmd/ctrl+enter activates a comment for the active clip; cmd+enter again returns focus away from comment box; in focus view, it simply activates comment box; in grid view, if comments visible activates comment box for active clip, otherwise opens a pop-up dialog for adding a comment to the active clip;

the change in color/contrast on cursor-hover over spec is too strong, it makes it harder to see the contents

in annotation task export, select whether to include labels or not

need labels-only export of annotation tasks (no audio). Export to: labels csv; unmarked-style occupancy summary (site x visit 0 for not-detected 1 for detected; NA if there was no audio but 0 if there was audio and no ML detections; also exports two additional tables: survey effort in audio-minutes per deployment x occasion, calcualted by the hoplite db interface; site covariates from project deployment metadata);

older pages need UI makeover to match newer review and soundscape tabs; especially the forms and the global components like tab navigation and menu bars

**Metadata import failed** with "Parser Error: syntax error at or near "group" LINE 3: ADD COLUMN group VARCHAR ^"

integrate maps and metadata-based grouping for annotation task creation and project summary

ingestion of shapefiles for 'areas' that can serve as grouping parameters for deployments?

Don't restrict project to one classifier? (instead, include model provenance in scores & detections)

Allow classification (select a model and output location) and annotation task creation (select scores database) outside of a project

Support ingesting scores: older Dipper version scores/opso inference (csv); HawkEars GUI; BirdNET GUI;

## Agile Modeling

Prototype working well

Need ability to import an audio file from disk -> select one or more regions as positive labels -> embed & add to labels

consider what should be in opso.SongSpace vs in dipper. Small cached pool of embeddings in memory is great for fast interactions. Some clip fetching strategies may require adding functionality to songspace. Or, we focus on the simpler strategy: random subset of data -> AL on this subset until a new subset is selected. The issue is that if something is super rare, it will be missing from a small random subset and you need to probe the full dataset even if large.

one of the mockups showed similar clips below the focused clip in guided review. I like this, rather than the 'queue' given now, but adding the labels for these similar clips should be opt-in, rather than opt-out, similarly to the map view. If user just annotates the primary clip, no labels are added. If user also selects all [one click] or some of the similar clips, the strong label is applied to them. No 'weak labels' distinction for user-added annotations.

tweaks to the review strategies: (1) make it visually intuitive that the "recipe" is an alternative to the manually-specified selection strategy by placing "recipe" alongside the other choices. (2) modify the score-binned selection (currently called validate): call it score bin stratified, use 4 score bins; (3) add deployment-stratified: use database's deployment metadata to stratify and select top-confidence N per deployment where user selects N clips per deployment and UI shows # deployments. (4) check labels: all rather than fixed budget; (5) review by label (all uncertain or all yes)

add a probe score threshold filter for the map, default off

right click clip-> add to "collection" (not yet implemented) or add comment or add label for other class in project

deployment stratified review recipe is buggy: I annotate a clip, it has a queue, but after annotation it re-ranks and changes the queue, and somehow resetting->keeps only presenting a clip from the first deployment

run simulated AL experiments with BirdSET and WABAD to determine "recipes" and report effort vs accuracy on in-sample sites vs held-out sites (this goes in manuscript, needs reproducible methods+results in separate repo)

consider refactor of songspace implementation based on agent's notes /Users/sala6791/dipper/docs/SONGSPACE_SERVICE_DESIGN.md but I'm not convinced on the proposed design; its complex, and when hoplite is updated, it will be designed for using a *single* database storing both the scores and embeddings rather than separate dbs. This keeps metadata consistent across the two.

Applying saved probes to data: perhaps best implemented as [embed any unembedded samples]->[probe on the db]. There's some potential user-confusion with applying a deep classifier like HawkEars to audio folder vs applying a shallow custom classifier to embedded samples in project embedding db. Could simplify this by making the interface equivalent (select audio to predict on, rather than select embedded dataset) in either case. But allowing 'probe over whatever is in project db' also makes sense. Should be able to apply probe and select clips for a review task *in one step* without needing to save scores for every window in the entire dataset.

# Bugs

still flashing display when file changes in soundscape annotation tab

In focus mode review, undo works 0-1 times then says there is nothing to undo; perhaps related to which bin you are in or which file, but undo works across bins in grid view. I can even do actions  in grid view -> focus view undo doesnt work -> back to grid view and undo works!

[possibly outdated] Task queue tab: after restarting a task, current task duration is correct in the top section "Currently Running" but in "All Tasks", the Duration is negative. Must be comparing an outdated end vs start time from the original task run.

### Ehhanced debugging

> Debug log should include gpu/cpu device selected & specs, machine's operating system and version, machines RAM, CPU, disk space, and GPU specs (implemented in main branch)

Inference config.json

# New Features

## Model Additions

BirdCODE

HawkEars V2.x

Google MultiSpeciesWhale

HumpbackWhale

BatDetect2

these are in the most recent bioacoustics model zoo v0.13.5

## Background Task Management

Need to overhaul the management of background tasks. Keep a lightweight on-disk database for queued/active/completed tasks, including their working dir and pid for running tasks. The running background tasks should be able to send messages/updates with their status to the db (or some other way that is not as hacky as the current approach of writing the message to a .status file in the output dir). The task manager can cancel and poll tasks using the db info.

## Inference

[Jeff Larkin] Filtering by date (enable/disable-> date range), deployment (enable/disable -> multi-select with all/none), time range (enable/disable -> time of day range, filters by recording START TIME only, 10pm-2am allowed -> later:earlier wraps midnight)

[!] Inference with BMZ models: in db-oriented refactor: the word "batch" for inference settings is confusing (overloaded with actual pytorch dataloader batch size). I think the db insert should happen after every literal inference batch with PyTorch. This requires a refactor to the inference script: don't call a separate inference process many times, and don't use opensoundscape models' predict function; instead, directly iterate the model.predict_dataloader() and get the results of batch_forward() as the outputs. This works well because a file could be 3s or 3 hrs, you don't want to wait 20 3 hr files for saved progress but you also don't want to run an inference function on 3 3s clips and lose the speed of large batches on GPU. The batch size in samples is a constant unit of work handled by the dataloader. Check the .predict() implementation for each model for any quirks beyond just looping model.predict_dataloader() and batch_forward() and make note of those so I can review. (Note that this paradigm doesn't work for ribbit and cwt, those might need to just treat a file as the unit of progress).

when multiple GPUs are available, the Advanced Settings panel in the inference tab should allow the user to select which device to use. This should be reflected in the inference script's device selection. Settings -> Task Execution should have a checkbox for 'count concurrent tasks per device'

## Clip extraction

> allow 'file' for stratification in annotation task creation form
>
> allow csv metadata: categories based on mapping of file or folder name to any column value

## Annotation

Import/open detections from other apps, including BirdNET and (others?)

Switch annotation saving format to always "long" - no multi-class rows, no column-per-clsas, just one row per annotation (like a database entry in HopLite) with file,start time, end time , class, yes/no/uncertain label, provenance (user/model)

- dropdown/type to select for current class (eg species) viewed
- display annotations of other classes on the same clip as bubble
- allow user to add/remove annotation of other class (switch to multi-class annotation view?)
- labels can be yes/no/uncertain, and contain f,s,e,class,provenance
- binary annotation and multi-class have the same save format: long table / df
- binary annotation just means selecting one class you are currently annotating; multi-class remains the same
- annotation box = 1 per annotation, corresponds to a specific class
- store as sqlite on disk, pd.DF in python backend
- add "load config" button on task panels in task queue (opens new task creation panel in the relevant tab with config settings from the job)
- allow easy export to csv

Allow modifying review settings for a review task

Exporting of annotations for sharing to Dipper, Raven, other platforms

Importing detections and/or labels from hawkears, BirdNET GUI, Raven Workbench??

## Other

"collections": (works like a 'tag' on clips). create and browse clip collections (folders of clips that can be browsed as a group) from new Collections tab. Stores the metadata in project database. "Export" feature creates a folder on disk with `audio/` subdir and a csv of clip metadata. Right click on a clip in review tab to add it to a collection.

support stereo audio

when pasting a path to navigate to in server mode file browser and hitting Enter/Return: if its a file path instead of a folder, navigate to the folder and activate that file as the 'selected' file

If create task or create and run task buttons are disabled, hovering over them should inform the user which required fields have not been filled in.

Task status updates: "toast" notifications appear regardless of which tab you are viewing; disappear after a few seconds, or user can dismiss  
[https://mui.com/material-ui/react-snackbar/](https://mui.com/material-ui/react-snackbar/)  
Colors match coloring of tasks in task pane for running (started)/queued/canceled/failed/pending/completed

- [task name] started (&lt;task type>) (blue)
- [task name] queued (task type) (purple)
- [task name] created (Waiting on user to start) (neutral?)
- [task name] completed  (task type) (green)
- [task name] failed (task type) (red)
- [task name] canceled (task type) (yellow)

During model training, create an html page (live updates) with progress bar + run time & eta, some example labels, loss vs training step, and performance metrics on training and validation sets  
The html page is stored in the job folder. A button on the task panel in the task queue renders this html in a pop-up window.

### User feature requests

Extraction (binary): creating separate files per species should be optional. If not checked, creates the 'class' column as in Multi-class extraction and concatenates the annotation csvs into one. This may be obscelete once we start using a project database for scores and annotations, but could still be relevant for exporting annotation task labels/audio.

add pre/post seconds in review mode

better community review mode:

- if clip has been annotated for another species, show it on the clip panel
- allow annotating other species even when in "binary" mode
- unify label formats across binary/multi class annotation
- search/filter for clip by name

An interface more like Birdnet3 and chirpity and birdcode: see an audio soundscape and one row per detected species, with SED labels as colored rectangles on the row. Click the rectangle to scroll to and play a detection. Then can annotate as yes/no/uncertain.

#### Community review mode: 

1 page per species? 

Reference clips:
Easy version: link to Macaulay / XC pages
https://search.macaulaylibrary.org/catalog?taxonCode=towhee&behaviors=s&mediaType=a
Xeno Canto species page?

XC API call: 
- provide paged audio-spectrogram grid, e.g. 5 examples with next page to see more
- default filter to high quality
- allow filter to call/song/etc
- can we have something similar with Macaulay? I don't think so but maybe? It's essentially what's already on the website

see britekit for examples; requires user to enter API key;
also see how Chirpity pulls example clips

#### Training
1. Collect audio:
Training data:

- pull clips for species from XC, iNat
- user provided positives
- user provided negatives!
- user provided unlabeled data (can be used as weak negatives, strong negative, or as a set to annotate)
- diverse random negatives set with noise, biotic sounds
- annotate as needed  
(default: annotate first 20 seconds of each XC/iNat file)

2. Create eval set
random sample of field data; or targeted random sample of subset for rare sp or existing labeled set or subset of training data

3. Iterate on classifier
- active learning loop on unlabeled data
- label cleaning (AL on labeled data)
- try different embedding models? 
- preprocessing tweaks
- ensembles

4. Finalize
- Save classifier 
- produce evaluation metrics and plots
- calibrate / save classifier calibration
- document sound class trained
- optionally share the classifier! and labeled clips! (or just the Perch2 embedding + label) to CommonPAM
- carefully document which classes are annotated for which clips
- ebird labels for consistent taxonomy?

Empirical q: does flipping the sign or zeroing of spatial embedding values outside bandpass range improve TL classification?

#### User feature requests

Jeff Larkin: 

- ecological inference, basics like map, modelled occupancy in two treatment groups 
- creating a report
- better progress bar during inference

JT Larkin:
- CGL stopping criterion for number of negative clips in bin

Davis Hines:
when you annotate, it continues playing the old clip even after youve selected a label with asdf-keys, which plays overtop of the other clip, which detracted from the softwares intended function of fast review
- SL: I actually like this feature, but we could make it configurable

would be nice to have a audacity esq bar that tranverses the entire spectrogram to visualize what part of clip is playing (vertical scroll bar shows playback position)
- I tried to implement this and it was a huge pain, kept doing ugly jupy thing
would be nice to have arrow key functionality to navigate active clip (j/k navigate next/previous, but arrows navigate up/down/left/right for active clip in grid mode)

Santiago:
configurable color for reference frequency line
- should not be painted onto the spectrogram! should be displayed by the ui over the spectrogram

Louis/Lauren/lab:
- alternative multi-class annotation mode: button for each class, click for present (green)/not (grey), or to be most general, click through yes/no/uncertain/unlabeled on each class
- the latter suggests an extension of binary annotation mode where you add a multi-select for each class; settings panel choose column(s) for annotation

BRG:
option to autoskip to next clip in multi-label focus mode when marked complete

### minimum features for shallow training:
load class list from file or type in manually
save and load classifier
compute and save embeddings
apply classifier to pre-computed embeddings

additional features: bandpass range; clip duration; audio stretch factor;

save best model predictions and labels for validation set in output dir
save publication-ready metrics summary and visualization as html in output dir

These elements are still "light" when in "dark" mode:
multiclass-select (both the bar where items are displayed, and the options list need to adapt to dark mode)
score histogram panel

also, the select menu for Annotation column in Open Annotation CSV panel is an ugly native system menu, use a nicer select component.

## known bugs

Lauren [McNeil Lab]: out of memory error! always happens after annotating 10% of a large dataset. decrease cache size somewhere? make configurable? 

LMC: when random order is enabled in CGL, clip order shuffles every time user adds an annotation or comment

BRG: aiohttp_cors missing as dependency for server mode after install (not sure why, its listed in requirements so should be installed during install-server.sh)

BRG: "when I try to selected a dir for my annotation file I run into 
Error loading directory: Unexpected token '<', "<!DOCTYPE "... is not valid JSON 
and it doesn't display any screech directories"

"explore" failing to display audio clips: now works but breaks when settings are changed; need to update settings and reception of settings to match Review settings options and format
(Error: Failed to load clip: Cannot read properties of undefined (reading 'toString'))

When app reloads, tasks are re-started; background tasks should continue and the app should simply check on their status when reopening. This implies that the task manager should have a cached on-disk record of active tasks.

After clicking 'restart' task from task manager, two issues with tracking info in task manager panels:
- error messages from previous task are still shown
- time is incorrect negative value

Windows shortcuts: ctrl+shift+K doesn't work for next unannotated clip, and ctrl+s doesn't work for save (applies the No label instead, which should be used fors the S shortcut but not ctrl/cmd + S)

current numeric form input fields are very bad, hard to type into and hard to use buttons to change values; sometimes typing a new value doesn't correctly replace the old value. Use the Material UI Spinner element for numeric configuration fields, or something equivalently simple and easy to interact with that doesn't add complexity to the codebase.  

Extraction and inference by subfolder: keep entire relative path of subfolder rather than just `Path(audio_file).parent.name`. That way, folder structures like project/recorder1/wavs/a.wav, project/recorder2/wavs/a.wav are maintained as distinct folders rather than looking like the same folder ("wavs")

Automatic port selection updates for server and local modes:
Manual server mode port specification turned out to be a hassle. The frontend and backend ports should instead be automatically selected to be on an unused port, and clearly reported once running so that the user can see which ports are being used. This avoids accidental conflicts with overlapping ports. 

### server mode installation
- should skip `npm install -g serve` if serve is already installed, this will avoid unnecessary permissions error for non-sudo user
- dipper-backend is not included when cloning the repo; should we download it from github builds/other source? build it locally? (building locally requires creating conda env with relevant packages) can't just provide built executable because won't work across platforms 
- to launch server in dev mode, the user needs a python env with relevant packages

## Training mode in progress updates
HopLite: update to v1.0 api, OpenSoundscape v0.13.0 API, and corresponding BMZ, before working on the hoplite integration further. 

can we simplify and make the training configuration workflow (save, load, submit task) more robust by avoiding the need to hard code every argument? 

in progress: 
In @backend/scripts/train_model.py I implemented two different training modes, train_on_audio and train_on_embeddings. Training configuration panel should allow user to pick between these two modes as an additional option. If train_on_embeddings is selected, there is an additional checkbox for "Use existing Hoplite Embedding Database" and when checked, there is a folder selection button "Select existing HopLite DB (folder) to set the config variable "hoplite_db_path". This variable is used within the train_model.py script to load an existing embedding database. If not checked, a different button is shown for "New HopLite DB Folder", this looks like a file save dialogue but the returned value is still set as "hoplite_db_path" in the config and no new files are created yet. The train_model.py script will create a hoplite database folder at the specified folder. 
- UI is implemented, need similar for inference tab; but need to update backend scripts for HopLite 1.0 and OPSO 0.13.0, and haven't quite finished merging these changes into opso dev/main yet!

## Intuitive workflows from task manager pane
Completed tasks in task manager should have a button for the next step in the workflow:
- completed inference task: button for "extract clips" on the completed task panel opens the clip extraction tab and fills in the output folder used by the inference task as the predictions folder in the extraction settings panel 
- completed extraction task: button on the completed task panel to open the first created task in review tab

## next steps:
debug/fix building conda-pack environment for Linux and Windows

test inference with custom/local models

get feedback on inference and training builds

add alternative "view mode" for multi-class annotation: instead of a multi-select box, each class has a button that can be toggled (clicked) for present (green) or absent (no color). Class buttons are floated in a wrapping div, such that multiple can appear side by side if there is enough horizontal space; vertical space is added to the clip panel as needed to display all options. 

- delete archive file of pytorch env after unpacking

separate HopLite Database-oriented embed, train, and predict into its own app

completed task pane should display full path to job folder containing the outputs of the task, with a little button to copy the path to the clipboard

In train/inference, add an option to specify device name for the ML model (typically selects gpu if available, otherwise cpu; advanced users might want to specify a device using torch's conventions, like "cuda:0"). This can be placed in an "advanced settings" sub-panel along with the option to select a custom python environment. 

## general feature request list 

get xeno-canto / other public recordings for a species to supplement training data?!

- this functionality is now provided in Jan's package Britekit
- also possible via scripting on BirdSet, though snapshot is early 2024

implement stratification by arbitrary columns in metadata for clip extraction:
... but how? need mapping from predictions to metadata, then select cols from metadata for stratification; dates/times are a whole different story

denoising and/or bandpassing for audio playback / review

wandb integration with training & inference for logging progress and model evaluation: login on global settings page, specify user/project/run name/notes in configuration panel; if used, provide link to wandb page in task panels

for clip review from query/explore mode: "add to cart" button on panel, adds the clip to an annotation "cart" that can be exported as an annotation task

review tab "undo" functionality? I think this would require tracking the full-page or single-clip annotations in a history so that we can sequentially undo and redo changes witch ctrl/cmd+z and ctrl/cmd+y

new shortcuts for review tab: 1,2,3...8 to navigate to 1st/etc clip on the current visible page or group; 9 to navigate to the last clip on the page; ctrl+1/2/3/4/5 to change grid mode number of columns;

## Extraction improvements:
Stratification by folder metadata (eg 'primary period', 'secondary period','site', 'treatment group')

#### For stratify by folder metadata:
user selects a csv file with `folder` column and other columns
form populates with multi-select of the other columns
user selects which other columns to use for stratification
form displays the number of unique values for each selected stratification column

#### For stratify by date window: 
display a panel with a table of MUI date range pickers. Starts with no rows.
Provide 'delete' buttons for each added row, and an 'add' button below the table to add a new date range. 
Example of DateRangePicker from MUI:
```
import * as React from 'react';
import { DemoContainer } from '@mui/x-date-pickers/internals/demo';
import { LocalizationProvider } from '@mui/x-date-pickers-pro/LocalizationProvider';
import { AdapterDayjs } from '@mui/x-date-pickers-pro/AdapterDayjs';
import { DateRangePicker } from '@mui/x-date-pickers-pro/DateRangePicker';

export default function BasicDateRangePicker() {
  return (
    <LocalizationProvider dateAdapter={AdapterDayjs}>
      <DemoContainer components={['DateRangePicker']}>
        <DateRangePicker />
      </DemoContainer>
    </LocalizationProvider>
  );
}
```

- "status bar" is being covered by the global app status bar in App.js instead of integrating with it. 
- auto-advance in classifier-guided listening mode:

Something is wrong with the way grid mode is rendering when CGL is enabled. When CGL is off, I can create a grid with 2 columns, but when CGL is on, choosing 2 columns setting creates only 1 column in the displayed grid. 

## rewind
- throughout the application, when providing click-to-play spectrograms, make it so that clicking on the left 20% of the spectrogram rewinds the clip to the beginning instead of performing the play/pause action. Show a rewind icon when hovering over the left 20% of the spectrogram.

## Remote mode

### Training wishlist
(see sketch of full data ingestion tooling)
- convert Raven annotations to training data 
- create single-target labels from subfolder structure (wrote this in a python notebook)
- Weldy style noise augmentation (wrote this in a python notebook)
- preprocessing "wizard": started notebook for prototype

## embedding: 
add toggle in inference script to embed instead or in addition to classification

## HOPLITE embedding and shallow classification 
Separate app for hoplite embedding workflow
(eventually add Query also)

I have implemented functionalities for "embed audio to database" (mode='embed_to_hoplite') and "apply shallow classifier" (mode="classify_from_hoplite") modes in the inference.py script. We need to expose these functionalities to the user on the front end. Embed tab: similar form to Inference tab, runs inference.py with mode='embed_to_hoplite'. 
- instead of Save sparse outputs and Separate inference by subfolders fields, shows multi-select for database selection: 
- Create New Hoplite Database (user selects parent folder and enters name of new db in a text field)
- Add embeddings to existing Hoplite Database (user selects an existing folder; system confirms that "hoplite.sqlite" file exists in the folder)
-  User selects the embedding model from BMZ or local file path
- form has controls for batch size, num workers, and optionally specifying a custom python environment
- embedding script should write a dipper config file into the database folder, specifying the model and settings used for creating the embedding database

Predict tab: user selects an existing hoplite database (a folder) and an existing shallow classifier (from file). Besides this there are just some configuration options (borrow from Inference tab) for batch size, activation layer, save sparse outputs, separate by subfolder, and test run on a few clips. Runs inference.py with mode="clasify_from_hoplite" in config. 

Train tab: I need to write backend script
User selects hoplite database (folder) and annotation files. Same configuration settings/form as training in full app for selecting train/val sets with single and multi-target labels
- loads the dipper config file from the embedding database folder
- embeds any training/val sets as necessary

Review tab: same as review tab for full app. 

Query tab: I need to write backend script that embeds the query clips and runs search across db

## conda-pack updates:
- if on linux or mac, include ai-edge-litert as a dependency and allow BirdNET use in the inference gui
inference issue: BirdSet model not producing outputs if clips are <5 seconds

## inference tab updates:
- app should download the appropriate env for inference if needed. tell user its downloading and will be saved for future use
- checkbox for 'Separate inference by subfolders'

### add process ID tracking to reconnect with running process across app close/restart
The running task continues when the app quits.

  Here's what happens:

  1. Inference subprocess keeps running - The python inference.py process started
  by app.py runs independently
  2. Server shuts down - The HTTP server stops, losing connection to the subprocess
  3. Task status becomes orphaned - On restart, the task gets reset to QUEUED
  status (we just fixed this)
  4. Results still get saved - The inference completes and saves output files
  normally

  Issue: No way to reconnect to the orphaned process or get its results back into
  the task system.

  Potential improvements:
  - Add process ID tracking to reconnect on restart

## Annotation task creation panel Improvements:
- Review tab binary classification: check box in settings to show f"Score : {row['score']:0.2f}" in the clip display panel (just below audio file display position)

## inference tab updates:
for completed tasks, add a button to create an annotation task

Too many subfolders in job folder: after creating job folder for inference/train with unique name, should be flat file structure with config.json, logs, and any outputs such as inference predictions.csv or saved model objects. 

Add a button for each task in the task manager to "load config" -> loads that task's config to the configuration form, switching to train/inference tab as appropriate.
