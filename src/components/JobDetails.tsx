// The details of one job: what there is to know, the pinned actions, the edit form and the remove question.
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as api from "../api";
import { cmdText, dayStrip, envName, hostKey, hostLabel, lastResultShort, lastRunText, launchdScheduleText, nextRunText, scheduleText, timeText, timeoutText } from "../hub";
import type { AdoptedJob, HubJob, LogTimeFormat, Machine } from "../types";
import type { HubData } from "../useHub";
import { JobNotifications } from "./ChannelParts";
import { CmdText } from "./CmdText";
import { Claims, Command, Fact, Fold, PlaceLink } from "./Facts";
import { LogBlock, ownerBlock, unreachable, useLog } from "./HubViews";
import { MoreIcon } from "./icons";
import { EditForm } from "./JobChange";
import { ApprovalBody, CLAIMS_NOTE, ChangeBody, Changed, RunOutput, Since, Stale, cap, diffOf, hasClaims, reviewed, useReviewed, whoName } from "./JobDecision";
import { decsOf, jobDecs, jobRows, jobTarget, launchdTarget, rowName, type JobRow } from "./Jobs";
import Menu, { MenuItem } from "./Menu";
import type { DecisionKind, Owned } from "./NeedsDetails";
import { Pane } from "./TwoPane";
import { nudge } from "./motion";
import { useSettled } from "./useSettled";

interface Props {
  /** The row ID. */
  id: string;
  d: HubData;
  fmt: LogTimeFormat;
  multi: boolean;
  /** The owner's decisions. App holds them, so Needs You knows them too. */
  decs: Record<string, Owned>;
  /** What the last decision here did. */
  said?: string;
  onDecide: (target: ReturnType<typeof jobTarget>, kind: DecisionKind, run: () => Promise<unknown>) => void;
  onEditing: (on: boolean) => void;
  /** Something here is open that a fold must not hide. */
  onEngaged: () => void;
  /** Resolves with the first read of the job's machine that started after the save. */
  onSaved: (text: string) => unknown;
  onChoose: () => void;
  /** Runs `then`, after the question when a draft would be lost. */
  leave: (then: () => void) => void;
  onOpenMachines: () => void;
  onAddChannel: (host: string | null) => void;
  onNotifications: (host: string | null, name: string) => void;
}

/** A button of the pinned bar. `wait` keeps the focus on one that cannot act for now. */
const bar = (key: string, label: string, onClick: () => void, cls = "aside", off = false, wait = false, more?: Record<string, unknown>) => (
  <button key={key} type="button" className={`btn ${cls}`} disabled={off} aria-disabled={wait || undefined} data-busy={(wait && label.endsWith("…")) || undefined} onClick={() => { if (!wait) onClick(); }} {...more}>{label}</button>
);

/** A button in the text whose meaning changes with the run: a press meant for the one before is ignored. */
function Guarded({ state, label, off, wait, onPress }: { state: string; label: string; off?: boolean; wait?: boolean; onPress: () => void }) {
  const settled = useSettled(state);
  return <button type="button" className="btn" disabled={off} aria-disabled={wait || undefined} data-busy={(wait && label.endsWith("…")) || undefined} onClick={(e) => { if (!wait && settled(e)) onPress(); }}>{label}</button>;
}

/** Today as a bar: runs that happened, colored by result (dots are manual runs), earlier planned runs with no record in gray, the planned runs still to come, and now. */
function DayStrip({ j }: { j: HubJob }) {
  const { marks, now, dense } = dayStrip(j);
  const pct = (f: number) => `${(f * 100).toFixed(2)}%`;
  const ran = marks.filter((x) => x.kind !== "plan" && x.kind !== "unknown").length;
  const unknown = marks.filter((x) => x.kind === "unknown").length;
  const failed = marks.filter((x) => x.kind === "failed").length;
  return (
    <section aria-label="Today">
      <h3>Today</h3>
      <div className="strip">
        <div className={`strip-bar${dense ? " dense" : ""}`} role="img" aria-label={`Today: ${ran} run${ran === 1 ? "" : "s"} so far${failed ? `, ${failed} failed` : ""}${unknown ? `, ${unknown} earlier with no record` : ""}`}>
          {marks.map((x, i) => <span key={i} className={`${x.manual ? "sm" : "st"} ${x.kind}`} style={{ left: pct(x.at) }} />)}
          <span className="snow" style={{ left: pct(now) }} />
        </div>
        <div className="strip-ax" aria-hidden="true"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
      </div>
      {/* The count in words, only when a color in the strip says something went wrong. The strip's name has it already. */}
      {failed > 0 && <p className="dim small" aria-hidden="true">{ran} run{ran === 1 ? "" : "s"}, {failed} failed</p>}
    </section>
  );
}

const errorsOf = (mine: Owned[]) => mine.flatMap((x) => (x.error ? [<p key={x.error} className="hot-text" role="alert">{x.error}</p>] : []));
const noteOf = (parts: ReactNode[]) => (parts.some(Boolean) ? <>{parts}</> : undefined);

function HubDetails({ row, m, j, d, fmt, multi, decs, said, onDecide, onEditing, onEngaged, onSaved, leave, onOpenMachines, onAddChannel, onNotifications, gone }: Props & { row: JobRow; m: Machine; j: HubJob; gone: boolean }) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [menu, setMenu] = useState(false);
  /** An approved job's claims stay folded until asked for. */
  const [claims, setClaims] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const r = useReviewed(j);
  const wasEditing = useRef(false);
  useEffect(() => {
    onEditing(editing);
    // The form starts in its first field, whatever opened it: a button, the menu or a question. Closing returns to the heading.
    if (editing) document.querySelector<HTMLElement>(".pane-details form input:checked")?.focus();
    else if (wasEditing.current) document.querySelector<HTMLElement>(".pane-details .pane-scroll")?.focus();
    wasEditing.current = editing;
    return () => onEditing(false);
  }, [editing]);
  // Cancel and Escape give the focus back to what asked.
  const asked = useRef(false);
  useEffect(() => {
    if (confirm) asked.current = true;
    else if (asked.current) {
      asked.current = false;
      document.querySelector<HTMLElement>(".pane-details [data-remove]")?.focus();
    }
  }, [confirm]);

  const name = j.job.name;
  const k = hostKey(m.name);
  const mine = decsOf(decs, row);
  const busy = mine.find((x) => x.state === "busy")?.kind;
  const ran = decs[jobTarget("run", m.name, name).id];
  const starting = !j.running && !!ran && ran.kind === "run" && ran.state !== "failed" && j.run.lastRunAt === ran.from;
  const block = ownerBlock(m, d.seen[k]);
  const away = unreachable(m) || m.state === "mismatch";
  const pending = r.shown.job.state === "pending";
  const change = pending ? null : r.shown.change;
  const off = j.job.state === "disabled";
  const failed = j.job.state === "enabled" && !j.running && !!lastRunText(j)?.failed;
  const spec = r.shown.job;

  const decide = (kind: DecisionKind, run: () => Promise<unknown>) => onDecide(jobTarget(kind, m.name, name), kind, run);
  const jobAct = (act: api.JobAct, specHash?: string | null) => decide(act, () => specHash === undefined ? api.hubJobAct(m.name, name, act) : api.hubJobAct(m.name, name, act, specHash));
  const changeAct = (act: "approve" | "dismiss") => decide(act === "approve" ? "approveChange" : "dismiss", () => api.hubChangeAct(m.name, name, act, change!.hash));
  const edit = () => leave(() => { onEngaged(); setEditing(true); nudge(1, ".pane-details"); });
  const closeEdit = () => { setEditing(false); nudge(-1, ".pane-details"); };
  const ask = () => { onEngaged(); setConfirm(true); };

  if (editing)
    return <EditForm m={m} j={j} gone={gone} onCancel={closeEdit} onDone={(text, saved) => { r.saved(saved, onSaved(text)); closeEdit(); }} />;

  const runLabel = j.running ? (busy === "stop" ? "Stopping…" : "Stop") : off ? (busy === "enable" ? "Enabling…" : "Enable") : starting || busy === "run" ? "Starting…" : failed ? "Run again" : "Run now";
  const runPress = () => jobAct(j.running ? "stop" : off ? "enable" : "run");
  // Enabling a job needs the owner; running and stopping it do not.
  const runOff = away || (off && !!block);
  const runState = `${j.running}/${starting}/${j.job.state}/${failed}`;
  const owner = !!block;
  const addOwner = block && m.state === "online" && !m.owner;
  const disable = !off && !pending && bar("off", busy === "disable" ? "Disabling…" : "Disable", () => jobAct("disable"), "aside", owner, !!busy);
  const editBtn = bar("edit", "Edit", edit, "aside", owner, !!busy || r.saving);

  const open = addOwner ? bar("machines", "Open machine", onOpenMachines, "primary") : null;
  const lines = change ? diffOf(spec, change.job) : [];
  const actions = confirm ? (
    <>
      {/* A remove that runs cannot be cancelled. */}
      {bar("cancel", "Cancel", () => setConfirm(false), "aside", busy === "remove", false, { "data-cancel": "confirm", autoFocus: true })}
      {bar("confirm", busy === "remove" ? "Removing…" : "Remove job", () => jobAct("remove"), "danger", away, !!busy)}
    </>
  ) : pending ? (
    <>
      {open ?? bar("approve", busy === "approve" ? "Approving…" : "Approve and enable", () => jobAct("approve", r.shown.specHash), "primary", owner, !!busy || r.stale || r.saving)}
      {!addOwner && editBtn}
    </>
  ) : change ? (
    <>
      {open ?? (
        <>
          {bar("dismiss", busy === "dismiss" ? "Dismissing…" : "Dismiss", () => changeAct("dismiss"), lines.length ? "aside" : "primary", owner, !!busy || r.stale || r.saving)}
          {lines.length > 0 && bar("approve-change", busy === "approveChange" ? "Approving…" : "Approve change", () => changeAct("approve"), "primary", owner, !!busy || r.stale || r.saving)}
          <button key="more" ref={more} type="button" className="icon-btn" aria-label="More actions" title="More actions" aria-haspopup="menu" aria-expanded={menu} disabled={owner}
            onClick={() => setMenu(!menu)}><MoreIcon /></button>
          {menu && (
            <Menu anchor={more} label="More actions" onClose={(back) => { setMenu(false); if (back) more.current?.focus(); }}>
              {!off && <MenuItem text="Disable" disabled={!!busy || r.saving} onPick={() => { setMenu(false); more.current?.focus(); jobAct("disable"); }} />}
              {/* The button takes the focus first: the menu item leaves, and the focus would go to the page. */}
              <MenuItem text="Edit" disabled={r.saving} onPick={() => { setMenu(false); more.current?.focus(); edit(); }} />
            </Menu>
          )}
        </>
      )}
    </>
  ) : (
    <>
      {bar("run", runLabel, runPress, "primary", runOff, !!busy || starting)}
      {disable}
      {editBtn}
    </>
  );

  const result = lastResultShort(j);
  const next = j.job.state === "enabled" && j.run.nextRunAt ? ` · next ${nextRunText(j.run.nextRunAt)}` : "";
  const status = busy === "disable" ? "Disabling…"
    : j.running ? `Running since ${timeText(j.run.lastRunAt)}`
    : starting ? "Starting…"
    : failed ? `${lastRunText(j)!.text.replace(/^Last run failed/, "Failed")}${next}`
    : off ? `Disabled${result ? ` · last run ${result.text}` : ""}`
    : `${result ? `Last run ${result.text}` : "Not run yet"}${next}`;
  const env = Object.keys(spec.env);
  const folder = spec.cwd ? <CmdText text={cmdText([spec.cwd])} /> : "Its own folder";
  const channels = (
    <div className="job-channels">
      {m.name && <JobNotifications d={d} host={null} from={m.name} name={name} online onOpen={onEngaged} onAdd={() => onAddChannel(null)} />}
      {m.owner && <JobNotifications d={d} host={m.name} name={name} title={m.name ? `Also from ${m.name}` : undefined} optional={!!m.name} online={m.state === "online"} onOpen={onEngaged} onAdd={() => onAddChannel(m.name)} />}
    </div>
  );

  return (
    <Pane arm={`${runState}/${pending || change ? r.shown.specHash : ""}/${change?.hash ?? ""}/${confirm}`}
      version={pending || change ? reviewed(r.shown) : ""}
      note={noteOf([
        r.stale && (pending || change) && <Stale key="stale" onShow={(b) => { b.closest(".pane-details")?.querySelector<HTMLElement>(".pane-scroll")?.focus(); r.renew(); }} />,
        r.since.length > 0 && <Changed key={`changed ${reviewed(r.shown)}`} lines={r.since} />,
        ...errorsOf(mine),
        confirm && <p key="ask">Remove {name} from {hostLabel(m.name)}? Its log goes too.</p>,
        said && !confirm && <p key="said" className="result ok">{said}</p>,
      ])}
      action={actions}>
      <div className="details">
        {block && <p className="warn-text">{block}</p>}
        {r.since.length > 0 && <Since key={reviewed(r.shown)} lines={r.since} />}
        {pending ? <ApprovalBody m={m} spec={spec} /> : (
          <>
            {change && (
              <>
                <ChangeBody m={m} job={spec} change={change} />
                <div className="status-line">
                  <p className={failed ? "hot-text" : ""}>{status}</p>
                  <Guarded state={runState} label={runLabel} off={runOff} wait={!!busy || starting} onPress={runPress} />
                </div>
              </>
            )}
            {!change && <p className={failed ? "hot-text" : ""}>{status}</p>}
            <DayStrip j={j} />
            {failed ? <RunOutput key={j.run.lastRunAt} d={d} m={m} j={j} fmt={fmt} whole /> : <JobOutput m={m} j={j} fmt={fmt} />}
            <Command text={cmdText(spec.cmd)} fold={!change} />
            <div className="box facts">
              <Fact name="Schedule">{scheduleText(spec.schedule)}</Fact>
              <Fact name="Working folder" mono={!!spec.cwd}>{folder}</Fact>
              <Fact name="Timeout">{timeoutText(spec.timeoutSecs)}</Fact>
              {env.length > 0 && (
                <Fact name={`Environment (${env.length})`} mono>
                  {change ? <CmdText text={env.map(envName).join(", ")} /> : <Fold lines={2} all={`Show all ${env.length}`}><CmdText text={env.map(envName).join(", ")} /></Fold>}
                </Fact>
              )}
              {multi && <Fact name="Machine">{hostLabel(m.name)}</Fact>}
            </div>
          </>
        )}
        {/* One place for both orders: an open picker keeps its ticks through Approve. */}
        {channels}
        {!pending && (
          <>
            <PlaceLink onClick={() => onNotifications(m.name, name)}>Show notifications</PlaceLink>
            <div className="box facts">
              <Fact name="Added by">{cap(whoName(spec.addedBy, spec.createdBy))}</Fact>
              {spec.changedBy && <Fact name="Last changed by">{cap(whoName(spec.changedBy, "agent"))}</Fact>}
            </div>
            {hasClaims(spec.addedBy) && (
              <>
                <button type="button" className="show-in" aria-expanded={claims} onClick={() => { onEngaged(); setClaims(!claims); }}>{claims ? "Hide" : "Show"} what the agent reported</button>
                {claims && (
                  <>
                    <div className="box facts"><Claims o={spec.addedBy} /></div>
                    <p className="dim small">{CLAIMS_NOTE}</p>
                  </>
                )}
              </>
            )}
          </>
        )}
        {!addOwner && (
          <section className="apart" aria-label="Remove">
            <button type="button" className="btn danger" data-remove disabled={owner} aria-disabled={!!busy || r.saving || confirm || undefined}
              onClick={(e) => { if (e.detail <= 1 && !busy && !r.saving) ask(); }}>Remove job…</button>
          </section>
        )}
      </div>
    </Pane>
  );
}

function JobOutput({ m, j, fmt }: { m: Machine; j: HubJob; fmt: LogTimeFormat }) {
  // A job that never ran has no log to read, so no block waits for one.
  const ran = !!j.run.lastRunAt || j.running;
  const log = useLog(ran, () => api.hubJobLog(m.name, j.job.name), `${hostKey(m.name)}/${j.job.name}/${j.run.lastRunAt}/${j.running}`, j.running);
  return (
    <section aria-label="Output">
      <h3>Output</h3>
      {ran ? <LogBlock log={log} fmt={fmt} /> : <p className="empty">No output yet.</p>}
    </section>
  );
}

function LaunchdDetails({ row, a, fmt, decs, onDecide }: Props & { row: JobRow; a: AdoptedJob }) {
  const running = a.pid != null;
  const mine = decsOf(decs, row);
  const busy = mine.some((x) => x.state === "busy");
  const log = useLog(true, () => api.hubAdoptedLog(a.label), `${a.label}/${a.runs}/${running}`, running, 5000);
  const act = running ? "stop" : "run";
  const cant = !running && (!a.loaded || !!a.error);
  return (
    <Pane arm={`${running}`} note={noteOf(errorsOf(mine))}
      action={bar("run", running ? (busy ? "Stopping…" : "Stop") : busy ? "Starting…" : "Run now", () => onDecide(launchdTarget(a.label), act, () => api.hubAdoptedAct(a.label, act)), "primary", cant, busy)}>
      <div className="details">
        {a.error ? <p className="hot-text">Could not read this launchd job: {a.error}</p>
          : <p className={a.loaded ? "" : "warn-text"}>{!a.loaded ? "launchd hasn't loaded this job. Load it with launchctl, then start it here." : [running ? "Running" : "Not running", a.runs != null && `${a.runs} runs`, a.lastExit != null && `last exit\u00a0${a.lastExit}`].filter(Boolean).join(" · ")}</p>}
        <section aria-label="Output">
          <h3>Output</h3>
          <LogBlock log={log} fmt={fmt} />
        </section>
        {a.program.length > 0 && <Command text={cmdText(a.program)} fold />}
        <div className="box facts">
          <Fact name="Schedule">{a.schedule ? launchdScheduleText(a.schedule) : "None"}</Fact>
        </div>
        <p className="dim small">Lydra doesn't edit, load or remove this launchd job. A job that launchd keeps alive starts again after Stop.</p>
      </div>
    </Pane>
  );
}

export default function JobDetails(p: Props) {
  const row = jobRows(p.d, undefined).find((x) => x.id === p.id);
  // A job removed elsewhere while its form is open: the draft stays until the owner leaves it.
  const last = useRef(row);
  const editing = useRef(false);
  const onEditing = (on: boolean) => { editing.current = on; p.onEditing(on); };
  if (row) last.current = row;
  const shown = row ?? (editing.current ? last.current : undefined);
  if (!shown) {
    const mine = p.id.startsWith("job/") ? jobDecs(p.decs, p.id.split("/")[1] === "." ? null : p.id.split("/")[1], rowName(p.id)) : p.decs[p.id] ? [p.decs[p.id]] : [];
    // Its own removal is about to move on.
    if (mine.some((x) => x.kind === "remove" && x.state !== "failed")) return null;
    return (
      <Pane arm="" note={noteOf(errorsOf(mine))}>
        <div className="details">
          {p.id.startsWith("launchd/") ? (
            <>
              <p role="status">This launchd job is no longer in Jobs.</p>
              <div><button type="button" className="btn" onClick={p.onChoose}>Choose launchd jobs…</button></div>
            </>
          ) : <p role="status">This job no longer exists.</p>}
        </div>
      </Pane>
    );
  }
  return shown.a ? <LaunchdDetails {...p} row={shown} a={shown.a} /> : <HubDetails {...p} onEditing={onEditing} row={shown} m={shown.m} j={shown.j} gone={!row} />;
}
