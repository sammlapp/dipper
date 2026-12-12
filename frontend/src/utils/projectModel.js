/** Name of the model a project scores audio with: the model zoo name, the file name of a local model, or the detector. */
export function projectModelLabel(project) {
  const { model_source, model } = project.model_config;
  if (model_source === 'bmz') return model;
  if (model_source === 'local_file') return model.split(/[\\/]/).pop();
  return model_source;
}
