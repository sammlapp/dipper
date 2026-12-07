import { useLayoutEffect, useRef } from 'react';
import { STATE_LABEL } from '../../utils/reviewTask';

/**
 * Bins of the selected species: sites are rows and dates are columns, so the date bins of one
 * site run along a row. An axis the task does not use collapses to a single row or column.
 */
function GroupMatrix({ sites, dates, cellAt, current, onSelect, siteName }) {
  const hasSite = !(sites.length === 1 && sites[0] === '');
  const hasDate = !(dates.length === 1 && dates[0] === '');
  const wrapRef = useRef(null);
  // Keep the current bin visible, clear of the pinned date header and site labels
  useLayoutEffect(() => {
    const wrap = wrapRef.current, cell = wrap && wrap.querySelector('.rv-cell.cur');
    if (!cell) return;
    const head = wrap.querySelector('thead'), rowHead = wrap.querySelector('th.row');
    const box = wrap.getBoundingClientRect(), c = cell.getBoundingClientRect();
    const top = box.top + (head ? head.getBoundingClientRect().height : 0), left = box.left + (rowHead ? rowHead.getBoundingClientRect().width : 0);
    if (c.top < top) wrap.scrollTop -= top - c.top + 4;
    else if (c.bottom > box.bottom) wrap.scrollTop += c.bottom - box.bottom + 4;
    if (c.left < left) wrap.scrollLeft -= left - c.left + 4;
    else if (c.right > box.right) wrap.scrollLeft += c.right - box.right + 4;
  }, [current.site, current.date]);
  return (
    <div className="rv-matrix" ref={wrapRef}>
      <table>
        {hasDate && (
          <thead>
            <tr>
              {hasSite && <th />}
              {dates.map(date => <th key={date}>{date}</th>)}
            </tr>
          </thead>
        )}
        <tbody>
          {sites.map(site => (
            <tr key={site}>
              {hasSite && <th className="row" title={site}>{siteName(site)}</th>}
              {dates.map(date => {
                const { state, text } = cellAt(site, date);
                const label = [siteName(site), date].filter(Boolean).join(' · ');
                const isCurrent = site === current.site && date === current.date;
                return (
                  <td key={date}>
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
