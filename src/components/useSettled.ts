import { useEffect, useLayoutEffect, useReducer, useRef, useState, type MouseEvent } from "react";

/** How long after something appeared or moved a press is taken as meant for what stood there before. */
export const ARM_MS = 700;

/** When the pointer, pen or finger last went down: a press counts from there, not from its release. */
let pressed = 0;
window.addEventListener("pointerdown", () => { pressed = performance.now(); }, true);

/**
 * Says whether a press was meant for what stands here now: not within 700 ms of `key` appearing, and never a later
 * click of a series that began on what stood here before.
 */
export function useSettled(key: string) {
  const at = useRef({ key, t: performance.now() });
  /** When the present series of clicks began here. A key press is a series of its own (detail 0). */
  const began = useRef(-1);
  if (at.current.key !== key) at.current = { key, t: performance.now() };
  return (e: MouseEvent) => {
    const now = performance.now();
    // A key press (detail 0) has no pointer of its own.
    const t = e.detail ? pressed || now : now;
    if (e.detail <= 1) began.current = t;
    return began.current >= at.current.t && t - at.current.t >= ARM_MS;
  };
}

/** `useSettled` for a button in a list: a press is ignored for a moment after the button moved, whatever moved it. */
export function useStill<T extends HTMLElement = HTMLButtonElement>() {
  const ref = useRef<T>(null);
  // Where it stands: a row, a callout or a failed line above it moves it. A row's slide is a transform and counts as neither.
  const [at, setAt] = useState(0);
  // A window resize moves it without a render of the list.
  const [, measure] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  useLayoutEffect(() => {
    let y = 0;
    for (let e: HTMLElement | null = ref.current; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop;
    setAt(y);
  });
  return [ref, useSettled(String(at))] as const;
}
