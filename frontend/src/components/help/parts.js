import React, { createContext, useContext } from 'react';

/**
 * Building blocks of the Help tab: expandable topics, links between topics and to the app's tabs,
 * keyboard keys. `goToHelp` is also what the ? icons next to form fields call (via the
 * `navigateToHelp` event handled in HelpTab).
 */

/** Scroll to the element with this id, opening every expandable topic around it. Returns false if there is none. */
export function goToHelp(id) {
  const element = document.getElementById(id);
  if (!element) return false;
  for (let d = element.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) d.open = true;
  element.scrollIntoView({ behavior: 'smooth', block: 'start' });
  element.classList.add('help-highlight');
  setTimeout(() => element.classList.remove('help-highlight'), 1800);
  return true;
}

/** Switch to another tab of the app (App.js listens for `changeTab`). */
export function goToTab(tabId) {
  window.dispatchEvent(new CustomEvent('changeTab', { detail: { tabId } }));
}

/**
 * 'app' (default): links are buttons that act inside the running app. 'static': the help is rendered to a
 * standalone page for the website (`frontend/scripts/build-help-site.js`), where topic links are anchors
 * and links to the app's tabs are just the tab's name.
 */
export const HelpModeContext = createContext('app');
export const useHelpMode = () => useContext(HelpModeContext);

export function HelpLink({ to, children }) {
  if (useHelpMode() === 'static') return <a className="help-link" href={`#${to}`}>{children}</a>;
  return <button type="button" className="help-link" onClick={() => goToHelp(to)}>{children}</button>;
}

export function TabLink({ tab, children }) {
  if (useHelpMode() === 'static') return <b>{children}</b>;
  return <button type="button" className="help-link help-tab-link" onClick={() => goToTab(tab)}>{children} ↗</button>;
}

/** One expandable topic. `id` is the link target; `summary` is the one-line teaser shown when it is closed. */
export function Topic({ id, title, summary, defaultOpen = false, children }) {
  return (
    <details className="help-topic" id={id} open={defaultOpen}>
      <summary>
        <span className="help-topic-title">{title}</span>
        {summary && <span className="help-topic-summary">{summary}</span>}
      </summary>
      <div className="help-topic-body">{children}</div>
    </details>
  );
}

/** Keys of a shortcut: <Keys k="Shift+A" /> or <Keys k="J K" /> (space = alternatives). */
export function Keys({ k }) {
  return (
    <span className="help-keys">
      {k.split(' ').map((alt, i) => (
        <React.Fragment key={alt}>
          {i > 0 && ' '}
          {alt.split('+').map((key, j) => <React.Fragment key={key}>{j > 0 && '+'}<kbd>{key}</kbd></React.Fragment>)}
        </React.Fragment>
      ))}
    </span>
  );
}

export function Note({ title, children }) {
  return <div className="help-note">{title && <strong>{title} </strong>}{children}</div>;
}

/** Table of shortcuts: rows are [keys, description]. */
export function ShortcutTable({ rows }) {
  return (
    <table className="help-table">
      <tbody>
        {rows.map(([keys, text]) => (
          <tr key={keys + text}><td className="help-keycell"><Keys k={keys} /></td><td>{text}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

/** A step of a workflow: the number, a title and what to do. */
export function Step({ n, title, children }) {
  return (
    <li className="help-step">
      <span className="help-step-n">{n}</span>
      <div><strong className="help-step-title">{title}</strong>{children}</div>
    </li>
  );
}
