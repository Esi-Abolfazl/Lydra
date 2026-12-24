import { useRef, type MouseEvent } from "react";

/** How long after something appeared or moved a press is taken as meant for what stood there before. */
export const ARM_MS = 700;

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
    if (e.detail <= 1) began.current = now;
    return began.current >= at.current.t && now - at.current.t >= ARM_MS;
  };
}
