/**
 * Annotation task "recipes": settings presets for common workflows. A recipe fills in the
 * selection, stratification and review settings of the Annotation Tasks form; the user still
 * chooses the species and can adjust everything afterwards.
 *
 * `settings` uses the form's state names (see AnnotationTaskCreationForm):
 *   selection        'top' | 'random' | 'binned' | 'all' (all: every clip above the minimum score)
 *   nPerStratum      clips per stratum (per score bin when binned)
 *   percentileBins   text, e.g. '0, 50, 100' (binned only)
 *   includeTop/nTop  also select the highest-scoring clips of each stratum (binned only)
 *   byDeployment     select separately for each deployment
 *   dateUnit         '' (not by date) | 'day' | '3days' | 'week' | 'month' | 'year' | 'custom'
 *   sort             order within a review bin
 *   positives/negatives  a bin is finished after this many 'yes' / 'no' labels ('' = never)
 */
export const DATE_UNITS = [
  { value: '', label: 'Not by date' },
  { value: 'day', label: 'Each day' },
  { value: '3days', label: 'Every 3 days' },
  { value: 'week', label: 'Each week' },
  { value: 'month', label: 'Each month' },
  { value: 'year', label: 'Each year' },
  { value: 'custom', label: 'Custom date ranges' },
];

export const RECIPES = [
  {
    id: 'top_per_species',
    name: 'Top clips per species',
    description: 'The highest-scoring clips for each species across the whole project. Good for checking what a species\' best detections look like, or building a reference set.',
    settings: {
      selection: 'top', nPerStratum: 50, includeTop: false, byDeployment: false, dateUnit: '',
      sort: 'score_desc', positives: '', negatives: '',
    },
  },
  {
    id: 'occupancy',
    name: 'Occupancy modeling',
    description: 'The highest-scoring clips for each species in every deployment and week, reviewed until a first confirmed detection (or a few rejections) settles that deployment-week.',
    settings: {
      selection: 'top', nPerStratum: 10, includeTop: false, byDeployment: true, dateUnit: 'week',
      sort: 'score_desc', positives: '1', negatives: '3',
    },
  },
  {
    id: 'activity',
    name: 'Activity pattern',
    description: 'The highest-scoring clips for each species on every day, pooled across all deployments. Every clip is reviewed, giving a daily series of confirmed detections.',
    settings: {
      selection: 'top', nPerStratum: 10, includeTop: false, byDeployment: false, dateUnit: 'day',
      sort: 'score_desc', positives: '', negatives: '',
    },
  },
  {
    id: 'calibration',
    name: 'Binned calibration',
    description: 'Clips from each score percentile bin, plus the top-scoring clips, for each deployment. Reviewed in random order and in full, so precision can be estimated across the score range.',
    settings: {
      selection: 'binned', nPerStratum: 10, percentileBins: '0, 50, 75, 87.5, 100', includeTop: true, nTop: 10,
      byDeployment: true, dateUnit: '', sort: 'random', positives: '', negatives: '',
    },
  },
];

/** Upper bound on the clips selected for one review bin, so a bin can show everything selected. */
export function clipsPerStratum({ selection, nPerStratum, binCount, includeTop, nTop }) {
  return selection === 'binned' ? nPerStratum * binCount + (includeTop ? nTop : 0) : nPerStratum;
}
