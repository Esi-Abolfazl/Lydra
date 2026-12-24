// What the channel views, job details and notifications share: texts and a job's notifications block.
import { useDirty } from "./Discard";
import { useShown } from "./Views";
import { PlaceLink } from "./Facts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sourceOf, type HubData } from "../useHub";
import type { DependencyList, ReactNode } from "react";
import { hostKey } from "../hub";
import type { ChannelKind, ChannelLevel, ChannelReach, HubSource } from "../types";

export const Sub = ({ parts }: { parts: ReactNode[] }) => (
  <div className="a-sub">
    {parts.filter((p) => p !== false && p != null && p !== "").map((p, i) => <span key={i}>{p}</span>)}
  </div>
);

export const KIND_LABEL: Record<ChannelKind, string> = { desktop: "Desktop", telegram: "Telegram", webhook: "Webhook" };
export const REACH_TEXT: Record<ChannelReach, string> = { all: "Every source", none: "Only sources I turn on" };
/** The first letter lowercased, for a reason that follows another word ("Skipped · every source"). */
export const lcFirst = (t: string) => t.replace(/^./, (x) => x.toLowerCase());
export const LEVEL_TEXT: Record<ChannelLevel, string> = { all: "Everything", warn: "Warnings and errors", error: "Errors only" };
/** A level filter as the short reason a notice was held back. */
export const LEVEL_REASON: Record<ChannelLevel, string> = { all: "everything", warn: "warnings and errors only", error: "errors only" };

/** Mirrors `valid_source` in hub/src/api.rs, which checks it again. */
export const validSource = (s: string) => /^[a-z0-9._-]{1,100}$/.test(s);

const FIXED_ERRORS: Record<string, string> = {
  "no-secret": "No bot token saved",
  "no-chat": "No chat ID",
  "no-url": "No address",
  connect: "Could not reach the service",
  timeout: "No answer in 10 s",
  unsupported: "Desktop banners need macOS",
};

export interface Failed {
  text: string;
  /** What to replace or edit, the first one the main button. */
  fix?: "secret" | "field";
  /** A failure only the other side can end: what to do there. "Send test" stays the main button. */
  hint?: string;
}

/** What a status code means depends on the kind of channel. */
const BY_STATUS: Partial<Record<ChannelKind, Record<number, (c: number) => Failed>>> = {
  telegram: {
    // A badly formed token gets 404 from Telegram, a well formed wrong one 401.
    401: (c) => ({ text: `Token rejected (${c})`, fix: "secret" }),
    404: (c) => ({ text: `Token rejected (${c})`, fix: "secret" }),
    400: (c) => ({ text: `Chat not found (${c})`, fix: "field" }),
    403: (c) => ({ text: `Telegram refused the message (${c})`, fix: "field", hint: "Open the chat with your bot in Telegram, start or unblock it, then send a test." }),
  },
  webhook: {
    401: (c) => ({ text: `Token rejected (${c})`, fix: "secret" }),
    403: (c) => ({ text: `Token rejected (${c})`, fix: "secret" }),
    400: (c) => ({ text: `Address not accepted (${c})`, fix: "field" }),
    404: (c) => ({ text: `Address not accepted (${c})`, fix: "field" }),
  },
};

/** A delivery error from lydrad: its words and its fix. Without `kind`, the channel is not known. */
export function failOf(error: string | null, kind?: ChannelKind): Failed {
  if (!error) return { text: "Delivery failed" };
  const st = /^status:(\d+)$/.exec(error);
  if (st) {
    const c = Number(st[1]);
    if (![400, 401, 403, 404].includes(c)) return { text: `The service answered ${c}` };
    return (kind && BY_STATUS[kind]?.[c]?.(c)) || { text: `Not delivered (${c})` };
  }
  return { text: FIXED_ERRORS[error] ?? "Delivery failed", fix: error === "no-secret" ? "secret" : error === "no-chat" || error === "no-url" ? "field" : undefined };
}

export const errorText = (error: string | null, kind?: ChannelKind) => failOf(error, kind).text;

/** The level a `skipped:level:<level>` delivery was held back by; null for entries from before the level was stored. */
const skipLevel = (v: string): ChannelLevel | null => {
  const l = v.slice("skipped:level:".length);
  return l === "warn" || l === "error" ? l : null;
};

/** A delivery outcome from a history entry as plain text, for the channel page and the notification detail. */
export const outcomeText = (v: string, kind?: ChannelKind) =>
  v === "ok" ? "Delivered" : v.startsWith("error:") ? `Failed · ${errorText(v.slice(6), kind)}` : v.startsWith("skipped:level") ? "Skipped" : "Unknown";

/** Why a level skip happened, from the value stored at dispatch. One source for the notification and the channel page. */
export const skipReason = (v: string) => {
  const l = skipLevel(v);
  return l ? LEVEL_REASON[l] : "level filter";
};

const LV = (l: ChannelLevel) => LEVEL_REASON[l];
const names = (n: string[]) => (n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`);

/** Plain summary of where a source sends, from the backend's own `sends` values. */
export function summaryOf(chs: HubSource["channels"]) {
  const on = chs.filter((c) => c.sends);
  const text =
    on.length === 0 ? "Sends to no channel"
    : on.length === chs.length && chs.length > 1 ? `Sends to all ${chs.length} channels`
    : on.length <= 3 ? `Sends to ${names(on.map((c) => c.name))}`
    : `Sends to ${on.length} of ${chs.length} channels`;
  const levels = on.filter((c) => c.level !== "all").map((c) => `${c.name}: ${LV(c.level)}`);
  return { text, none: on.length === 0, levels };
}

/** How many rows of a scrolling list sit below its visible part. Re-measures on `deps` and through `measure` (call it on scroll). */
export function useScrollCue<T extends HTMLElement>(deps: DependencyList) {
  const ref = useRef<T | null>(null);
  const [more, setMore] = useState(0);
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return setMore(0);
    const edge = el.getBoundingClientRect().bottom;
    setMore(Array.from(el.children).filter((li) => li.getBoundingClientRect().bottom > edge + 1).length);
  }, []);
  useLayoutEffect(() => {
    measure();
    if (!ref.current) return;
    // The divider changes the width, so rows wrap or unwrap.
    const seen = new ResizeObserver(measure);
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, deps);
  return { ref, more, measure };
}

export const MoreCue = ({ n }: { n: number }) => (n > 0 ? <p className="dim nb-more" aria-hidden="true">{n} more, scroll</p> : null);

/** The Notifications block of one job: a summary, the exceptions, and a picker. */
export function NotifyBlock({ s, host, io, title = "Notifications", readOnly, onAdd, onOpen }: {
  /** The picker opened. */
  onOpen?: () => void;
  s: HubSource;
  title?: string;
  host: string | null;
  io: HubData["io"];
  readOnly?: boolean;
  onAdd: () => void;
}) {
  const chs = s.channels;
  const onScreen = useShown();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  /** The boxes the owner toggled, by channel: only these are sent. A channel added meanwhile is not one. */
  const [sel, setSel] = useState<Map<string, boolean>>(new Map());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { ref: list, more, measure } = useScrollCue<HTMLUListElement>([open, filter, chs.length]);
  const picker = useDirty<HTMLDivElement>(open && chs.some((c) => (sel.get(c.name) ?? c.sends) !== c.sends));
  const root = useRef<HTMLDivElement>(null);
  /** The pressed button leaves: the focus goes into the picker, or back to the button that opens it. */
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current || busy) return;
    refocus.current = false;
    const at = document.activeElement;
    // Not from somewhere else the owner has gone to meanwhile.
    if (at && !at.contains(root.current) && !root.current?.contains(at)) return;
    root.current?.querySelector<HTMLElement>(open ? ".nb-pick input" : "[data-change]")?.focus();
  });

  if (chs.length === 0)
    return (
      <div className="sec">
        <h3>{title}</h3>
        <p className="empty">No channels yet. <PlaceLink onClick={onAdd}>Add channel</PlaceLink></p>
      </div>
    );

  const sum = summaryOf(chs);
  const exc = chs.filter((c) => s.exceptions[c.name]);
  const needle = filter.trim().toLowerCase();
  const shown = chs.filter((c) => c.name.toLowerCase().includes(needle));

  const reset = async (name: string) => {
    setBusy(true);
    setErr(null);
    try {
      await io.setSource(host, s.source, name, "default", onScreen);
    } catch (e) {
      setErr(`Could not reset ${name}: ${e}`);
    } finally {
      refocus.current = true;
      setBusy(false);
    }
  };
  const begin = () => {
    setSel(new Map());
    setFilter("");
    setErr(null);
    setOpen(true);
    refocus.current = true;
    onOpen?.();
  };
  const save = async () => {
    setBusy(true);
    setErr(null);
    const failed: string[] = [];
    let tried = 0;
    for (const c of chs) {
      const want = sel.get(c.name);
      if (want === undefined) continue;
      tried++;
      try {
        await io.setSource(host, s.source, c.name, want ? "on" : "off", onScreen);
      } catch (e) {
        failed.push(`${c.name}: ${e}`);
      }
    }
    setBusy(false);
    if (failed.length) setErr(["Not saved:", ...failed, ...(failed.length < tried ? ["The other changes are saved."] : [])].join("\n"));
    else {
      refocus.current = true;
      setOpen(false);
    }
  };

  return (
    <div ref={root} className="sec">
      <h3>{title}</h3>
      <div className="nb-lines">
        <p className={`nb-sum${sum.none ? " warn" : ""}`}>{sum.text}</p>
        {sum.levels.length > 0 && <p className="dim">{sum.levels.join(" · ")}</p>}
      </div>
      {exc.length > 0 && (
        <div className="nb-exc">
          {exc.map((c) => (
            <div key={c.name} className="sw-row">
              <div className="h-main">
                <div className="h-title"><b>{c.name}</b></div>
                <Sub parts={[`${s.exceptions[c.name] === "off" ? "Off" : "On"} for this job`]} />
              </div>
              {!readOnly && <button type="button" className="btn" aria-disabled={busy || undefined} onClick={() => { if (!busy) void reset(c.name); }}>Reset</button>}
            </div>
          ))}
        </div>
      )}
      {readOnly && <p className="dim note">Connect to this machine to change it.</p>}
      {!open ? !readOnly && (
        <div className="nb-acts"><button type="button" className="btn" data-change onClick={begin}>Change channels…</button></div>
      ) : (
        <div ref={picker} className="nb-pick pick">
          {chs.length > 8 && (
            <label className="field"><input type="text" placeholder="Filter channels" aria-label="Filter channels" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
          )}
          <ul className="pick-list" role="list" aria-label="Channels" data-more={more > 0 || undefined} ref={list} onScroll={measure}>
            {shown.map((c) => (
              <li key={c.name}>
                <label className="ck">
                  <input type="checkbox" checked={sel.get(c.name) ?? c.sends} disabled={busy}
                    onChange={(e) => { const on = e.target.checked; setSel((p) => { const n = new Map(p); if (on === c.sends) n.delete(c.name); else n.set(c.name, on); return n; }); }} />
                  <span><b>{c.name}</b><span className="dim">{REACH_TEXT[c.default]}</span></span>
                </label>
              </li>
            ))}
          </ul>
          <MoreCue n={more} />
          {shown.length === 0 && <p className="empty">No channel matches “{filter.trim()}”.</p>}
          {err && <p className="result bad lines" role="alert">{err}</p>}
          <div className="nb-acts end">
            <button type="button" className="btn" data-cancel="form" disabled={busy} onClick={() => { refocus.current = true; setOpen(false); }}>Cancel</button>
            <button type="button" className="btn" disabled={readOnly} aria-disabled={busy || undefined} data-busy={busy || undefined} onClick={() => { if (!busy) void save(); }}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </div>
      )}
      {!readOnly && !open && err && <p className="result bad lines" role="alert">{err}</p>}
    </div>
  );
}

/**
 * The Notifications block of an open job, for the channels of `host`. A job on another machine is relayed by this Mac,
 * so `from` names that machine and the block shows this Mac's channels. `optional` hides the block when `host` has no channels.
 * Reads while the machine is online; offline it keeps what it had, read only.
 */
export function JobNotifications({ d, host, name, from, title = "Notifications", optional, online, onAdd, onOpen }: {
  d: HubData;
  onOpen?: () => void;
  host: string | null;
  name: string;
  from?: string;
  title?: string;
  optional?: boolean;
  online: boolean;
  onAdd: () => void;
}) {
  const k = hostKey(host);
  const io = d.io;
  const key = `job.${name}${from ? `@${from}` : ""}`;
  useEffect(() => {
    if (!online) return;
    void io.readSources(host, key);
    return () => io.dropKey(host, key);
  }, [host, key, online, io]);
  const s = sourceOf(d, k, key);
  const error = d.sourceErrors[k] ?? d.channelErrors[k];
  if (!s && (optional || !online)) return null;
  if (s && optional && s.channels.length === 0) return null;
  return s ? <NotifyBlock s={s} host={host} io={io} title={title} readOnly={!online} onAdd={onAdd} onOpen={onOpen} />
    : error ? <div className="sec"><h3>{title}</h3><p className="error">{error}</p><button type="button" className="btn" onClick={() => void io.readSources(host, key)}>Try again</button></div>
    : (
      <div className="sec">
        <h3>{title}</h3>
        {/* The room of the summary, its levels line (known from the channels) and the button. */}
        <div className="nb-lines"><p className="dim">Loading…</p>{d.channels[k]?.some((c) => c.default === "all" && c.level !== "all") && <p>&nbsp;</p>}</div>
        <div className="nb-acts nb-wait" />
      </div>
    );
}
