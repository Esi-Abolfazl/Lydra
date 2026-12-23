import type { ReactNode } from "react";

/** List and details side by side; in one column (below 680 px) `open` shows the details instead of the list. */
export default function TwoPane({ list, details, action, open }: { list: ReactNode; details: ReactNode; action?: ReactNode; open?: boolean }) {
  return (
    <div className="panes" data-open={open || undefined}>
      <div className="pane-list">{list}</div>
      <div className="pane-details">
        <div className="pane-scroll">{details}</div>
        {action && <div className="pin">{action}</div>}
      </div>
    </div>
  );
}
