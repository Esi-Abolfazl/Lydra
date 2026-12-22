// The window's hub state: machines, then each reachable host's notifications and jobs, polled like the accounts.
// Notifications are fetched after the newest ID already held, so a poll moves only new lines.
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import { hostKey } from "./hub";
import type { AdoptedJob, HubJob, HubNote, LiveSession, MachinesView } from "./types";

const REFRESH_MS = 30_000;

export interface HubData {
  view: MachinesView | null;
  error: string | null;
  /** Per host key; missing until the first read. Kept when a host goes offline. */
  notes: Record<string, HubNote[]>;
  /** The copies this Mac sent through its channels for other machines. `notes` holds the originals only. */
  copies: HubNote[];
  jobs: Record<string, HubJob[] | { error: string }>;
  /** When each host was last reachable. */
  seen: Record<string, number>;
  adopted: { candidates: string[]; items: AdoptedJob[] } | null;
  /** "unknown" when the process list could not be read. */
  sessions: LiveSession[] | "unknown" | null;
}

const EMPTY: HubData = { view: null, error: null, notes: {}, copies: [], jobs: {}, seen: {}, adopted: null, sessions: null };

/** Lists each relayed notification once: on its own machine, with what this Mac's channels did. */
function split(raw: Record<string, HubNote[]>): Pick<HubData, "notes" | "copies"> {
  const here = hostKey(null);
  const copies = (raw[here] ?? []).filter((n) => n.via);
  if (!copies.length) return { notes: raw, copies };
  const by = new Map(copies.map((n) => [`${n.via!.host}/${n.via!.id}`, n]));
  const notes = Object.fromEntries(
    Object.entries(raw).map(([k, list]) => [
      k,
      k === here
        ? list.filter((n) => !n.via)
        : list.map((n) => {
            const c = by.get(`${k}/${n.id}`);
            return c ? { ...n, relayed: { delivered: c.delivered, routed: c.routed, rule: c.rule } } : n;
          }),
    ]),
  );
  return { notes, copies };
}

export function useHub(enabled: boolean) {
  const [d, setD] = useState<HubData>(EMPTY);
  const notesRef = useRef<Record<string, HubNote[]>>({});
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    if (!enabled || busy.current) return;
    busy.current = true;
    try {
      let view: MachinesView;
      try {
        view = await api.hubMachines();
      } catch (e) {
        setD((o) => ({ ...o, error: String(e) }));
        return;
      }
      const live = view.machines.filter((m) => m.state === "online" || m.state === "mismatch");
      const fresh: [string, boolean, HubNote[]][] = [];
      const jobs: HubData["jobs"] = {};
      await Promise.all(
        live.map(async (m) => {
          const k = hostKey(m.name);
          const have = notesRef.current[k];
          const after = have?.length ? have[have.length - 1].id : null;
          const [h, j] = await Promise.allSettled([api.hubHistory(m.name, after), api.hubJobs(m.name)]);
          if (h.status === "fulfilled") fresh.push([k, !!have, h.value]);
          jobs[k] = j.status === "fulfilled" ? j.value : { error: String(j.reason) };
        }),
      );
      // Added to the list as it is now: a delete or a removed machine during the reads must hold.
      const notes = { ...notesRef.current };
      for (const [k, had, add] of fresh) if (!had || notes[k]) notes[k] = [...(notes[k] ?? []), ...add];
      notesRef.current = notes;
      const [adopted, sessions] = await Promise.allSettled([api.hubAdopted(), api.hubSessions()]);
      const now = Date.now();
      setD((o) => ({
        view,
        error: null,
        ...split(notesRef.current),
        jobs,
        seen: { ...o.seen, ...Object.fromEntries(live.map((m) => [hostKey(m.name), now])) },
        adopted: adopted.status === "fulfilled" ? adopted.value : o.adopted,
        sessions: sessions.status === "fulfilled" ? sessions.value : "unknown",
      }));
    } finally {
      busy.current = false;
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const t = setInterval(() => void refresh(), REFRESH_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, refresh]);

  /** A removed machine's cached notifications go with it. */
  const forget = useCallback((key: string) => {
    const { [key]: _gone, ...rest } = notesRef.current;
    notesRef.current = rest;
  }, []);

  /** Deleted notifications leave the cache: history reads only fetch IDs after the newest one held. */
  const drop = useCallback((key: string, ids: string[]) => {
    const gone = new Set(ids);
    const keep = (notesRef.current[key] ?? []).filter((n) => !gone.has(n.id));
    notesRef.current = { ...notesRef.current, [key]: keep };
    setD((o) => ({ ...o, ...split(notesRef.current) }));
  }, []);

  return { data: d, refresh, forget, drop };
}

/** Unread notifications of one host: IDs after its watermark (IDs sort by time) and not marked read one by one. */
export function unreadOf(d: HubData, key: string): HubNote[] {
  const mark = d.view?.lastRead[key];
  const one = new Set(d.view?.readIds?.[key] ?? []);
  return (d.notes[key] ?? []).filter((n) => (!mark || n.id > mark) && !one.has(n.id));
}
