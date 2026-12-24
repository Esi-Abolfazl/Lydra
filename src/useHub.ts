// The window's hub state: machines, then each reachable host's notifications and jobs, polled like the accounts.
// Notifications are fetched after the newest ID already held, so a poll moves only new lines. Every 5 minutes the
// whole history is read again, which catches what was deleted elsewhere or stored out of ID order.
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import { hostKey } from "./hub";
import type { AdoptedJob, ChannelSummary, HubJob, HubNote, LiveSession, MachinesView } from "./types";

const REFRESH_MS = 30_000;
const FULL_READ_MS = 5 * 60_000;

export interface HubData {
  view: MachinesView | null;
  error: string | null;
  /** Per host key; missing until the first read. Kept when a host goes offline. */
  notes: Record<string, HubNote[]>;
  /** Why the last history read of a host failed. */
  noteErrors: Record<string, string>;
  /** The copies this Mac sent through its channels for other machines. `notes` holds the originals only. */
  copies: HubNote[];
  /** Kept from the last good read; missing means "not read", never "no jobs". */
  jobs: Record<string, HubJob[]>;
  jobErrors: Record<string, string>;
  /** Read for this Mac and online owner machines only. */
  channels: Record<string, ChannelSummary[]>;
  channelErrors: Record<string, string>;
  /** When each host was last reachable. */
  seen: Record<string, number>;
  adopted: { candidates: string[]; items: AdoptedJob[] } | null;
  /** Why the last read of the launchd jobs failed. */
  adoptedError?: string;
  /** "unknown" when the process list could not be read. */
  sessions: LiveSession[] | "unknown" | null;
}

const EMPTY: HubData = { view: null, error: null, notes: {}, noteErrors: {}, copies: [], jobs: {}, jobErrors: {}, channels: {}, channelErrors: {}, seen: {}, adopted: null, sessions: null };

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

const without = <T,>(o: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _gone, ...rest } = o;
  return rest;
};

export function useHub(enabled: boolean) {
  const [d, setD] = useState<HubData>(EMPTY);
  const notesRef = useRef<Record<string, HubNote[]>>({});
  /** When each host's whole history was last asked for. */
  const fullAt = useRef<Record<string, number>>({});
  /** IDs deleted here: a read that started before a delete must not put them back. */
  const dropped = useRef<Record<string, Set<string>>>({});
  // One per source, so a sleeping machine holds back only its own reads. The value is the one read asked for meanwhile.
  const busy = useRef(new Map<string, { f: () => Promise<void>; done: Promise<void>; end: () => void } | null>());
  // Raised by `forget`: a read that started before it must not put the machine's rows back.
  const gen = useRef<Record<string, number>>({});
  const removals = useRef(0);

  /** Resolves with the first read that started after the ask, however often others ask later. */
  const once = useCallback(function run(key: string, f: () => Promise<void>): Promise<void> {
    if (busy.current.has(key)) {
      let next = busy.current.get(key);
      if (next) next.f = f;
      else {
        let end = () => {};
        const done = new Promise<void>((r) => (end = r));
        next = { f, done, end };
        busy.current.set(key, next);
      }
      return next.done;
    }
    busy.current.set(key, null);
    return f().catch(() => {}).then(() => {
      const next = busy.current.get(key);
      busy.current.delete(key);
      if (next) void run(key, next.f).then(next.end);
    });
  }, []);

  /** A host's notifications and jobs, merged as soon as they answer. */
  const readHost = useCallback((host: string | null) => {
    const k = hostKey(host);
    return once(`host:${k}`, async () => {
      const g = gen.current[k];
      const gone = () => gen.current[k] !== g;
      const have = notesRef.current[k];
      const after = have?.length && Date.now() - (fullAt.current[k] ?? 0) < FULL_READ_MS ? have[have.length - 1].id : null;
      if (after === null) fullAt.current[k] = Date.now();
      const notes = async () => {
        try {
          const add = await api.hubHistory(host, after);
          if (gone()) return;
          // A whole read replaces the list; a newer one is added to the list as it is now.
          const next = [...(after === null ? [] : notesRef.current[k] ?? []), ...add];
          notesRef.current = { ...notesRef.current, [k]: next.filter((n) => !dropped.current[k]?.has(n.id)) };
          setD((o) => ({ ...o, ...split(notesRef.current), noteErrors: without(o.noteErrors, k) }));
        } catch (e) {
          if (!gone()) setD((o) => ({ ...o, noteErrors: { ...o.noteErrors, [k]: String(e) } }));
        }
      };
      const jobs = async () => {
        try {
          const list = await api.hubJobs(host);
          if (!gone()) setD((o) => ({ ...o, jobs: { ...o.jobs, [k]: list }, jobErrors: without(o.jobErrors, k) }));
        } catch (e) {
          if (!gone()) setD((o) => ({ ...o, jobErrors: { ...o.jobErrors, [k]: String(e) } }));
        }
      };
      await Promise.allSettled([notes(), jobs()]);
    });
  }, [once]);

  const readChannels = useCallback((host: string | null) => {
    const k = hostKey(host);
    return once(`channels:${k}`, async () => {
      const g = gen.current[k];
      try {
        const list = (await api.hubChannels(host)).channels.map(({ name, kind, default: reach, level, lastTest, lastDelivery }) => ({ name, kind, default: reach, level, lastTest, lastDelivery }));
        if (gen.current[k] === g) setD((o) => ({ ...o, channels: { ...o.channels, [k]: list }, channelErrors: without(o.channelErrors, k) }));
      } catch (e) {
        if (gen.current[k] === g) setD((o) => ({ ...o, channelErrors: { ...o.channelErrors, [k]: String(e) } }));
      }
    });
  }, [once]);

  const readAdopted = useCallback(() => once("adopted", async () => {
    try {
      const a = await api.hubAdopted();
      setD((o) => ({ ...o, adopted: a, adoptedError: undefined }));
    } catch (e) {
      setD((o) => ({ ...o, adoptedError: String(e) }));
    }
  }), [once]);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    // This Mac's reads do not wait for the machine list, which can wait on a sleeping machine.
    // shortcut: remote reads and the mark-read result still wait for the slowest machine in the list, add a
    // per-host status operation in hub_view.rs when the Machines screen is built.
    const here = Promise.allSettled([readHost(null), readChannels(null)]);
    const adopted = readAdopted();
    const sessions = once("sessions", async () => {
      let s: HubData["sessions"];
      try {
        s = await api.hubSessions();
      } catch {
        s = "unknown";
      }
      setD((o) => ({ ...o, sessions: s }));
    });
    const hosts = once("machines", async () => {
      let view: MachinesView;
      const before = removals.current;
      try {
        view = await api.hubMachines();
      } catch (e) {
        setD((o) => ({ ...o, error: String(e) }));
        return;
      }
      // A machine removed during the read is still in this answer; the removal asked for another read.
      if (removals.current !== before) return;
      const live = view.machines.filter((m) => m.state === "online" || m.state === "mismatch");
      const now = Date.now();
      setD((o) => ({ ...o, view, error: null, seen: { ...o.seen, ...Object.fromEntries(live.map((m) => [hostKey(m.name), now])) } }));
      // Not awaited here, so the next poll can read the machine list while one host is still answering.
      void Promise.allSettled([
        ...live.filter((m) => m.name !== null).map((m) => readHost(m.name)),
        ...live.filter((m) => m.name !== null && m.state === "online" && m.owner).map((m) => readChannels(m.name)),
      ]);
    });
    await Promise.allSettled([here, adopted, sessions, hosts]);
  }, [enabled, once, readHost, readChannels, readAdopted]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const t = setInterval(() => void refresh(), REFRESH_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    window.addEventListener(api.CHANNELS_CHANGED, onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(api.CHANNELS_CHANGED, onFocus);
    };
  }, [enabled, refresh]);

  /** A removed machine's cached rows go with it. */
  const forget = useCallback((key: string) => {
    notesRef.current = without(notesRef.current, key);
    delete fullAt.current[key];
    delete dropped.current[key];
    gen.current[key] = (gen.current[key] ?? 0) + 1;
    removals.current++;
    for (const k of [`host:${key}`, `channels:${key}`]) {
      const next = busy.current.get(k);
      if (!next) continue;
      next.end();
      busy.current.set(k, null);
    }
    setD((o) => ({ ...o, view: o.view && { ...o.view, machines: o.view.machines.filter((m) => hostKey(m.name) !== key) }, ...split(notesRef.current), noteErrors: without(o.noteErrors, key), jobs: without(o.jobs, key), jobErrors: without(o.jobErrors, key), channels: without(o.channels, key), channelErrors: without(o.channelErrors, key) }));
  }, []);

  /** Deleted notifications leave the cache: most history reads only fetch IDs after the newest one held. */
  const drop = useCallback((key: string, ids: string[]) => {
    const gone = (dropped.current[key] ??= new Set());
    ids.forEach((id) => gone.add(id));
    const keep = (notesRef.current[key] ?? []).filter((n) => !gone.has(n.id));
    notesRef.current = { ...notesRef.current, [key]: keep };
    setD((o) => ({ ...o, ...split(notesRef.current) }));
  }, []);

  return { data: d, refresh, readHost, readAdopted, forget, drop };
}

/** Unread notifications of one host: IDs after its watermark (IDs sort by time) and not marked read one by one. */
export function unreadOf(d: HubData, key: string): HubNote[] {
  const mark = d.view?.lastRead[key];
  const one = new Set(d.view?.readIds?.[key] ?? []);
  return (d.notes[key] ?? []).filter((n) => (!mark || n.id > mark) && !one.has(n.id));
}
