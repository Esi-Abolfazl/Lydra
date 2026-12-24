import { useLayoutEffect, useRef } from "react";

/** One Tab stop for a list: its `[data-row]` elements move with Up, Down, Home and End. */
export function useRoving<T extends HTMLElement>(/** A row of segments: Left and Right move too. */ across = false) {
  const ref = useRef<T>(null);
  const all = () => Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
  const rows = () => all().filter((r) => !r.matches(":disabled"));
  const stop = (on?: HTMLElement) => all().forEach((r) => (r.tabIndex = r === on ? 0 : -1));
  useLayoutEffect(() => {
    const list = rows();
    stop(list.find((r) => r === document.activeElement) ?? list.find((r) => r.matches('[aria-current], [aria-pressed="true"]')) ?? list[0]);
  });
  const onKeyDown = (e: React.KeyboardEvent) => {
    const list = rows();
    const at = list.indexOf(e.target as HTMLElement);
    if (at < 0) return;
    // In a grid, Home goes to the first row, past the header's button.
    const first = Math.max(0, list.findIndex((r) => r.matches('[role="row"]')));
    const next = Math.min(at + 1, list.length - 1), prev = Math.max(at - 1, 0);
    const to = { ArrowDown: next, ArrowUp: prev, ...(across && { ArrowRight: next, ArrowLeft: prev }), Home: first, End: list.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    stop(list[to]);
    list[to].focus();
  };
  /** For a grid whose rows hold a button: Right reaches it and Left comes back; Up and Down from it move on from its row. */
  const onGridKeyDown = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    const row = el.closest<HTMLElement>('[role="row"]');
    if (!row) return;
    const btn = row.querySelector<HTMLElement>('[role="gridcell"] button');
    if (e.key === "ArrowRight" && el === row && btn) btn.focus();
    else if (e.key === "ArrowLeft" && el === btn) row.focus();
    else return onKeyDown(el === btn ? ({ key: e.key, target: row, preventDefault: () => e.preventDefault() } as unknown as React.KeyboardEvent) : e);
    e.preventDefault();
  };
  return { ref, onKeyDown, onGridKeyDown, onFocus:(e: React.FocusEvent) => { if (rows().includes(e.target as HTMLElement)) stop(e.target as HTMLElement); } };
}
