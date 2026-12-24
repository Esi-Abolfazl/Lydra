import { useState, type MouseEvent, type ReactNode } from "react";
import { useSettled } from "./useSettled";

/** The details side: what scrolls, and the main action pinned under it. A form renders this itself. */
export function Pane({ children, action, note, arm, arming }: {
  children: ReactNode;
  action?: ReactNode;
  /** A late message, above the pinned bar so no button moves. */
  note?: ReactNode;
  /** The version of what is shown: with it, the pinned buttons ignore presses meant for what stood there before. */
  arm?: string;
  /** These buttons came after a decision: they look off while they ignore presses. A later `arm` always does. */
  arming?: boolean;
}) {
  const settled = useSettled(arm ?? "");
  // Off again when it has run: CSS would replay it on a fold that hides and shows the details.
  const [look, setLook] = useState({ arm, n: arming ? 1 : 0, on: !!arming });
  if (look.arm !== arm) setLook({ arm, n: look.n + 1, on: true });
  const guard = (e: MouseEvent) => {
    if (arm === undefined || settled(e)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <>
      <div className="pane-scroll" tabIndex={-1} role="region" aria-labelledby="pane-title" aria-label="Details">{children}</div>
      {note && <div className="pane-note">{note}</div>}
      {action && <div className="pin" data-arming={look.on ? (look.n % 2 ? "a" : "b") : undefined} onAnimationEnd={() => setLook((l) => ({ ...l, on: false }))} onClickCapture={guard}>{action}</div>}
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
 * `top` stays above the list and `foot` under it. The details bring their own `Pane`. `label` names them.
 */
export default function TwoPane({ top, list, foot, details, open, label }: { top?: ReactNode; list: ReactNode; foot?: ReactNode; details: ReactNode; open?: boolean; label?: string }) {
  return (
    <div className="panes" data-open={open || undefined}>
      <div className="pane-list">
        {top}
        <div className="list-scroll">{list}</div>
        {foot}
      </div>
      <section className="pane-details" aria-label={label}>{details}</section>
    </div>
  );
}
