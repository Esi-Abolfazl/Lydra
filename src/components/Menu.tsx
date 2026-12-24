// The one menu popover: fixed to its button, closes outside, moves with the arrow keys.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { CheckIcon } from "./icons";

const GAP = 4;

/** A long menu scrolls to the focused item. */
function focusItem(el: HTMLElement | undefined) {
  el?.focus({ preventScroll: true });
  el?.scrollIntoView?.({ block: "nearest" });
}

/** A menu row with room for a check. With `checked` it is one choice of several. */
export function MenuItem({ text, checked, disabled, onPick }: { text: string; checked?: boolean; disabled?: boolean; onPick: () => void }) {
  return (
    <button type="button" className="mm-item" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} aria-disabled={disabled || undefined}
      onClick={() => { if (!disabled) onPick(); }}>
      <span className="mm-mark">{checked && <CheckIcon />}</span>
      <span className="mm-label">{text}</span>
      <span />
    </button>
  );
}

interface Props {
  anchor: RefObject<HTMLElement | null>;
  /** `refocus`: focus goes back to the button. */
  onClose: (refocus: boolean) => void;
  /** Which edge of the button the menu lines up with. */
  align?: "start" | "end";
  className?: string;
  /** The item that takes focus on open; the first item when absent. */
  initial?: string;
  /** Escape inside an inner step: return true when it was handled and the menu stays. */
  onEscape?: () => boolean;
  label?: string;
  labelledBy?: string;
  /** A popover with form fields: Tab stays inside, and only Escape or a click outside closes it. */
  dialog?: boolean;
  children: ReactNode;
}

export default function Menu({ anchor, onClose, align = "end", className = "", initial, onEscape, label, labelledBy, dialog, children }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; transformOrigin: string } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);

  // Fixed, not absolute: an open row clips its children.
  useLayoutEffect(() => {
    const place = () => {
      const b = anchor.current?.getBoundingClientRect();
      const el = menu.current;
      if (!b || !el) return;
      const w = el.offsetWidth, h = el.offsetHeight;
      const left = Math.max(GAP, Math.min(align === "end" ? b.right - w : b.left, window.innerWidth - w - GAP));
      const below = b.bottom + GAP;
      const want = below + h > window.innerHeight && b.top - GAP - h >= 0 ? b.top - GAP - h : below;
      const top = Math.max(GAP, Math.min(want, window.innerHeight - h - GAP));
      // It grows out of its button's center (a popover with fields only, App.css).
      setPos({ left, top, transformOrigin: `${b.left + b.width / 2 - left}px ${b.top + b.height / 2 - top}px` });
    };
    place();
    // A scroll elsewhere can move the button: the menu follows while it shows, and closes once it is scrolled away.
    const scroll = (e: Event) => {
      const t = e.target as Node;
      const btn = anchor.current;
      if (dialog || !btn || menu.current?.contains(t)) return;
      // Only a scroller that holds the button can hide it.
      if (!(t instanceof Element) || !t.contains(btn)) return place();
      const b = btn.getBoundingClientRect(), box = t.getBoundingClientRect();
      if (b.bottom > box.top && b.top < box.bottom) place();
      else close.current(false);
    };
    const ro = new ResizeObserver(place);
    ro.observe(menu.current!);
    // A resize can fold the button away: a menu with no button closes. A frame later, when the page has refolded.
    let after: ReturnType<typeof setTimeout>;
    const resize = () => {
      clearTimeout(after);
      after = setTimeout(() => (anchor.current?.getClientRects().length ? place() : close.current(false)), 100);
    };
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", scroll, true);
    return () => {
      ro.disconnect();
      clearTimeout(after);
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", scroll, true);
    };
  }, []);

  useEffect(() => {
    const away = (e: Event) => {
      const t = e.target as Node;
      // The shield closes on click instead, so that click reaches nothing under the menu.
      if ((t as Element).classList?.contains("menu-shield")) return;
      if (!menu.current?.contains(t) && !anchor.current?.contains(t)) close.current(false);
    };
    const blur = () => close.current(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      close.current(true);
    };
    const first = (initial && menu.current?.querySelector<HTMLElement>(initial)) || items()[0];
    focusItem(first);
    if (!dialog) document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    if (!dialog) window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!onEscape?.()) onClose(true);
      return;
    }
    if (dialog) {
      if (e.key !== "Tab") return;
      const all = Array.from(menu.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)") ?? []);
      const edge = e.shiftKey ? all[0] : all[all.length - 1];
      if (document.activeElement !== edge) return;
      e.preventDefault();
      (e.shiftKey ? all[all.length - 1] : all[0])?.focus();
      return;
    }
    // Focus goes back to the button first, so the browser's Tab continues from there, not from the page end.
    if (e.key === "Tab") {
      anchor.current?.focus();
      onClose(false);
      return;
    }
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (at + 1) % list.length, ArrowUp: (at - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    focusItem(list[to]);
  };

  const shield = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onClose(true);
  };

  return createPortal(
    <>
      <div className="menu-shield" onClick={shield} onContextMenu={shield} />
      <div ref={menu} className={`menu ${className}`} role={dialog ? "dialog" : "menu"} aria-label={label} aria-labelledby={labelledBy} style={pos ?? { left: 0, top: 0 }} onKeyDown={onKey}>
        {children}
      </div>
    </>,
    document.body,
  );
}
