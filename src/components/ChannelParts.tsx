// Pieces the channel pages and the job and notification rows share: texts, the notifications block and data loading.
import { useDirty } from "./Discard";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DependencyList, ReactNode } from "react";
import * as api from "../api";
import { timeText } from "../hub";
import type { ChannelKind, ChannelLevel, ChannelReach, ChannelsView, HubSource } from "../types";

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

/** A delivery error kind from lydrad as a plain line. Unknown kinds show as they are. */
export function errorText(kind: string | null): string {
  if (!kind) return "Delivery failed";
  const st = /^status:(\d+)$/.exec(kind);
  if (st) {
    const c = Number(st[1]);
    if (c === 401 || c === 403) return `Token rejected (${c})`;
    if (c === 400 || c === 404) return `Chat or address not found (${c})`;
    return `The service answered ${c}`;
  }
  return FIXED_ERRORS[kind] ?? "Delivery failed";
}

/** The channels and the sources of one machine. A newer load wins, so a slow old read never overwrites fresh data. */
export function useChannelData(host: string | null, enabled = true, key?: string) {
  const [view, setView] = useState<ChannelsView | null>(null);
  const [sources, setSources] = useState<HubSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const [v, s] = await Promise.all([api.hubChannels(host), api.hubSources(host, key)]);
      if (mine !== latest.current) return;
      setView(v);
      setSources(s);
      setError(null);
    } catch (e) {
      if (mine === latest.current) setError(String(e));
    }
  }, [host, key]);
  // Another machine or key drops what was read. Going away and back keeps it, so an open picker keeps its ticks.
  useEffect(() => {
    setView(null);
    setSources(null);
  }, [reload]);
  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);
  return { view, sources, error, reload };
}

/** The level a `skipped:level:<level>` delivery was held back by; null for entries from before the level was stored. */
const skipLevel = (v: string): ChannelLevel | null => {
  const l = v.slice("skipped:level:".length);
  return l === "warn" || l === "error" ? l : null;
};

/** A delivery outcome from a history entry as plain text, for the channel page and the notification detail. */
export const outcomeText = (v: string) =>
  v === "ok" ? "Delivered" : v.startsWith("error:") ? `Failed · ${errorText(v.slice(6))}` : v.startsWith("skipped:level") ? "Skipped" : "Unknown";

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
  useLayoutEffect(measure, deps);
  return { ref, more, measure };
}

export const MoreCue = ({ n }: { n: number }) => (n > 0 ? <p className="dim nb-more" aria-hidden="true">{n} more, scroll</p> : null);

/** The Notifications block of one rule key: a summary, the exceptions, and a picker. `scope` is the word in "Off for this job". */
export function NotifyBlock({ s, host, scope, title = "Notifications", readOnly, reload, onAdd, onOpen }: {
  /** The picker opened. */
  onOpen?: () => void;
  s: HubSource;
  title?: string;
  host: string | null;
  scope: "job" | "source";
  readOnly?: boolean;
  reload: () => Promise<void>;
  onAdd: () => void;
}) {
  const chs = s.channels;
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { ref: list, more, measure } = useScrollCue<HTMLUListElement>([open, filter, chs.length]);
  const picker = useDirty<HTMLDivElement>(open && chs.some((c) => sel.has(c.name) !== c.sends));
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

  // A heading among the job's other sections.
  const Head = scope === "job" ? "h3" : "b";
  if (chs.length === 0)
    return (
      <div className="sec">
        <Head>{title}</Head>
        <p className="empty">No channels yet. <button type="button" className="lnk" onClick={onAdd}>Add a channel</button></p>
      </div>
    );

  const sum = summaryOf(chs);
  const exc = chs.filter((c) => s.exceptions[c.name]);
  const needle = filter.trim().toLowerCase();
  const shown = chs.filter((c) => c.name.toLowerCase().includes(needle));
  const nowOn = (c: HubSource["channels"][number]) => c.sends;

  const reset = async (name: string) => {
    setBusy(true);
    setErr(null);
    try {
      await api.hubSetSource(host, s.source, name, "default");
    } catch (e) {
      setErr(`Could not reset ${name}: ${e}`);
    } finally {
      await reload();
      refocus.current = true;
      setBusy(false);
    }
  };
  const begin = () => {
    setSel(new Set(chs.filter(nowOn).map((c) => c.name)));
    setFilter("");
    setErr(null);
    setOpen(true);
    refocus.current = true;
    onOpen?.();
  };
  // Only changed channels are sent. A box equal to the channel's default sends "default", which stores nothing.
  const save = async () => {
    setBusy(true);
    setErr(null);
    const failed: string[] = [];
    let tried = 0;
    for (const c of chs) {
      const want = sel.has(c.name);
      if (want === c.sends) continue;
      tried++;
      const isDefault = want === (c.default === "all");
      try {
        await api.hubSetSource(host, s.source, c.name, isDefault ? "default" : want ? "on" : "off");
      } catch (e) {
        failed.push(`${c.name}: ${e}`);
      }
    }
    await reload();
    setBusy(false);
    if (failed.length) setErr(["Not saved:", ...failed, ...(failed.length < tried ? ["The other changes are saved."] : [])].join("\n"));
    else {
      refocus.current = true;
      setOpen(false);
    }
  };

  return (
    <div ref={root} className="sec">
      <Head>{title}</Head>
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
                <Sub parts={[`${s.exceptions[c.name] === "off" ? "Off" : "On"} for this ${scope}`]} />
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
          <ul className="pick-list" data-more={more > 0 || undefined} ref={list} onScroll={measure}>
            {shown.map((c) => (
              <li key={c.name}>
                <label className="ck">
                  <input type="checkbox" checked={sel.has(c.name)} disabled={busy}
                    onChange={(e) => setSel((p) => { const n = new Set(p); if (e.target.checked) n.add(c.name); else n.delete(c.name); return n; })} />
                  <span><b>{c.name}</b><span className="dim">{REACH_TEXT[c.default]}</span></span>
                </label>
              </li>
            ))}
          </ul>
          <MoreCue n={more} />
          {shown.length === 0 && <p className="empty">No channel matches {filter.trim()}.</p>}
          {err && <p className="result bad lines" role="alert">{err}</p>}
          <div className="nb-acts end">
            <button type="button" className="btn" data-cancel="form" disabled={busy} onClick={() => { refocus.current = true; setOpen(false); }}>Cancel</button>
            <button type="button" className={scope === "job" ? "btn" : "btn primary"} disabled={readOnly} aria-disabled={busy || undefined} onClick={() => { if (!busy) void save(); }}>{busy ? "Saving…" : "Save"}</button>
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
 * Loads while the machine is online; offline it keeps what it had, read only.
 */
export function JobNotifications({ host, name, from, title = "Notifications", optional, online, onAdd, onOpen }: {
  onOpen?: () => void;
  host: string | null;
  name: string;
  from?: string;
  title?: string;
  optional?: boolean;
  online: boolean;
  onAdd: () => void;
}) {
  const key = `job.${name}${from ? `@${from}` : ""}`;
  const { sources, error, reload } = useChannelData(host, online, from ? key : undefined);
  const s = sources?.find((x) => x.source === key);
  if (!s && (optional || (!error && sources) || !online)) return null;
  if (s && optional && s.channels.length === 0) return null;
  return error && !s ? (
    <div className="sec"><h3>{title}</h3><p className="error">{error}</p><button type="button" className="btn" onClick={() => void reload()}>Try again</button></div>
  ) : !s ? (
    <div className="sec"><h3>{title}</h3><p className="empty">Loading…</p></div>
  ) : (
    <NotifyBlock s={s} host={host} scope="job" title={title} readOnly={!online} reload={reload} onAdd={onAdd} onOpen={onOpen} />
  );
}

/** "Ok 14:02" or "Failed 14:02 · Token rejected (401)" for a delivery or test result. */
export const resultText = (r: { at: string; ok: boolean; error: string | null }) =>
  r.ok ? `Ok ${timeText(r.at)}` : `Failed ${timeText(r.at)} · ${errorText(r.error)}`;
