// Retro's words and dates.
import { monthDaysText, timeText, type StripMark } from "../hub";
import { thisComputer } from "../system";
import type { ReviewBox, ReviewConfig, Reviewer, ReviewJob, ReviewMode, ReviewRun, ReviewView } from "../types";

/** The words of each brand: who reviews its sessions. */
export const WHO = {
  claude: {
    name: "Claude", plan: "your Claude plan", command: "claude",
    signIn: "Run claude in Terminal and sign in there.",
    needs: `Claude needs the claude command on ${thisComputer}.`,
    reads: "Reads your Claude sessions, your rules, skills, notes and agent files, and Claude's memory notes. What it reads goes to Claude, on your Claude plan.",
  },
  chatgpt: {
    name: "ChatGPT", plan: "your ChatGPT plan", command: "codex",
    signIn: "Run codex login in Terminal.",
    needs: `ChatGPT needs the codex command on ${thisComputer}.`,
    reads: "Reads your ChatGPT sessions, your Codex AGENTS.md, your agent files and the folders under What it reads. What it reads goes to ChatGPT, on your ChatGPT plan. ChatGPT cannot read the files that your Claude settings block.",
  },
  gemini: {
    name: "Gemini", plan: "your Gemini plan", command: "gemini or agy",
    signIn: "Run gemini or agy in Terminal and sign in there.",
    needs: `Gemini needs the gemini or agy command on ${thisComputer}.`,
    reads: "Reads your Gemini CLI and Antigravity sessions, your GEMINI.md and AGENTS.md, your agent files and the folders under What it reads. What it reads goes to Gemini, on your Gemini plan.",
  },
} as const;

export const BRANDS: Reviewer[] = ["claude", "chatgpt", "gemini"];
export const PROMISE = "Lydra sends each brand's sessions only to that brand. Rules you approve and files in your projects can be read by each enabled brand.";
export const brandsOn = (c: ReviewConfig) => BRANDS.filter((b) => c[b]?.on);
/** A list names each item's brand only when it holds more than one. */
export const mixed = (list: { by: Reviewer }[]) => new Set(list.map((x) => x.by)).size > 1;
export const named = (brands: Reviewer[], join = " and ") => {
  const names = brands.map((b) => WHO[b].name);
  if (names.length <= 2) return names.join(join);
  return `${names.slice(0, -1).join(", ")}${join}${names[names.length - 1]}`;
};

/** Why a brand that is on cannot review: the one rule for Needs You and the views. */
export const troubles = (v: ReviewView) =>
  BRANDS.flatMap((by) => {
    const b = v.brands?.[by];
    if (!b || !(v.data?.config[by]?.on ?? by === "claude")) return [];
    // A ChatGPT or Gemini sign-out matters only with something to review, or an unused command would warn for good.
    const last = v.data?.runs.find((r) => r.by === by);
    const signedOut = b.signedIn === false && (by === "claude" || last?.result === "failed" || !!last?.sessionsWaiting);
    return signedOut || b.problem ? [{ by, signedOut, problem: b.problem }] : [];
  });

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Opus", "Sol", "GPT-6 Sol", "Flash Lite"; any other full name stays as it is. */
export const modelName = (by: Reviewer, model: string) => {
  if ((by === "claude" && !model.includes("-")) || model === "sol") return capital(model);
  if (by === "gemini") {
    if (model === "flash-lite") return "Flash Lite";
    if (!model.includes("-")) return capital(model);
  }
  const gpt = by === "chatgpt" && /^gpt-([\d.]+)-([a-z]+)$/.exec(model);
  return gpt ? `GPT-${gpt[1]} ${capital(gpt[2])}` : model;
};
export const modelLabel = (by: Reviewer, model: string) => `${by === "claude" ? "" : `${WHO[by].name}: `}${modelName(by, model)}`;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const MODE: Record<ReviewBox["mode"], string> = { daily: "Daily", weekly: "Weekly", monthly: "Monthly", notes: "Notes", upkeep: "Checkup", "": "" };
export const REVIEW: Record<ReviewMode, string> = { daily: "Daily review", weekly: "Weekly review", monthly: "Monthly review", upkeep: "Project checkup" };
/** The hub job of each review, as `REVIEWS` in tools/review.rs names it. */
export const JOB: Record<ReviewMode, string> = { daily: "retro", weekly: "retro-weekly", monthly: "retro-monthly", upkeep: "retro-upkeep" };
export const WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The reviews, also from a package that runs them all in one job. */
export const reviewsOf = (v: ReviewView): ReviewJob[] =>
  v.reviews ?? (["daily", "weekly", "monthly"] as const).map((mode) => ({
    mode, on: true, day: null, running: false, time: mode === "daily" ? v.time : null, nextRunAt: mode === "daily" ? v.nextRunAt : null,
  }));

/** "Every day, 10:37", "Mondays, 10:47", "On the 1st, 10:57". */
export function planText(r: ReviewJob): string {
  if (!r.time) return "With the daily review";
  const day = r.day === null ? "Every day" : r.mode === "monthly" ? monthDaysText([r.day]).replace(/^o/, "O") : `${WEEK[r.day - 1]}s`;
  return `${day}, ${r.time}`;
}

/** What a review that is on still needs before it can run. */
export const needsOf = (mode: ReviewMode, c: ReviewConfig) =>
  mode !== "upkeep" ? null : !c.claude.on ? "claude" as const : !c.folders.workRoots.length ? "folders" as const : null;

/** The newest run of each brand for one review, the worst first. */
export function lastOf(mode: ReviewMode, runs: ReviewRun[]): ReviewRun | undefined {
  const rank = (r: ReviewRun) => ["failed", "stopped", "skipped"].indexOf(r.result) >>> 0;
  return BRANDS.flatMap((by) => runs.find((r) => r.mode === mode && r.by === by) ?? []).sort((a, b) => rank(a) - rank(b))[0];
}

/** The bar of one review: the week of the daily one, the month of the weekly ones, the year of the monthly one. */
export function reviewStrip(r: ReviewJob, runs: ReviewRun[], now = new Date()) {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const monday = d - ((now.getDay() + 6) % 7);
  const date = (month: number, day: number) => new Date(y, month, day);
  const last = (month: number) => date(month + 1, 0).getDate();
  const [title, starts, end]: [string, [Date, string][], Date] =
    r.mode === "daily" ? ["This week", WEEK.map((name, i) => [date(m, monday + i), name.slice(0, 3)]), date(m, monday + 7)]
      : r.mode === "monthly" ? ["This year", MONTHS.map((name, i) => [date(i, 1), name.slice(0, 3)]), date(12, 1)]
      : [MONTHS[m], [1, 8, 15, 22, 29].filter((x) => x <= last(m)).map((x) => [date(m, x), String(x)]), date(m + 1, 1)];
  const t0 = starts[0][0].getTime();
  const at = (t: number) => (t - t0) / (end.getTime() - t0);
  const marks: StripMark[] = runs.flatMap((x) => {
    const t = Date.parse(x.startedAt);
    if (!(t >= t0 && t < end.getTime())) return [];
    return [{ at: at(t), manual: false, kind: x.result === "failed" ? "failed" as const : x.result === "stopped" ? "other" as const : x.result === "skipped" ? "skipped" as const : "ok" as const }];
  });
  // Two brands run a few minutes apart, on one spot of the bar: the failure stays on top.
  marks.sort((a, b) => Number(a.kind === "failed") - Number(b.kind === "failed"));
  if (r.on && r.time) {
    const days = r.mode === "daily" ? starts.map(([s]) => s)
      : r.mode === "monthly" ? starts.map(([s]) => date(s.getMonth(), Math.min(r.day ?? 1, last(s.getMonth()))))
      : Array.from({ length: last(m) }, (_, i) => date(m, i + 1)).filter((x) => (x.getDay() || 7) === (r.day ?? 1));
    const [h, min] = r.time.split(":").map(Number);
    for (const x of days) {
      const t = new Date(x.getFullYear(), x.getMonth(), x.getDate(), h, min).getTime();
      if (t > now.getTime()) marks.push({ at: at(t), manual: false, kind: "plan" });
    }
  }
  return { title, marks, now: at(now.getTime()), cells: starts.map(([s, text]) => ({ at: at(s.getTime()), text })) };
}
export const LEVEL = { high: "High", medium: "Medium", low: "Low" } as const;
export const LEVELS = ["high", "medium", "low"] as const;
export const LEVEL_MEANS = { high: "Lost work or money, or keeps coming back", medium: "Cost you time or a correction", low: "Tidying up" } as const;

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "28 Dec" for a day, "Dec 2026" for a month. Anything else as it came. */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const month = MONTHS[m - 1]?.slice(0, 3);
  if (!month) return date;
  return d ? `${d} ${month}` : `${month} ${y}`;
}

/** The heading of a month of answers. */
export function monthLabel(date: string, now = new Date()): string {
  const [y, m] = date.split("-").map(Number);
  const month = MONTHS[m - 1];
  if (!month) return "Earlier";
  return y === now.getFullYear() ? month : `${month} ${y}`;
}

const dayDiff = (d: Date, now: Date) => Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);

/** "Today, 10:37", "Yesterday, 10:37", "26 Dec, 10:37". */
export function whenText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hm = timeText(iso, d);
  const by = dayDiff(d, now);
  const day = by === 0 ? "Today" : by === -1 ? "Yesterday" : `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
  return `${day}, ${hm}`;
}

/** "today at 10:37", "tomorrow at 10:37", "on 2 Jan at 10:37". */
export function atText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const by = dayDiff(d, now);
  const day = by === 0 ? "today" : by === 1 ? "tomorrow" : `on ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
  return `${day} at ${timeText(iso, d)}`;
}

export const titleOfBox = (b: ReviewBox) => b.summary || b.change.find((c) => c.kind === "new")?.text || b.change[0]?.text || b.id;

/** "git.md +1". */
export function fileLabel(files: string[]): string {
  if (!files.length) return "";
  const name = files[0].split("/").pop() || files[0];
  return files.length > 1 ? `${name} +${files.length - 1}` : name;
}

/** The second line of a past run. */
export function runLine(r: ReviewRun): string {
  const found = count(r.proposals, "proposal");
  if (r.result === "proposals" || r.result === "calls") return found;
  if (r.result === "failed") return "Failed";
  if (r.result === "skipped") return `Skipped: ${r.error || "no network"}`;
  if (r.result === "stopped") return "Stopped";
  if (r.proposals) return found;
  if (r.mode !== "daily") return "Nothing to change";
  return r.sessionsRead ? `${count(r.sessionsRead, "session")}, nothing to change` : "Nothing to review";
}

/** The sentence at the top of a run's details. */
export function runSentence(r: ReviewRun): string {
  const waits = r.sessionsWaiting ? `${count(r.sessionsWaiting, "session")} ${r.sessionsWaiting === 1 ? "waits" : "wait"} for the next review` : "";
  const then = waits && ` ${waits}.`;
  switch (r.result) {
    case "proposals": {
      const saved = r.saved ? `${r.saved} more ${r.saved === 1 ? "is" : "are"} saved for later` : "";
      const rest = [saved, waits].filter(Boolean).join(", and ");
      return `Stopped at your limit of ${count(r.maxProposals, "proposal")}.${rest && ` ${rest}.`}`;
    }
    case "calls":
      return `Stopped at your limit of ${count(r.maxCalls, "call")}.${then}`;
    case "failed":
      return `The review failed${r.error ? `: ${r.error}` : "."}`;
    case "skipped":
      return r.error ? `The review was skipped: ${r.error}` : "There was no network, so this review was skipped.";
    case "stopped":
      return `The review was stopped.${then}`;
    default:
      if (r.proposals) return `Finished with ${count(r.proposals, "new proposal")}.${then}`;
      if (r.mode !== "daily") return "Found nothing to change.";
      return r.sessionsRead ? `Read ${count(r.sessionsRead, "session")} and found nothing to change.` : "There was nothing to review.";
  }
}

/** The most calls of one review, for one brand. Claude alone also tests rules, each in a call of its own. */
const mostOf = (mode: ReviewMode, c: ReviewConfig, by: Reviewer) =>
  mode === "daily" ? c.limits.dailyCalls : mode === "monthly" ? (by === "claude" ? 3 : 2) : 1;
/** "1 call", "up to 3 calls": by the brand that uses the most. */
export function callsText(mode: ReviewMode, c: ReviewConfig): string {
  const on = mode === "upkeep" ? (["claude"] as const) : brandsOn(c);
  const n = Math.max(1, ...on.map((by) => mostOf(mode, c, by)));
  return n === 1 ? "1 call" : `up to ${n} calls`;
}
const isOn = (c: ReviewConfig, mode: ReviewMode) => c.reviews?.[mode] ?? mode !== "upkeep";
/** Whether Claude reads the code of a project. */
const checksUp = (c: ReviewConfig) => isOn(c, "upkeep") && c.claude.on && c.folders.workRoots.length > 0;
export const readsCode = (c: ReviewConfig) => (checksUp(c) ? "Once a week, Claude also reads the code of the project you used most." : "");
/** A usual month of one brand, to the nearest 10: a daily review stops when it has read everything, after about 3 calls. */
export const usualCalls = (c: ReviewConfig) => {
  const by: Reviewer = c.claude.on ? "claude" : c.chatgpt.on ? "chatgpt" : "gemini";
  const n = (mode: ReviewMode, times: number) => (isOn(c, mode) ? times * mostOf(mode, c, by) : 0);
  return Math.max(1, Math.round(((isOn(c, "daily") ? 30 * Math.min(3, c.limits.dailyCalls) : 0) + n("weekly", 4) + n("monthly", 1) + (checksUp(c) ? 4 : 0)) / 10)) * 10;
};
