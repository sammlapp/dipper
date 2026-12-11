import { useEffect, useRef, useState } from 'react';
import { Overview, Workflow } from './help/GettingStarted';
import { Pages, HowTo } from './help/HowTo';
import { ReviewGuide } from './help/ReviewGuide';
import { ModelRunReference, TrainingReference } from './help/ParameterReference';
import { Topic, goToHelp } from './help/parts';
import './help/help.css';

// The sections of the page, in order; `topics` lists the topics the navigation links to
const GROUPS = [
  { id: 'group-overview', title: 'Overview', component: Overview,
    lead: 'What Dipper is for, the pages of the app, and what a project is.',
    topics: [['overview', 'What Dipper does'], ['project-concept', 'The idea of a project'], ['getting-help', 'Getting help']] },
  { id: 'group-workflow', title: 'A typical workflow', component: Workflow,
    topics: [['step-organize', '1. Organize audio and metadata'], ['step-create-project', '2. Create a project'], ['step-run-model', '3. Run a model'],
      ['step-metadata', '4. Import site metadata'], ['step-create-task', '5. Create annotation tasks'], ['step-annotate', '6. Annotate'],
      ['step-check', '7. Check the annotations'], ['step-export', '8. Export detection histories']] },
  { id: 'group-pages', title: 'The pages', component: Pages,
    topics: [['project-page', 'Project'], ['annotation-tasks', 'Annotation Tasks'], ['task-queue', 'Task Queue'], ['ml-environment', 'Install the ML environment']] },
  { id: 'group-review', title: 'The Review tab in depth', component: ReviewGuide,
    topics: [['grid-view', 'Grid view'], ['focus-view', 'Focus view'], ['focus-add-species', 'Add another species'], ['histogram-view', 'Histogram view'],
      ['filter-sort', 'Filter and sort'], ['xc-reference', 'Xeno-canto references'], ['review-settings', 'Customize the tab'], ['keyboard', 'Keyboard shortcuts']] },
  { id: 'group-howto', title: 'How to…', component: HowTo,
    topics: [['task-settings', 'Annotation task settings'], ['topic-share-task', 'Share a task with audio'], ['topic-import-annotator', 'Import an annotator\'s labels'],
      ['topic-import-project', 'Import from another project'], ['topic-switch-model', 'Switch classifier or classes'], ['topic-open-csv', 'Open an annotation CSV'],
      ['soundscape-detections', 'All detections in Soundscape'], ['topic-calibration', 'Calibration and call density'], ['topic-maps', 'Explore maps'],
      ['topic-species', 'Detected and confirmed species']] },
  { id: 'group-reference', title: 'Reference', topics: [['ref-model-run', 'Model run settings'], ['ref-training', 'Training settings']],
    lead: 'The settings of the New Model Run form and the Training form. The ? icons next to those fields link here.',
    component: () => (
      <>
        <Topic id="ref-model-run" title="Model run settings" summary="Audio selection, overlap, batch size, workers, deployments; the RIBBIT and CWT detectors.">
          <ModelRunReference />
        </Topic>
        <Topic id="ref-training" title="Training settings" summary="Fine-tuning a model on your annotations.">
          <TrainingReference />
        </Topic>
      </>
    ) },
];

function HelpTab() {
  const rootRef = useRef(null);

  // The ? icons next to form fields ask for a section by id (see HelpIcon.js); the tab may still be hidden when they do
  useEffect(() => {
    const handleHelpNavigation = (event) => {
      const section = event.detail && event.detail.section;
      if (!section) return;
      let attempts = 0;
      const attempt = () => {
        if (goToHelp(section)) return;
        if (++attempts < 5) setTimeout(attempt, 200);
        else console.error('Help section not found:', section);
      };
      setTimeout(attempt, 300);
    };
    window.addEventListener('navigateToHelp', handleHelpNavigation);
    return () => window.removeEventListener('navigateToHelp', handleHelpNavigation);
  }, []);

  // Search: keep the topics whose text contains every word of the query (and open them); the navigation follows
  const [query, setQuery] = useState('');
  const [matching, setMatching] = useState(null); // ids of the matching topics, null when not searching
  const [noMatch, setNoMatch] = useState(false);
  useEffect(() => {
    const root = rootRef.current;
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const topics = Array.from(root.querySelectorAll('details.help-topic'));
    if (words.length === 0) {
      topics.forEach(d => { d.hidden = false; });
      root.querySelectorAll('.help-group').forEach(g => { g.hidden = false; });
      setMatching(null);
      setNoMatch(false);
      return;
    }
    const ids = new Set();
    topics.forEach(d => {
      const text = d.textContent.toLowerCase();
      const hit = words.every(w => text.includes(w));
      d.hidden = !hit;
      if (hit) { d.open = true; ids.add(d.id); }
    });
    root.querySelectorAll('.help-group').forEach(g => { g.hidden = !g.querySelector('details.help-topic:not([hidden])'); });
    setMatching(ids);
    setNoMatch(ids.size === 0);
  }, [query]);
  const inResults = (id) => {
    if (matching === null) return true;
    const topic = document.getElementById(id)?.closest('details.help-topic');
    return topic ? matching.has(topic.id) : false;
  };

  const setAll = (open) => rootRef.current.querySelectorAll('details').forEach(d => { d.open = open; });

  return (
    <div className={`help-tab${matching ? ' help-searching' : ''}`} ref={rootRef}>
      <nav className="help-nav" aria-label="Help contents">
        {GROUPS.map(group => (
          <div key={group.id}>
            <h4>{group.title}</h4>
            {group.topics.filter(([id]) => inResults(id)).map(([id, title]) => <button key={id} onClick={() => goToHelp(id)}>{title}</button>)}
          </div>
        ))}
      </nav>

      <div className="help-main">
        <h1>Help</h1>
        <p className="help-lead">
          Dipper helps you find animals in long recordings: a classifier scores the audio, you verify the best clips, and the verified labels become species lists, maps and occupancy tables.
        </p>
        <div className={`help-searchbar${matching ? ' active' : ''}`}>
          <input className="help-search" type="text" placeholder="Search the help (for example: shortcut, import, threshold)…" value={query}
            onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setQuery(''); }} aria-label="Search the help" />
          {matching && (
            <>
              <span className="help-search-count">Showing {matching.size} matching topic{matching.size === 1 ? '' : 's'}: the rest are hidden</span>
              <button type="button" className="help-search-clear" onClick={() => setQuery('')}>✕ Clear search</button>
            </>
          )}
        </div>
        {noMatch && <div className="help-empty">No topic contains all of these words.</div>}
        <div className="help-toolbar">
          <button onClick={() => setAll(true)}>Expand all</button>
          <button onClick={() => setAll(false)}>Collapse all</button>
        </div>
        {GROUPS.map(({ id, title, lead, component: Content }) => (
          <section className="help-group" id={id} key={id}>
            <h2>{title}</h2>
            {lead && <p>{lead}</p>}
            <Content />
          </section>
        ))}
      </div>
    </div>
  );
}

export default HelpTab;
