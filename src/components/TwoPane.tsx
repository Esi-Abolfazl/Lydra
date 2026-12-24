import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { useSettled } from "./useSettled";

/** The details side: what scrolls, and the main action pinned under it. A form renders this itself. */
export function Pane({ children, action, note, arm, arming, version }: {
  children: ReactNode;
  /** What the owner decides on. Another one shows from its top: what gets sent is on screen. */
  version?: string;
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
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { scroll.current!.scrollTop = 0; }, [version]);
  /** The open form: the `arm` its bar came with, and whether somebody typed in it. */
  const opened = useRef<{ arm?: string; typed: boolean } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!bar.current?.querySelector('[data-cancel="form"]')) opened.current = null;
    else opened.current ??= { arm, typed: false };
  });
  /** Return in a form somebody typed in submits it at once. A later `arm` is something new to read first. */
  const submits = (e: MouseEvent) => {
    const field = document.activeElement;
    return e.detail === 0 && !!opened.current?.typed && opened.current.arm === arm && !!field?.matches("input, textarea")
      && field.closest(".pane-form, .pane-details") === bar.current?.closest(".pane-form, .pane-details");
  };
  const guard = (e: MouseEvent) => {
    // A Cancel changes nothing, and Escape presses it at once.
    if (arm === undefined || (e.target as Element).closest("[data-cancel]") || settled(e) || submits(e)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <>
      <div ref={scroll} className="pane-scroll" tabIndex={-1} role="region" aria-labelledby="pane-title" aria-label="Details"
        onInput={() => { if (opened.current) opened.current.typed = true; }}>{children}</div>
      {note && <div className="pane-note">{note}</div>}
      {action && <div ref={bar} className="pin" data-arming={look.on && arm !== undefined ? (look.n % 2 ? "a" : "b") : undefined} onAnimationEnd={() => setLook((l) => ({ ...l, on: false }))} onClickCapture={guard}
        // An ignored press moves no focus either.
        onMouseDownCapture={guard}>{action}</div>}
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

const WIDTH_KEY = "lydra.listWidth";
/** The width the owner asked for, on every screen. App.css has the default and keeps both sides readable. */
const setWidth = (px: number) => document.documentElement.style.setProperty("--list-w", `${px}px`);
const saved = Number(localStorage.getItem(WIDTH_KEY));
if (saved > 0) setWidth(saved);

/** The line between the list and the details: drag it, use the arrow keys, or double-click for the default width. */
function Divider() {
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number; moved: boolean } | null>(null);
  const width = () => bar.current!.previousElementSibling!.getBoundingClientRect().width;
  // What is on screen, after the limits of App.css: the next move starts there, and a wider window does not grow the list.
  const save = () => {
    const px = Math.round(width());
    setWidth(px);
    localStorage.setItem(WIDTH_KEY, String(px));
  };
  const reset = () => {
    document.documentElement.style.removeProperty("--list-w");
    localStorage.removeItem(WIDTH_KEY);
  };
  useEffect(() => {
    const el = bar.current!, list = el.previousElementSibling!;
    const say = () => el.setAttribute("aria-valuenow", String(Math.round((list.clientWidth / (el.parentElement!.clientWidth || 1)) * 100)));
    const seen = new ResizeObserver(say);
    seen.observe(list);
    seen.observe(el.parentElement!);
    return () => seen.disconnect();
  }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Enter") reset();
    else {
      const to = { ArrowLeft: width() - 16, ArrowRight: width() + 16, Home: 0, End: 9999 }[e.key];
      if (to === undefined) return;
      setWidth(to);
      save();
    }
    e.preventDefault();
  };
  const onPointerDown = (e: PointerEvent) => {
    // A Control-click opens the context menu, which swallows the release.
    if (e.button !== 0 || e.ctrlKey) return;
    bar.current!.setPointerCapture(e.pointerId);
    drag.current = { from: e.clientX - width(), moved: false };
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!drag.current) return;
    // The release was missed: the drag is over.
    if (!(e.buttons & 1)) return onLostPointerCapture();
    drag.current.moved = true;
    setWidth(e.clientX - drag.current.from);
  };
  const onLostPointerCapture = () => {
    if (drag.current?.moved) save();
    drag.current = null;
  };
  return (
    <div ref={bar} className="divider" role="separator" aria-orientation="vertical" aria-label="List width" aria-valuemin={0} aria-valuemax={100} tabIndex={0}
      title="Drag to resize. Double-click to reset." onKeyDown={onKeyDown} onDoubleClick={reset}
      // A drag selects no text and takes no focus.
      onMouseDown={(e) => e.preventDefault()} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onLostPointerCapture={onLostPointerCapture} />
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
      <Divider />
      <section className="pane-details" aria-label={label}>{details}</section>
    </div>
  );
}
