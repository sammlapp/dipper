/**
 * The names shown for the open project's classes. A project's classes are the model's class labels;
 * a model that provides its own names in several conventions (common, scientific, ... names; the
 * `name_types` of the supported models table) lets the user choose which to show. The choice is
 * kept per project in localStorage. `displayName(label)` is the chosen name of a class, or the class
 * label itself when no type is chosen or the model provides no name of that type for the class.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getBackendUrl } from '../utils/backendConfig';
import { useSupportedModels } from '../utils/supportedModels';
import { useProjectContext } from './useProject';

const keyOf = (project) => `dipper_class_name_type:${project.folder}`;

function readChoice(project) {
  try {
    return localStorage.getItem(keyOf(project));
  } catch (err) {
    return null;
  }
}

/** Readable name of a class table column, e.g. common_name_de -> "Common name (German)". */
export function nameTypeLabel(column) {
  const known = { scientific_name: 'Scientific name', common_name: 'Common name', ebird_code: 'eBird code', alpha: 'Alpha code' };
  if (known[column]) return known[column];
  const language = column.match(/^common_name_(.+)$/);
  if (language) {
    const tag = language[1].replace('_', '-');
    try {
      return `Common name (${new Intl.DisplayNames(['en'], { type: 'language' }).of(tag)})`;
    } catch (err) {
      return `Common name (${tag})`;
    }
  }
  return column;
}

const NO_NAMES = {};

export function useClassNames(project) {
  const { models } = useSupportedModels();
  const nameTypes = useMemo(() => {
    if (!project || !models || project.model_config.model_source !== 'bmz') return [];
    return models[project.model_config.model].name_types;
  }, [project, models]);

  const [chosen, setChosen] = useState(() => (project ? readChoice(project) : null));
  const folder = project ? project.folder : null;
  useEffect(() => { setChosen(project ? readChoice(project) : null); }, [folder]);

  // the saved choice only applies while the model still offers that name type
  const nameType = nameTypes.includes(chosen) ? chosen : null;
  const [names, setNames] = useState({ nameType: null, byLabel: NO_NAMES });
  useEffect(() => {
    if (nameType === null) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const url = await getBackendUrl();
        const response = await fetch(`${url}/project/class-names?name_type=${encodeURIComponent(nameType)}`);
        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
        if (!cancelled) setNames({ nameType, byLabel: data.names });
      } catch (err) {
        console.warn('Could not load class names:', err.message);
      }
    })();
    return () => { cancelled = true; };
  }, [folder, nameType]);

  const setNameType = useCallback((value) => {
    setChosen(value);
    try {
      if (value === null) localStorage.removeItem(keyOf(project));
      else localStorage.setItem(keyOf(project), value);
    } catch (err) {
      // the choice then lasts until the page is closed
    }
  }, [folder]);

  const byLabel = nameType !== null && names.nameType === nameType ? names.byLabel : NO_NAMES;
  const displayName = useCallback((label) => byLabel[label] || label, [byLabel]);
  return { nameTypes, nameType, setNameType, displayName };
}

/** The `displayName(label)` function of the open project (see useClassNames). */
export function useDisplayName() {
  return useProjectContext().classNames.displayName;
}

/**
 * Class names of an exported task package (the `export` section of its task.json: `class_names`
 * {name type: {class label: name}} for the task's classes and the sender's `default_name_type`),
 * with the same interface as useClassNames. `exportInfo` null: no package is open.
 */
export function usePackageClassNames(exportInfo) {
  const classNames = exportInfo ? exportInfo.class_names : NO_NAMES;
  const nameTypes = Object.keys(classNames);
  const [chosen, setChosen] = useState(null);
  // a newly opened package starts with the type its sender chose
  useEffect(() => { setChosen(exportInfo ? exportInfo.default_name_type : null); }, [exportInfo]);
  const nameType = nameTypes.includes(chosen) ? chosen : null;
  const byLabel = nameType === null ? NO_NAMES : classNames[nameType];
  const displayName = useCallback((label) => byLabel[label] || label, [byLabel]);
  return { nameTypes, nameType, setNameType: setChosen, displayName };
}
