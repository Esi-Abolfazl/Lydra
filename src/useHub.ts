// The window's hub state: machines, then each reachable host's notifications and jobs, polled like the accounts.
// Notifications are fetched after the newest ID already held, so a poll moves only new lines. Every 5 minutes the
// whole history is read again, which catches what was deleted elsewhere or stored out of ID order.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import { isHidden } from "./format";
import { claimText, hostKey } from "./hub";
import type { AdoptedJob, ChannelBody, ChannelKind, ChannelLevel, ChannelReach, ChannelResult, ChannelState, HubJob, HubNote, HubSource, LiveSession, Machine, MachinesView } from "./types";

const REFRESH_MS = 30_000;
const FULL_READ_MS = 5 * 60_000;
const SAVED_MS = 3000;

/** A channel or source action, by what it is about (`opKey`). It outlives the page that started it. */
export interface ChanOp {
  busy: boolean;
  /** A setting being saved: it shows at once and no read overrules it until the save and the read after it end. */
  value?: string;
  error?: string;
  /** The result of a test sent from here. */
  test?: ChannelResult;
  /** The test followed a saved token. */
  afterToken?: boolean;
  n: number;
}

export const opKey = (what: "from" | "level" | "test" | "drop" | "remove" | "src", host: string | null, ...names: string[]) =>
  [what, hostKey(host), ...names].join("/");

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
  /** Read for this Mac and online owner machines only. Kept when a host goes offline. */
  channels: Record<string, ChannelState[]>;
  /** The kinds a host can send. */
  kinds: Record<string, ChannelKind[]>;
  channelErrors: Record<string, string>;
  /** Read while Channels shows, when a job's channels open, and after a write. */
  sources: Record<string, HubSource[]>;
  sourceErrors: Record<string, string>;
  ops: Record<string, ChanOp>;
  io: ChannelIo;
  /** When each host was last reachable. */
  seen: Record<string, number>;
  adopted: { candidates: string[]; items: AdoptedJob[] } | null;
  /** Why the last read of the launchd jobs failed. */
  adoptedError?: string;
  /** "unknown" when the process list could not be read. */
  sessions: LiveSession[] | "unknown" | null;
}

/** The one implementation of each channel and source write. Writes of a host arrive in the order they were made. */
export interface ChannelIo {
  /** `key`: a rule key to list even when the machine has not seen it yet. */
  readSources: (host: string | null, key?: string) => Promise<void>;
  /** `here`, on every write: the mounted flag of what started it. A failure it no longer shows goes to the line. */
  setSource: (host: string | null, source: string, channel: string, state: "on" | "off" | "default", here?: Here) => Promise<void>;
  /** Drops the rule key that `readSources` added, once its source or job is left. */
  dropKey: (host: string | null, key: string) => void;
  /** A channel's address and chat ID, for its Setup alone. */
  setup: (host: string | null, name: string) => Promise<{ chatId?: string; url?: string }>;
  /** An "add" whose answer was lost resolves "lost" when the channel is there as sent; it rejects with a whole message. */
  put: (host: string | null, name: string, body: ChannelBody, what: PutWhat, here?: Here, value?: string) => Promise<"lost" | void>;
  remove: (host: string | null, name: string, here?: Here) => Promise<void>;
  test: (host: string | null, name: string, afterToken?: boolean, here?: Here) => Promise<void>;
  /** Drops what ended: an old error is not shown again. */
  settle: () => void;
}

export type PutWhat = "add" | "save" | "from" | "level" | "drop";
type Here = { readonly current: boolean };

/** A write that failed, for the owner who is no longer where it shows. */
export interface Failure {
  what: PutWhat | "src" | "test" | "remove" | "other";
  host: string | null;
  channel: string;
  source?: string;
  text: string;
  /** Raised for each one, so the same words again are announced again. */
  n?: number;
}

/** One entry per thing: machine, channel or source, and what was done to it. */
const failId = (f: Failure) => `${f.what}/${hostKey(f.host)}/${f.channel}/${f.source ?? ""}`;

/** A failure of anything else: `channel` names the thing, so a new one replaces it and a success ends it. */
export const other = (channel: string, text: string, host: string | null = null): Failure => ({ what: "other", host, channel, text });
export const about = (channel: string) => (f: Failure) => f.what === "other" && f.channel === channel;

/** The hub's answer to "add" for a name in use. */
const EXISTS = "A channel with that name already exists.";
/** The hub's words for a request that got no answer. Every other error is an answer. */
export const NO_ANSWER = /^(The machine did not answer in time|Could not reach the machine)/;

/** Whether a channel as read is what an "add" sent. */
const asSent = (c: ChannelState & { chatId?: string; url?: string }, b: ChannelBody) =>
  c.kind === b.kind && (c.chatId ?? "") === (b.chatId ?? "") && (c.url ?? "") === (b.url ?? "")
  && c.secret === !!b.secret && c.default === b.default && c.level === b.level;

function failure(what: Exclude<Failure["what"], "other">, host: string | null, channel: string, error: unknown, source?: string): Failure {
  const to: Record<Exclude<Failure["what"], "other">, string> = {
    add: "add the channel", save: "save the setup", from: "save the sources", level: "save which messages", drop: "remove the token",
    remove: "remove the channel", test: "send the test", src: `change it for ${claimText(source ?? "")}`,
  };
  return { what, host, channel, source, text: `${claimText(channel)}: could not ${to[what]}.${error ? ` ${error}` : ""}` };
}

const EMPTY: HubData = { view: null, error: null, notes: {}, noteErrors: {}, copies: [], jobs: {}, jobErrors: {}, channels: {}, kinds: {}, channelErrors: {}, sources: {}, sourceErrors: {}, ops: {}, io: null as unknown as ChannelIo, seen: {}, adopted: null, sessions: null };

/** A host's channels with the settings that are being saved. */
export function channelsOf(d: HubData, k: string): ChannelState[] | undefined {
  return d.channels[k]?.map((c) => {
    const from = d.ops?.[`from/${k}/${c.name}`]?.value as ChannelReach | undefined;
    const level = d.ops?.[`level/${k}/${c.name}`]?.value as ChannelLevel | undefined;
    return from || level ? { ...c, default: from ?? c.default, level: level ?? c.level } : c;
  });
}

/** One channel of a source set to a wanted state. `default` only drops the exception: what it then does is the hub's to say. */
function withState(s: HubSource, channel: string, state: string): HubSource {
  const { [channel]: _gone, ...rest } = s.exceptions;
  if (state === "default") return { ...s, exceptions: rest };
  const on = state === "on";
  return {
    ...s,
    // The hub lists an exception only while it differs from the channel's default.
    exceptions: s.channels.some((c) => c.name === channel && (c.default === "all") === on) ? rest : { ...rest, [channel]: on ? "on" : "off" },
    channels: s.channels.map((c) => (c.name === channel ? { ...c, sends: on } : c)),
  };
}

function withSaving(d: HubData, k: string, s: HubSource): HubSource {
  return s.channels.reduce((out, c) => {
    const v = d.ops?.[`src/${k}/${s.source}/${c.name}`]?.value;
    return v ? withState(out, c.name, v) : out;
  }, s);
}

export const sourcesOf = (d: HubData, k: string): HubSource[] | undefined => d.sources?.[k]?.map((s) => withSaving(d, k, s));

/** One rule key, once the machine has listed it. */
export function sourceOf(d: HubData, k: string, key: string): HubSource | undefined {
  const found = d.sources?.[k]?.find((s) => s.source === key);
  return found && withSaving(d, k, found);
}

/**
 * A saved change, held as the state until a read succeeds. In `sources` this is only the shown value of a change
 * the window itself made: the rule of what a channel takes is the hub's (ADR 0004).
 */
function saved(o: HubData, k: string, name: string, b: ChannelBody): Partial<HubData> {
  const list = o.channels[k] ?? [];
  const old = list.find((c) => c.name === name);
  const next: ChannelState = {
    ...(old ?? { name, kind: b.kind, default: "all", level: "all", secret: false, lastTest: null, lastDelivery: null, storedFor: [] }),
    ...(b.default && { default: b.default }),
    ...(b.level && { level: b.level }),
    ...(b.secret !== undefined && { secret: !!b.secret }),
  };
  const sources = o.sources[k]?.map((s) => {
    const ex = s.exceptions[name];
    return {
      ...s,
      exceptions: b.default && ex && (ex === "on") === (b.default === "all") ? without(s.exceptions, name) : s.exceptions,
      channels: s.channels.map((c) => (c.name !== name ? c : {
        ...c, default: b.default ?? c.default, level: b.level ?? c.level,
        sends: !b.default ? c.sends : ex ? ex === "on" : b.default === "all",
      })),
    };
  });
  return {
    channels: { ...o.channels, [k]: old ? list.map((c) => (c === old ? next : c)) : [...list, next] },
    ...(sources && { sources: { ...o.sources, [k]: sources } }),
  };
}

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

export function useHub(enabled: boolean, wantSources = false) {
  const [d, setD] = useState<HubData>(EMPTY);
  /** The window's one list of failures that nothing else shows any more, newest first. */
  const [fails, setFails] = useState<Failure[]>([]);
  const failN = useRef(0);
  const tell = useCallback((here: Here | undefined, f: Failure) => {
    if (here?.current) return;
    const n = ++failN.current;
    setFails((l) => [{ ...f, n }, ...l.filter((x) => failId(x) !== failId(f))]);
  }, []);
  /** The same thing worked, or is gone. */
  const untell = useCallback((gone: (f: Failure) => boolean) => setFails((l) => (l.some(gone) ? l.filter((f) => !gone(f)) : l)), []);
  const dismiss = useCallback((n: number) => setFails((l) => l.filter((f) => f.n !== n)), []);
  const notesRef = useRef<Record<string, HubNote[]>>({});
  /** When each host's whole history was last read, and when such a read last failed. */
  const fullAt = useRef<Record<string, number>>({});
  const failedAt = useRef<Record<string, number>>({});
  /** IDs deleted here: a read that started before a delete must not put them back. */
  const dropped = useRef<Record<string, Set<string>>>({});
  // One per source, so a sleeping machine holds back only its own reads. The value is the one read asked for meanwhile.
  const busy = useRef(new Map<string, { f: () => Promise<void>; done: Promise<void>; end: () => void } | null>());
  // Raised by `forget`: a read that started before it must not put the machine's rows back.
  const gen = useRef<Record<string, number>>({});
  const removals = useRef(0);
  /** Which machine each name stands for: its address and certificate. */
  const known = useRef<Record<string, string>>({});
  const rows = useRef<Machine[]>([]);
  rows.current = d.view?.machines ?? [];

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
      // A hidden window reads only newer entries: the whole history waits until it shows.
      const after = have?.length && (isHidden() || Date.now() - Math.max(fullAt.current[k] ?? 0, failedAt.current[k] ?? 0) < FULL_READ_MS) ? have[have.length - 1].id : null;
      const notes = async () => {
        try {
          const add = await api.hubHistory(host, after);
          if (gone()) return;
          if (after === null) fullAt.current[k] = Date.now();
          // A whole read replaces the list; a newer one is added to the list as it is now.
          const next = [...(after === null ? [] : notesRef.current[k] ?? []), ...add];
          notesRef.current = { ...notesRef.current, [k]: next.filter((n) => !dropped.current[k]?.has(n.id)) };
          setD((o) => ({ ...o, ...split(notesRef.current), noteErrors: without(o.noteErrors, k) }));
        } catch (e) {
          // A machine too slow for the whole history still sends what is new until the next try.
          if (after === null && !gone()) failedAt.current[k] = Date.now();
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

  const wanted = useRef(wantSources);
  wanted.current = wantSources;
  /** Hosts whose sources the next channel read also asks for. */
  const needSources = useRef(new Set<string>());
  /** Names sent by an "add" whose answer was lost and could not be checked. */
  const unchecked = useRef(new Set<string>());
  /** The rule key each host is asked for by name. */
  const keys = useRef<Record<string, string>>({});
  /** Raised by each write that succeeded: a read that started before it holds what was there before. */
  const wrote = useRef<Record<string, number>>({});

  // One read of a host at a time: the channels, then its sources when they show.
  const readChannels = useCallback((host: string | null) => {
    const k = hostKey(host);
    return once(`channels:${k}`, async () => {
      const g = gen.current[k];
      const w = wrote.current[k];
      const gone = () => gen.current[k] !== g || wrote.current[k] !== w;
      const sources = needSources.current.delete(k) || wanted.current;
      try {
        const v = await api.hubChannels(host);
        if (gone()) return;
        const channels = v.channels.map(({ chatId: _chat, url: _url, ...c }) => c);
        setD((o) => ({ ...o, channels: { ...o.channels, [k]: channels }, kinds: { ...o.kinds, [k]: v.kinds }, channelErrors: without(o.channelErrors, k) }));
      } catch (e) {
        // A machine that does not answer is not asked twice.
        if (!gone()) setD((o) => ({ ...o, channelErrors: { ...o.channelErrors, [k]: String(e) }, ...(sources && { sourceErrors: { ...o.sourceErrors, [k]: String(e) } }) }));
        return;
      }
      if (!sources) return;
      try {
        const list = await api.hubSources(host, keys.current[k]);
        if (!gone()) setD((o) => ({ ...o, sources: { ...o.sources, [k]: list }, sourceErrors: without(o.sourceErrors, k) }));
      } catch (e) {
        if (!gone()) setD((o) => ({ ...o, sourceErrors: { ...o.sourceErrors, [k]: String(e) } }));
      }
    });
  }, [once]);

  const readSources = useCallback((host: string | null, key?: string) => {
    const k = hostKey(host);
    if (key) keys.current[k] = key;
    needSources.current.add(k);
    return readChannels(host);
  }, [readChannels]);

  /** The end of each host's chain of writes. */
  const tail = useRef<Record<string, Promise<unknown>>>({});
  const seq = useRef(0);
  const testing = useRef(new Set<string>());

  const start = useCallback((key: string, more: Partial<ChanOp>) => {
    const n = ++seq.current;
    setD((o) => ({ ...o, ops: { ...o.ops, [key]: { ...more, busy: true, n } } }));
    return n;
  }, []);
  /** A newer action under the same key keeps its own entry. */
  const end = useCallback((key: string, n: number, more: Partial<ChanOp> | null) => {
    setD((o) => (o.ops[key]?.n !== n ? o : { ...o, ops: more ? { ...o.ops, [key]: { ...more, busy: false, n } } : without(o.ops, key) }));
  }, []);

  const write = useCallback((host: string | null, key: string, value: string | undefined, call: () => Promise<unknown>, patch: (o: HubData, k: string) => Partial<HubData>, what?: Failure, here?: Here) => {
    const k = hostKey(host);
    const g = gen.current[k];
    const n = start(key, { value });
    const run = (tail.current[k] ?? Promise.resolve()).then(call);
    tail.current[k] = run.catch(() => {});
    /** Nothing is read for a machine that was removed meanwhile. */
    const read = () => (gen.current[k] === g ? readSources(host) : undefined);
    return run.then(
      async () => {
        wrote.current[k] = (wrote.current[k] ?? 0) + 1;
        if (gen.current[k] === g) setD((o) => ({ ...o, ...patch(o, k) }));
        if (what) untell((f) => failId(f) === failId(what));
        await read();
        end(key, n, {});
        setTimeout(() => end(key, n, null), SAVED_MS);
      },
      (e) => {
        // Stored before the read: the owner can leave while it runs.
        if (what) tell(here, { ...what, text: `${what.text} ${e}` });
        end(key, n, { error: String(e) });
        void read();
        throw e;
      },
    );
  }, [start, end, readSources, tell, untell]);

  const io = useRef<ChannelIo>(null as unknown as ChannelIo);
  io.current ??= {
    readSources,
    dropKey: (host, key) => {
      const k = hostKey(host);
      if (keys.current[k] === key) delete keys.current[k];
    },
    setSource: (host, source, channel, state, here) =>
      write(host, opKey("src", host, source, channel), state, () => api.hubSetSource(host, source, channel, state), (o, k) => ({
        sources: o.sources[k] ? { ...o.sources, [k]: o.sources[k].map((s) => (s.source === source ? withState(s, channel, state) : s)) } : o.sources,
      }), failure("src", host, channel, "", source), here),
    setup: async (host, name) => {
      const c = (await api.hubChannels(host)).channels.find((x) => x.name === name);
      if (!c) throw "This channel no longer exists.";
      return { chatId: c.chatId, url: c.url };
    },
    put: async (host, name, body, what, here, value) => {
      const k = hostKey(host);
      const key = what === "add" || what === "save" ? `put/${k}/${name}` : opKey(what, host, name);
      const add = what === "add" ? failure("add", host, name, "") : undefined;
      const added = () => untell((f) => failId(f) === failId(add!));
      try {
        // shortcut: an older lydrad ignores `expect` and writes anyway, until every machine is updated.
        await write(host, key, value, () => api.hubPutChannel(host, name, { ...body, expect: add ? "new" : "there" }),
          (o) => saved(o, k, name, body), add ? undefined : failure(what, host, name, ""), here);
        if (add) added();
      } catch (e) {
        if (!add) throw e;
        const id = `${k}/${name}`;
        const silent = NO_ANSWER.test(String(e));
        let why = String(e);
        let message = `Could not add the channel: ${why}`;
        if (silent || (why === EXISTS && unchecked.current.has(id))) {
          // Compared here: no address or chat ID reaches the shared state. Null: this read failed too.
          const c = await api.hubChannels(host).then((v) => v.channels.find((x) => x.name === name), () => null);
          if (c === null) unchecked.current.add(id);
          else if (c) {
            unchecked.current.delete(id);
            if (asSent(c, body)) {
              await readSources(host);
              added();
              return "lost";
            }
            message = why = `The machine did not answer, and a channel named ${name} is there with other settings. Choose another name.`;
          }
        } else if (why.startsWith("The machine answered with an error (500")) {
          message = why = `The machine could not finish this. Check whether ${name} is there before you add it again.`;
        }
        tell(here, failure("add", host, name, why));
        throw message;
      }
    },
    remove: async (host, name, here) => {
      const k = hostKey(host);
      await write(host, opKey("remove", host, name), undefined, () => api.hubDeleteChannel(host, name),
        (o) => ({ channels: { ...o.channels, [k]: (o.channels[k] ?? []).filter((c) => c.name !== name) } }), failure("remove", host, name, ""), here);
      untell((f) => f.channel === name && hostKey(f.host) === k);
    },
    test: async (host, name, afterToken, here) => {
      const k = hostKey(host);
      const key = opKey("test", host, name);
      if (testing.current.has(key)) return;
      testing.current.add(key);
      const n = start(key, { afterToken });
      try {
        const test = await api.hubTestChannel(host, name);
        wrote.current[k] = (wrote.current[k] ?? 0) + 1;
        untell((f) => failId(f) === failId(failure("test", host, name, "")));
        setD((o) => ({ ...o, channels: o.channels[k] ? { ...o.channels, [k]: o.channels[k].map((c) => (c.name === name ? { ...c, lastTest: test } : c)) } : o.channels }));
        await readSources(host);
        end(key, n, { test, afterToken });
      } catch (e) {
        tell(here, failure("test", host, name, e));
        end(key, n, { error: String(e), afterToken });
        await readSources(host);
      } finally {
        testing.current.delete(key);
      }
    },
    settle: () => setD((o) => {
      const keep = Object.entries(o.ops).filter(([, x]) => x.busy);
      return keep.length === Object.keys(o.ops).length ? o : { ...o, ops: Object.fromEntries(keep) };
    }),
  };

  const readAdopted = useCallback(() => once("adopted", async () => {
    try {
      const a = await api.hubAdopted();
      setD((o) => ({ ...o, adopted: a, adoptedError: undefined }));
    } catch (e) {
      setD((o) => ({ ...o, adoptedError: String(e) }));
    }
  }), [once]);

  const readStatus = useCallback((host: string | null) => {
    const k = hostKey(host);
    return once(`status:${k}`, async () => {
      const g = gen.current[k];
      let m: Machine;
      try {
        m = await api.hubMachineStatus(host);
      } catch (e) {
        m = { name: host, url: null, fingerprint: null, state: "error", error: String(e) };
      }
      if (gen.current[k] !== g) return;
      // An answer about the machine that had this name before.
      if (host !== null && m.url && k in known.current && known.current[k] !== `${m.url} ${m.fingerprint}`) return;
      const live = m.state === "online" || m.state === "mismatch";
      setD((o) => o.view && {
        ...o,
        view: { ...o.view, machines: o.view.machines.map((x) => (x.name !== host ? x : { ...m, url: m.url ?? x.url, fingerprint: m.fingerprint ?? x.fingerprint })) },
        seen: live ? { ...o.seen, [k]: Date.now() } : o.seen,
      } || o);
      // Not awaited: a slow history must not hold the next status read.
      if (live && host !== null) {
        void readHost(host);
        if (m.state === "online" && m.owner) void readChannels(host);
      }
    });
  }, [once, readHost, readChannels]);

  /** Everything read from the machine of this name, and the reads of it that run. */
  const purge = useCallback((key: string) => {
    notesRef.current = without(notesRef.current, key);
    delete fullAt.current[key];
    delete failedAt.current[key];
    delete dropped.current[key];
    untell((f) => hostKey(f.host) === key);
    delete keys.current[key];
    gen.current[key] = (gen.current[key] ?? 0) + 1;
    for (const k of [`host:${key}`, `channels:${key}`, `status:${key}`]) {
      const next = busy.current.get(k);
      if (!next) continue;
      next.end();
      busy.current.set(k, null);
    }
    setD((o) => ({ ...o, seen: without(o.seen, key), ...split(notesRef.current), noteErrors: without(o.noteErrors, key), jobs: without(o.jobs, key), jobErrors: without(o.jobErrors, key), channels: without(o.channels, key), kinds: without(o.kinds, key), channelErrors: without(o.channelErrors, key), sources: without(o.sources, key), sourceErrors: without(o.sourceErrors, key), ops: Object.fromEntries(Object.entries(o.ops).filter(([id]) => id.split("/")[1] !== key)) }));
  }, []);

  /** A removed machine's rows go with it. `next`: the machine that has its name now. */
  const forget = useCallback((key: string, next?: { name: string; url: string; fingerprint: string }) => {
    removals.current++;
    purge(key);
    if (next) known.current[key] = `${next.url} ${next.fingerprint}`;
    else delete known.current[key];
    const row = next && { ...next, state: "checking" as const };
    setD((o) => {
      if (!o.view) return o;
      const at = o.view.machines.findIndex((m) => hostKey(m.name) === key);
      const machines = o.view.machines.filter((m) => hostKey(m.name) !== key);
      if (row) machines.splice(at < 0 ? machines.length : at, 0, row);
      return { ...o, view: { ...o.view, machines } };
    });
  }, [purge]);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const here = Promise.allSettled([readHost(null), readChannels(null)]);
    // The menu bar needs neither of these.
    const hidden = isHidden();
    const adopted = hidden ? undefined : readAdopted();
    const sessions = hidden ? undefined : once("sessions", async () => {
      let s: HubData["sessions"];
      try {
        s = await api.hubSessions();
      } catch {
        s = "unknown";
      }
      setD((o) => ({ ...o, sessions: s }));
    });
    /** This Mac's status is awaited; another machine's answers whenever it can. */
    let local: Promise<void> | undefined;
    const hosts = once("machines", async () => {
      let view: MachinesView;
      const before = removals.current;
      try {
        view = await api.hubMachines();
      } catch (e) {
        setD((o) => ({ ...o, error: String(e) }));
        // This Mac answers for itself, whatever the list does.
        local = readStatus(null);
        return;
      }
      // A machine removed during the read is still in this answer; the removal asked for another read.
      if (removals.current !== before) return;
      // Replaced from outside: what was read from the old machine goes before the new row is set.
      for (const m of view.machines) {
        const k = hostKey(m.name);
        const is = `${m.url} ${m.fingerprint}`;
        if (k in known.current && known.current[k] !== is) purge(k);
        known.current[k] = is;
      }
      setD((o) => {
        const listed = view.machines.map(({ name, url, fingerprint }) => o.view?.machines.find((x) => x.name === name && x.url === url && x.fingerprint === fingerprint)
          // The last status stands while the next one is read.
          ?? { name, url, fingerprint, state: "checking" as const });
        const kept = view.hostsError ? o.view?.machines.filter((x) => x.name !== null) ?? [] : [];
        return { ...o, error: null, view: { ...view, machines: [...listed, ...kept] } };
      });
      // A saved list that cannot be read keeps the machines it had: they are still asked.
      const kept = view.hostsError ? rows.current.filter((m) => m.name !== null) : [];
      for (const m of [...view.machines, ...kept]) {
        const read = readStatus(m.name);
        if (m.name === null) local = read;
      }
    }).then(() => local);
    await Promise.allSettled([here, adopted, sessions, hosts]);
  }, [enabled, once, readHost, readChannels, readAdopted, readStatus, purge]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const t = setInterval(() => void refresh(), REFRESH_MS);
    // One opening can raise both events: the second one is skipped.
    let woke = { type: "", at: -Infinity };
    const wake = (e: Event) => {
      if (e.type === "visibilitychange" && isHidden()) return;
      const at = performance.now();
      if (e.type !== woke.type && at - woke.at < 500) return;
      // A focus that comes before the page counts as visible read only the hidden part: the next event reads the rest.
      if (!isHidden()) woke = { type: e.type, at };
      void refresh();
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [enabled, refresh]);

  // A view that shows sources opened: read them now, not at the next poll.
  useEffect(() => {
    if (wantSources) void refresh();
  }, [wantSources]);

  /** Deleted notifications leave the cache: most history reads only fetch IDs after the newest one held. */
  const drop = useCallback((key: string, ids: string[]) => {
    const gone = (dropped.current[key] ??= new Set());
    ids.forEach((id) => gone.add(id));
    const keep = (notesRef.current[key] ?? []).filter((n) => !gone.has(n.id));
    notesRef.current = { ...notesRef.current, [key]: keep };
    setD((o) => ({ ...o, ...split(notesRef.current) }));
  }, []);

  const data = useMemo(() => ({ ...d, io: io.current }), [d]);
  return { data, fails, tell, untell, dismiss, refresh, readHost, readAdopted, forget, drop };
}

/** Unread notifications of one host: IDs after its watermark (IDs sort by time) and not marked read one by one. */
export function unreadOf(d: HubData, key: string): HubNote[] {
  const mark = d.view?.lastRead[key];
  const one = new Set(d.view?.readIds?.[key] ?? []);
  return (d.notes[key] ?? []).filter((n) => (!mark || n.id > mark) && !one.has(n.id));
}
