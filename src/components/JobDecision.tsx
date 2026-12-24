// What Jobs and Needs You share when the owner decides on a job or a change: the version on screen is the version sent,
// and both show it with the same parts.
import { Fragment, useState } from "react";
import * as api from "../api";
import { claimText, cmdText, envName, hostLabel, scheduleText, timeText } from "../hub";
import type { HubData } from "../useHub";
import type { HubJob, JobSpec, LogTimeFormat, Machine, Origin } from "../types";
import { CmdText } from "./CmdText";
import { Claims, Command, Fact, OutputBox, claimsOf } from "./Facts";
import { LogBlock, useLog } from "./HubViews";
import { ArrowRightIcon } from "./icons";

/** Who added it: the app from the token. */
export const whoName = (o: Origin | null | undefined, createdBy: string) =>
  !o ? (createdBy === "owner" ? "you" : "an agent · app not recorded") : o.app === "owner" ? "you" : claimText(o.appName);

export const hasClaims = (o: Origin | null | undefined) => !!o && o.app !== "owner" && !!(o.model || o.cwd || o.session || o.client);
export const CLAIMS_NOTE = "Model, folder, session and client are what the agent reported. Lydra can't check them.";

export const cap = (t: string) => t[0].toUpperCase() + t.slice(1);

export const timeoutText = (s: number) => (s % 60 === 0 ? `${s / 60} min` : `${s} s`);

type EnvChange = { name: string; kind: "added" | "removed" | "changed"; was?: string; now?: string };
type DiffLine = { label: string; was: string; now: string; code?: boolean; mark?: boolean } | { label: string; env: EnvChange[] };

/** One line per field a pending change alters. */
export function diffOf(a: JobSpec, b: JobSpec): DiffLine[] {
  const out: DiffLine[] = [];
  const line = (label: string, was: string, now: string, how: { code?: boolean; mark?: boolean } = {}) => {
    if (was !== now) out.push({ label, was, now, ...how });
  };
  const folder = (cwd: string | null) => (cwd ? cmdText([cwd]) : "Its own folder");
  line("Schedule", scheduleText(a.schedule), scheduleText(b.schedule));
  line("Command", cmdText(a.cmd), cmdText(b.cmd), { code: true, mark: true });
  line("Working folder", folder(a.cwd), folder(b.cwd), { code: true });
  line("Timeout", timeoutText(a.timeoutSecs), timeoutText(b.timeoutSecs));
  const value = (v: string) => cmdText([v]);
  const env: EnvChange[] = [
    ...Object.keys(b.env).filter((k) => !(k in a.env)).map((k) => ({ name: envName(k), kind: "added" as const, now: value(b.env[k]) })),
    ...Object.keys(a.env).filter((k) => !(k in b.env)).map((k) => ({ name: envName(k), kind: "removed" as const, was: value(a.env[k]) })),
    ...Object.keys(b.env).filter((k) => k in a.env && a.env[k] !== b.env[k]).map((k) => ({ name: envName(k), kind: "changed" as const, was: value(a.env[k]), now: value(b.env[k]) })),
  ];
  if (env.length) out.push({ label: "Environment", env });
  return out;
}

export const NO_DIFF = "There is nothing to approve. Dismiss removes this request.";

const WasNow = ({ was, now, mark }: { was?: string; now?: string; mark?: boolean }) => (
  <>
    {was !== undefined && <span className="was">Was: <CmdText text={was} against={mark ? now : undefined} /></span>}
    {now !== undefined && <span className="now">Now: <CmdText text={now} against={mark ? was : undefined} /></span>}
  </>
);

/** `open`: the values show from the start, with what differs in them marked. */
export function DiffList({ lines, open = false }: { lines: DiffLine[]; open?: boolean }) {
  const [values, setValues] = useState(open);
  return (
    <dl className="kv diff">
      {lines.map((l) => (
        <Fragment key={l.label}>
          <dt>{l.label}</dt>
          {"env" in l ? (
            <dd className="mono cmd">
              <button type="button" className="btn" aria-expanded={values} onClick={() => setValues(!values)}>{values ? "Hide values" : "Show values"}</button>
              {l.env.map((e) => (
                <span key={e.name} className="env-change">
                  <span><CmdText text={e.name} /> {e.kind}</span>
                  {values && <WasNow was={e.was} now={e.now} mark={open && e.kind === "changed"} />}
                </span>
              ))}
            </dd>
          ) : l.code ? <dd className="mono cmd"><WasNow was={l.was} now={l.now} mark={l.mark} /></dd>
            : <dd>{l.was} <ArrowRightIcon /><span className="sr-only">to</span> {l.now}</dd>}
        </Fragment>
      ))}
    </dl>
  );
}

const version = (j: HubJob) => `${j.specHash}/${j.change?.hash ?? ""}`;

/** Who asked, as the rows the owner reads. */
const byRows = (o: Origin | null | undefined, createdBy: string): [string, string][] =>
  [["Added by", cap(whoName(o, createdBy))], ...claimsOf(o).map(([k, v]): [string, string] => [k, v ? claimText(v) : "None"])];

/** What the owner reads before deciding. Turning a job off or on changes none of it. */
export const reviewed = ({ job: { state, cmd, cwd, schedule, env, timeoutSecs, addedBy, createdBy }, change }: HubJob) =>
  JSON.stringify([state === "pending", cmd, cwd, schedule, env, timeoutSecs, state === "pending" && byRows(addedBy, createdBy), change?.hash]);

/** What differs on screen between the version the owner had read and this one. */
export function sinceOf(a: HubJob, b: HubJob): DiffLine[] {
  const rows = (was: [string, string][], now: [string, string][]): DiffLine[] =>
    now.flatMap(([label, v], i) => (was[i][1] === v ? [] : [{ label, was: was[i][1], now: v, code: true, mark: true }]));
  const x = a.change, y = b.change;
  if (!x || !y) return [...diffOf(a.job, b.job), ...rows(byRows(a.job.addedBy, a.job.createdBy), byRows(b.job.addedBy, b.job.createdBy))];
  const asked = (c: typeof x): [string, string][] => [...byRows(c.addedBy, "agent"), ["Requested", timeText(c.created)]];
  const names = (label: string) => (label === "Added by" ? "Requested by" : label);
  return [
    ...diffOf(x.job, y.job),
    ...rows(asked(x), asked(y)).map((l) => ({ ...l, label: names(l.label) })),
    ...diffOf(a.job, b.job).map((l) => ({ ...l, label: `Approved ${l.label.toLowerCase()}` })),
  ];
}

/**
 * The job as the owner has it. A poll that brings another text marks it `stale`
 * and never swaps the text or the hash under the owner's click; `renew` takes the new one.
 */
export function useReviewed(j: HubJob) {
  const deciding = j.job.state === "pending" || !!j.change;
  const [kept, setKept] = useState<HubJob | null>(deciding ? j : null);
  /** The version read before "Show new version", until the decision or the next one. */
  const [read, setRead] = useState<HubJob | null>(null);
  /** The owner's own save: the version it replaced, and whether a read that started after it has answered. */
  const [own, setOwn] = useState<{ from: string; waiting: boolean } | null>(null);
  if (deciding && !kept) setKept(j);
  if (!deciding && (kept || read)) {
    setKept(null);
    setRead(null);
  }
  const differs = !!(deciding && kept) && reviewed(kept!) !== reviewed(j);
  // Until the saved version arrives, the old hash does not belong to the saved text.
  const saving = !!own && (own.waiting || (differs && version(j) === own.from));
  const shown = differs ? kept! : j;
  // The same text: the newest version, so the hash that is sent belongs to what is on screen.
  if (deciding && kept && !differs && version(kept) !== version(j)) setKept(j);
  return {
    shown,
    stale: differs && !saving,
    since: deciding && read ? sinceOf(read, shown) : [],
    renew: () => {
      setRead(kept);
      setKept(j);
    },
    /**
     * The owner saved an edit of `j`. `job` is what the hub answered: the next version counts as the owner's own
     * only where it equals that. `done` ends with the first read that started after the save.
     */
    saved: (job: JobSpec | undefined, done: unknown) => {
      setOwn({ from: version(j), waiting: true });
      setKept(job?.state === "pending" ? { ...j, job, change: null } : j);
      setRead(null);
      void Promise.resolve(done).then(() => setOwn((o) => o && { ...o, waiting: false }));
    },
    saving,
  };
}

/** The notice's second half: which fields differ from what the owner had read. */
export function Changed({ lines }: { lines: DiffLine[] }) {
  const names = lines.map((l) => ("env" in l ? `${l.label} (${l.env.map((e) => e.name).join(", ")})` : l.label));
  return <p role="alert">Changed: <CmdText text={names.join(", ")} /></p>;
}

export function Since({ lines }: { lines: DiffLine[] }) {
  return (
    <section aria-label="Changed since you read it">
      <h3>Changed since you read it</h3>
      <div className="box"><DiffList lines={lines} open /></div>
    </section>
  );
}

export function Stale({ onShow }: { onShow: (button: HTMLElement) => void }) {
  return (
    <div className="stale" role="alert">
      <p>This request changed while it was open.</p>
      <button type="button" className="btn" onClick={(e) => onShow(e.currentTarget)}>Show new version</button>
    </div>
  );
}

/** A pending job: the command first, then what else approval covers. */
export function ApprovalBody({ m, spec }: { m: Machine; spec: JobSpec }) {
  const [values, setValues] = useState(false);
  const env = Object.entries(spec.env);
  return (
    <>
      <Command text={cmdText(spec.cmd)} />
      <p className="dim small">{m.name ? `It runs on ${m.name}, with the files lydrad can reach there.` : "It runs as you, with your files."} Approve only a command you recognize.</p>
      <div className="box facts">
        <Fact name="Runs on">{hostLabel(m.name)}</Fact>
        <Fact name="Working folder" mono={!!spec.cwd}>{spec.cwd ? <CmdText text={cmdText([spec.cwd])} /> : "Its own folder in the hub store"}</Fact>
        <Fact name="Schedule">{scheduleText(spec.schedule)}{spec.schedule.every ? ", first run one period after approval" : ""}</Fact>
        <Fact name="Timeout">{timeoutText(spec.timeoutSecs)}</Fact>
        <div className="env">
          <div className="fact">
            <span className="fact-name">Environment</span>
            <span className="fact-value">
              {env.length === 0 ? <span>None</span>
                : <button type="button" className="btn fact-btn" aria-expanded={values} onClick={() => setValues(!values)}>{values ? "Hide values" : "Show values"}</button>}
            </span>
          </div>
          {/* Under the line, at the box's whole width: beside the name, many names made a narrow column. */}
          {env.length > 0 && (
            <p className="mono cmd env-values">
              {values ? env.map(([k, v], i) => <Fragment key={k}>{i > 0 && "\n"}<CmdText text={`${envName(k)}=${v && cmdText([v])}`} /></Fragment>)
                : <CmdText text={env.map(([k]) => envName(k)).join(", ")} />}
            </p>
          )}
        </div>
        <Fact name="Added by">{cap(whoName(spec.addedBy, spec.createdBy))}</Fact>
        <Claims o={spec.addedBy} />
      </div>
      {hasClaims(spec.addedBy) && <p className="dim small">{CLAIMS_NOTE}</p>}
    </>
  );
}

/** A waiting change: Was and Now, who asked, and what keeps running. `command`: show it when it does not change. */
export function ChangeBody({ m, job, change, command }: { m: Machine; job: JobSpec; change: NonNullable<HubJob["change"]>; command?: boolean }) {
  const lines = diffOf(job, change.job);
  return (
    <>
      {lines.length === 0 ? <p>{NO_DIFF}</p> : <div className="box"><DiffList lines={lines} /></div>}
      {command && !lines.some((l) => l.label === "Command") && <Command text={cmdText(job.cmd)} />}
      <div className="box facts">
        <Fact name="Runs on">{hostLabel(m.name)}</Fact>
        <Fact name="Requested by">{cap(whoName(change.addedBy, "agent"))}</Fact>
        <Fact name="Requested">{timeText(change.created)}</Fact>
        <Claims o={change.addedBy} />
      </div>
      {lines.length > 0 && <p className="dim small">{job.state === "disabled" ? "This job is off. Approving the change keeps it off." : "The approved version keeps running until you approve this change."}</p>}
      {hasClaims(change.addedBy) && <p className="dim small">{CLAIMS_NOTE}</p>}
    </>
  );
}

/**
 * The output of a job's failed run: what its newest notification holds, else the log. `whole` offers the log
 * under a notification's output.
 */
export function RunOutput({ d, m, j, fmt, whole }: { d: HubData; m: Machine; j: HubJob; fmt: LogTimeFormat; whole?: boolean }) {
  const name = j.job.name;
  const last = [...(d.notes[m.name ?? "."] ?? [])].reverse().find((n) => n.run?.job === name);
  // A notice holds one run's output: it shows only for that run. Its stamp is the run's end, in whole seconds.
  const secs = (t: string) => Math.floor(Date.parse(t) / 1000);
  const note = !j.running && last && last.run!.exit === j.run.lastExit && secs(last.ts) >= secs(j.run.lastRunAt ?? "") ? last : undefined;
  const [all, setAll] = useState(false);
  const fromLog = !note || all;
  const log = useLog(fromLog, () => api.hubJobLog(m.name, name), `${m.name ?? "."}/${name}/${j.run.lastRunAt}/${j.running}`, j.running);
  const none = <p className="dim">No output from this run.</p>;
  return (
    <section aria-label="Output">
      <h3>Output</h3>
      {!fromLog ? (note.run!.output.length === 0 ? none : <OutputBox lines={note.run!.output} />)
        : Array.isArray(log.lines) && log.lines.length === 0 ? none : <LogBlock log={log} fmt={fmt} takeFocus={all} />}
      {whole && note && !all && <button type="button" className="show-in" onClick={() => setAll(true)}>Show whole log</button>}
    </section>
  );
}
