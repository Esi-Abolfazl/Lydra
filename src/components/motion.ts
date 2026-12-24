// The motion that needs script. Values come from tokens.css; after a key press there is none.
import { useLayoutEffect, useRef, type RefObject } from "react";

const root = () => document.documentElement;
const byKey = () => root().hasAttribute("data-keys");
const token = (name: string) => getComputedStyle(root()).getPropertyValue(name).trim();
const ms = (name: string) => parseFloat(token(name)) * (token(name).endsWith("ms") ? 1 : 1000);
const timing = (name: string) => ({ duration: ms(name), easing: token("--ease-out") });

/**
 * One level deeper (1) or back (-1): the first of `selector` on screen fades in with a small nudge. Call it from the
 * click that changes the view; it starts after the render, so nothing waits for it.
 */
export function nudge(dir: 1 | -1, selector: string) {
  if (byKey()) return;
  requestAnimationFrame(() => {
    const el = Array.from(document.querySelectorAll<HTMLElement>(selector)).find((e) => e.getClientRects().length);
    if (!el?.animate || byKey()) return;
    // One entrance per container: what it holds is already there.
    // Transitions only: a pinned button that is still off (`Pane`) stays off.
    el.getAnimations({ subtree: true }).forEach((a) => "transitionProperty" in a && a.finish());
    el.animate([{ opacity: 0, transform: `translateX(${dir * parseFloat(token("--shift"))}px)` }, { opacity: 1, transform: "none" }], timing("--t-ui"));
  });
}

interface Snapshot {
  at: Map<string, number>;
  scroll: number;
}

const items = (list: HTMLElement) => Array.from(list.querySelectorAll<HTMLElement>("[data-slide]"));
const scrollOf = (list: HTMLElement) => list.closest(".list-scroll, .content")?.scrollTop ?? 0;
const topsOf = (list: HTMLElement) => {
  const top = list.getBoundingClientRect().top;
  return new Map(items(list).map((el) => [el.dataset.slide!, el.getBoundingClientRect().top - top]));
};

/**
 * When a row of `list` leaves, joins or moves, the others slide to their place and a new one fades in. Mark rows and
 * group headings with `data-slide="<stable key>"`, and pass their keys in order. `ready` off: the list still loads.
 */
export function useRowSlides(list: RefObject<HTMLElement | null>, keys: string, ready = true) {
  const seen = useRef({ keys, ready });
  const before = useRef<Snapshot | null>(null);
  // Read during the render: the page still shows each row where it is now, also half way through a slide.
  if (seen.current.keys !== keys) {
    const el = list.current;
    before.current = seen.current.ready && el?.getClientRects().length ? { at: topsOf(el), scroll: scrollOf(el) } : null;
  }
  seen.current = { keys, ready };

  useLayoutEffect(() => {
    const was = before.current;
    const el = list.current;
    before.current = null;
    if (!was || !el?.animate || !el.getClientRects().length) return;
    // Off before the new places are read, and before anything scrolls a row into view.
    items(el).forEach((row) => row.getAnimations().forEach((a) => a.id === "slide" && a.cancel()));
    const now = topsOf(el);
    // A frame later: a list that scrolled meanwhile (a focused row, a restored offset) stays still.
    const frame = requestAnimationFrame(() => {
      if (byKey() || window.matchMedia("(prefers-reduced-motion: reduce)").matches || scrollOf(el) !== was.scroll) return;
      for (const row of items(el)) {
        const key = row.dataset.slide!;
        const from = was.at.get(key);
        if (from === undefined) row.animate([{ opacity: 0 }, { opacity: 1 }], timing("--t-ui"));
        else if (Math.abs(from - now.get(key)!) > 0.5) row.animate([{ transform: `translateY(${from - now.get(key)!}px)` }, { transform: "none" }], { ...timing("--t-move"), id: "slide" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [keys]);
}
