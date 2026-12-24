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

/** This Mac's lydrad cannot be reached: say why and offer the one fix that applies. */
export function HubCallout({ d, onChanged }: { d: HubData; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const local = d.view?.machines.find((m) => m.name === null);
  if (!d.view || !local || local.state !== "down") return null;
  const install = async () => {
    setBusy(true);
    setFailed(null);
    setFailed(await startHub());
    setBusy(false);
    onChanged();
  };
  // Lydra registers the hub itself at each start, and again after an update.
  if (d.view.daemon === "starting")
    return <p className="dim hint" role="status">Starting the background hub… After an update this can take a minute.</p>;
  if (failed)
    return (
      <Callout hot acts={<button type="button" className="btn" onClick={() => void install()}>Try again</button>}>
        Could not start the background hub: {failed}.
      </Callout>
    );
  switch (d.view.daemon) {
    case "notRegistered":
    case "notFound":
      return (
        <Callout acts={<button type="button" className="btn primary" disabled={busy} onClick={() => void install()}>{busy ? "Starting…" : "Start background hub"}</button>}>
          The background hub is not running. Scripts and agents send notifications and jobs through it.
        </Callout>
      );
    case "turnedOff":
      return (
        <Callout acts={<button type="button" className="btn" onClick={() => void api.openLoginItems()}>Open Login Items</button>}>
          lydrad is turned off in Login Items. Turn it on there to get notifications and run jobs.
        </Callout>
      );
    case "translocated":
      return <Callout>Move Lydra to Applications and open it again. lydrad cannot start from a download folder.</Callout>;
    case "unsupported":
      return <Callout>lydrad is not running on this Mac. Development builds do not install it.</Callout>;
    default:
      return <Callout>lydrad is not running on this Mac. macOS restarts it within a minute.</Callout>;
  }
}

/** Hosts the filter covers, in machine order. */
export function hostsOf(d: HubData, filter: HostFilter): Machine[] {
  const all = d.view?.machines ?? [];
  return filter === undefined ? all : all.filter((m) => m.name === filter);
}

const troubled = (d: HubData, filter: HostFilter) => hostsOf(d, filter).filter((m) => m.name !== null && m.state !== "online" && m.state !== "mismatch");

/** One callout per covered host that cannot be read now. Offline hosts go under the list instead. */
export function HostProblems({ d, filter, onOpenMachines }: { d: HubData; filter: HostFilter; onOpenMachines: () => void }) {
  return (
    <>
      {troubled(d, filter)
        .filter((m) => m.state !== "offline")
        .map((m) => {
          const hot = m.state === "pin" || m.state === "refused" || m.state === "error";
          return (
            <Callout key={hostKey(m.name)} hot={hot} acts={m.state === "pin" || m.state === "refused" ? <button type="button" className="btn" onClick={onOpenMachines}>Open machines</button> : undefined}>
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
