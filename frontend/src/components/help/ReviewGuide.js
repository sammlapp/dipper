import { HelpLink, TabLink, Topic, Note, ShortcutTable, Keys } from './parts';

/** Detailed description of the Review tab's views and tools. */
export function ReviewGuide() {
  return (
    <>
      <Topic id="grid-view" title="Grid view" summary="Annotate many clips at a glance, one bin at a time.">
        <p>
          Opening a task in the <TabLink tab="review">Review</TabLink> tab shows its clips as a grid of spectrogram cards. Each card has the spectrogram, the file and time,
          the model's score, <b>yes / no / uncertain</b> buttons and (optionally) a comment box. Clicking a spectrogram plays the clip. The active clip is outlined; labels apply to it
          and the cursor moves on (and plays the next clip if <b>Autoplay</b> is on).
        </p>
        <h4>Bins, species and the matrix</h4>
        <ul>
          <li>The task's clips are grouped into <b>bins</b>: one species at one site in one date period. Only one bin is on screen.</li>
          <li>The <b>site × date matrix</b> at the top (sites are rows, dates are columns) colors each bin by its state: <i>present</i> (confirmed), <i>absent</i>, <i>in review</i>, <i>needs expert</i> (everything labeled but only uncertain) or <i>no detections</i>. Click a cell to jump to that bin. It can be collapsed.</li>
          <li>The <b>species panel</b> on the left (for tasks with several species) lists each species with its headshot, the bins finished and the number of bins with a confirmed detection. Click one to switch; <Keys k="Shift+U" /> / <Keys k="Shift+I" /> go to the previous or next species.</li>
          <li>A bin finishes by the task's stopping rule (for example at the first <i>yes</i>). Unless you turn it off in Settings → General, Dipper then moves to the next unfinished bin.</li>
        </ul>
        <h4>Navigating and annotating many clips</h4>
        <ul>
          <li><Keys k="J" /> / <Keys k="K" /> move to the previous or next clip, <Keys k="U" /> / <Keys k="I" /> to the previous or next page of the bin (from its last page <Keys k="I" /> continues into the next bin, and <Keys k="U" /> from its first page into the previous one), <Keys k="O" /> / <Keys k="P" /> to the previous or next bin, <Keys k="N" /> to the next unfinished bin. A bin with more clips than fit in the grid is split into pages (columns and rows per page: Settings → Layout), and labeling the last clip of a page moves on to the next page. The progress bar in the toolbar shows bins resolved.</li>
          <li><b>Select several clips</b> by clicking with <Keys k="Ctrl/Cmd" /> or <Keys k="Shift" />; a label then applies to all of them.</li>
          <li><b>Label the whole page</b> with <Keys k="Shift+A" /> (all unlabeled clips yes), <Keys k="Shift+S" /> (no), <Keys k="Shift+D" /> (uncertain) or the matching toolbar buttons; <Keys k="Shift+F" /> resets every clip of the page. Clips you already labeled are not changed by the first three.</li>
          <li><b>Undo</b> with <Keys k="Ctrl/Cmd+Z" /> or the toolbar button.</li>
        </ul>
        <h4>Stratified or all clips</h4>
        <p>
          The <b>layers</b> button (<Keys k="G" />) toggles between the stratified bins and <b>all clips of the task in pages</b>, which is handy for a quick sweep through everything, or for looking at a rare species across sites.
          
        </p>
        <h4>Saving</h4>
        <p>
          With a task from the project every label is saved to the project database the moment you set it, and a comment is saved when its box loses focus, so there is nothing to save. Several people can annotate the same task under their own user IDs.
        </p>
      </Topic>

      <Topic id="focus-view" title="Focus view" summary="One clip in the context of its recording; edit events; add other species.">
        <p>
          Open it with the toolbar button or <Keys k="Esc" /> on the active clip of an annotation task; <Keys k="Esc" /> again returns to the grid. It shows the clip on the spectrogram of its <b>whole recording</b>
          (long recordings are loaded in tiles), with a lane per species underneath and an inspector on the right.
        </p>
        <h4>What you see</h4>
        <ul>
          <li>The clip you are reviewing is an <b>event</b> on the spectrogram. Events of the project's other tasks on this recording (other species, other selections) are drawn as well and can be edited, but J/K only step through <i>this</i> task's clips.</li>
          <li>The inspector shows the event's species (with headshot), its score against the threshold, the label buttons (<Keys k="A S D F" />), a play-event button (<Keys k="P" />), a comment box and, for events you drew, a Delete button.</li>
          <li>The <b>Time</b> / <b>Bbox</b> switch chooses whether events are time spans only (the selected one outlined) or boxes with frequency bounds (all drawn).</li>
          <li>The spectrogram settings (window size, dB range, colormap) are those of the Review tab, with a quick popover in the view.</li>
        </ul>
        <h4>Moving around</h4>
        <ul>
          <li><b>Drag</b> pans, <Keys k="Ctrl/Cmd" />+scroll zooms; <b>click</b> sets the playback cursor, <Keys k="Space" /> plays from it, <Keys k="," /> / <Keys k="." /> move it by 1.5 s.</li>
          <li><Keys k="J" /> / <Keys k="K" /> (or the arrow keys) go to the previous or next clip of the task, continuing into the neighbouring bin; <Keys k="U" /> / <Keys k="I" /> change bin. After a label the view advances if <b>auto-advance</b> is on.</li>
          <li>Drag the <b>kHz handles</b> on the frequency axis to crop the visible frequencies (double-click a handle to reset).</li>
        </ul>
        <h4>Editing events</h4>
        <ul>
          <li>Drag an event's <b>edges</b> to change its start or end, or its body to move it; <Keys k="[ ]" /> and <Keys k="{ }" /> nudge the start and end by 50 ms. The annotation is its bounds: a clip keeps its label when you edit its bounds.</li>
          <li>Changing the species of a model prediction <b>rejects</b> it and draws a new event of the chosen species; predictions are rejected, never deleted.</li>
          <li>Every change is saved at once; <Keys k="Ctrl/Cmd+Z" /> undoes it and jumps back to it. Labels and comments you set here appear in the grid when you return.</li>
        </ul>
        <h4 id="focus-add-species">Adding an annotation for a different species</h4>
        <ol>
          <li>In the focus view hold <Keys k="Shift" /> and <b>drag</b> over the sound on the spectrogram (in <b>Bbox</b> mode the box also gets frequency bounds).</li>
          <li>The new event's species box takes the keyboard. Type the name of the species and press <Keys k="Enter" /> or click it in the list. A name that is not a class of the project offers <em>Create class</em> at the end of the list: any sound, species or not, can be labeled this way, and the new class is offered to every reviewer of the project from then on (it has no model scores).</li>
          <li>Label it with <Keys k="A" /> (yes), and add a comment if you like. It is saved to the project like any annotation and counts for that species at that site, wherever the recording was found.</li>
        </ol>
        <Note>
          The Soundscape tab is the same workspace without a task: it shows every putative detection of the project on a recording and lets you review species by species.
          See <HelpLink to="soundscape-detections">All detections in the Soundscape tab</HelpLink>.
        </Note>
      </Topic>

      <Topic id="histogram-view" title="Histogram view" summary="Labels against scores: calibrate, and find labeling mistakes.">
        <p>
          The <b>bar-chart</b> button in the Review toolbar opens a histogram of the clips of the current species (or of all clips if the task has no species axis), with every bar
          split by label: <span style={{ color: 'var(--chip-yes)' }}>yes</span>, <span style={{ color: 'var(--chip-unc)' }}>uncertain</span>, <span style={{ color: 'var(--chip-no)' }}>no</span>
          and unlabeled. It follows your labeling live.
        </p>
        <ul>
          <li><b>Select a score range</b> by clicking a bar, dragging across several bars or moving the slider; double-click or <b>All scores</b> resets. The counts of each label in the range are shown.</li>
          <li><b>Toggle label categories</b> in the legend to look only at some labels (for example only <i>no</i>), and tick <b>Log counts</b> to see small bars next to large ones.</li>
          <li>Below, <b>random clips in this range</b> are rendered as cards you can play and <b>relabel</b>. <b>Refresh</b> draws another sample. Open a card in the focus view to see it in context.</li>
        </ul>
        <h4>Finding labeling errors</h4>
        <p>
          A good classifier has mostly <i>yes</i> at high scores and mostly <i>no</i> at low scores. Select the highest scores and show only <i>no</i> (a false positive that was really a call?), then the low scores and show only <i>yes</i> (a mislabeled
          clip?), and re-listen to the sample. Do the same for <i>uncertain</i> labels. It is also the place to check which score is a good threshold. For a task with binned sampling it shows the calibration directly (<HelpLink to="topic-calibration">Score-binned annotation</HelpLink>).
        </p>
      </Topic>

      <Topic id="filter-sort" title="Filter and sort clips" summary="The funnel button in the Review toolbar.">
        <ul>
          <li><b>By annotation:</b> show only yes, no, uncertain or unlabeled clips.</li>
          <li><b>By numeric range:</b> pick a numeric column (the score, for example) and a range; a small histogram shows the distribution.</li>
          <li><b>By column values:</b> pick a text column (such as site or species) and the values to keep. <b>Clear all</b> removes the filters.</li>
          <li><b>Sort:</b> order the clips by a column, ascending or descending, or randomly. Sorting orders the unstratified view (a CSV without a task); in a task the clips of a bin use the order chosen when the task was created.</li>
        </ul>
        <p>Filtering keeps clips that match visible while you change their labels, until you apply the filter again, so a clip does not vanish when you label it.</p>
      </Topic>

      <Topic id="xc-reference" title="Reference clips from Xeno-canto" summary="Compare a sound with recordings of the species.">
        <p>
          The <b>XC</b> button in the Review toolbar opens a reference panel (it needs an internet connection). Search by <b>genus and species</b> or by <b>English name</b>, and narrow the results by
          <b> type</b> (song, call, alarm call, flight call, begging call, drumming) and <b>minimum quality</b> (A to D). The results are shown as cards with the spectrogram and a play button, six per page,
          so you can compare an uncertain clip against known recordings next to the grid or the focus view.
        </p>
      </Topic>

      <Topic id="review-settings" title="Customize the Review tab" summary="Spectrogram, layout and general settings (gear button, Ctrl/Cmd+,).">
        <h4>Spectrogram</h4>
        <ul>
          <li><b>Rendering:</b> window size, colormap, dB range, audio normalization.</li>
          <li><b>Frequency range:</b> crop to a band (for example 1 to 10 kHz) to give the sound more room.</li>
          <li><b>Image size:</b> optionally resize the images (width and height).</li>
          <li><b>Reference line:</b> draw a line at a frequency (light or dark) in every card, for example the species' typical pitch.</li>
        </ul>
        <h4>Layout</h4>
        <ul>
          <li><b>Grid:</b> columns (also <Keys k="Ctrl/Cmd+Minus" /> and <Keys k="Ctrl/Cmd+Plus" />) and, for paged views, rows per page.</li>
          <li><b>Cards:</b> comment boxes (<Keys k="Ctrl/Cmd+Shift+C" />), file name and time, the yes / no / uncertain buttons.</li>
        </ul>
        <h4>General</h4>
        <ul>
          <li><b>Behavior:</b> enable keyboard shortcuts, autoplay the next clip after labeling, go to the next unfinished bin when one is resolved.</li>
          <li><b>Audio root</b> and <b>annotation column</b> for CSV files (see <HelpLink to="topic-open-csv">Open a CSV</HelpLink>).</li>
          <li><b>Settings file:</b> save the settings to a file and load them again, to share a setup between computers.</li>
        </ul>
        <p>The dark / light switch is the moon or sun button in the toolbar (also in Settings).</p>
      </Topic>

      <Topic id="keyboard" title="All keyboard shortcuts" summary="Grid view, focus view and Soundscape tab. Press ? in the app for the same list.">
        <p>Shortcuts are ignored while you type in a text field, and can be turned off in Settings → General.</p>
        <h4>Grid view</h4>
        <ShortcutTable rows={[
          ['A', 'Yes, then the next clip'],
          ['S', 'No, then the next clip'],
          ['D', 'Uncertain, then the next clip'],
          ['F', 'Reset to unlabeled, then the next clip'],
          ['Shift+A Shift+S Shift+D Shift+F', 'Label every unlabeled clip on the page / bin yes / no / uncertain (F: reset all)'],
          ['Ctrl/Cmd+Z', 'Undo the last label change'],
          ['Space', 'Play / pause the active clip'],
          ['J K', 'Previous / next clip'],
          ['U I', 'Previous / next page (continuing into the neighboring bin at the ends of a bin)'],
          ['O P', 'Previous / next bin'],
          ['Shift+U Shift+I', 'Previous / next species'],
          ['N', 'Next unfinished bin (next page without a task)'],
          ['G', 'Stratify into site / date bins, or page through all clips'],
          ['Click', 'Select a clip; Ctrl/Cmd or Shift for several (labels then apply to all)'],
          ['Esc', 'Clear a multi-selection; otherwise open the focus view of the active clip'],
          ['Ctrl/Cmd+O', 'Open a task, a task package or a CSV'],
          ['Ctrl/Cmd+S', 'Save (CSV files only)'],
          ['Ctrl/Cmd+,', 'Review settings'],
          ['Ctrl/Cmd+Shift+C', 'Show / hide comment boxes'],
          ['Ctrl/Cmd+Plus Ctrl/Cmd+Minus', 'Fewer / more columns'],
          ['?', 'The shortcut list'],
        ]} />
        <h4>Focus view and Soundscape tab</h4>
        <ShortcutTable rows={[
          ['A S D F', 'Accept / reject / uncertain / not reviewed (F on an event you drew deletes it)'],
          ['J K ← →', 'Previous / next event (in a task: previous / next clip of the task)'],
          ['Shift+J Shift+K', 'Previous / next recording (Soundscape tab). In a task: previous / next bin'],
          ['U I', 'In a task: previous / next bin'],
          ['Space', 'Play from the cursor / pause'],
          ['P', 'Play the selected event only'],
          [', .', 'Move the cursor 1.5 s back / forward'],
          ['Click', 'Set the playback cursor, or select an event'],
          ['Drag', 'Pan the spectrogram; drag an event to move it, its edges to retime it'],
          ['Ctrl/Cmd+scroll', 'Zoom the time axis'],
          ['Shift+drag', 'Draw a new event (then type its species)'],
          ['[ ] { }', 'Nudge the start / end of the selected event by 50 ms'],
          ['⌫', 'Delete the selected event (events you drew)'],
          ['Ctrl/Cmd+Z', 'Undo the last change and jump back to it'],
          ['Esc', 'Close a popover, leave species focus, deselect; in a task: back to the grid'],
          ['?', 'The shortcut list'],
        ]} />
      </Topic>
    </>
  );
}
