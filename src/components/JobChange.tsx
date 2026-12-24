// Added by, pending changes and the owner's edit form for a job row (Jobs tab).
// States and copy: .claude/samples/hub/structure.md (C1).
import { Fragment, useState, type ReactNode } from "react";
import * as api from "../api";
import { claimText, cmdText, envName, scheduleText, timeText } from "../hub";
import { CmdText } from "./CmdText";
import { ArrowRightIcon } from "./icons";
import { useDirty } from "./Discard";
import { Stale } from "./JobDecision";
import type { HubJob, JobSpec, Machine, Origin } from "../types";

export const Sub = ({ parts }: { parts: ReactNode[] }) => (
  <div className="a-sub">
    {parts.filter((p) => p !== false && p != null && p !== "").map((p, i) => <span key={i}>{p}</span>)}
  </div>
);

/** The last folder name of a reported path. */
const lastSeg = (p: string) => {
  const t = p.replace(/[\\/]+$/, "");
  return t === "" ? "/" : (t.split(/[\\/]/).pop() ?? t);
};
const clip = (s: string, n = 24) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Who added it: the app from the token. */
export const whoName = (o: Origin | null | undefined, createdBy: string) =>
  !o ? (createdBy === "owner" ? "you" : "an agent · app not recorded") : o.app === "owner" ? "you" : o.appName;

/** Who added it: the app from the token, then the caller's claims, marked as claims. */
export function addedParts(o: Origin | null | undefined, createdBy: string, verb = "Added by"): ReactNode[] {
  return [
    `${verb} ${whoName(o, createdBy)}`,
    o && o.app !== "owner" && o.model && <span title={o.model}>says {clip(o.model)}</span>,
    o && o.app !== "owner" && o.cwd && <span title={o.cwd}>in {clip(lastSeg(o.cwd))}</span>,
  ];
}

/** Error texts the bridge sends for a stale job or change: shown as is, without a "Could not" prefix. */
export const PLAIN_ERRORS = new Set(["This job changed. Check it again.", "This change is gone."]);

/** The message for a failed job action. */
export const actError = (verb: string, e: unknown) => {
  const t = String(e);
  return PLAIN_ERRORS.has(t) ? t : `Could not ${verb}: ${t}`;
};

/** The detail rows for Added by and the claims the caller reported. */
export function OriginRows({ o, createdBy, changedBy }: { o: Origin | null | undefined; createdBy: string; changedBy?: Origin }) {
  const claims: [string, string | undefined, boolean][] = [
    ["Reported model", o?.model, false],
    ["Reported folder", o?.cwd, true],
    ["Reported session", o?.session, true],
    ["Reported client", o?.client, true],
  ];
  return (
    <>
      <dt>Added by</dt>
      <dd>{cap(whoName(o, createdBy))}</dd>
      {changedBy && <><dt>Last changed by</dt><dd>{cap(whoName(changedBy, "agent"))}</dd></>}
      {claims.map(([k, v, mono]) => v && (
        <Fragment key={k}><dt>{k}</dt><dd className={mono ? "mono" : ""}><CmdText text={claimText(v)} /></dd></Fragment>
      ))}
    </>
  );
}

export const hasClaims = (o: Origin | null | undefined) => !!o && o.app !== "owner" && !!(o.model || o.cwd || o.session || o.client);
export const CLAIMS_NOTE = "Model, folder, session and client are what the agent reported. Lydra can't check them.";

export const cap = (t: string) => t[0].toUpperCase() + t.slice(1);

export const timeoutText = (s: number) => (s % 60 === 0 ? `${s / 60} min` : `${s} s`);

type EnvChange = { name: string; kind: "added" | "removed" | "changed"; was?: string; now?: string };
type DiffLine = { label: string; was: string; now: string; code?: boolean; mark?: boolean } | { label: "Environment"; env: EnvChange[] };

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

export function DiffList({ lines }: { lines: DiffLine[] }) {
  const [values, setValues] = useState(false);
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
                  {values && <WasNow was={e.was} now={e.now} />}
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

export function ChangeBlock({ m, j, block, stale, onShowNew, onDone }: {
  m: Machine;
  /** The reviewed version (useReviewed). */
  j: HubJob;
  block: string | null;
  stale: boolean;
  onShowNew: () => void;
  onDone: (note: string | null, err: string | null) => void;
}) {
  const [busy, setBusy] = useState<"approve" | "dismiss" | null>(null);
  const c = j.change!;
  const lines = diffOf(j.job, c.job);
  const act = async (a: "approve" | "dismiss") => {
    setBusy(a);
    try {
      await api.hubChangeAct(m.name, j.job.name, a, c.hash);
      onDone(a === "approve" ? "Change approved. It applies from the next run." : "Change dismissed. The job didn't change.", null);
    } catch (e) {
      onDone(null, actError(`${a} the change`, e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="change" aria-label="Change waiting">
      <p className="change-h"><b>Change waiting</b></p>
      <Sub parts={[...addedParts(c.addedBy, "agent", "Requested by"), timeText(c.created)]} />
      {stale && <Stale onShow={onShowNew} />}
      {lines.length === 0 ? <p className="dim note">{NO_DIFF}</p> : <DiffList lines={lines} />}
      {hasClaims(c.addedBy) && <p className="dim note">{CLAIMS_NOTE}</p>}
      {lines.length > 0 && (
        <p className="dim note">
          {j.job.state === "disabled" ? "This job is off. Approving the change keeps it off." : "The approved version keeps running until you approve this change."}
        </p>
      )}
      <div className="acts">
        {lines.length > 0 && (
          <button type="button" className="btn primary" disabled={!!busy || !!block || stale} title={block ?? undefined} onClick={() => void act("approve")}>
            {busy === "approve" ? "Approving…" : "Approve change"}
          </button>
        )}
        <button type="button" className="btn" disabled={!!busy || !!block || stale} title={block ?? undefined} onClick={() => void act("dismiss")}>
          {busy === "dismiss" ? "Dismissing…" : "Dismiss"}
        </button>
      </div>
    </section>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The owner's edit of a job. Saving applies at once and drops a waiting change. */
export function EditForm({ m, j, onDone, onCancel }: { m: Machine; j: HubJob; onDone: (note: string) => void; onCancel: () => void }) {
  // The job and the field texts as the form opened: a poll must not turn an untouched field into an edit.
  const [{ job, start }] = useState(() => {
    const job = j.job;
    return {
      job,
      start: {
        mode: (job.schedule.every ? "every" : "at") as "every" | "at",
        every: job.schedule.every ?? "1h",
        times: (job.schedule.at ?? []).join(", "),
        days: job.schedule.weekdays ?? [],
        cmd: job.cmd.join("\n"),
        cwd: job.cwd ?? "",
        env: Object.entries(job.env).map(([k, v]) => ({ k, v })),
        mins: String(job.timeoutSecs / 60),
      },
    };
  });
  const [mode, setMode] = useState(start.mode);
  const [every, setEvery] = useState(start.every);
  const [times, setTimes] = useState(start.times);
  const [days, setDays] = useState<number[]>(start.days);
  const [cmd, setCmd] = useState(start.cmd);
  const [cwd, setCwd] = useState(start.cwd);
  const [env, setEnv] = useState(start.env);
  const [mins, setMins] = useState(start.mins);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const at = times === start.times ? (job.schedule.at ?? []) : times.split(/[,\s]+/).filter(Boolean);
  const sameDays = String([...days].sort()) === String([...start.days].sort());
  const weekdays = sameDays ? job.schedule.weekdays : days.length ? [...days].sort() : undefined;
  const schedule = mode === "every" ? { every: every.trim() } : { at, ...(weekdays ? { weekdays } : {}) };
  // One line per argument cannot hold these: such a command is shown, never rewritten.
  const fixedCmd = job.cmd.some((a) => a === "" || a !== a.trim() || /[\r\n]/.test(a));
  const argv = fixedCmd ? job.cmd : cmd.split("\n").map((l) => l.trim()).filter(Boolean);
  const keys = env.map((e) => e.k.trim());
  const nextEnv = Object.fromEntries(env.map((e) => [e.k.trim(), e.v]));
  const secs = Math.round(Number(mins) * 60);
  const twice = keys.find((k, i) => k && keys.indexOf(k) !== i);
  const problem =
    argv.length === 0 ? "Add a command."
    : mode === "at" && at.length === 0 ? "Add at least one time."
    : mode === "at" && at.some((t) => !/^\d\d:\d\d$/.test(t)) ? "Enter a time as HH:MM, for example 09:00."
    : !(secs >= 1) ? "Timeout must be at least 1 s."
    : keys.some((k) => !k) ? "Enter a variable name."
    : twice ? `${twice} is listed twice. Keep one.`
    : null;

  // Only fields the owner touched and changed go out; the hub merges them into job.json.
  const patch: Record<string, unknown> = {};
  const scheduled = mode !== start.mode || (mode === "every" ? every !== start.every : times !== start.times || !sameDays);
  if (scheduled && JSON.stringify(schedule) !== JSON.stringify(job.schedule)) patch.schedule = schedule;
  if (cmd !== start.cmd && JSON.stringify(argv) !== JSON.stringify(job.cmd)) patch.cmd = argv;
  if (cwd !== start.cwd && cwd.trim() !== start.cwd) patch.cwd = cwd.trim();
  if (JSON.stringify(env) !== JSON.stringify(start.env) && JSON.stringify(nextEnv) !== JSON.stringify(job.env)) {
    patch.env = nextEnv;
    const gone = Object.keys(job.env).filter((k) => !(k in nextEnv));
    if (gone.length) patch.envRemove = gone;
  }
  if (mins !== start.mins && secs !== job.timeoutSecs) patch.timeoutSecs = secs;
  const dirty = Object.keys(patch).length > 0;
  const form = useDirty(dirty);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.hubEditJob(m.name, job.name, patch);
      onDone(patch.schedule && j.job.state === "enabled" ? "Job updated. The next run counts from now." : "Job updated.");
    } catch (e) {
      setErr(`Could not save: ${e}`);
      setBusy(false);
    }
  };
  const who = j.change ? (j.change.addedBy?.appName ?? "an agent") : null;
  const setRow = (i: number, p: Partial<{ k: string; v: string }>) => setEnv(env.map((y, k) => (k === i ? { ...y, ...p } : y)));

  return (
    <form ref={form} className="edit" onSubmit={(e) => { e.preventDefault(); if (!problem && dirty) void save(); }}>
      <fieldset disabled={busy}>
        <div className="field">
          <span>Schedule</span>
          <div className="seg" role="radiogroup" aria-label="Schedule kind">
            <label><input type="radio" name="kind" checked={mode === "every"} onChange={() => setMode("every")} /> Every</label>
            <label><input type="radio" name="kind" checked={mode === "at"} onChange={() => setMode("at")} /> At times</label>
          </div>
          {mode === "every" ? (
            <input type="text" aria-label="Interval" value={every} onChange={(e) => setEvery(e.target.value)} placeholder="30m, 4h or 1d" />
          ) : (
            <>
              <input type="text" aria-label="Times" value={times} onChange={(e) => setTimes(e.target.value)} placeholder="09:00, 18:00" />
              <div className="days">
                {DAYS.map((d, i) => (
                  <button key={d} type="button" className="btn chip" aria-pressed={days.includes(i + 1)}
                    onClick={() => setDays(days.includes(i + 1) ? days.filter((x) => x !== i + 1) : [...days, i + 1])}>{d}</button>
                ))}
              </div>
              <span className="dim">No days picked means every day.</span>
            </>
          )}
        </div>
        <label className="field">
          <span>Command</span>
          <textarea className="mono" rows={Math.min(8, Math.max(2, argv.length + 1))} readOnly={fixedCmd} value={fixedCmd ? job.cmd.map((a) => JSON.stringify(a)).join("\n") : cmd} onChange={(e) => setCmd(e.target.value)} />
          <span className="dim">{fixedCmd ? "Read only: an argument is empty, has outer spaces or holds a line break." : "One argument per line. Lydra runs it without a shell."}</span>
        </label>
        <label className="field">
          <span>Working folder</span>
          <input type="text" className="mono" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/Users/you/project" />
          <span className="dim">Leave empty to use the job's own folder in the hub store.</span>
        </label>
        <div className="field">
          <span>Environment</span>
          {env.length > 0 && (
            <div className="env-rows">
              {env.map((e, i) => (
                <div key={i} className="env-row">
                  <input type="text" className="mono" aria-label="Name" placeholder="NAME" value={e.k} onChange={(x) => setRow(i, { k: x.target.value })} />
                  <input type="text" className="mono" aria-label="Value" placeholder="value" value={e.v} onChange={(x) => setRow(i, { v: x.target.value })} />
                  <button type="button" className="btn" onClick={() => setEnv(env.filter((_, k) => k !== i))}>Remove</button>
                </div>
              ))}
            </div>
          )}
          <div><button type="button" className="btn" onClick={() => setEnv([...env, { k: "", v: "" }])}>Add variable</button></div>
        </div>
        <label className="field inline">
          <span>Timeout</span>
          <input type="number" min={0} step="any" className="mins" value={mins} onChange={(e) => setMins(e.target.value)} />
          <span>min</span>
        </label>
      </fieldset>
      {j.job.state === "pending" && <p className="dim note">Saving updates what you approve. Check the job again before approving.</p>}
      {who && <p className="warn-text note">Saving drops the change {who} asked for.</p>}
      {(err || (dirty && problem)) && <p className="error">{err ?? problem}</p>}
      <div className="acts">
        <button type="submit" className="btn primary" disabled={busy || !dirty || !!problem}>{busy ? "Saving…" : who ? "Save and drop change" : "Save"}</button>
        <button type="button" className="btn" data-cancel="form" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
