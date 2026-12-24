// What the hub views share: the machines a filter covers, their problems, a job's log and owner block.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as api from "../api";
import { hostKey, hostLabel, isStderrLine, logLineText, machineLine, timeText } from "../hub";
import { type HubData } from "../useHub";
import { Callout } from "./Views";
import type { LogTimeFormat, Machine } from "../types";
import { XIcon } from "./icons";

/** `undefined` is every machine; `null` is this Mac. */
export type HostFilter = string | null | undefined;

/** Registers this Mac's lydrad. Resolves to why it did not start, or null. */
export async function startHub(): Promise<string | null> {
  try {
    const st = await api.hubInstallDaemon();
    const why: Partial<Record<typeof st, string>> = {
      turnedOff: "it is turned off in Login Items",
      translocated: "move Lydra to Applications first",
      notFound: "macOS did not find it in the app. Try again, or reinstall Lydra if it fails again",
      notRegistered: "macOS did not register it",
    };
    return st === "enabled" || st === "starting" ? null : why[st] ?? "macOS did not start it";
  } catch (e) {
    return String(e);
  }
}

/** Why this Mac's lydrad cannot be reached and the one fix that applies, or null while it answers. */
export function useHubFix(d: HubData, onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const local = d.view?.machines.find((m) => m.name === null);
  // A start that failed says nothing about the state the hub is in now.
  useEffect(() => setFailed(null), [d.view?.daemon]);
  if (!d.view || !local || local.state !== "down") return null;
  const install = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    setFailed(await startHub());
    setBusy(false);
    onChanged();
  };
  const fix = (text: string, label?: string, run?: () => void, more?: { hot?: boolean; primary?: boolean }) => ({ text, label, run, busy, starting: false, ...more });
  // Lydra registers the hub itself at each start, and again after an update.
  if (d.view.daemon === "starting") return { ...fix("Starting the background hub… After an update this can take a minute."), starting: true };
  if (failed) return fix(`Could not start the background hub: ${failed}.`, "Try again", () => void install(), { hot: true });
  switch (d.view.daemon) {
    case "notRegistered":
    case "notFound":
      return fix("The background hub is not running. Scripts and agents send notifications and jobs through it.", busy ? "Starting…" : "Start background hub", () => void install(), { primary: true });
    case "turnedOff":
      return fix("lydrad is turned off in Login Items. Turn it on there to get notifications and run jobs.", "Open Login Items", () => void api.openLoginItems());
    case "translocated":
      return fix("Move Lydra to Applications and open it again. lydrad cannot start from a download folder.");
    case "unsupported":
      return fix("lydrad is not running on this Mac. Development builds do not install it.");
    default:
      return fix("lydrad is not running on this Mac. macOS restarts it within a minute.");
  }
}

/** The fix on a view of another place, with the way to This Mac. */
export function HubCallout({ d, onChanged, onOpen }: { d: HubData; onChanged: () => void; onOpen: () => void }) {
  const fix = useHubFix(d, onChanged);
  if (!fix) return null;
  if (fix.starting) return <p className="dim hint" role="status">{fix.text}</p>;
  return (
    <Callout hot={fix.hot} acts={(
      <>
        {fix.run && <button type="button" className={`btn${fix.primary ? " primary" : ""}`} aria-disabled={fix.busy || undefined} onClick={fix.run}>{fix.label}</button>}
        <button type="button" className="btn" onClick={onOpen}>Open This Mac</button>
      </>
    )}>{fix.text}</Callout>
  );
}

/** Hosts the filter covers, in machine order. */
export function hostsOf(d: HubData, filter: HostFilter): Machine[] {
  const all = d.view?.machines ?? [];
  return filter === undefined ? all : all.filter((m) => m.name === filter);
}

const troubled = (d: HubData, filter: HostFilter) => hostsOf(d, filter).filter((m) => m.name !== null && !["online", "mismatch", "checking"].includes(m.state));

/** One callout per covered host that cannot be read now. Offline hosts go under the list instead. */
export function HostProblems({ d, filter, onOpenMachines }: { d: HubData; filter: HostFilter; onOpenMachines: (host: string | null) => void }) {
  return (
    <>
      {troubled(d, filter)
        .filter((m) => m.state !== "offline")
        .map((m) => {
          const hot = m.state === "pin" || m.state === "refused" || m.state === "error";
          return (
            <Callout key={hostKey(m.name)} hot={hot} acts={<button type="button" className="btn" data-row-id={`problem/${hostKey(m.name)}`} onClick={() => onOpenMachines(m.name)}>Open machine</button>}>
              {`${hostLabel(m.name)}: ${machineLine(m).text}`}
            </Callout>
          );
        })}
    </>
  );
}

export function OfflineLines({ d, filter }: { d: HubData; filter: HostFilter }) {
  return (
    <>
      {troubled(d, filter)
        .filter((m) => m.state === "offline")
        .map((m) => {
          const k = hostKey(m.name);
          const at = d.seen[k];
          const upTo = at ? ` Showing what it sent up to ${timeText(new Date(at).toISOString())}.` : "";
          return <p key={k} className="empty">{`${hostLabel(m.name)} is offline.${upTo}`}</p>;
        })}
    </>
  );
}

export const unreachable = (m: Machine) => m.state !== "online" && m.state !== "mismatch";

/** Why owner actions are off on this machine, or null when they work. `seen`: when it was last read. */
export function ownerBlock(m: Machine, seen?: number): string | null {
  if (m.state === "checking") return `Checking ${hostLabel(m.name)}…`;
  if (m.state === "offline") return `${hostLabel(m.name)} is offline.${seen ? ` Last read ${timeText(new Date(seen).toISOString())}.` : ""}`;
  if (unreachable(m)) return `${hostLabel(m.name)} can't be reached, so its jobs are read only.`;
  if (m.state === "mismatch") return `${hostLabel(m.name)} runs another API version, so its jobs are read only here.`;
  if (!m.owner) return `Approving and editing jobs on ${hostLabel(m.name)} needs its owner token. Add the machine again with it.`;
  return null;
}

export interface Log {
  /** Null while loading, a string when the read failed. */
  lines: string[] | string | null;
  retry: () => void;
}

/** A job's log. `live`: the job runs, so it is read again every `every` ms while the window shows. */
export function useLog(open: boolean, load: () => Promise<{ lines: string[] }>, key: string, live = false, every = 2000): Log {
  const [lines, setLines] = useState<Log["lines"]>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!open) return;
    let on = true, busy = false;
    const read = () => {
      if (busy) return;
      busy = true;
      load().then((r) => on && setLines(r.lines), (e) => on && setLines(String(e))).finally(() => (busy = false));
    };
    read();
    const t = live ? setInterval(() => document.visibilityState === "visible" && read(), every) : undefined;
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [open, key, live, tries]);
  return { lines, retry: () => { setLines(null); setTries((n) => n + 1); } };
}

/** Opens at its end, and follows new lines only while it is at the end. */
/** `takeFocus`: the button that asked for the log left, so the log takes the focus when its lines arrive. */
export function LogBlock({ log: { lines, retry }, fmt, takeFocus }: { log: Log; fmt: LogTimeFormat; takeFocus?: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [lines, fmt]);
  const filled = Array.isArray(lines) && lines.length > 0;
  useLayoutEffect(() => {
    if (takeFocus && filled) box.current?.focus();
  }, [takeFocus, filled]);
  if (lines === null) return <p className="empty">Loading the log…</p>;
  if (typeof lines === "string")
    return <><p className="error" role="alert">Could not read the log: {lines}</p><button type="button" className="btn" onClick={retry}>Try again</button></>;
  if (lines.length === 0) return <p className="empty">No output yet.</p>;
  return (
    <pre ref={box} className="log mono" tabIndex={0} aria-label="Log" onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4; }}>
      {lines.map((l, i) => <span key={i} className={isStderrLine(l) ? "err" : undefined}>{logLineText(l, fmt) + "\n"}</span>)}
    </pre>
  );
}

/** A filter that is on, above its list; pressing it removes it. */
export const FilterChip = ({ text, onRemove }: { text: string; onRemove: () => void }) => (
  <button type="button" className="btn filter-chip" aria-label={`Remove filter ${text}`} title="Remove filter" onClick={onRemove}>
    <span dir="auto">{text}</span>
    <XIcon />
  </button>
);
