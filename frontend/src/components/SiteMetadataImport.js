import React, { useState, useEffect, useCallback } from 'react';
import { selectCSVFiles } from '../utils/fileOperations';
import { getBackendUrl } from '../utils/backendConfig';

const NONE = '';
const TYPE_LABEL = { integer: 'whole numbers', number: 'numbers', text: 'text' };
const MAX_LISTED_NAMES = 12;

async function request(path, body) {
  const backendUrl = await getBackendUrl();
  const response = await fetch(`${backendUrl}${path}`, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || `HTTP error ${response.status}`);
  return data;
}

function NameList({ title, names }) {
  if (names.length === 0) return null;
  return (
    <div style={{ marginTop: 4 }}>
      <strong>{title}:</strong> {names.slice(0, MAX_LISTED_NAMES).join(', ')}
      {names.length > MAX_LISTED_NAMES && ` … and ${names.length - MAX_LISTED_NAMES} more`}
    </div>
  );
}

/**
 * Import site (deployment) metadata from a CSV with one row per deployment. The user picks the
 * column holding the deployment names, sees how the names match the project's deployments,
 * says which columns are coordinates and which others to keep, and confirms. Kept columns can
 * then be used to group sites in annotation tasks (see backend/site_metadata.py).
 */
function SiteMetadataImport({ isActive, onImported }) {
  const [imported, setImported] = useState([]); // columns already stored in the project
  const [csvPath, setCsvPath] = useState('');
  const [file, setFile] = useState(null); // {n_rows, columns}
  const [nameColumn, setNameColumn] = useState(NONE);
  const [latColumn, setLatColumn] = useState(NONE);
  const [lonColumn, setLonColumn] = useState(NONE);
  const [keptColumns, setKeptColumns] = useState([]);
  const [match, setMatch] = useState(null);
  const [createMissing, setCreateMissing] = useState(false);
  const [overlap, setOverlap] = useState(null); // values the project already holds in the chosen columns
  const [onOverlap, setOnOverlap] = useState(null); // 'overwrite' | 'skip', chosen by the user
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const loadImported = useCallback(async () => {
    try {
      setImported((await request('/project/site-metadata')).columns);
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => { if (isActive) loadImported(); }, [isActive, loadImported]);

  // Match report whenever the name column changes
  useEffect(() => {
    setMatch(null);
    if (!file || nameColumn === NONE) return;
    let cancelled = false;
    request('/project/site-metadata/preview', { csv_path: csvPath, name_column: nameColumn })
      .then(data => { if (!cancelled) { setMatch(data); setError(''); } })
      .catch(err => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [file, csvPath, nameColumn]);

  const roles = [nameColumn, latColumn, lonColumn];
  const chosenKept = keptColumns.filter(name => !roles.includes(name));
  const chosenKeptKey = chosenKept.join('\n');

  // Report of the stored values the import would replace, whenever the chosen columns change
  useEffect(() => {
    setOverlap(null);
    if (!match || (latColumn === NONE && lonColumn === NONE && chosenKept.length === 0)) return;
    let cancelled = false;
    request('/project/site-metadata/overlap', {
      csv_path: csvPath,
      name_column: nameColumn,
      latitude_column: latColumn === NONE ? null : latColumn,
      longitude_column: lonColumn === NONE ? null : lonColumn,
      columns: chosenKept,
    })
      .then(data => { if (!cancelled) { setOverlap(data); setError(''); } })
      .catch(err => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
    // chosenKept is keyed by chosenKeptKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [match, csvPath, nameColumn, latColumn, lonColumn, chosenKeptKey]);

  const chooseFile = async () => {
    try {
      const files = await selectCSVFiles();
      if (!files || files.length === 0) return;
      const data = await request('/project/site-metadata/read', { csv_path: files[0] });
      setCsvPath(files[0]);
      setFile(data);
      setNameColumn(NONE);
      setLatColumn(NONE);
      setLonColumn(NONE);
      setKeptColumns([]);
      setCreateMissing(false);
      setOnOverlap(null);
      setResult(null);
      setError('');
    } catch (err) {
      if (err.message) setError(err.message);
    }
  };

  const columnType = (name) => file.columns.find(c => c.name === name).type;
  const otherColumns = file ? file.columns.filter(c => !roles.includes(c.name)) : [];
  const numericOptions = file ? file.columns.filter(c => c.type !== 'text') : [];

  const doImport = async () => {
    setBusy(true);
    setError('');
    try {
      const data = await request('/project/site-metadata/import', {
        csv_path: csvPath,
        name_column: nameColumn,
        latitude_column: latColumn === NONE ? null : latColumn,
        longitude_column: lonColumn === NONE ? null : lonColumn,
        columns: chosenKept,
        create_missing: createMissing,
        // with nothing stored yet, the choice has no effect
        on_overlap: hasOverlap ? onOverlap : 'overwrite',
      });
      setResult(data);
      setImported(data.columns);
      if (onImported) onImported();
      setFile(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const hasOverlap = overlap !== null && overlap.existing > 0;
  const nImported = match ? match.matched.length + (createMissing ? match.file_only.length : 0) : 0;
  const canImport = file && match && nImported > 0 && !busy
    && (latColumn !== NONE || lonColumn !== NONE || chosenKept.length > 0)
    && (hasOverlap ? onOverlap !== null : overlap !== null);

  return (
    <div>
      <h3>Site metadata</h3>
      <p style={{ marginTop: 0, color: 'var(--medium-gray)' }}>
        Import a CSV with one row per deployment (site) to store its coordinates and other attributes in the project.
        The imported columns can be used to group sites when creating annotation tasks.
        {imported.length > 0 && <> Imported so far: <strong>{imported.map(c => c.name).join(', ')}</strong>.</>}
      </p>
      <button className="button-secondary" onClick={chooseFile} disabled={busy}>{imported.length > 0 ? 'Import more site metadata…' : 'Import site metadata…'}</button>
      {error && <div className="error-message" style={{ marginTop: 8 }}>{error}</div>}
      {result && (
        <div className="success-message" style={{ marginTop: 8 }}>
          Updated {result.updated} deployment{result.updated === 1 ? '' : 's'}
          {result.created > 0 && `; added ${result.created} new deployment${result.created === 1 ? '' : 's'}`}
          {result.ignored > 0 && `; ${result.ignored} row${result.ignored === 1 ? '' : 's'} of the file matched no deployment and were ignored`}.
        </div>
      )}

      {file && (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 640 }}>
          <div style={{ overflowWrap: 'anywhere' }}><strong>{csvPath}</strong> · {file.n_rows} rows</div>

          <div>
            <label style={{ fontWeight: 600 }}>Deployment name column</label>
            <div>
              <select value={nameColumn} onChange={e => { setNameColumn(e.target.value); if (latColumn === e.target.value) setLatColumn(NONE); if (lonColumn === e.target.value) setLonColumn(NONE); }}>
                <option value={NONE}>Select the column that matches deployment names…</option>
                {file.columns.map(c => <option key={c.name} value={c.name}>{c.name}{c.example ? ` (e.g. ${c.example})` : ''}</option>)}
              </select>
            </div>
            {match && (
              <div style={{ marginTop: 6 }}>
                <div>
                  <strong>{match.matched.length}</strong> of the project's {match.matched.length + match.project_only.length} deployments
                  {match.matched.length === 1 ? ' has' : ' have'} a row in the file;
                  {' '}<strong>{match.project_only.length}</strong> project deployment{match.project_only.length === 1 ? '' : 's'} without metadata;
                  {' '}<strong>{match.file_only.length}</strong> row{match.file_only.length === 1 ? '' : 's'} in the file match no project deployment{createMissing ? ' (will be added as new deployments)' : ' (ignored unless you add them below)'}.
                </div>
                <NameList title="Deployments without metadata" names={match.project_only} />
                <NameList title="Rows that match no deployment" names={match.file_only} />
                {match.file_only.length > 0 && (
                  <label style={{ display: 'block', fontWeight: 'normal', marginTop: 6 }}>
                    <input type="checkbox" checked={createMissing} onChange={e => setCreateMissing(e.target.checked)} />
                    {' '}Add the {match.file_only.length} unmatched row{match.file_only.length === 1 ? '' : 's'} as new deployments (without recordings yet)
                  </label>
                )}
                {match.matched.length === 0 && match.file_only.length === 0 && <div className="error-message">No names match: choose a different column.</div>}
              </div>
            )}
          </div>

          {match && (
            <>
              <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
                <div>
                  <label style={{ fontWeight: 600 }}>Latitude column</label>
                  <div>
                    <select value={latColumn} onChange={e => setLatColumn(e.target.value)}>
                      <option value={NONE}>None</option>
                      {numericOptions.filter(c => c.name !== nameColumn && c.name !== lonColumn).map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <label style={{ fontWeight: 600 }}>Longitude column</label>
                  <div>
                    <select value={lonColumn} onChange={e => setLonColumn(e.target.value)}>
                      <option value={NONE}>None</option>
                      {numericOptions.filter(c => c.name !== nameColumn && c.name !== latColumn).map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                    </select>
                  </div>
                </div>
              </div>

              <div>
                <label style={{ fontWeight: 600 }}>Other columns to import ({chosenKept.length} selected)</label>
                {otherColumns.length === 0 && <div style={{ color: 'var(--medium-gray)' }}>No other columns.</div>}
                {otherColumns.map(c => (
                  <label key={c.name} style={{ display: 'block', fontWeight: 'normal' }}>
                    <input
                      type="checkbox"
                      checked={keptColumns.includes(c.name)}
                      onChange={() => setKeptColumns(prev => (prev.includes(c.name) ? prev.filter(n => n !== c.name) : [...prev, c.name]))}
                    /> {c.name} <span style={{ color: 'var(--medium-gray)' }}>({TYPE_LABEL[columnType(c.name)]}{c.example ? `, e.g. ${c.example}` : ''})</span>
                  </label>
                ))}
              </div>

              {hasOverlap && (
                <div>
                  <label style={{ fontWeight: 600 }}>Values the project already has</label>
                  <div>
                    The project already holds <strong>{overlap.existing}</strong> of the values in the columns you chose
                    ({overlap.columns.map(c => `${c.name}: ${c.existing}`).join(', ')});
                    {' '}<strong>{overlap.changed}</strong> of them differ from the file{overlap.changed === 1 ? '' : ' (or the file leaves them empty)'}.
                  </div>
                  <label style={{ display: 'block', fontWeight: 'normal', marginTop: 4 }}>
                    <input type="radio" name="on-overlap" checked={onOverlap === 'overwrite'} onChange={() => setOnOverlap('overwrite')} />
                    {' '}Overwrite them with the file's values (an empty cell in the file clears the stored value)
                  </label>
                  <label style={{ display: 'block', fontWeight: 'normal' }}>
                    <input type="radio" name="on-overlap" checked={onOverlap === 'skip'} onChange={() => setOnOverlap('skip')} />
                    {' '}Keep the stored values and only fill in the ones that are empty
                  </label>
                </div>
              )}

              <div>
                <button className="button-primary" onClick={doImport} disabled={!canImport}>
                  {busy ? 'Importing…' : `Import for ${nImported} deployment${nImported === 1 ? '' : 's'}`}
                </button>
                <button className="button-clear" style={{ marginLeft: 8 }} onClick={() => setFile(null)} disabled={busy}>Cancel</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default SiteMetadataImport;
