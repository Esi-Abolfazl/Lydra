// The page of one review: its bar of runs, its switch, day, time and limit, its last runs, and Run now.
import { useState } from "react";
import { monthDaysText } from "../hub";
import { reviewKey, sameRunFailure, type DismissedJobs } from "../useDismissedJobs";
import type { ReviewData, ReviewJob, ReviewLimits, ReviewMode, ReviewPreview, ReviewPreviews, Reviewer, ReviewRun, ReviewView } from "../types";
import { Fact, PlaceLink } from "./Facts";
import { BackIcon, ChevronDownIcon, ChevronRightIcon, AsksIcon, ClockIcon, FailedIcon, NotRunIcon, OnIcon, PausedIcon, RunningIcon } from "./icons";
import { Mark, Plain, RunMark } from "./Marks";
import { Btn, range, SavedField, Section, useAct, type ReviewActions, useReturnFocus } from "./ReviewParts";
import { atText, BRANDS, brandsOn, callsText, count, dayLabel, JOB, modelLabel, named, needsOf, REVIEW, reviewStrip, runSentence, troubles, WEEK, whenText, WHO } from "./reviewText";
import { CellAxis, Strip } from "./Strip";
import { Pane } from "./TwoPane";

/** One brand's part of a preview. `who`: its name, when both are shown. */
function Preview({ p, who }: { p: ReviewPreview; who: string }) {
  const also = p.modesDue.filter((m) => m !== "daily").map((m) => REVIEW[m].toLowerCase());
  const title = who || "What it reads";
  return (
    <Section title={title}>
      <p>
        {p.sessions.length ? `Reads ${count(p.sessions.length, "session")} with ${count(p.calls, "call")}` : "No session to read"}
        {p.saved > 0 && `, and ranks ${count(p.saved, "saved proposal")} again`}.
        {p.waitingAfter > 0 && ` ${count(p.waitingAfter, "session")} ${p.waitingAfter === 1 ? "waits" : "wait"} for the review after it.`}
        {also.length > 0 && ` Also runs the ${also.join(" and the ")}, which failed or was missed.`}
      </p>
      {p.sessions.length + p.skipped.length > 0 && (
        <div className="box facts">
          {p.sessions.map((s, i) => <div className="look" key={i}>{s.title}<span className="marks"><Plain>{s.project}</Plain><Plain>{dayLabel(s.date)}</Plain></span></div>)}
          {p.skipped.map((s, i) => <div className="look" key={`s${i}`}>{s.title}<span className="marks"><Mark tone="dim" icon={<NotRunIcon />}>{`Skipped: ${s.reason}`}</Mark></span></div>)}
        </div>
      )}
    </Section>
  );
}

function Previews({ p }: { p: ReviewPreviews }) {
  const shown = BRANDS.filter((by) => p[by]);
  return (
    <>
      <p className="dim">This preview made no {named(shown, " or ")} calls.</p>
      {shown.map((by) => {
        const one = p[by]!;
        return "error" in one ? <Section key={by} title={WHO[by].name}><p className="hot-text" role="alert">{one.error}</p></Section>
          : <Preview key={by} p={one} who={shown.length > 1 ? WHO[by].name : ""} />;
      })}
    </>
  );
}

/** Whether a review is on and can run: the same words in its row and on its page. `more`: when it started. */
export function StateMark({ view, data, review: r, on = r.on, more }: { view: ReviewView; data: ReviewData; review: ReviewJob; on?: boolean; more?: boolean }) {
  const now = data.running?.mode === r.mode ? data.running : null;
  const brands: Reviewer[] = r.mode === "upkeep" ? ["claude"] : brandsOn(data.config);
  const needs = needsOf(r.mode, data.config);
  const stuck = troubles(view).map((t) => t.by);
  if (data.noSettings) return <Mark tone="red" icon={<FailedIcon />}>Can't run</Mark>;
  if (now) return <Mark tone="blue" icon={<RunningIcon />}>{more ? `Started ${atText(now.startedAt)}` : "Running"}</Mark>;
  if (r.running && data.running) return <Mark tone="dim" icon={<NotRunIcon />}>{more ? "Waits for another review" : "Waiting"}</Mark>;
  // Its job runs, but no review has said so yet, or the last one just ended.
  if (r.running) return <Mark tone="blue" icon={<RunningIcon />}>Running</Mark>;
  if (!on) return <Mark tone="dim" icon={<PausedIcon />}>Off</Mark>;
  if (view.state !== "on") return <Mark tone="dim" icon={<PausedIcon />}>{more ? "Retro is disabled" : "Disabled"}</Mark>;
  if (needs) return <Mark tone="amber" icon={<AsksIcon />}>{needs === "claude" ? "Needs Claude" : "Needs a project folder"}</Mark>;
  if (brands.length && brands.every((by) => stuck.includes(by))) return <Mark tone="red" icon={<FailedIcon />}>Can't run</Mark>;
  return <Mark tone="green" icon={<OnIcon />}>On</Mark>;
}

/** The next daily review looked at without a model call. */
export interface Look {
  preview: ReviewPreviews | "loading" | null;
  error: string | null;
}

/** What a review does, in two short sentences. */
const ABOUT: Record<ReviewMode, string> = {
  daily: "Reads the sessions you left more than 3 hours ago. It suggests a change where you had to correct or repeat something.",
  weekly: "Looks for problems that came back in several sessions. It starts from what the daily reviews found.",
  monthly: "Looks for rules that conflict or repeat, and for old notes. It starts from what the daily reviews found.",
  upkeep: "Claude reads the code of the project you used most, and suggests cleanup work. It changes nothing.",
};
const LIMITS: Record<ReviewMode, [keyof ReviewLimits, string][]> = {
  daily: [["dailyProposals", "New proposals, at most"], ["dailyCalls", "Calls, at most"]],
  weekly: [["weeklyProposals", "New proposals, at most"]],
  monthly: [["rulesProposals", "Rule proposals, at most"], ["notesProposals", "Note proposals, at most"]],
  upkeep: [["upkeepProposals", "New proposals, at most"]],
};
const SHOWN = 5;

/** One past run: a line that opens its result and log. */
function Run({ run, both, first, onProposals }: { run: ReviewRun; both: boolean; first: boolean; onProposals: () => void }) {
  const [open, setOpen] = useState(first);
  return (
    <div className="run">
      <button type="button" className="fact" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="fact-name run-when">{open ? <ChevronDownIcon /> : <ChevronRightIcon />}{whenText(run.startedAt)}</span>
        <span className="marks run-marks"><RunMark r={run} />{both && <Plain>{WHO[run.by].name}</Plain>}</span>
      </button>
      {open && (
        <div className="run-open">
          <p>{runSentence(run)}</p>
          <div className="facts">
            {run.project && <Fact name="Project">{run.project}</Fact>}
            {run.model && <Fact name="Model">{modelLabel(run.by, run.model)}</Fact>}
            <Fact name="Calls">{run.calls} of {run.maxCalls}</Fact>
            <Fact name="New proposals">{run.proposals} of {run.maxProposals}</Fact>
            {run.mode === "daily" && <Fact name="Sessions read">{run.sessionsRead}</Fact>}
          </div>
          {(run.proposals > 0 || run.saved > 0) && <PlaceLink onClick={onProposals}>Show proposals</PlaceLink>}
          {run.log.length === 0 ? <p className="dim small">No log is kept for this run.</p> : <div className="run-box mono" role="group" aria-label="Log">{run.log.map((l, i) => <span key={i}>{l}</span>)}</div>}
        </div>
      )}
    </div>
  );
}

interface Props extends ReviewActions {
  view: ReviewView;
  data: ReviewData;
  /** Every review, to know the last one that is on. */
  all: ReviewJob[];
  review: ReviewJob;
  /** The failures dismissed in Needs You. */
  dismissed: DismissedJobs;
  onRestore: (ids: string[]) => void;
  look: Look;
  onLook: () => void;
  onLookEnd: () => void;
  onSetup: (by: Reviewer) => void;
  onProposals: () => void;
  onReads: () => void;
  onClaude: () => void;
  onStatus: () => void;
  onNotifications: (job: string) => void;
}

export function ReviewDetails({ view, data, all, review, dismissed, onRestore, look, onLook, onLookEnd, onSetup, onProposals, onReads, onClaude, onStatus, onNotifications, ...actions }: Props) {
  const { mode } = review;
  const [choosing, setChoosing] = useState(false);
  const [more, setMore] = useState(false);
  // What was sent and has not been read back yet, so it shows at once.
  const [sent, setSent] = useState<{ on?: boolean; day?: number }>({});
  const act = useAct(actions);

  const config = data.config;
  const on = sent.on ?? review.on;
  const day = sent.day ?? review.day;
  const readOnly = view.state === "older";
  const lost = !!data.noSettings;
  // An older package runs every review in one job, so there is nothing to set for one.
  const fixed = !view.reviews;
  const canRun = view.state === "on" && !lost;
  const now = data.running?.mode === mode ? data.running : null;
  const busy = !!now || review.running;
  // Stop ends all of them, or the next one would start at once.
  const several = all.filter((r) => r.running).length > 1;
  const brands: Reviewer[] = mode === "upkeep" ? ["claude"] : brandsOn(config);
  const both = brands.length > 1;
  const runs = data.runs.filter((r) => r.mode === mode);
  const hidden = brands.flatMap((by) => runs.find((r) => r.by === by) ?? []).filter((r) => sameRunFailure(r, runs, dismissed)).map(reviewKey);
  const listed = more ? runs : runs.slice(0, SHOWN);
  const mixedRuns = new Set(runs.map((r) => r.by)).size > 1;
  const waiting = mode === "daily" ? brands.reduce((n, by) => n + (runs.find((r) => r.by === by)?.sessionsWaiting ?? 0), 0) : 0;
  const strip = reviewStrip({ ...review, on: on && canRun && !needsOf(mode, config), day }, runs);
  const needs = needsOf(mode, config);
  const goes = on && canRun && !needs;
  const last = on && all.filter((r) => r.on).length === 1;
  const dailyOff = (mode === "weekly" || mode === "monthly") && on && !all.find((r) => r.mode === "daily")?.on;

  const change = <K extends "on" | "day">(key: K, value: NonNullable<(typeof sent)[K]>) => {
    setSent((s) => ({ ...s, [key]: value }));
    void act.run({ op: "review", mode, [key]: value }, "Saved.").finally(() => setSent((s) => (s[key] === value ? { ...s, [key]: undefined } : s)));
  };

  const preview = mode === "daily" ? look.preview : null;
  const looking = !!preview && preview !== "loading";
  useReturnFocus(choosing ? "run" : looking ? "preview" : null);
  const error = act.error ?? (mode === "daily" ? look.error : null);
  const action = readOnly || (mode !== "daily" && !busy && !canRun) ? undefined : choosing ? (
    <>
      <Btn key="cancel" kind="aside" data-cancel="confirm" autoFocus onClick={() => setChoosing(false)}>Cancel</Btn>
      <Btn key="start" kind="primary" busy={act.busy === "run"} onClick={() => void act.run({ op: "run", mode }, `${REVIEW[mode]} started.`).then(() => setChoosing(false))}>Start {REVIEW[mode].toLowerCase()}</Btn>
    </>
  ) : (
    <>
      {mode === "daily" && !looking && <Btn key="preview" kind="aside" data-opens="preview" busy={preview === "loading"} onClick={onLook}>Preview next review</Btn>}
      {busy ? <Btn key="stop" kind="primary" busy={act.busy === "stop"} onClick={() => void act.run({ op: "stop" }, "Stopped.")}>{several ? "Stop all reviews" : "Stop"}</Btn>
        : canRun && <Btn key="run" kind="primary" data-opens="run" off={!!needs} onClick={() => setChoosing(true)}>Run now…</Btn>}
    </>
  );
  const note = error || choosing ? (
    <>
      {choosing && <p>Uses {callsText(mode, config)}{both ? " each" : ""} on {brands.map((by) => WHO[by].plan).join(" and ")}.</p>}
      {error && <p className="hot-text" role="alert">{error}</p>}
    </>
  ) : undefined;

  const stuck = troubles(view).filter((t) => brands.includes(t.by));
  const limits = LIMITS[mode].filter(([key]) => config.limits[key] !== undefined);

  return (
    <Pane arm={`${choosing}/${busy}`} note={note} action={action}>
      <div className="details">
        {preview === "loading" ? <p className="dim" role="status">Checking the sessions…</p> : preview ? (
          <div className="looking" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onLookEnd(); } }}>
            <button type="button" className="show-in back" autoFocus onClick={onLookEnd}><BackIcon />Back</button>
            <h3 className="look-title">The next daily review</h3>
            <Previews p={preview} />
          </div>
        ) : (
          <>
            <p>{ABOUT[mode]}</p>
            <p className="marks" role="status">
              <StateMark view={view} data={data} review={review} on={on} more />
              {now && brands.length > 1 && <Plain>{WHO[now.by].name}</Plain>}
              {!busy && goes && review.nextRunAt && <Mark tone="violet" icon={<ClockIcon />}>{`Next ${atText(review.nextRunAt)}`}</Mark>}
              {waiting > 0 && <Plain>{count(waiting, "session")} {waiting === 1 ? "waits" : "wait"}</Plain>}
            </p>
            {lost && <p className="warn-text">Lydra can't read Retro's settings, so no review runs. {view.problem} <PlaceLink onClick={onStatus}>Open Status</PlaceLink></p>}
            {view.state === "disabled" && !lost && <PlaceLink onClick={onStatus}>Enable it in Setup</PlaceLink>}
            {on && needs && <PlaceLink onClick={needs === "folders" ? onReads : onClaude}>{needs === "folders" ? "Add a project folder" : "Turn Claude on"}</PlaceLink>}
            {on && !needs && stuck.map((t) => (
              <p key={t.by} className="hot-text">{t.signedOut ? `${WHO[t.by].name} is signed out, so its sessions wait.` : t.problem} <PlaceLink onClick={() => (t.signedOut ? onStatus() : onSetup(t.by))}>{t.signedOut ? "See how to sign in" : `Open ${WHO[t.by].name} sessions`}</PlaceLink></p>
            ))}
            {dailyOff && <p className="warn-text">The daily review is off, so there may be little to build on.</p>}
            <Strip title={strip.title} marks={strip.marks} now={strip.now} cells={strip.cells.map((c) => c.at)} axis={<CellAxis cells={strip.cells} now={strip.now} />}
              next={goes && review.nextRunAt ? `next ${atText(review.nextRunAt).replace(/ at .*/, "")}` : ""} />
            {hidden.length > 0 && (
              <div>
                <p className="dim">You dismissed this failure in Needs You. It comes back there if the review fails in another way, or works and then fails again.</p>
                <button type="button" className="show-in" onClick={() => onRestore(hidden)}>Show in Needs You again</button>
              </div>
            )}
            <Section title="Last runs">
              {runs.length ? (
                <div className="box facts">{listed.map((r, i) => <Run key={r.key} run={r} both={mixedRuns} first={i === 0 && r.result === "failed"} onProposals={onProposals} />)}</div>
              ) : <p className="dim">Not run yet.</p>}
              {runs.length > SHOWN && <button type="button" className="show-in" aria-expanded={more} onClick={() => setMore(!more)}>{more ? "Show fewer" : `Show all ${runs.length}`}</button>}
            </Section>
            {!lost && (
              <Section title="This review">
                <div className="box facts">
                  {!fixed && (
                    <div className="fact">
                      <label className="fact-name" htmlFor="review-switch">Run this review</label>
                      <input id="review-switch" type="checkbox" role="switch" checked={on} disabled={last} aria-describedby={last ? "review-switch-why" : undefined} onChange={(e) => change("on", e.target.checked)} />
                    </div>
                  )}
                  {!fixed && day !== null && (
                    <div className="fact">
                      <label className="fact-name" htmlFor="review-day">Day</label>
                      <select id="review-day" value={day} onChange={(e) => change("day", Number(e.target.value))}>
                        {mode === "monthly" ? Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{monthDaysText([i + 1]).replace(/^o/, "O")}</option>)
                          : WEEK.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
                      </select>
                    </div>
                  )}
                  {review.time && (
                    <Fact name="Time">
                      {readOnly ? review.time : (
                        <SavedField type="time" name="Time" value={review.time} check={(t) => (/^\d\d:\d\d$/.test(t) ? null : "Enter a time.")} save={(time) => act.run({ op: "review", mode, time }, "Saved.")} />
                      )}
                    </Fact>
                  )}
                  {limits.map(([key, label]) => (
                    <Fact key={key} name={label}>
                      {readOnly ? config.limits[key] : <SavedField type="number" name={label} value={String(config.limits[key])} check={range(config.ranges[key] ?? [1, 20])} save={(t) => act.run({ op: "set", patch: { limits: { [key]: Number(t) } } }, "Saved.")} />}
                    </Fact>
                  ))}
                  {mode !== "daily" && <Fact name="Calls each time">{callsText(mode, config).replace(/ calls?$/, "").replace(/^./, (c) => c.toUpperCase())}</Fact>}
                </div>
                {on && view.state === "disabled" && <p className="dim small">Starts again when Retro is enabled.</p>}
                {fixed && !readOnly && <p className="dim small">Retro updates itself first. Then you can set this review by itself.</p>}
                {last && !fixed && view.state === "on" && <p id="review-switch-why" className="dim small">One review stays on. To stop them all, <button type="button" className="show-in" onClick={onStatus}>disable Retro<ChevronRightIcon /></button></p>}
                {mode === "monthly" && (day ?? 1) > 28 && <p className="dim small">A shorter month uses its last day.</p>}
                <p className="dim small">Extra proposals go to Saved.{mode === "daily" ? " Sessions it can't reach wait for the next review." : ""}{both ? ` ${named(brands)} count separately.` : ""}</p>
              </Section>
            )}
            {!readOnly && <PlaceLink onClick={() => onNotifications(JOB[fixed ? "daily" : mode])}>Show notifications</PlaceLink>}
          </>
        )}
      </div>
    </Pane>
  );
}
