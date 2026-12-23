// The one menu popover: fixed to its button, closes outside, moves with the arrow keys.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

const GAP = 4;

/** A long menu scrolls to the focused item. */
function focusItem(el: HTMLElement | undefined) {
  el?.focus({ preventScroll: true });
  el?.scrollIntoView?.({ block: "nearest" });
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
  children: ReactNode;
}

export default function Menu({ anchor, onClose, align = "end", className = "", initial, onEscape, label, labelledBy, children }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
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
      setPos({ left, top: Math.max(GAP, Math.min(want, window.innerHeight - h - GAP)) });
    };
    place();
    // A scroll elsewhere moves the button away from the menu: close instead of chasing it.
    const scroll = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) close.current(false);
    };
    const ro = new ResizeObserver(place);
    ro.observe(menu.current!);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scroll, true);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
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
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    window.addEventListener("blur", blur);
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
      <div ref={menu} className={`menu ${className}`} role="menu" aria-label={label} aria-labelledby={labelledBy} style={{ left: pos?.left ?? 0, top: pos?.top ?? 0 }} onKeyDown={onKey}>
        {children}
      </div>
    </>,
    document.body,
  );
}
