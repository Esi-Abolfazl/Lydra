// The Jobs list: hub jobs by state, then launchd jobs, as a grid with one Tab stop.
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type MouseEvent } from "react";
import { claimText, hostKey, hostLabel, jobGroup, lastResultShort, lastRunText, launchdScheduleText, nextRunText, scheduleShort, timeText, type JobGroup } from "../hub";
import type { AdoptedJob, HubJob, Machine } from "../types";
import type { HubData } from "../useHub";
import { HostProblems, OfflineLines, FilterChip, hostsOf, unreachable, type HostFilter } from "./HubViews";
import { ChevronRightIcon, MoreIcon } from "./icons";
import Menu, { MenuItem } from "./Menu";
import type { DecisionKind, Owned } from "./NeedsDetails";
import { useRowSlides } from "./motion";
import { useRoving } from "./useRoving";
import { useSettled } from "./useSettled";
import { Callout, Loading } from "./Views";

export type Group = JobGroup | "launchd";
/** `id` is the row ID: `job/<hostKey>/<name>` or `launchd/<label>`. */
export type JobRow = { id: string; group: Group } & ({ m: Machine; j: HubJob; a?: undefined } | { a: AdoptedJob; m?: undefined; j?: undefined });

const GROUPS: [Group, string][] = [["pending", "Needs approval"], ["running", "Running"], ["scheduled", "Scheduled"], ["off", "Off"], ["launchd", "launchd"]];

/** The rows a filter shows, in the order of the list. */
export function jobRows(d: HubData, filter: HostFilter): JobRow[] {
  const hub: JobRow[] = hostsOf(d, filter).flatMap((m) =>
    (d.jobs[hostKey(m.name)] ?? []).map((j) => ({ id: `job/${hostKey(m.name)}/${j.job.name}`, group: jobGroup(j), m, j })));
  const adopted: JobRow[] = filter === undefined || filter === null
    ? (d.adopted?.items ?? []).map((a) => ({ id: `launchd/${a.label}`, group: "launchd", a })) : [];
  return GROUPS.flatMap(([g]) => [...hub, ...adopted].filter((r) => r.group === g));
}

export const rowName = (id: string) => id.slice(id.indexOf("/", id.startsWith("job/") ? 4 : 0) + 1);

/** Where a decision is kept: approve, change and run share their ID with the Needs You item. */
const TYPE: Partial<Record<DecisionKind, string>> = { approve: "approval", approveChange: "change", dismiss: "change", run: "job" };
export const jobTarget = (kind: DecisionKind, host: string | null, name: string) => {
  const type = TYPE[kind] ?? "act";
  return { id: `${type}/${hostKey(host)}/${name}`, type, host, name };
};
export const launchdTarget = (label: string) => ({ id: `launchd/${label}`, type: "launchd", host: null, name: label });

/** What kind of thing a decision ID is about. A job named "sync" or "hub" is not the sync or the hub. */
export const subjectOf = (id: string) => {
  const type = id.split("/")[0];
  return ["approval", "change", "job", "act"].includes(type) ? "job" : type;
};

/** The decisions about one hub job. */
export const jobDecs = <T extends Owned>(decs: Record<string, T>, host: string | null, name: string): T[] =>
  Object.entries(decs).filter(([id, d]) => subjectOf(id) === "job" && d.host === host && d.name === name).map(([, d]) => d);

/** The decisions about one row. */
export const decsOf = (decs: Record<string, Owned>, r: JobRow) => (r.a ? (decs[r.id] ? [decs[r.id]] : []) : jobDecs(decs, r.m.name, r.j.job.name));

/** Stop on a running row. A row that moved puts it where something else was: a press is ignored for a moment. */
function StopButton({ busy, name, onPress }: { busy: boolean; name: string; onPress: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  // Where it stands, whatever moved it: a row, a callout or a failed line. A row's slide is a transform and counts as neither.
  const [at, setAt] = useState(0);
  // A window resize moves it without a render of the list.
  const [, measure] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  useLayoutEffect(() => {
    let y = 0;
    for (let e: HTMLElement | null = ref.current; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop;
    setAt(y);
  });
  const settled = useSettled(String(at));
  return (
    <button ref={ref} type="button" className="btn" tabIndex={-1} aria-disabled={busy || undefined} aria-label={`${busy ? "Stopping…" : "Stop"}, ${name}`}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (!settled(e) || busy) return;
        // The button leaves with the run: a key press keeps the focus on its row.
        if (e.detail === 0) e.currentTarget.closest<HTMLElement>("[data-row]")?.focus();
        onPress();
      }}>{busy ? "Stopping…" : "Stop"}</button>
  );
}

const VERB: Partial<Record<DecisionKind, string>> = { approve: "approve", approveChange: "approve the change", dismiss: "dismiss the change", run: "run", stop: "stop", enable: "enable", disable: "turn off", remove: "remove" };

/** Name, dot, the second line and the next run of a row. */
function texts(r: JobRow, machine: string | null) {
  if (r.a) {
    const a = r.a;
    const state = a.error ? <span className="hot-text">Could not read</span> : !a.loaded ? <span className="warn-text">Not loaded</span> : a.pid != null ? "Running" : "Not running";
    return { name: claimText(a.label), dot: a.error ? "hot" : a.pid != null ? "run" : "none", label: a.error ? "Unreadable" : a.pid != null ? "Running" : "Not running", sub: [a.schedule && launchdScheduleText(a.schedule), state, a.lastExit != null && `last exit ${a.lastExit}`], next: "" };
  }
  const { j } = r;
  const result = lastResultShort(j);
  const failed = !!lastRunText(j)?.failed;
  const change = j.change && <span className="tag warn">Change waiting</span>;
  const last = result ? <span className={result.state === "failed" ? "hot-text" : ""}>{result.text}</span> : "not run yet";
  const who = j.job.addedBy?.appName;
  const [dot, label] = r.group === "pending" ? ["warn", "Needs approval"] : r.group === "running" ? ["run", "Running"] : r.group === "off" ? ["off", "Off"]
    : failed ? ["hot", "Last run failed"] : result?.state === "ok" ? ["done", "Last run ok"] : ["none", result ? "Last run stopped" : "Not run yet"];
  const sub = r.group === "pending" ? [who ? `Added by ${claimText(who)}` : "Added by an agent", "runs only after approval"]
    : r.group === "running" ? [j.run.lastRunAt && `Started ${timeText(j.run.lastRunAt)}`, change]
    : r.group === "off" ? ["Off", change, j.change ? "stays off after approval" : last]
    : [scheduleShort(j.job.schedule), last, change];
  return { name: j.job.name, dot, label, sub: [...sub, machine], next: r.group === "scheduled" && j.run.nextRunAt ? nextRunText(j.run.nextRunAt) : "" };
}

interface ListProps {
  d: HubData;
  filter: HostFilter;
  selected: string | null;
  decs: Record<string, Owned & { error?: string }>;
  /** The row whose details show: they announce its errors. */
  shown: string | null;
  onSelect: (id: string) => void;
  onShow: (id: string, focus: boolean) => void;
  onStop: (r: JobRow) => void;
  onHost: (h: HostFilter) => void;
  onRetry: () => void;
  onOpenMachines: () => void;
}

export function Jobs({ d, filter, selected, decs, shown, onSelect, onShow, onStop, onHost, onRetry, onOpenMachines }: ListProps) {
  const roving = useRoving<HTMLDivElement>();
  const rows = jobRows(d, filter);
  const hosts = hostsOf(d, filter);
  const several = (d.view?.machines.length ?? 0) > 1 && filter === undefined;
  const read = !!d.view && hosts.every((m) => unreachable(m) || !!d.jobs[hostKey(m.name)] || !!d.jobErrors[hostKey(m.name)]);
  const keys = rows.map((r) => `${r.id} ${r.group}${r.j?.change ? " change" : ""}`);
  useRowSlides(roving.ref, keys.join("\n"), read);
  // An unreachable machine already has its own line (HostProblems, OfflineLines).
  const errors = hosts.flatMap((m) => {
    const e = d.jobErrors[hostKey(m.name)];
    return e && !unreachable(m) ? [`${hostLabel(m.name)}: ${e}`] : [];
  });
  if (d.adoptedError && !filter) errors.push(`Could not read launchd jobs: ${d.adoptedError}`);
  return (
    <>
      {filter !== undefined && <div className="chips"><FilterChip text={hostLabel(filter)} onRemove={() => onHost(undefined)} /></div>}
      <HostProblems d={d} filter={filter} onOpenMachines={onOpenMachines} />
      {errors.map((e) => <Callout key={e} hot acts={<button type="button" className="btn" onClick={onRetry}>Try again</button>}>{e}</Callout>)}
      {!read && rows.length === 0 && !d.error && <Loading label="Loading jobs" rows={4} />}
      {read && rows.length === 0 && filter !== undefined && (
        <div className="empty-state">
          <p className="title" tabIndex={-1}>No jobs on {hostLabel(filter)}</p>
          <button type="button" className="btn" onClick={() => onHost(undefined)}>Show all machines</button>
        </div>
      )}
      <div role="grid" className="needs-grid" aria-label="Jobs" ref={roving.ref} onFocus={roving.onFocus} onKeyDown={roving.onGridKeyDown}>
        {rows.flatMap((r, i) => {
          const t = texts(r, several && r.m ? r.m.name : null);
          const on = selected === r.id;
          const mine = decsOf(decs, r);
          const failed = mine.find((x) => x.error);
          const stopping = mine.some((x) => x.kind === "stop" && x.state === "busy");
          const running = r.a ? r.a.pid != null : r.j.running;
          const away = !!r.m && (unreachable(r.m) || r.m.state === "mismatch");
          const row = (
            <div key={r.id} role="row" className="lrow need job" data-row data-row-id={r.id} data-slide={r.id} tabIndex={-1}
              aria-selected={on} aria-current={on || undefined}
              onFocus={(e) => e.target === e.currentTarget && onSelect(r.id)}
              onClick={() => onShow(r.id, false)}
              onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); onShow(r.id, true); } }}>
              <span role="gridcell" className="need-cell">
                <span className={`dot ${t.dot}`} role="img" aria-label={t.label} />
                <span className="lrow-main">
                  <span className="job-top"><b>{t.name}</b>{t.next && <span className="job-next">{t.next}</span>}</span>
                  <span className="a-sub">{t.sub.filter(Boolean).map((p, k) => <span key={k}>{p}</span>)}</span>
                  {failed && (
                    <span className="lrow-sub hot-text" role={shown === r.id ? undefined : "alert"}>Could not {VERB[failed.kind]}{shown !== r.id && `. ${failed.why}`}</span>
                  )}
                </span>
              </span>
              {running && !away ? (
                <span role="gridcell"><StopButton busy={stopping} name={t.name} onPress={() => onStop(r)} /></span>
              ) : (
                <span className="need-go" aria-hidden="true"><ChevronRightIcon /></span>
              )}
            </div>
          );
          if (rows[i - 1]?.group === r.group) return [row];
          const title = GROUPS.find(([g]) => g === r.group)![1];
          return [<div key={r.group} role="row" data-slide={r.group}><h2 role="columnheader" className="group-h">{title}</h2></div>, row];
        })}
      </div>
      <OfflineLines d={d} filter={filter} />
    </>
  );
}

/** The toolbar's ⋯: the machine filter and the launchd sheet. */
export function JobsTools({ machines, host, onHost, onChoose }: { machines: Machine[]; host: HostFilter; onHost: (h: HostFilter) => void; onChoose: () => void }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  const item = (text: string, act: () => void, checked?: boolean) => <MenuItem key={text} text={text} checked={checked} onPick={() => { close(true); act(); }} />;
  return (
    <>
      <button ref={btn} type="button" className="icon-btn" data-jobs-menu aria-label="More actions" title="More actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreIcon />
      </button>
      {open && (
        <Menu anchor={btn} onClose={close} label="More actions" className="more-menu">
          {machines.length > 1 && (
            <>
              {item("All machines", () => onHost(undefined), host === undefined)}
              {machines.map((m) => item(hostLabel(m.name), () => onHost(m.name), host === m.name))}
              <div className="mm-sep" role="separator" />
            </>
          )}
          {item("Choose launchd jobs…", onChoose)}
        </Menu>
      )}
    </>
  );
}
