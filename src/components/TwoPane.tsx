import type { ReactNode } from "react";

/** The details side: what scrolls, and the main action pinned under it. A form renders this itself. */
export function Pane({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <>
      <div className="pane-scroll" tabIndex={-1}>{children}</div>
      {action && <div className="pin">{action}</div>}
    </>
  );
}

/** The toolbar line. With `details` it runs over both panes: the list's part, then the open item's head. */
export function PaneBar({ children, details }: { children: ReactNode; details?: ReactNode }) {
  return (
    <header className={`bar${details !== undefined ? " split" : ""}`} data-tauri-drag-region="deep">
      <div className="bar-list">{children}</div>
      {details !== undefined && <div className="bar-details">{details}</div>}
    </header>
  );
}

/**
 * List and details side by side; in one column (below 680 px) `open` shows the details instead of the list.
 * `foot` stays under the list. The details bring their own `Pane`. `label` names them.
 */
export default function TwoPane({ list, foot, details, open, label }: { list: ReactNode; foot?: ReactNode; details: ReactNode; open?: boolean; label?: string }) {
  return (
    <div className="panes" data-open={open || undefined}>
      <div className="pane-list">
        <div className="list-scroll">{list}</div>
        {foot}
      </div>
      <section className="pane-details" aria-label={label}>{details}</section>
    </div>
  );
}
