import { SpeciesShot } from './SpeciesPanel';
import { STATE_LABEL, describeStopping, siteName } from '../../utils/reviewTask';
import { useDisplayName } from '../../hooks/useClassNames';

/**
 * Title area for the current bin: species (if stratified by species), site/date, state and counts.
 * Collapsed, it shrinks to one line: species name, bin name and bin status.
 */
function BinHeader({ task, bin, progress, speciesSummary, headshotUrl, collapsed, onToggleCollapsed }) {
  const displayName = useDisplayName();
  const { counts, state } = progress;
  const label = [siteName(task, bin.values.site), bin.values.date].filter(Boolean).join(' · ');
  const shown = bin.clipIds.length;
  const hasSpecies = task.stratification.species !== null;
  const verdict = {
    present: counts.yes > 0 ? `${counts.yes} confirmed` : '',
    absent: `All ${counts.no} reviewed clips rejected`,
    unresolved: `${counts.uncertain} uncertain, none confirmed: flag for an expert`,
    open: `${counts.unlabeled} of ${shown} still unreviewed`,
    none: '',
  }[state];
  const toggle = (
    <button className="rv-collapse" onClick={onToggleCollapsed} title={collapsed ? 'Expand header' : 'Collapse header'} aria-label={collapsed ? 'Expand header' : 'Collapse header'}>
      {collapsed ? '▾' : '▴'}
    </button>
  );
  const pill = <span className={`rv-pill ${state}`}>{STATE_LABEL[state]}</span>;

  if (collapsed) {
    return (
      <div className="rv-gtitle">
        {hasSpecies && <h3>{displayName(bin.values.species)}</h3>}
        {label && <span className="rv-binname">{label}</span>}
        {pill}
        <span className="rv-gtitle-end">{toggle}</span>
      </div>
    );
  }
  return (
    <>
      {hasSpecies && speciesSummary && (
        <div className="rv-head">
          <SpeciesShot name={bin.values.species} headshotUrl={headshotUrl} large />
          <div>
            <h2>{displayName(bin.values.species)}</h2>
            <div className="sum">
              {speciesSummary.complete} of {speciesSummary.total} bins complete · present in {speciesSummary.present} · absent in {speciesSummary.absent}
              {speciesSummary.unresolved > 0 && ` · ${speciesSummary.unresolved} need expert`}
            </div>
          </div>
        </div>
      )}
      <div className="rv-gtitle">
        {label && <h3>{label}</h3>}
        {pill}
        {bin.totalClips > shown && <span className="rv-binnote">top {shown} of {bin.totalClips} clips</span>}
        <span className="verdict">{verdict} · {describeStopping(task.stopping)}</span>
        <span className="rv-gtitle-end">{toggle}</span>
      </div>
    </>
  );
}

export default BinHeader;
