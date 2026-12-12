import { STATE_LABEL } from '../../utils/reviewTask';
import { useHeadshotCredit } from '../../utils/headshotCredits';
import { useDisplayName } from '../../hooks/useClassNames';

const hashHue = (name) => [...name].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);

/** Headshot if the backend has one for this class name, otherwise a colored chip with its initials. */
export function SpeciesShot({ name, headshotUrl, large = false }) {
  const chip = name.replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase();
  const credit = useHeadshotCredit(headshotUrl);
  return (
    <span className={`rv-shot${large ? ' lg' : ''}`} style={{ '--c': `hsl(${hashHue(name)} 55% 50%)` }} title={credit}>
      {headshotUrl ? <img src={headshotUrl} alt="" /> : chip}
    </span>
  );
}

export function StateBar({ summary }) {
  const seg = (key) => <i className={key} style={{ width: `${(summary[key] / summary.total) * 100}%` }} />;
  return <div className="rv-sbar">{seg('present')}{seg('absent')}{seg('none')}{seg('unresolved')}</div>;
}

/** summary: {present, absent, none, open, unresolved, total} counted over a species' bins. */
export function summarizeStates(states) {
  const summary = { present: 0, absent: 0, none: 0, open: 0, unresolved: 0, total: states.length };
  states.forEach(state => { summary[state]++; });
  summary.complete = summary.present + summary.absent + summary.none;
  return summary;
}

function SpeciesPanel({ species, summaries, selected, onSelect, headshotUrls, collapsed, onToggleCollapsed }) {
  const displayName = useDisplayName();
  const overall = Object.values(summaries).reduce((acc, s) => {
    Object.keys(acc).forEach(key => { acc[key] += s[key]; });
    return acc;
  }, { present: 0, absent: 0, none: 0, open: 0, unresolved: 0, total: 0, complete: 0 });
  const toggle = (
    <button className="rv-collapse" onClick={onToggleCollapsed} title={collapsed ? 'Expand species panel' : 'Collapse species panel'} aria-label={collapsed ? 'Expand species panel' : 'Collapse species panel'}>
      {collapsed ? '»' : '«'}
    </button>
  );
  if (collapsed) {
    return (
      <aside className="rv-species collapsed">
        {toggle}
        {species.map(name => {
          const s = summaries[name];
          return (
            <button key={name} className={`rv-sp-mini${name === selected ? ' sel' : ''}${s.complete === s.total ? ' done' : ''}`} onClick={() => onSelect(name)}
              title={`${displayName(name)}: ${s.complete}/${s.total} bins complete, +${s.present}`}>
              <SpeciesShot name={name} headshotUrl={headshotUrls[name]} />
              <StateBar summary={s} />
            </button>
          );
        })}
      </aside>
    );
  }
  return (
    <aside className="rv-species">
      <div className="rv-species-top">{toggle}</div>
      <div className="rv-overall">
        <span><b>{overall.complete}/{overall.total}</b> bins resolved · {overall.present} with a confirmed detection</span>
        <StateBar summary={overall} />
      </div>
      <h4><span>Species</span><span>bins done</span></h4>
      {species.map(name => {
        const s = summaries[name];
        return (
          <button key={name} className={`rv-sp${name === selected ? ' sel' : ''}${s.complete === s.total ? ' done' : ''}`} onClick={() => onSelect(name)}>
            <SpeciesShot name={name} headshotUrl={headshotUrls[name]} />
            <span className="nm" title={displayName(name)}>{displayName(name)}</span>
            <span className="conf" title="bins with a confirmed detection">+{s.present}</span>
            <StateBar summary={s} />
            <span className="sub">
              <span><b>{s.complete}/{s.total}</b> bins complete</span>
              {s.unresolved > 0 && <span title={STATE_LABEL.unresolved}>{s.unresolved} need expert</span>}
            </span>
          </button>
        );
      })}
    </aside>
  );
}

export default SpeciesPanel;
