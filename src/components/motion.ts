// The motion that needs script. Values come from tokens.css; after a key press there is none.
import { useLayoutEffect, useRef, type RefObject } from "react";
import { isHidden } from "../format";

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
    // Transitions and an earlier nudge only: a pinned button that is still off (`Pane`) stays off.
    el.getAnimations({ subtree: true }).forEach((a) => ("transitionProperty" in a || a.id === "nudge") && a.finish());
    el.animate([{ opacity: 0, transform: `translateX(${dir * parseFloat(token("--shift"))}px)` }, { opacity: 1, transform: "none" }], { ...timing("--t-ui"), id: "nudge" });
  });
}

interface Snapshot {
  at: Map<string, number>;
  scroll: number;
  /** The visible part of the scroller, from the list's top. */
  view: [number, number];
}

const items = (list: HTMLElement) => Array.from(list.querySelectorAll<HTMLElement>("[data-slide]"));
const scroller = (list: HTMLElement) => list.closest<HTMLElement>(".list-scroll, .content");
const scrollOf = (list: HTMLElement) => scroller(list)?.scrollTop ?? 0;
const topsOf = (list: HTMLElement) => {
  const top = list.getBoundingClientRect().top;
  return new Map(items(list).map((el) => [el.dataset.slide!, el.getBoundingClientRect().top - top]));
};
const viewOf = (list: HTMLElement): [number, number] => {
  const top = list.getBoundingClientRect().top;
  const box = scroller(list)?.getBoundingClientRect();
  return box ? [box.top - top, box.bottom - top] : [-Infinity, Infinity];
};

/**
 * When a row of `list` leaves, joins or moves, the others slide to their place and a new one fades in. Mark rows and
 * group headings with `data-slide="<stable key>"`, and pass their keys in order. `ready` off: the list still loads.
 * `view`: what the owner filtered the list to. Another view never animates.
 */
export function useRowSlides(list: RefObject<HTMLElement | null>, keys: string, ready = true, view = "") {
  const seen = useRef({ keys, ready, view });
  const before = useRef<Snapshot | null>(null);
  // Read during the render: the page still shows each row where it is now, also half way through a slide.
  if (seen.current.view !== view) before.current = null;
  else if (seen.current.keys !== keys) {
    const el = list.current;
    before.current = seen.current.ready && el?.getClientRects().length ? { at: topsOf(el), scroll: scrollOf(el), view: viewOf(el) } : null;
  }
  seen.current = { keys, ready, view };

  useLayoutEffect(() => {
    const was = before.current;
    const el = list.current;
    before.current = null;
    // A change made while the window was hidden is not played when it opens.
    if (!was || !el?.animate || !el.getClientRects().length || isHidden()) return;
    // Off before the new places are read, and before anything scrolls a row into view.
    items(el).forEach((row) => row.getAnimations().forEach((a) => a.id === "slide" && a.cancel()));
    const now = topsOf(el);
    // A frame later: a list that scrolled meanwhile (a focused row, a restored offset) stays still.
    const frame = requestAnimationFrame(() => {
      if (byKey() || scrollOf(el) !== was.scroll) return;
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const fade = timing("--t-ui");
      const move = { ...timing("--t-move"), id: "slide" };
      const [top, bottom] = viewOf(el);
      const inside = (y: number, h: number, [a, b]: [number, number]) => y + h >= a && y <= b;
      for (const row of items(el)) {
        const key = row.dataset.slide!;
        const from = was.at.get(key);
        const to = now.get(key)!;
        const h = row.offsetHeight;
        if (!inside(to, h, [top, bottom]) && (from === undefined || !inside(from, h, was.view))) continue;
        if (from === undefined) row.animate([{ opacity: 0 }, { opacity: 1 }], fade);
        else if (!still && Math.abs(from - to) > 0.5) row.animate([{ transform: `translateY(${from - to}px)` }, { transform: "none" }], move);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [keys]);
}
