/**
 * The table of supported models (backend/data/supported_models.json, served by GET /models/supported):
 * per model its class-label column, score scale and default detection threshold.
 */
import { useEffect, useState } from 'react';
import { getBackendUrl } from './backendConfig';

export const SCORE_SCALE_LABELS = {
  probability: 'Probability (0 to 1)',
  unbounded: 'Unbounded (logits)',
};

// A local model file is not in the table: its threshold follows from the scale the user chose
// (0.5 is 50% probability, and 0 is the logit that equals it).
const THRESHOLD_OF_SCALE = { probability: 0.5, unbounded: 0 };

let cached = null;

/** The table {model name: {class_col, score_scale, default_threshold}}, fetched once. */
export function fetchSupportedModels() {
  if (cached === null) {
    cached = getBackendUrl()
      .then(url => fetch(`${url}/models/supported`))
      .then(async response => {
        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
        return data.models;
      })
      .catch(err => { cached = null; throw err; });
  }
  return cached;
}

/** {models, error}: the table once it has loaded (null before). */
export function useSupportedModels() {
  const [state, setState] = useState({ models: null, error: '' });
  useEffect(() => {
    let cancelled = false;
    fetchSupportedModels()
      .then(models => { if (!cancelled) setState({ models, error: '' }); })
      .catch(err => { if (!cancelled) setState({ models: null, error: err.message }); });
    return () => { cancelled = true; };
  }, []);
  return state;
}

const entryOf = (models, modelConfig) => {
  const name = modelConfig.model_source === 'bmz' ? modelConfig.model : modelConfig.model_source;
  if (!(name in models)) throw new Error(`Model ${name} is not in the supported models table`);
  return models[name];
};

/** Which field of a species record is the model's own class label. */
export function classColumn(models, modelName) {
  if (!(modelName in models)) throw new Error(`Model ${modelName} is not in the supported models table`);
  return models[modelName].class_col;
}

/**
 * {scale, threshold} of a model configuration (a project's, or the creation form's): the score
 * scale ('probability' | 'unbounded' | null when unknown) and the default detection threshold
 * (null when the model has none). A project saves both when it is created.
 */
export function modelScoring(models, modelConfig) {
  if (modelConfig.score_scale && modelConfig.default_threshold !== undefined) {
    return { scale: modelConfig.score_scale, threshold: modelConfig.default_threshold };
  }
  if (modelConfig.model_source === 'local_file') {
    const scale = modelConfig.score_scale || null;
    return { scale, threshold: scale ? THRESHOLD_OF_SCALE[scale] : null };
  }
  const entry = entryOf(models, modelConfig);
  return { scale: entry.score_scale, threshold: entry.default_threshold };
}
