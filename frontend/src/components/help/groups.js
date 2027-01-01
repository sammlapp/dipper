import { Overview, Workflow } from './GettingStarted';
import { Pages, HowTo } from './HowTo';
import { ReviewGuide } from './ReviewGuide';
import { ModelRunReference, TrainingReference } from './ParameterReference';
import { ModelAttributionReference } from './ModelAttribution';
import { Topic } from './parts';

// The sections of the page, in order; `topics` lists the topics the navigation links to
export const GROUPS = [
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
    topics: [['task-settings', 'Annotation task settings'], ['topic-tune-speed', 'Choose workers and batch size'], ['topic-share-task', 'Share a task with audio'], ['topic-import-annotator', 'Import an annotator\'s labels'],
      ['topic-import-project', 'Import from another project'], ['topic-switch-model', 'Switch classifier or classes'], ['topic-open-csv', 'Open an annotation CSV'],
      ['soundscape-detections', 'All detections in Soundscape'], ['topic-calibration', 'Calibration and call density'], ['topic-maps', 'Explore maps'],
      ['topic-species', 'Detected and confirmed species']] },
  { id: 'group-reference', title: 'Reference', topics: [['ref-model-run', 'Model run settings'], ['ref-training', 'Training settings'], ['ref-model-attribution', 'Model attribution and licenses']],
    lead: 'The settings of the New Model Run form and the Training form. The ? icons next to those fields link here.',
    component: () => (
      <>
        <Topic id="ref-model-run" title="Model run settings" summary="Audio selection, overlap, batch size, workers, deployments; the RIBBIT and CWT detectors.">
          <ModelRunReference />
        </Topic>
        <Topic id="ref-training" title="Training settings" summary="Fine-tuning a model on your annotations.">
          <TrainingReference />
        </Topic>
        <Topic id="ref-model-attribution" title="Model attribution and licenses" summary="Who developed each supported model, its license, and how to cite it.">
          <ModelAttributionReference />
        </Topic>
      </>
    ) },
];
