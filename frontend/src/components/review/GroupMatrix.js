import { STATE_LABEL } from '../../utils/reviewTask';

/**
 * Bins of the selected species: sites are columns and dates are rows, so the date bins of one
 * site stack in a column. An axis the task does not use collapses to a single row or column.
 */
function GroupMatrix({ sites, dates, cellAt, current, onSelect, siteName }) {
  const hasSite = !(sites.length === 1 && sites[0] === '');
  const hasDate = !(dates.length === 1 && dates[0] === '');
  return (
    <div className="rv-matrix">
      <table>
        {hasSite && (
          <thead>
            <tr>
              {hasDate && <th />}
              {sites.map(site => <th key={site} title={site}>{siteName(site)}</th>)}
            </tr>
          </thead>
        )}
        <tbody>
          {dates.map(date => (
            <tr key={date}>
              {hasDate && <th className="row">{date}</th>}
              {sites.map(site => {
                const { state, text } = cellAt(site, date);
                const label = [siteName(site), date].filter(Boolean).join(' · ');
                const isCurrent = site === current.site && date === current.date;
                return (
                  <td key={site}>
                    <button
                      className={`rv-cell ${state}${isCurrent ? ' cur' : ''}`}
                      title={`${label}: ${STATE_LABEL[state]}`}
                      disabled={state === 'none'}
                      onClick={() => onSelect(site, date)}
                    >
                      {text}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default GroupMatrix;
