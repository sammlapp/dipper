import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchDeploymentTable, saveDeploymentChanges, exportDeploymentTable } from '../../utils/projectApi';
import { saveFile } from '../../utils/fileOperations';

const COLUMN_LABEL = {
  scored_recordings: 'scored recordings',
  first_recording: 'first recording',
  last_recording: 'last recording',
};
const COLUMN_HINT = {
  name: 'Deployment names cannot be edited here: tasks and recordings refer to them',
  recordings: 'Recordings of the deployment (counted, not editable)',
  scored_recordings: 'Recordings that have scores (counted, not editable)',
};
const columnLabel = (name) => COLUMN_LABEL[name] ?? name.replace(/_/g, ' ');

/** A cell's text as the value to store: {value (null = empty), valid}. */
function parseCell(kind, text) {
  const trimmed = text.trim();
  if (trimmed === '') return { value: null, valid: true };
  if (kind === 'text') return { value: text, valid: true };
  const number = Number(trimmed);
  const valid = Number.isFinite(number) && (kind !== 'integer' || Number.isInteger(number));
  return { value: number, valid };
}

const cellText = (value) => (value === null || value === undefined ? '' : String(value));

/**
 * The project's deployments as a table: coordinates and other site attributes are edited in
 * place, but nothing is stored until "Save changes" is clicked (edits are kept while the user
 * looks at other views; the parent keeps this component mounted). Adding columns happens through
 * the site metadata import; "Export CSV" writes the saved table for editing elsewhere and importing
 * again through the same import.
 */
export default function DeploymentsView({ active, onDirtyChange, onSaved }) {
  const [table, setTable] = useState(null);
  const [edits, setEdits] = useState({}); // {deployment id: {column: text}}
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setTable(await fetchDeploymentTable());
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const nEdited = useMemo(() => Object.values(edits).reduce((n, cells) => n + Object.keys(cells).length, 0), [edits]);
  useEffect(() => { onDirtyChange(nEdited > 0); }, [nEdited, onDirtyChange]);
  // reloading would drop the edits' base: only reload when there are none
  useEffect(() => { if (active && nEdited === 0) load(); }, [active, load]);

  const kindOf = useMemo(() => (table ? Object.fromEntries(table.columns.map(c => [c.name, c.type])) : {}), [table]);
  const invalid = useMemo(() => Object.values(edits).some(cells => Object.entries(cells).some(([column, text]) => !parseCell(kindOf[column], text).valid)), [edits, kindOf]);

  const setCell = (row, column, text) => {
    setSaved('');
    setEdits(prev => {
      const { [row.id]: rowEdits = {}, ...others } = prev;
      const { [column]: _dropped, ...kept } = rowEdits; // eslint-disable-line no-unused-vars
      const parsed = parseCell(kindOf[column], text);
      const unchanged = parsed.valid && parsed.value === row.values[column];
      const nextRow = unchanged ? kept : { ...kept, [column]: text };
      return Object.keys(nextRow).length > 0 ? { ...others, [row.id]: nextRow } : others;
    });
  };

  const exportCsv = async () => {
    setError('');
    setSaved('');
    try {
      const outputPath = await saveFile('deployments.csv');
      if (!outputPath) return;
      const result = await exportDeploymentTable(outputPath);
      setSaved(`Exported ${result.rows} deployment${result.rows === 1 ? '' : 's'} to ${result.path}${nEdited > 0 ? ' (without your unsaved changes)' : ''}. After editing the file, import it again with Import → Site metadata.`);
    } catch (err) {
      if (err.message) setError(err.message);
    }
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const changes = Object.entries(edits).map(([id, cells]) => ({
        id: Number(id),
        values: Object.fromEntries(Object.entries(cells).map(([column, text]) => [column, parseCell(kindOf[column], text).value])),
      }));
      await saveDeploymentChanges(changes);
      setEdits({});
      setTable(await fetchDeploymentTable());
      setSaved(`Saved changes to ${changes.length} deployment${changes.length === 1 ? '' : 's'}.`);
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (!table) return error ? <div className="error-message">Could not load the deployments: {error}</div> : <div className="loading-message">Loading deployments…</div>;

  return (
    <div>
      <div className="pj-row" style={{ marginBottom: 10 }}>
        <div className="pj-grow pj-muted" style={{ fontSize: 12.5 }}>
          {table.rows.length} deployment{table.rows.length === 1 ? '' : 's'}. Edit coordinates and site attributes in the table, then click <b>Save changes</b>;
          nothing is stored before. To add columns or fill many rows from a file, use <b>Import → Site metadata</b>.
        </div>
        <button onClick={exportCsv} disabled={saving} title="Write the saved table to a CSV file, to edit in another program and import again">Export CSV…</button>
        <button onClick={() => { setEdits({}); setSaved(''); }} disabled={nEdited === 0 || saving}>Discard changes</button>
        <button className="pj-primary" onClick={save} disabled={nEdited === 0 || invalid || saving}
          title={invalid ? 'Fix the highlighted cells first' : undefined}>
          {saving ? 'Saving…' : nEdited > 0 ? `Save changes (${nEdited})` : 'Save changes'}
        </button>
      </div>
      {error && <div className="error-message" style={{ marginBottom: 8 }}>{error}</div>}
      {saved && <div className="success-message" style={{ marginBottom: 8 }}>{saved}</div>}
      <div className="pj-dtable-wrap">
        <table className="pj-table pj-dtable">
          <thead>
            <tr>{table.columns.map(c => (
              <th key={c.name} className={c.type === 'text' ? '' : 'num'} title={COLUMN_HINT[c.name]}>{columnLabel(c.name)}</th>
            ))}</tr>
          </thead>
          <tbody>
            {table.rows.map(row => (
              <tr key={row.id}>
                {table.columns.map(c => {
                  const text = edits[row.id]?.[c.name];
                  if (!c.editable) return <td key={c.name} className={c.type === 'text' ? 'pj-readonly' : 'num pj-readonly'}>{cellText(row.values[c.name])}</td>;
                  const edited = text !== undefined;
                  const bad = edited && !parseCell(c.type, text).valid;
                  return (
                    <td key={c.name} className={`${edited ? 'pj-edited' : ''}${bad ? ' pj-bad' : ''}`}>
                      <input
                        type="text"
                        inputMode={c.type === 'text' ? 'text' : 'decimal'}
                        value={edited ? text : cellText(row.values[c.name])}
                        aria-label={`${columnLabel(c.name)} of ${row.values.name}`}
                        title={bad ? (c.type === 'integer' ? 'Enter a whole number' : 'Enter a number') : undefined}
                        onChange={e => setCell(row, c.name, e.target.value)}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
