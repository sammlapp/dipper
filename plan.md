Syntax:

> requested to agent

[!] high priority
[user] requested/bug reported by this person
#TODO items for to spend time manually testing in the dev version

## SED labels plan
When we ad SED classifiers, their outputs are not wide-format dense clip x score. Instead they produce long-format (file, t0, t1, f0, f1, class, confidence).

SED outputs in thresholded long format are just scores in a different format. They're stored in a table in the database rather than in parquet. Classifier wide-format stores are stored as parquet. In either case, annotation only happens after selecting a review criterion. For example, user could select all detections of every species above a threshold as an annotation task, then open that annotation task in focus model. 

When running SED model inference across audio, need to record file-completion and "effort" (minutes of audio per file) so that we can (1) skip completed files in the future and (2) report recording effort for bins of stratified annotation tasks. This belongs in the hoplite branch rather than in dipper. 

## Review tab

when reviewing exported task, there's no focus mode available. need it to see the included audio context that was exported. 

Progress bar should be completed bins rather than completed clips, if task-species combo has bins (same for annotation task progress)

track accumulated review effort for a project (perhaps time from first annotation to last annotation while on review tab with a no-activity timeout? hard to know when reviewer is actively reviewing)

add 'tags' feature so that user can place arbitrary additional labels on an annotation, beyond just the project class list. Tags are added from focus view or soundscape annotation in the label panel (lower right). Add tags to the 'filtering' options in review panel (Review all annotations -> filter to tag will show all annotations given a certain tag). Also add a summary of tags and their counts 

the menu for "Review set and audio folder" is very out of date. The open menu covers most of it, just needs 'close' option. The audio root is now ignored? we should make sure we can still support a user who has a csv with relative paths: I think this is supported via import annotations -> choose audio root. Then this whole menu can be removed. 

Settings->Layout->Cards needs toggle for showing/hiding the score confidence bar. 

> Focus mode: how to cycle through all, ignoring species? not working currently. and if I focus a different species than the one that was being reviewed, next jumps to the wrong position. 

## Projects

- [decision] Will continue to require a project for inference or extraction, since this defines the annotation and scores spaces. Give user intuition: project = folder with annotations, classifier scores, review tasks, and project settings; one ML model only, one class list (any species you _might_ analyze, not just the focal species).

Audio timestamp metadata: whether to read from the Audio metadata header, vs keep using only the file name. 

allow removing species from a project (removes the scores, or just removes from the project view?)

Consider: for species not selected in project, keep sparse scores rather than throwing away scores, so that species can be added later? 

current label import does not allow sparse scores import, but I think it should be allowed. 

> deployment metadata ingestion: ingests a csv with a 'deployment_name' column, coordinates

I/O of project metadata to/from miniPAD format. Optional recordings table mapping file path to deployment (otherwise, a rule defines how file name is mapped to deployment: parent folder, grandparent folder, parent + grandparent, or file prefix to first underscore). Deployments table lists deployment date metadata and point id. Points table lists point coordinates. Top-level (json?) file describes dataset attributes. Optionally include annotations as annotaJSON. 

> create new project: typing in project name field is laggy; whole project creation form laggy

> creating a new project should create a new folder within the selected folder, rather than place files directly in the selected folder 

> Progress tab: this content moves to Annotation Tasks tab and becomes the main view there, with a New Annotation Task button. Creating an annotation task (current tab's contents) becomes a pop-up, step-through window. It should have save/load config json buttons and form forward/backward + navigation via top-bar tabs so that there's no scrolling on a typical screen size. Start with task name and recipe/custom/load config  -> select classes -> stratification and filters -> review procedure -> preview/review what it will create -> create task. 

Create annotation task is now fast and doesn't need to be tracked or listed as a task in the task panel (except when running as a background job, which I think happens when extracting audio clips as part of the export) 

Moving/copying a project correctly uses relative paths for scores, but audio paths will be obscolete if on a different machine. hoplite fork should save audio root (per... deployment? project? entire db?) such that user could do a one-shot update to the audio root location (eg entire audio folder moved, or a new machine has the audio stored on its own drive). I started working on this but it got complicated, especially when trying to store per-deployment roots, because of the current hoplite design. 

Allowed annotations not in project class list, but importing annotations with classes not mapped to the project class list still drops them. What behavior do we want? 

## Label and Score I/O

Add feature to export an annotation set, or all annotations from a project, to these formats:

- > csv of annotations (following older Dipper format)
- annotaJSON defined by xeno canto [https://xeno-canto.org/article/318](https://xeno-canto.org/article/318) 
- Raven .txt table format (one per audio file, plus csv mapping audio file to label file)

We are missing label import support for older Dipper versions' (e.g., v0.2.3) multi-class annotation format. That format used a list of confirmed classes per clip in the annotation column.

#TODO: test out label import workflows  (importing labels from a file may have removed annotations in my project? ensure that 'not annotated' "annotations" don't override annotations with a label on project import; ask user whether conflicting annotations should be over-ridden or ignored on import).  

> After import: labels are present in the Review interface, but the project tab's progress view shows no progress on the annotation task. After adding some annotations, those bins are showed as completed but the bins with complete labels are still not counted as completed. On export of this annotation task, only the new annotations are exported! 

Support project-wide annotations export that includes audio. Export to CSV or (future item: annotajson). 

Score ingestion from BirdNET-GUI & HawkEars GUI. 

## Nov 13 2026 notes:

>settings panel: add displays of system-wide GPU pressure, CPU pressure, plus GPU usage specifically by dipper tasks

> create annotation task lost the ability to create and export the task + audio clips. This is important for sending review tasks to other users. User gets a folder containing audio clips, the review configuration json, and a portable labels format (likely csv to enable manual inspection) that can be ingested back into the sender's project database. User decides how much audio context to send, [request sent to agent 11/13; implemented but I haven't tried it]

>Inference was **slowing down** dramatically over a hawkears run on PNRE; memory pressure; try again, lower batch size. Worked fine with batch size 32 on M5 mps chip, pushed GPU memory to max. 

> **Next**: integrate the project panel mock-up; add focus view back into the annotation pane;

Annotation task creation: informative automatic naming (based on recipe if recipe selected)

>Project panel: allow re-naming annotation tasks and removing annotation tasks (labels are not deleted)

> #TODO Test robustness: Import scores/detections/annotations from another project or from csv

"Danger zone" project control: remove all site metadata; remove all annotations from project; remove all classifier scores from project; remove labels by annotator id. 

Review tab: cmd/ctrl+enter activates a comment for the active clip; cmd+enter again returns focus away from comment box; in focus view, it simply activates comment box; in grid view, if comments visible activates comment box for active clip, otherwise opens a pop-up dialog for adding a comment to the active clip;

the change in color/contrast on cursor-hover over spec makes it harder to see the contents in light mode. 

in annotation task export, select whether to include _labels_ or not

> #TODO: test it out more. need labels-only export of annotation tasks (no audio). Export to: labels csv; unmarked-style occupancy summary (site x visit 0 for not-detected 1 for detected; NA if there was no audio but 0 if there was audio and no ML detections; also exports two additional tables: survey effort in audio-minutes per deployment x occasion, calcualted by the hoplite db interface; site covariates from project deployment metadata);

>older pages need UI makeover to match newer review and soundscape tabs; especially the forms and the global components like tab navigation and menu bars

integrate maps and metadata-based grouping for annotation task creation and project summary

ingestion of shapefiles for 'areas' that can serve as grouping parameters for deployments?

Support ingesting scores: 
- >older Dipper version scores/opso inference (csv)
- HawkEars GUI
- BirdNET GUI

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

running `uv run python app.py` offline: error: Failed to generate package metadata for `perch-hoplite==1.0.4 @ direct+https://github.com/sammlapp/perch-hoplite/archive/acb79d2ee0e9ee87187b7670a596dd3ed4e78afd.tar.gz`

likely outdated: Laren M consistently got a crashing behavior after annotating about 1000 clips on a Windows machine with less ram than this one. (Do any of our processes accumulate in memory over time?) 

> In focus mode review, undo works 0-1 times then says there is nothing to undo; perhaps related to which bin you are in or which file, but undo works across bins in grid view. I can even do actions in grid view -> switch focus view -> undo doesnt work -> back to grid view and undo works! But if I make annotations in focus view and switch to grid view, undo does not work. This might mean that when making an annotation in focus view it isn't being tracked correctly for undo purposes. 

[possibly outdated] Task queue tab: after restarting a task, current task duration is correct in the top section "Currently Running" but in "All Tasks", the Duration is negative. Must be comparing an outdated end vs start time from the original task run.

> Inference failed: {"status": "error", "error": "/project/ingest/begin failed: Missing required field: 'group_'"} (see log file for full error message)

HawkEars1 inference while offline failed: model failed to download (give a more informative error that need an internet connection to download the model; and check why its requiring internet access even when model is already downloaded? might be resolved in newer bmz; should work offline if model is already downloaded)


### Ehhanced debugging

> Debug log should include gpu/cpu device selected & specs, machine's operating system and version, machines RAM, CPU, disk space, and GPU specs (implemented in main branch)

saved Inference config.json should get actual used batch size, num workers, device even when "auto"

# New Features

## Model Additions

BirdCODE (SED)

HawkEars V2.x (SED)

Google MultiSpeciesWhale

HumpbackWhale

BatDetect2

these are in the most recent bioacoustics model zoo v0.13.5

## Background Task Management

[!] Need to overhaul the management of background tasks. Keep a lightweight on-disk database for queued/active/completed tasks, including their working dir and pid for running tasks. The running background tasks should be able to send messages/updates with their status to the db (or some other way that is not as hacky as the current approach of writing the message to a .status file in the output dir). The task manager can cancel and poll tasks using the db info.

## Docs and Help

video tutorials
website help page
website help tickets
 
## Inference
>fix model parity issues in BMZ then pin latest BMZ version, supporting only models with validated parity w/original implementations. 

UI Bug: after restarting a failed task, remove the error message so that it doesn't look like the restarted version also failed. 

Allow renaming inference task queue entries with double click on name. 

Make sure models can run offline after first download. See nighthawk bmz branch for edits to fetching models that avoid web access if downloaded.

HawkEars: consider whether to support the post processing via date/time/heuristics

add the project's selected model to the top of project page and to the New Model Run panel, so its clear what model is being used 

Bug: closing project canceled inference task! 

allow predict from any model -> parquet (independent of project)

task queue shared across projects? 

when creating a project, if HawkEars v2 is selected, we should allow user to set max_models and include_lowband_classifier (? or just keep defaults; encourage using HawkEars gui for

Fast-exit if all files are already ingested (don't need to load the model or anything)

>switch default file selection mode to be folder rather than individual files

>move 'extensions to include for audio' from checkboxes in first panel to a multi-select list in Advanced settings tab. User can add arbitrary extensions by typing them. Default list is all supported audio extensions. 


> default batch sizes needs tuning: in particular, should respond to the GPU memory size not just type (CUDA could be as small as 4 or 8 Gb, or large like 24 Gb)

glob files option: file extensions selection not relevant? 


'auto' batch size or num workers: if its not slow/laggy, show the auto selected value in the disabled box for batch size or num workers. 

allow 'year round' as default, opt in to week of year during species list selection with BirdNET GeoModel

> species list selection: calendar or something easier to interpret than numeric week of year? (didn't do this, but switched default to year-round)

> [Jeff Larkin] Filtering by date (enable/disable-> date range), deployment (enable/disable -> multi-select with all/none), time range (enable/disable -> time of day range, filters by recording START TIME only, 10pm-2am allowed -> later:earlier wraps midnight). Use the new functions coming in opso v0.13.3: .data_selection.select_clips_in_date_range/select_clips_in_time_range for file filtering. 

[!] **inference batches** Inference with BMZ models: I think the db insert should happen after every literal inference batch with PyTorch. This requires a refactor to the inference script: don't call a separate inference process many times, and don't use opensoundscape models' predict function; instead, directly iterate the model.predict_dataloader() and get the results of batch_forward() as the outputs. This works well because a file could be 3s or 3 hrs, you don't want to wait 20 3 hr files for saved progress but you also don't want to run an inference function on 3 3s clips and lose the speed of large batches on GPU. The batch size in samples is a constant unit of work handled by the dataloader. Check the .predict() implementation for each model for any quirks beyond just looping model.predict_dataloader() and batch_forward() and make note of those so I can review. (Note that this paradigm doesn't work for ribbit and cwt, those likely need to just treat a file as the unit of progress).

Advanced Settings panel in the inference tab should allow the user to select which device to use. On a multi-gpu device, this list would look like ('auto', 'CPU', 'GPU 1 (16 GB free)', 'GPU 2 (0 Gb free)'), with auto defaulting to GPU. The device used should be reflected in the inference script's device selection (e.g. device='cuda:1'). 

inference issue: BirdSet model not producing outputs if clips are <5 seconds (check if still happening)

prune model heads to project classes to reduce computational load

#TODO: test server mode, haven't used it in a while. 

## Clip extraction

> allow 'file' for stratification in annotation task creation form
>
> allow csv metadata: categories based on mapping of file or folder name to any column value

## Annotation

> Switch annotation saving format to always "long" - no multi-class rows, no column-per-clsas, just one row per annotation (like a database entry in HopLite) with file,start time, end time , class, yes/no/uncertain label, provenance (user/model)

- > add "load config" button on task panels in task queue (opens new task creation panel in the relevant tab with config settings from the job)
- > allow easy export to csv


Review task should show/describe its settings when expanded. 

Exporting of annotations for sharing to Dipper, Raven, other platforms

Importing detections and/or labels from hawkears, Raven, BirdNET GUI, Raven Workbench??



## Reports
Not yet started
Overview: sites, temporal audio coverage, focal species
Focal species: # sites detected, occupancy, temporal patterns
Maps
Confirmed Species List


## Other

"collections": (works like a 'tag' on clips). create and browse clip collections (folders of clips that can be browsed as a group) from new Collections tab. Stores the metadata in project database. "Export" feature creates a folder on disk with `audio/` subdir and a csv of clip metadata. Right click on a clip in review tab to add it to a collection.

[!] support stereo audio playback (spectrograms: only in focus mode, can toggle 2-channel view or summed mono view)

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

Extraction (binary): creating separate files per species should be optional. If not checked, creates the 'class' column as in Multi-class extraction and concatenates the annotation csvs into one. This is obscolete with project database for scores and annotations.

> add pre/post seconds in review mode (perhaps superceded by focus mode with context)

search/filter for clip by file name?

>An interface more like Birdnet3 and chirpity and birdcode: see an audio soundscape and one row per detected species, with SED labels as colored rectangles on the row. Click the rectangle to scroll to and play a detection. Then can annotate as yes/no/uncertain.

> Community review mode: 

> Reference clips:
Easy version: link to Macaulay / XC pages
https://search.macaulaylibrary.org/catalog?taxonCode=towhee&behaviors=s&mediaType=a
Xeno Canto species page?

> XC API call: 
- can we have something similar with Macaulay? I don't think so but maybe? It's essentially what's already on the website


#### Training
1. Collect audio:
Training data:
- pull clips for species from XC, iNat
  - use our pseudo-labeled xc snapshot on HF as a label source; then pull audio from the birdset XC snapshot
- user provided positives (allow "from folder")
- user provided negatives! (allow "from folder")
- user provided unlabeled data (can be used as weak negatives, strong negative, or as a set to annotate)
- diverse random negatives set with noise, biotic sounds. Or have pre-computed diverse negative embeddings for models supported by embedding mode. 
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
- > better progress bar during inference

JT Larkin:
- > CGL stopping criterion for number of negative clips in bin
- 

Davis Hines:
when you annotate, it continues playing the old clip even after youve selected a label with asdf-keys, which plays overtop of the other clip, which detracted from the softwares intended function of fast review
- SL: I actually like this feature, but we could make it configurable

BRG, Santiago requests fulfilled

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

Lauren [McNeil Lab]: out of memory error! always happens after annotating 10% of a large dataset. decrease cache size somewhere? make configurable? May be outdated, this was in v0.2.0 I think, before database-oriented annotation. But worth checking for accumulating caches of spectrograms/audio/etc.

LMC: when random order is enabled in CGL, clip order shuffles every time user adds an annotation or comment

BRG: aiohttp_cors missing as dependency for server mode after install (not sure why, its listed in requirements so should be installed during install-server.sh)

BRG: "when I try to selected a dir for my annotation file I run into 
Error loading directory: Unexpected token '<', "<!DOCTYPE "... is not valid JSON 
and it doesn't display any screech directories"

When app reloads, tasks are re-started; background tasks should continue and the app should simply check on their status when reopening. This implies that the task manager should have a cached on-disk record of active tasks.

After clicking 'restart' task from task manager, two issues with tracking info in task manager panels:
- error messages from previous task are still shown
- time is incorrect negative value

Windows shortcuts: ctrl+shift+K doesn't work for next unannotated clip, and ctrl+s doesn't work for save (applies the No label instead, which should be used fors the S shortcut but not ctrl/cmd + S)

Extraction and inference by subfolder: keep entire relative path of subfolder rather than just `Path(audio_file).parent.name`. That way, folder structures like project/recorder1/wavs/a.wav, project/recorder2/wavs/a.wav are maintained as distinct folders rather than looking like the same folder ("wavs")

Automatic port selection updates for server and local modes:
Manual server mode port specification turned out to be a hassle. The frontend and backend ports should instead be automatically selected to be on an unused port, and clearly reported once running so that the user can see which ports are being used. This avoids accidental conflicts with overlapping ports. 

### server mode installation
- should skip `npm install -g serve` if serve is already installed, this will avoid unnecessary permissions error for non-sudo user
- dipper-backend is not included when cloning the repo; should build locally as part of the installation script
- to launch server in dev mode, the user needs a python env with relevant packages



## next steps:

completed task pane should display full path to job folder containing the outputs of the task, with a little button to copy the path to the clipboard


## general feature request list 

denoising and/or bandpassing for audio playback / review


## embedding: 
add toggle in inference script to embed instead or in addition to classification
(how to export embeddings?) 





