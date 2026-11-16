import { useLayoutEffect, useRef } from 'react';
import { STATE_LABEL } from '../../utils/reviewTask';

/**
 * Bins of the selected species: sites are columns and dates are rows, so the date bins of one
 * site stack in a column. An axis the task does not use collapses to a single row or column.
 */
function GroupMatrix({ sites, dates, cellAt, current, onSelect, siteName }) {
  const hasSite = !(sites.length === 1 && sites[0] === '');
  const hasDate = !(dates.length === 1 && dates[0] === '');
  const wrapRef = useRef(null);
  // Keep the current bin visible, clear of the pinned site header and date labels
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
