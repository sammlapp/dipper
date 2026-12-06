/** Ways to derive a deployment name from an audio file's path (see backend/scripts/filepath_grouping.py). */
export const DEPLOYMENT_GROUPINGS = [
  { value: 'parent_folder', label: 'Parent folder' },
  { value: 'second_parent', label: 'Grandparent folder' },
  { value: 'two_parents', label: 'Grandparent_parent folders' },
  { value: 'filename_prefix', label: 'File name prefix (before the first "_")' },
];
