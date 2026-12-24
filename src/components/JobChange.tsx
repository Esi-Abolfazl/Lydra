// The owner's edit form of a job. It replaces the details.
import { useRef, useState } from "react";
import * as api from "../api";
import { claimText } from "../hub";
import type { HubJob, JobSpec, Machine } from "../types";
import { useDirty } from "./Discard";
import { XIcon } from "./icons";
import { Pane } from "./TwoPane";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The owner's edit of a job. Saving applies at once and drops a waiting change. */
export function EditForm({ m, j, gone, onDone, onCancel }: { m: Machine; j: HubJob; gone?: boolean; onDone: (note: string, saved?: JobSpec) => void; onCancel: () => void }) {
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
        mins: String(+(job.timeoutSecs / 60).toFixed(2)),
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
  const interval = /^[1-9]\d*[mhd]$/.test(every.trim());
  /** A name field that stops the save: empty, or listed before. */
  const badName = (k: string, i: number) => !k || keys.indexOf(k) !== i;
  const problems = {
    schedule: mode === "every" ? (interval || every === start.every ? null : "Enter an interval such as 30m, 4h or 1d.")
      : at.length === 0 ? "Add at least one time."
      : at.some((t) => !/^\d\d:\d\d$/.test(t)) ? "Enter a time as HH:MM, for example 09:00." : null,
    cmd: argv.length === 0 ? "Add a command." : null,
    env: keys.some((k) => !k) ? "Enter a variable name." : twice ? `${twice} is listed twice. Keep one.` : null,
    mins: secs >= 1 ? null : "Enter a timeout above 0 min.",
  };
  const problem = Object.values(problems).some(Boolean);
  // Nothing is typed yet: switching to "At times" alone is no mistake.
  const untimed = mode === "at" && times === start.times && sameDays;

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
  const envRows = useRef<HTMLDivElement>(null);
  const addEnv = useRef<HTMLButtonElement>(null);
  /** The name field of row `i` takes the focus after the next render, else "Add variable". */
  const focusRow = (i: number) => requestAnimationFrame(() => (envRows.current?.querySelectorAll<HTMLInputElement>('[aria-label="Name"]')[i] ?? addEnv.current)?.focus());

  const save = async () => {
    const from = document.activeElement as HTMLElement | null;
    setBusy(true);
    setErr(null);
    try {
      const answer = await api.hubEditJob(m.name, job.name, patch);
      onDone(patch.schedule && j.job.state === "enabled" ? "Job updated. The next run counts from now." : "Job updated.", answer?.job);
    } catch (e) {
      setErr(`Could not save: ${e}`);
      setBusy(false);
      // The disabled fields dropped the focus.
      requestAnimationFrame(() => { if (document.activeElement === document.body) from?.focus(); });
    }
  };
  const who = j.change ? claimText(j.change.addedBy?.appName ?? "an agent") : null;
  const setRow = (i: number, p: Partial<{ k: string; v: string }>) => setEnv(env.map((y, k) => (k === i ? { ...y, ...p } : y)));

  type Field = keyof typeof problems;
  const shownProblem = (f: Field) => (dirty && !(f === "schedule" && untimed) ? problems[f] : null);
  const under = (f: Field) => shownProblem(f) && <span id={`job-${f}-err`} className="error">{shownProblem(f)}</span>;
  const tie = (f: Field, bad = true) => (shownProblem(f) && bad ? { "aria-invalid": true, "aria-describedby": `job-${f}-err` } : {});
  // Save is off while a field is wrong, so Return goes to that field.
  const onReturn = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || !problem || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus();
  };

  return (
    <form ref={form} className="pane-form" data-name={job.name} onKeyDown={onReturn} onSubmit={(e) => { e.preventDefault(); if (!problem && dirty && !busy && !gone) void save(); }}>
      {/* The button's meaning follows a waiting change: a press meant for "Save" never drops one. */}
      <Pane arm={j.change?.hash} note={(gone || err) && <p className="hot-text" role="alert">{gone ? "This job no longer exists. Your changes can't be saved." : err}</p>} action={
        <>
          <button type="button" className="btn aside" data-cancel="form" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn primary" disabled={!busy && (!dirty || problem || gone)} aria-disabled={busy || undefined} data-busy={busy || undefined}>{busy ? "Saving…" : who ? "Save and dismiss change" : "Save"}</button>
        </>
      }>
        <div className="details">
          <fieldset className="edit" disabled={busy}>
            <div className="field">
              <span>Schedule</span>
              <div className="seg" role="radiogroup" aria-label="Schedule kind">
                <label><input type="radio" name="kind" checked={mode === "every"} onChange={() => setMode("every")} /> Every</label>
                <label><input type="radio" name="kind" checked={mode === "at"} onChange={() => setMode("at")} /> At times</label>
              </div>
              {mode === "every" ? (
                <input type="text" aria-label="Interval" {...tie("schedule")} value={every} onChange={(e) => setEvery(e.target.value)} placeholder="30m, 4h or 1d" />
              ) : (
                <>
                  <input type="text" aria-label="Times" {...tie("schedule")} value={times} onChange={(e) => setTimes(e.target.value)} placeholder="09:00, 18:00" />
                  <div className="days">
                    {DAYS.map((d, i) => (
                      <button key={d} type="button" className="btn chip" aria-pressed={days.includes(i + 1)}
                        onClick={() => setDays(days.includes(i + 1) ? days.filter((x) => x !== i + 1) : [...days, i + 1])}>{d}</button>
                    ))}
                  </div>
                  <span className="dim">No days picked means every day.</span>
                </>
              )}
              {under("schedule")}
            </div>
            <label className="field">
              <span>Command</span>
              <textarea className="mono" rows={Math.min(8, Math.max(2, argv.length + 1))} readOnly={fixedCmd} {...tie("cmd")} value={fixedCmd ? job.cmd.map((a) => JSON.stringify(a)).join("\n") : cmd} onChange={(e) => setCmd(e.target.value)} />
              <span className="dim">{fixedCmd ? "This command has an argument the form can't edit safely. Ask the agent to change it." : "One argument per line. Lydra runs it without a shell."}</span>
              {under("cmd")}
            </label>
            <label className="field">
              <span>Working folder</span>
              <input type="text" className="mono" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/Users/you/project" />
              <span className="dim">Leave empty to use the job's own folder.</span>
            </label>
            <div className="field">
              <span>Environment</span>
              {env.length > 0 && (
                <div className="env-rows" ref={envRows}>
                  {env.map((e, i) => (
                    <div key={i} className="env-row">
                      <input type="text" className="mono" aria-label="Name" placeholder="NAME" {...tie("env", badName(keys[i], i))} value={e.k} onChange={(x) => setRow(i, { k: x.target.value })} />
                      <input type="text" className="mono" aria-label="Value" placeholder="value" value={e.v} onChange={(x) => setRow(i, { v: x.target.value })} />
                      <button type="button" className="icon-btn" aria-label="Remove variable" title="Remove variable" onClick={() => { setEnv(env.filter((_, k) => k !== i)); focusRow(i); }}><XIcon /></button>
                    </div>
                  ))}
                </div>
              )}
              <div><button ref={addEnv} type="button" className="btn" onClick={() => { setEnv([...env, { k: "", v: "" }]); focusRow(env.length); }}>Add variable</button></div>
              {under("env")}
            </div>
            <div className="field">
              <label className="field inline">
                <span>Timeout</span>
                <input type="number" min={0} step="any" className="mins" {...tie("mins")} value={mins} onChange={(e) => setMins(e.target.value)} />
                <span>min</span>
              </label>
              {under("mins")}
            </div>
          </fieldset>
          {j.job.state === "pending" && <p className="dim small">Saving updates what you approve. Check the job again before approving.</p>}
          {who && <p className="warn-text small">Saving dismisses the change {who} asked for.</p>}
        </div>
      </Pane>
    </form>
  );
}
