import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { NoteIcon } from "./icons";

/** A circled "!" beside a label. Hover shows its note, a click keeps it open. The box fills the nearest positioned parent. */
export default function NoteTip({ label, children }: { label: string; children: ReactNode }) {
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const shown = hover || pinned;
  const close = () => { setHover(false); setPinned(false); };

  // The box grows out of its button's center.
  useLayoutEffect(() => {
    const box = wrap.current?.querySelector<HTMLElement>(".note-tip-box");
    const btn = wrap.current?.querySelector("button")?.getBoundingClientRect();
    const parent = box?.offsetParent?.getBoundingClientRect();
    if (box && btn && parent) box.style.transformOrigin = `${btn.left + btn.width / 2 - parent.left}px ${btn.top + btn.height / 2 - parent.bottom}px`;
  }, [shown]);

  // Near the bottom edge the scroll area would cut the box. Not on hover: that would move the button from the pointer.
  useEffect(() => {
    if (pinned) wrap.current?.querySelector(".note-tip-box")?.scrollIntoView({ block: "nearest" });
  }, [pinned]);
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation(); // Escape closes the note, not the panel around it.
      close();
    };
    const onDown = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) close(); };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", close);
    };
  }, [shown]);

  return (
    <span ref={wrap} className="note-tip" onPointerEnter={(e) => { if (e.pointerType === "mouse") setHover(true); }} onPointerLeave={() => setHover(false)}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) close(); }}>
      <button type="button" className="icon-btn" aria-label={label} aria-expanded={shown}
        onClick={() => { setPinned(!pinned); if (pinned) setHover(false); }}>
        <NoteIcon />
      </button>
      <span role="status">
        {shown && <span className={`note-tip-box${pinned ? " pinned" : ""}`}><span>{children}</span></span>}
      </span>
    </span>
  );
}
