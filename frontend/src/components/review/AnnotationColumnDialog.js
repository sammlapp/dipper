import { useState } from 'react';

/** Ask which CSV column holds the yes / no / uncertain annotations (a new name creates the column). */
function AnnotationColumnDialog({ headers, onConfirm, onCancel }) {
  const nonData = new Set(['file', 'start_time', 'end_time', 'comments']);
  const candidates = headers.filter(h => !nonData.has(h));
  const [column, setColumn] = useState(headers.includes('annotation') ? 'annotation' : (candidates[0] || 'annotation'));
  const exists = headers.includes(column);
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: 'var(--panel-bg)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 10, padding: '24px 28px', minWidth: 380, fontFamily: 'var(--app-font)' }}>
        <h3 style={{ margin: '0 0 6px' }}>Open annotation CSV</h3>
        <p style={{ margin: '0 0 14px', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
          Which column holds the annotations (yes / no / uncertain)? Type a new name to create it.
        </p>
        <input list="rv-annotation-columns" value={column} onChange={(e) => setColumn(e.target.value)} style={{ width: '100%', padding: 6, boxSizing: 'border-box' }} />
        <datalist id="rv-annotation-columns">{candidates.map(c => <option key={c} value={c} />)}</datalist>
        {!exists && column.trim() && <p style={{ fontSize: '0.8rem' }}>Column "{column.trim()}" will be created with empty values.</p>}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 18 }}>
          <button onClick={onCancel}>Cancel</button>
          <button onClick={() => onConfirm(column.trim())} disabled={!column.trim()} style={{ background: 'var(--dark-accent)', color: 'white', border: 'none', padding: '6px 16px', borderRadius: 5 }}>Open</button>
        </div>
      </div>
    </div>
  );
}

export default AnnotationColumnDialog;
