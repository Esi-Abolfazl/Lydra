// The Jobs view and what the hub views share: the machines a filter covers and their problems (option A of .claude/samples/hub/structure.md).
import { useEffect, useState, type ReactNode } from "react";
import { CmdText } from "./CmdText";
import { CLAIMS_NOTE, ChangeBlock, EditForm, OriginRows, Sub, actError, addedParts, hasClaims, timeoutText } from "./JobChange";
import * as api from "../api";
import { cmdText, envName, dayStrip, hostKey, hostLabel, isStderrLine, jobGroup, lastResultShort, lastRunText, logLineText, machineLine, nextRunText, scheduleShort, scheduleText, timeText, type JobGroup } from "../hub";
import { type HubData } from "../useHub";
import { Callout, Empty, Loading } from "./Views";
import { Stale, useReviewed } from "./JobDecision";
import { JobNotifications } from "./ChannelParts";
import type { AdoptedJob, HubJob, LogTimeFormat, Machine } from "../types";
import { ChevronRightIcon } from "./icons";

/** `undefined` is every machine; `null` is this Mac. */
export type HostFilter = string | null | undefined;

const Code = ({ children }: { children: ReactNode }) => <span className="code">{children}</span>;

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

// ---------------------------------------------------------------- Jobs

const GROUPS: [JobGroup, string][] = [
  ["pending", "Needs approval"],
  ["running", "Running"],
  ["scheduled", "Scheduled"],
  ["off", "Off"],
];

export function Jobs({ d, filter, multi, fmt, onRefresh, onOpenMachines, onAddChannel }: { d: HubData; filter: HostFilter; multi: boolean; fmt: LogTimeFormat; onRefresh: () => void; onOpenMachines: () => void; onAddChannel: (host: string | null) => void }) {
  const hosts = hostsOf(d, filter);
  const rows = hosts.flatMap((m) => (d.jobs[hostKey(m.name)] ?? []).map((job) => ({ m, job })));
  // An unreachable machine already has its own line (HostProblems).
  const errors = hosts.flatMap((m) => {
    const e = d.jobErrors[hostKey(m.name)];
    return e && (m.state === "online" || m.state === "mismatch") ? [`${hostLabel(m.name)}: ${e}`] : [];
  });
  const adopted = filter === undefined || filter === null ? d.adopted?.items ?? [] : [];
  const loaded = hosts.some((m) => d.jobs[hostKey(m.name)]);
  return (
    <>
      <HostProblems d={d} filter={filter} onOpenMachines={onOpenMachines} />
      {errors.map((e) => <Callout key={e} hot>{e}</Callout>)}
      {!loaded && errors.length === 0 && hosts.some((m) => m.state === "online" || m.state === "mismatch") && <Loading label="Loading jobs" />}
      {loaded && rows.length === 0 && adopted.length === 0 && (
        <Empty title={`No jobs${filter === undefined ? "" : ` on ${hostLabel(filter)}`}`}>
          <p className="dim">Agents add them with <Code>job_add</Code>; you approve them here.</p>
        </Empty>
      )}
      {GROUPS.map(([g, title]) => {
        const list = rows.filter((r) => jobGroup(r.job) === g);
        return list.length > 0 && (
          <section key={g} aria-label={title}>
            <h2 className="group-h">{title}</h2>
            <ul className="a-list">
              {list.map(({ m, job }) => <JobRow key={`${hostKey(m.name)}/${job.job.name}`} m={m} j={job} multi={multi && filter === undefined} fmt={fmt} onRefresh={onRefresh} onAddChannel={onAddChannel} />)}
            </ul>
          </section>
        );
      })}
      {adopted.length > 0 && (
        <section aria-label="Adopted from launchd">
          <h2 className="group-h">Adopted from launchd · read only</h2>
          <ul className="a-list">
            {adopted.map((a) => <AdoptedRow key={a.label} a={a} fmt={fmt} onRefresh={onRefresh} />)}
          </ul>
        </section>
      )}
      <OfflineLines d={d} filter={filter} />
    </>
  );
}

const unreachable = (m: Machine) => m.state !== "online" && m.state !== "mismatch";

/** Why owner actions are off on this machine, or null when they work. */
export function ownerBlock(m: Machine): string | null {
  if (unreachable(m)) return `${hostLabel(m.name)} can't be reached, so its jobs are read only.`;
  if (m.state === "mismatch") return `${hostLabel(m.name)} runs another API version, so its jobs are read only here.`;
  if (!m.owner) return `Approving and editing jobs on ${hostLabel(m.name)} needs its owner token. Add the machine again with it.`;
  return null;
}

export function useLog(open: boolean,load: () => Promise<{ lines: string[] }>, key: string) {
  const [log, setLog] = useState<string[] | string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    load().then((r) => live && setLog(r.lines), (e) => live && setLog(String(e)));
    return () => {
      live = false;
    };
  }, [open, key]);
  return log;
}

export function LogBlock({ log, fmt }: { log: string[] | string | null; fmt: LogTimeFormat }) {
  if (log === null) return <p className="empty">Loading the log…</p>;
  if (typeof log === "string") return <p className="error">{log}</p>;
  if (log.length === 0) return <p className="empty">No output yet.</p>;
  return <pre className="log mono">{log.map((l, i) => <span key={i} className={isStderrLine(l) ? "err" : undefined}>{logLineText(l, fmt) + "\n"}</span>)}</pre>;
}

/** Today as a bar: runs that happened, colored by result (dots are manual runs), earlier planned runs with no record in gray, the planned runs still to come, and now. */
function DayStrip({ j }: { j: HubJob }) {
  const { marks, now, dense } = dayStrip(j);
  const pct = (f: number) => `${(f * 100).toFixed(2)}%`;
  const ran = marks.filter((x) => x.kind !== "plan" && x.kind !== "unknown").length;
  const unknown = marks.filter((x) => x.kind === "unknown").length;
  return (
    <div className="strip">
      <div className={`strip-bar${dense ? " dense" : ""}`} role="img" aria-label={`Today: ${ran} run${ran === 1 ? "" : "s"} so far${unknown ? `, ${unknown} earlier with no record` : ""}`}>
        {marks.map((x, i) => <span key={i} className={`${x.manual ? "sm" : "st"} ${x.kind}`} style={{ left: pct(x.at) }} />)}
        <span className="snow" style={{ left: pct(now) }} />
      </div>
      <div className="strip-ax" aria-hidden="true"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
    </div>
  );
}

function JobRow({ m, j, multi, fmt, onRefresh, onAddChannel }: { m: Machine; j: HubJob; multi: boolean; fmt: LogTimeFormat; onRefresh: () => void; onAddChannel: (host: string | null) => void }) {
  const [open, setOpen] = useState(j.job.state === "pending");
  const [busy, setBusy] = useState<api.JobAct | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const g = jobGroup(j);
  const name = j.job.name;
  const log = useLog(open && g !== "pending", () => api.hubJobLog(m.name, name), `${hostKey(m.name)}/${name}/${j.run.lastRunAt}`);
  const block = ownerBlock(m);
  const reviewed = useReviewed(j, open && !editing);
  const shown = reviewed.shown.job;
  const act = async (a: api.JobAct) => {
    setBusy(a);
    setErr(null);
    setDone(null);
    try {
      await api.hubJobAct(m.name, name, a, a === "approve" ? reviewed.shown.specHash : null);
      setConfirm(false);
    } catch (e) {
      const verb = { approve: "approve", enable: "enable", disable: "disable", run: "run", stop: "stop", remove: "remove" }[a];
      setErr(actError(verb, e));
    } finally {
      setBusy(null);
      onRefresh();
    }
  };
  const last = lastRunText(j);
  const result = lastResultShort(j);
  const dot = g === "pending" || g === "running" ? null : !result ? "none" : result.state === "failed" ? "hot" : result.state === "ok" ? "on" : "off";
  const dotLabel = { none: "Not run yet", hot: "Last run failed", on: "Last run ok", off: "Last run stopped" };
  const tag =
    g === "pending" ? <span className="tag warn">Needs approval</span>
    : g === "running" ? <span className="tag run">Running</span>
    : g === "off" ? <span className="tag off">Off</span>
    : null;
  const ch = j.change;
  const line: ReactNode[] =
    ch ? [`${ch.addedBy?.appName ?? "An agent"} asks to change it`, j.job.state === "disabled" ? "stays off after approval" : "approved version keeps running"]
    : g === "pending" ? [...addedParts(j.job.addedBy, j.job.createdBy), "runs only after approval"]
    : g === "running" ? [j.run.lastRunAt && `Started ${timeText(j.run.lastRunAt)}`]
    : [scheduleShort(j.job.schedule), result ? <span className={result.state === "failed" ? "hot" : result.state === "ok" ? "ok" : ""}>{result.text}</span> : "not run yet"];
  const main =
    g === "running" ? <button type="button" className="btn" disabled={!!busy || unreachable(m)} onClick={() => void act("stop")}>{busy === "stop" ? "Stopping…" : "Stop"}</button>
    : g === "scheduled" ? <button type="button" className="btn" disabled={!!busy || m.state === "mismatch" || unreachable(m)} onClick={() => void act("run")}>{busy === "run" ? "Starting…" : "Run now"}</button>
    : g === "off" ? <button type="button" className="btn" disabled={!!busy || !!block} title={block ?? undefined} onClick={() => void act("enable")}>{busy === "enable" ? "Enabling…" : "Enable"}</button>
    : <span />;
  return (
    <li className="a-item" data-open={open || undefined}>
      <div className="h-row">
        <button type="button" className="row-toggle" data-row-id={`job/${hostKey(m.name)}/${name}`} aria-expanded={open} onClick={() => { setOpen(!open); setConfirm(false); setDone(null); }}>
          <span className="h-main">
            <span className="h-title">
              {dot && <span className={`dot ${dot === "none" ? "off" : dot}`} role="img" aria-label={dotLabel[dot]} />}
              <b>{name}</b>
              {tag}
              {ch && <span className="tag warn">Change waiting</span>}
              {multi && <span className="tag host">{hostLabel(m.name)}</span>}
              {g === "scheduled" && j.run.nextRunAt && <span className="t">{nextRunText(j.run.nextRunAt)}</span>}
            </span>
            {!open && <Sub parts={line} />}
          </span>
          <span className="chev" aria-hidden="true"><ChevronRightIcon /></span>
        </button>
        {main}
      </div>
      {err && <p className="error row-err">{err}</p>}
      {done && !err && <p className="result ok row-err" role="status">{done}</p>}
      {editing && (
        <div className="detail" hidden={!open}>
          <EditForm m={m} j={j} onCancel={() => setEditing(false)} onDone={(n) => { reviewed.saved(); setEditing(false); setDone(n); onRefresh(); }} />
        </div>
      )}
      {open && !editing && (
        <div className="detail">
          {reviewed.stale && g === "pending" && <Stale onShow={reviewed.renew} />}
          {ch && <ChangeBlock m={m} j={reviewed.shown.change ? reviewed.shown : j} block={block} stale={reviewed.stale} onShowNew={reviewed.renew} onDone={(n, e) => { setDone(n); setErr(e); onRefresh(); }} />}
          <dl className="kv">
            <dt>Command</dt>
            <dd className="mono cmd"><CmdText text={cmdText(shown.cmd)} /></dd>
            <dt>Working folder</dt>
            <dd className={shown.cwd ? "mono cmd" : ""}>{shown.cwd ? <CmdText text={cmdText([shown.cwd])} /> : "Its own folder in the hub store"}</dd>
            <dt>Schedule</dt>
            <dd>{scheduleText(shown.schedule)}{g === "pending" && shown.schedule.every ? ", first run one period after approval" : ""}</dd>
            {Object.keys(shown.env).length > 0 && <><dt>Environment</dt><dd className="mono cmd"><CmdText text={Object.keys(shown.env).map(envName).join(", ")} /></dd></>}
            <dt>Timeout</dt>
            <dd>{timeoutText(shown.timeoutSecs)}</dd>
            <OriginRows o={shown.addedBy} createdBy={shown.createdBy} changedBy={shown.changedBy} />
            {multi && <><dt>Machine</dt><dd>{hostLabel(m.name)}</dd></>}
            {g !== "pending" && (last || j.run.nextRunAt) && (
              <>
                <dt>Last run</dt>
                <dd className="last-next">
                  <span className={last?.failed ? "hot-text" : last ? "ok-text" : ""}>{last ? last.text.replace(/^last ran /, "") : "Not run yet"}</span>
                  {g === "scheduled" && j.run.nextRunAt && <span>next {timeText(j.run.nextRunAt)}</span>}
                </dd>
              </>
            )}
          </dl>
          {m.name && <JobNotifications host={null} from={m.name} name={name} online onAdd={() => onAddChannel(null)} />}
          {m.owner && <JobNotifications host={m.name} name={name} title={m.name ? `Also from ${m.name}` : undefined} optional={!!m.name} online={m.state === "online"} onAdd={() => onAddChannel(m.name)} />}
          {g !== "pending" && <DayStrip j={j} />}
          {hasClaims(j.job.addedBy) && <p className="dim note">{CLAIMS_NOTE}</p>}
          {g === "pending" && <p className="dim note">{m.name ? `It runs on ${hostLabel(m.name)}, with the files lydrad can reach there.` : "It runs as you, with your files."} Approve only a command you recognize.</p>}
          {g !== "pending" && <LogBlock log={log} fmt={fmt} />}
          {block && <p className="dim note">{block}</p>}
          <div className="detail-actions">
            {confirm ? <span /> : g === "pending" ? (
              <button type="button" className="btn primary" disabled={!!busy || !!block || reviewed.stale || reviewed.saving} onClick={() => void act("approve")}>{busy === "approve" ? "Approving…" : "Approve and enable"}</button>
            ) : g === "off" ? <span /> : (
              <button type="button" className="btn" disabled={!!busy || !!block} onClick={() => void act("disable")}>{busy === "disable" ? "Turning off…" : "Turn off"}</button>
            )}
            {!confirm && (
              <button type="button" className="btn" disabled={!!busy || !!block} title={block ?? undefined} onClick={() => { setEditing(true); setDone(null); }}>Edit</button>
            )}
            <div className="remove">
              {confirm ? (
                <>
                  <p className="note">Remove {name} from {hostLabel(m.name)}? Its log goes too.</p>
                  <div className="actions">
                    <button type="button" className="btn" data-cancel="confirm" onClick={() => setConfirm(false)}>Cancel</button>
                    <button type="button" className="btn danger" disabled={!!busy} onClick={() => void act("remove")}>{busy === "remove" ? "Removing…" : "Remove job"}</button>
                  </div>
                </>
              ) : (
                <button type="button" className="btn danger" disabled={!!block} onClick={() => { setConfirm(true); setDone(null); }}>Remove</button>
              )}
            </div>
          </div>
        </div>
      )}
    </li>
  );
}

function AdoptedRow({ a, fmt, onRefresh }: { a: AdoptedJob; fmt: LogTimeFormat; onRefresh: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const log = useLog(open, () => api.hubAdoptedLog(a.label), `${a.label}/${a.runs}`);
  const running = a.pid != null;
  const act = async (x: "run" | "stop") => {
    setBusy(true);
    setErr(null);
    try {
      await api.hubAdoptedAct(a.label, x);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
      onRefresh();
    }
  };
  const line: ReactNode[] = a.error
    ? [<span className="hot">Could not read this launchd job: {a.error}</span>]
    : [a.schedule, !a.loaded ? <span className="warn">Not loaded in launchd</span> : running ? "running" : "not running", a.lastExit != null && `last exit ${a.lastExit}`];
  return (
    <li className="a-item" data-open={open || undefined}>
      <div className="h-row">
        <button type="button" className="row-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="h-main">
            <span className="h-title"><b>{a.label}</b>{running && <span className="tag run">Running</span>}</span>
            {!open && <Sub parts={line} />}
          </span>
          <span className="chev" aria-hidden="true"><ChevronRightIcon /></span>
        </button>
        {running ? (
          <button type="button" className="btn" disabled={busy} onClick={() => void act("stop")}>{busy ? "Stopping…" : "Stop"}</button>
        ) : (
          <button type="button" className="btn" disabled={busy || !a.loaded || !!a.error} title={!a.loaded ? "Load it with launchctl first" : undefined} onClick={() => void act("run")}>
            {busy ? "Starting…" : "Run now"}
          </button>
        )}
      </div>
      {err && <p className="error row-err">{err}</p>}
      {open && (
        <div className="detail">
          <dl className="kv">
            <dt>Program</dt>
            <dd className="mono">{a.program.join(" ") || "unknown"}</dd>
            <dt>Schedule</dt>
            <dd>{a.schedule ?? "None"}</dd>
            <dt>State</dt>
            <dd>{a.error ? <span className="hot-text">{a.error}</span> : !a.loaded ? "Not loaded in launchd" : [a.state, a.runs != null && `${a.runs} runs`, a.lastExit != null && `last exit ${a.lastExit}`].filter(Boolean).join(" · ")}</dd>
          </dl>
          <LogBlock log={log} fmt={fmt} />
          <p className="dim note">Read only. Lydra does not edit, load or remove this launchd job. A job that launchd keeps alive starts again after Stop.</p>
        </div>
      )}
    </li>
  );
}
