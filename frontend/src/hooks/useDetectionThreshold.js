/**
 * The score from which a clip counts as a detection on the Project page: the project model's default
 * threshold (supported models table) unless the user chose another, which is kept per project in
 * localStorage. `threshold` is null for a model without a default until the user enters one.
 */
import { useCallback, useEffect, useState } from 'react';
import { useSupportedModels, modelScoring } from '../utils/supportedModels';

const keyOf = (project) => `dipper_detection_threshold:${project.folder}`;

function readChoice(project) {
  try {
    const stored = localStorage.getItem(keyOf(project));
    return stored === null ? null : Number(stored);
  } catch (err) {
    return null;
  }
}

export function useDetectionThreshold(project) {
  const { models } = useSupportedModels();
  const [chosen, setChosen] = useState(() => readChoice(project));
  useEffect(() => { setChosen(readChoice(project)); }, [project.folder]);

  const scoring = models ? modelScoring(models, project.model_config) : null;
  const setThreshold = useCallback((value) => {
    setChosen(value);
    try {
      if (value === null) localStorage.removeItem(keyOf(project));
      else localStorage.setItem(keyOf(project), String(value));
    } catch (err) {
      // the choice then lasts until the page is closed
    }
  }, [project.folder]);

  return {
    ready: scoring !== null,
    threshold: scoring === null ? null : chosen !== null ? chosen : scoring.threshold,
    defaultThreshold: scoring ? scoring.threshold : null,
    scale: scoring ? scoring.scale : null,
    setThreshold,
  };
}
