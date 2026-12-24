// The details of one Needs You item: what there is to know, and the pinned action.
import { Fragment, useState, type ReactNode } from "react";
import * as api from "../api";
import { claimText, cmdText, envName, hostKey, hostLabel, lastRunText, machineLine, scheduleText, timeText } from "../hub";
import { shownName } from "../format";
import { latest, type NeedsItem } from "../needsYou";
import type { AccountStatus, HubJob, LogTimeFormat, Machine, Origin, StatusPayload } from "../types";
import type { HubData } from "../useHub";
import { OpenButton, SIGN_IN_NOTE } from "./Accounts";
import { errorText } from "./ChannelParts";
import { LogBlock, ownerBlock, useLog } from "./HubViews";
import { CmdText } from "./CmdText";
import { ChevronRightIcon } from "./icons";
import { CLAIMS_NOTE, DiffList, NO_DIFF, cap, diffOf, hasClaims, timeoutText, whoName } from "./JobChange";
import { Stale, useReviewed } from "./JobDecision";
import type { RowAct } from "./NeedsYou";
import { placeLabel } from "./Frame";
import { Pane } from "./TwoPane";

/** The details' heading. A sentence that can run long stays in the body. */
export function headOf(i: NeedsItem): string {
  if (i.type === "channel" || i.type === "machine") return i.type === "machine" ? hostLabel(i.host) : i.name;
  if (i.type === "file") return "Accounts file";
  if (i.type === "task") return "Scheduled task";
  if (i.type === "sync") return "Sync failed";
  if (i.type === "change") return `Change to ${i.name}`;
  if (i.type === "job") return i.name;
  return i.text;
}

export interface DetailProps {
  item: NeedsItem;
  d: HubData;
  status: StatusPayload | null;
  fmt: LogTimeFormat;
  /** Start, Open Login Items, Run again or Sync now: the row's button too. */
  act: RowAct | null;
  /** The owner's action on this item: what runs, or why it failed. App holds it. */
  dec?: Decision;
  opening: ReadonlySet<string>;
  openErrors: Record<string, string>;
  otherRunning: (id: string) => boolean;
  onOpen: (id: string) => void;
  /** Goes to the item in its place. */
  onShow: () => void;
  onMachines: () => void;
  onDecide: (kind: DecisionKind, run: () => Promise<unknown>) => void;
}

export type DecisionKind = "approve" | "approveChange" | "dismiss" | "run" | "start" | "sync";
export interface Decision {
  kind: DecisionKind;
  state: "busy" | "done" | "failed";
  error?: string;
}

/** `busy` keeps the focus on a button that cannot act for now. */
const primary = (label: string, onClick: () => void, off = false, busy = false) => (
  <button type="button" className="btn primary" disabled={off} aria-disabled={busy || undefined} onClick={() => { if (!busy) onClick(); }}>{label}</button>
);

const Fact = ({ name, children, mono }: { name: string; children: ReactNode; mono?: boolean }) => (
  <div className="fact">
    <span className="fact-name">{name}</span>
    <span className={`fact-value${mono ? " mono" : ""}`}><span>{children}</span></span>
  </div>
);

const Command = ({ cmd }: { cmd: string[] }) => (
  <section aria-label="Command">
    <h3>Command</h3>
    <div className="box"><p className="mono cmd"><CmdText text={cmdText(cmd)} /></p></div>
  </section>
);

/** The item's late messages, above the pinned bar. Null when there is none. */
function noteOf(error: string | undefined, stale?: (button: HTMLElement) => void) {
  if (!error && !stale) return null;
  return (
    <>
      {stale && <Stale onShow={stale} />}
      {error && <p className="hot-text" role="alert">{error}</p>}
    </>
  );
}

/** Takes the new version; the button leaves, so the focus goes to the details. */
const showNew = (renew: () => void) => (button: HTMLElement) => {
  button.closest(".pane-details")?.querySelector<HTMLElement>(".pane-scroll")?.focus();
  renew();
};

function ShowIn({ item, onShow }: { item: NeedsItem; onShow: () => void }) {
  return (
    <button type="button" className="show-in" onClick={onShow}>
      Show in {placeLabel(item.place)}
      <ChevronRightIcon />
    </button>
  );
}

function Claims({ o }: { o: Origin | null | undefined }) {
  const claims: [string, string | undefined][] = [["Reported model", o?.model], ["Reported folder", o?.cwd], ["Reported session", o?.session], ["Reported client", o?.client]];
  return (
    <>
      {claims.map(([k, v]) => v && (
        <Fact key={k} name={k} mono={k !== "Reported model"}><CmdText text={claimText(v)} /></Fact>
      ))}
    </>
  );
}

type JobProps = DetailProps & { m: Machine; j: HubJob };

/** Why this Mac cannot decide there, and whether adding the machine again helps. */
const blockOf = (m: Machine) => {
  const text = ownerBlock(m);
  return text ? { text, machines: m.state === "online" && !m.owner } : null;
};

/** A decision that runs, or ended and waits for its read: the buttons stay busy. */
const running = (dec?: Decision) => (dec && dec.state !== "failed" ? dec.kind : null);

function Approval({ item, m, j, dec, onShow, onMachines, onDecide }: JobProps) {
  const r = useReviewed(j, true);
  const spec = r.shown.job;
  const [values, setValues] = useState(false);
  const block = blockOf(m);
  const env = Object.entries(spec.env);
  const busy = !!running(dec);
  const approve = () => onDecide("approve", () => api.hubJobAct(m.name, spec.name, "approve", r.shown.specHash));
  return (
    <Pane arm={r.shown.specHash ?? ""} note={noteOf(dec?.error, r.stale ? showNew(r.renew) : undefined)}
      action={block?.machines ? primary("Open machines", onMachines) : primary(busy ? "Approving…" : "Approve and enable", approve, !!block, busy || r.stale)}>
      <div className="details">
        {block && <p className="warn-text">{block.text}</p>}
        <Command cmd={spec.cmd} />
        <p className="dim small">{m.name ? `It runs on ${m.name}, with the files lydrad can reach there.` : "It runs as you, with your files."} Approve only a command you recognize.</p>
        <div className="box facts">
          <Fact name="Runs on">{hostLabel(m.name)}</Fact>
          <Fact name="Folder" mono={!!spec.cwd}>{spec.cwd ? <CmdText text={cmdText([spec.cwd])} /> : "Its own folder in the hub store"}</Fact>
          <Fact name="Schedule">{scheduleText(spec.schedule)}{spec.schedule.every ? ", first run one period after approval" : ""}</Fact>
          <Fact name="Timeout">{timeoutText(spec.timeoutSecs)}</Fact>
          <div className="env">
            <div className="fact">
              <span className="fact-name">Environment</span>
              <span className="fact-value">
                {env.length === 0 ? <span>None</span> : (
                  <>
                    {!values && <span className="mono"><CmdText text={env.map(([k]) => envName(k)).join(", ")} /></span>}
                    <button type="button" className="btn fact-btn" aria-expanded={values} onClick={() => setValues(!values)}>{values ? "Hide values" : "Show values"}</button>
                  </>
                )}
              </span>
            </div>
            {values && (
              <p className="mono cmd env-values">
                {env.map(([k, v], i) => <Fragment key={k}>{i > 0 && "\n"}<CmdText text={`${envName(k)}=${v && cmdText([v])}`} /></Fragment>)}
              </p>
            )}
          </div>
          <Fact name="Added by">{cap(whoName(spec.addedBy, spec.createdBy))}</Fact>
          <Claims o={spec.addedBy} />
        </div>
        {hasClaims(spec.addedBy) && <p className="dim small">{CLAIMS_NOTE}</p>}
        <ShowIn item={item} onShow={onShow} />
      </div>
    </Pane>
  );
}

function Change({ item, m, j, dec, onShow, onMachines, onDecide }: JobProps) {
  const r = useReviewed(j, true);
  const block = blockOf(m);
  const c = r.shown.change!;
  const lines = diffOf(r.shown.job, c.job);
  const busy = running(dec);
  const act = (a: "approve" | "dismiss") => onDecide(a === "approve" ? "approveChange" : "dismiss", () => api.hubChangeAct(m.name, r.shown.job.name, a, c.hash));
  const dismiss = (
    <button type="button" className={`btn ${lines.length ? "aside" : "primary"}`} disabled={!!block} aria-disabled={!!busy || r.stale || undefined}
      onClick={() => { if (!busy && !r.stale) act("dismiss"); }}>
      {busy === "dismiss" ? "Dismissing…" : "Dismiss"}
    </button>
  );
  return (
    <Pane arm={c.hash} note={noteOf(dec?.error, r.stale ? showNew(r.renew) : undefined)}
      action={block?.machines ? primary("Open machines", onMachines) : (
        <>
          {dismiss}
          {lines.length > 0 && primary(busy === "approveChange" ? "Approving…" : "Approve change", () => act("approve"), !!block, !!busy || r.stale)}
        </>
      )}>
      <div className="details">
        {block && <p className="warn-text">{block.text}</p>}
        {lines.length === 0 ? <p>{NO_DIFF}</p> : <div className="box"><DiffList lines={lines} /></div>}
        {!lines.some((l) => l.label === "Command") && <Command cmd={r.shown.job.cmd} />}
        <div className="box facts">
          <Fact name="Runs on">{hostLabel(m.name)}</Fact>
          <Fact name="Requested by">{cap(whoName(c.addedBy, "agent"))}</Fact>
          <Fact name="Requested">{timeText(c.created)}</Fact>
          <Claims o={c.addedBy} />
        </div>
        {lines.length > 0 && <p className="dim small">{r.shown.job.state === "disabled" ? "This job is off. Approving the change keeps it off." : "The approved version keeps running until you approve this change."}</p>}
        {hasClaims(c.addedBy) && <p className="dim small">{CLAIMS_NOTE}</p>}
        <ShowIn item={item} onShow={onShow} />
      </div>
    </Pane>
  );
}

function FailedJob({ item, d, m, j, fmt, act, dec, onShow }: JobProps) {
  const k = hostKey(m.name);
  const name = j.job.name;
  const last = [...(d.notes[k] ?? [])].reverse().find((n) => n.run?.job === name);
  // A notice holds one run's output: it shows only for that run. Its stamp is the run's end, in whole seconds.
  const secs = (t: string) => Math.floor(Date.parse(t) / 1000);
  const note = !j.running && last && last.run!.exit === j.run.lastExit && secs(last.ts) >= secs(j.run.lastRunAt ?? "") ? last : undefined;
  const log = useLog(!note, () => api.hubJobLog(m.name, name), `${k}/${name}/${j.run.lastRunAt}/${j.running}`);
  const none = <p className="dim">No output from this run.</p>;
  return (
    <Pane arm={j.run.lastRunAt ?? ""} note={noteOf(dec?.error)} action={act && primary(act.pin, act.run, false, act.busy)}>
      <div className="details">
        {m.state === "mismatch" && <p className="warn-text">{blockOf(m)!.text}</p>}
        <p className={j.running ? "" : "hot-text"}>{j.running ? `Running since ${timeText(j.run.lastRunAt)}` : lastRunText(j)?.text.replace(/^Last run failed/, "Failed")}{m.name && ` on ${m.name}`}</p>
        <Command cmd={j.job.cmd} />
        <section aria-label="Output">
          <h3>Output</h3>
          {note ? (
            note.run!.output.length === 0 ? none : <div className="run-box mono">{note.run!.output.map((l, i) => <span key={i} className={l.err ? "hot-text" : undefined}>{l.text}</span>)}</div>
          ) : Array.isArray(log) && log.length === 0 ? none : <LogBlock log={log} fmt={fmt} />}
        </section>
        <ShowIn item={item} onShow={onShow} />
      </div>
    </Pane>
  );
}

function Body({ action, note, children }: { action?: ReactNode; note?: ReactNode; children: ReactNode }) {
  return <Pane arm="" note={note} action={action}><div className="details">{children}</div></Pane>;
}

export default function NeedsDetails(p: DetailProps) {
  const { item, d, status, act, dec, onShow } = p;
  const k = hostKey(item.host);
  const failed = noteOf(dec?.error);
  const main = act && primary(act.pin, act.run, false, act.busy);
  const m = d.view?.machines.find((x) => x.name === item.host);
  if (item.type === "approval" || item.type === "change" || item.type === "job") {
    const j = d.jobs[k]?.find((x) => x.job.name === item.name);
    if (!m || !j) return null;
    const Part = item.type === "approval" ? Approval : item.type === "change" && j.change ? Change : item.type === "job" ? FailedJob : null;
    return Part && <Part {...p} m={m} j={j} />;
  }
  if (item.type === "channel") {
    const c = d.channels[k]?.find((x) => x.name === item.name);
    const r = c && latest(c);
    return (
      <Body action={primary("Fix", onShow)}>
        <div className="box facts">
          <Fact name="Machine">{hostLabel(item.host)}</Fact>
          <Fact name="Reason">{errorText(r?.error ?? null)}</Fact>
          <Fact name="Time">{timeText(r?.at ?? null)}</Fact>
        </div>
      </Body>
    );
  }
  if (item.type === "machine") {
    return (
      <Body action={primary("Open machines", p.onMachines)}>
        <p>{m && machineLine(m).text}</p>
        {m?.url && <div className="box facts"><Fact name="Address" mono>{m.url}</Fact></div>}
      </Body>
    );
  }
  if (item.type === "hub") {
    const daemon = d.view?.daemon;
    return (
      <Body action={main} note={failed}>
        <p>
          {daemon === "turnedOff" ? "lydrad is turned off in Login Items. Turn it on there."
            : daemon === "translocated" ? "Move Lydra to Applications and open it again. lydrad cannot start from a download folder."
            : "macOS does not run lydrad, the background hub."}
        </p>
        <p className="dim">Until it runs, scripts and agents cannot send notifications, and jobs do not run.</p>
        <ShowIn item={item} onShow={onShow} />
      </Body>
    );
  }
  if (item.type === "signin") {
    const a: AccountStatus | undefined = status?.accounts.find((x) => x.id === item.name);
    if (!a) return null;
    return (
      <Body action={<OpenButton a={a} opening={p.opening.has(a.id)} onOpen={p.onOpen} className="primary" />}
        note={p.openErrors[a.id] && <p className="open-error" role="alert">{p.openErrors[a.id]}</p>}>
        <p>Sign in to {shownName(a)} in Claude.</p>
        {p.otherRunning(a.id) && <p className="dim">{SIGN_IN_NOTE}</p>}
        <ShowIn item={item} onShow={onShow} />
      </Body>
    );
  }
  if (item.type === "sync") {
    return (
      <Body action={main} note={failed}>
        <p className="hot-text">{status?.syncLine}</p>
        <p className="dim">Accounts do not share their sessions until a sync works.</p>
        <ShowIn item={item} onShow={onShow} />
      </Body>
    );
  }
  if (item.type === "file") {
    return (
      <Body>
        <p className="hot-text">{item.text}</p>
        <div className="box facts"><Fact name="File" mono>{status?.accountsPath}</Fact></div>
        <p className="dim">Fix the file. Lydra reads it again by itself.</p>
        <ShowIn item={item} onShow={onShow} />
      </Body>
    );
  }
  return (
    <Body action={primary("Show accounts", onShow)}>
      <p>{item.text}</p>
    </Body>
  );
}
