import { useLayoutEffect, useRef } from "react";

/** One Tab stop for a list: its `[data-row]` elements move with Up, Down, Home and End. */
export function useRoving<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const all = () => Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
  const rows = () => all().filter((r) => !r.matches(":disabled"));
  const stop = (on?: HTMLElement) => all().forEach((r) => (r.tabIndex = r === on ? 0 : -1));
  useLayoutEffect(() => {
    const list = rows();
    stop(list.find((r) => r === document.activeElement) ?? list.find((r) => r.matches("[aria-current]")) ?? list[0]);
  });
  const onKeyDown = (e: React.KeyboardEvent) => {
    const list = rows();
    const at = list.indexOf(e.target as HTMLElement);
    if (at < 0) return;
    // In a grid, Home goes to the first row, past the header's button.
    const first = Math.max(0, list.findIndex((r) => r.matches('[role="row"]')));
    const to = { ArrowDown: Math.min(at + 1, list.length - 1), ArrowUp: Math.max(at - 1, 0), Home: first, End: list.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    stop(list[to]);
    list[to].focus();
  };
  return { ref, onKeyDown, onFocus: (e: React.FocusEvent) => { if (rows().includes(e.target as HTMLElement)) stop(e.target as HTMLElement); } };
}
