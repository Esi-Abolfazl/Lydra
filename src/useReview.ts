// Retro's one read, polled for the place, the badge and Needs You. Text being typed lives in the fields.
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import { isHidden } from "./format";
import { DEFAULT_CONFIG } from "./components/ReviewSetup";
import { BRANDS, LEVELS } from "./components/reviewText";
import type { Keyed, Reviewer, ReviewBox, ReviewBrandData, ReviewData, ReviewScript, ReviewSent, ReviewView } from "./types";

/** All brands' lists as one: the highest level first, the newest answer and run first. */
function merge(d: ReviewScript): ReviewData {
  const empty: ReviewBrandData = { proposals: [], saved: [], answered: [], runs: [], reviewed: 0 };
  const side = (b: Reviewer) => d[b] ?? empty;
  const all = <T extends { id: string }>(pick: (b: Reviewer) => T[]) =>
    BRANDS.flatMap((by) => pick(by).map((x): Keyed<T & { by: Reviewer }> => ({ ...x, by, key: `${by}/${x.id}` })));
  const ranked = (list: Keyed<ReviewBox>[]) => list.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || a.date.localeCompare(b.date));
  // A broken settings file gives no config, and `problem` says so. The lists still show.
  const config = d.config ? { ...DEFAULT_CONFIG, ...d.config, gemini: d.config.gemini ?? DEFAULT_CONFIG.gemini } : DEFAULT_CONFIG;
  return {
    proposals: ranked(all((b) => side(b).proposals)),
    saved: ranked(all((b) => side(b).saved)),
    answered: all((b) => side(b).answered).sort((a, b) => b.at.localeCompare(a.at)),
    runs: all((b) => side(b).runs).sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    running: d.running,
    unreadable: BRANDS.some((b) => side(b).unreadable),
    config,
    noSettings: !d.config,
  };
}

export function useReview(enabled: boolean, open: boolean) {
  const [view, setView] = useState<ReviewView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const applied = useRef(0);

  // As App's status read: a slow old answer never overwrites a newer one.
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const v = await api.review<ReviewSent>({ op: "view" });
      if (mine <= applied.current || !v) return;
      applied.current = mine;
      setView({ ...v, data: v.data && merge(v.data) });
      setError(null);
    } catch (e) {
      if (mine <= applied.current) return;
      applied.current = mine;
      setError(String(e));
    }
  }, []);

  const data = view?.data;
  const busy = !!data && (!!data.running || !!view.reviews?.some((r) => r.running) || [...data.proposals, ...data.saved].some((b) => b.apply?.state === "applying"));
  const every = !open ? 60_000 : busy ? 2000 : 5000;

  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => {
      if (!isHidden()) void refresh();
    }, every);
    return () => clearInterval(t);
  }, [enabled, every, refresh]);

  // Also at once: on start, when the place opens and when the window shows again.
  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, open, refresh]);
  useEffect(() => {
    if (!enabled) return;
    const wake = () => {
      if (!isHidden()) void refresh();
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [enabled, refresh]);

  return { view, error, refresh };
}
