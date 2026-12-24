// Pure helpers for the hub views: names, times and the one-line job summary. No calls here.
import type { HubJob, HubNote, LogTimeFormat, Machine } from "./types";

/** The settings key of a host, as hub_view.rs stores `lastRead`. */
export const hostKey = (host: string | null) => host ?? ".";
export const hostLabel = (host: string | null) => host ?? "This Mac";

const pad = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "14:02" today, "3 Dec 14:02" on another day. It never breaks across lines. */
export function timeText(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return sameDay(d, now) ? hm : `${d.getDate()}\u00a0${MONTHS[d.getMonth()]}\u00a0${hm}`;
}

/** "3 Dec 2026". */
export const dateText = (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;

/** A job's timeout: "20 min", "90 s". */
export const timeoutText = (s: number) => (s % 60 === 0 ? `${s / 60} min` : `${s} s`);

const PLAIN_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/;
// Characters that would hide or reorder text on screen: controls, bidi and other format marks, line separators, odd spaces,
// and what draws nothing (default ignorables, the empty Braille cell).
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/gu;

/** A command as shown for a decision: argument borders stay visible, so `["a b"]` never reads like `["a","b"]`. */
export function cmdText(cmd: string[], plain = PLAIN_ARG): string {
  return cmd
    .map((a) => {
      if (plain.test(a)) return a;
      if (a.search(UNSEEN) < 0) return `'${a.replace(/'/g, `'\\''`)}'`;
      const esc = a.replace(/[\\']/g, "\\$&").replace(UNSEEN, (c) =>
        c === "\n" ? "\\n" : c === "\t" ? "\\t" : `\\u{${c.codePointAt(0)!.toString(16)}}`);
      return `$'${esc}'`;
    })
    .join(" ");
}

/** What an agent reported, as it is unless characters would hide or reorder it. */
export const claimText = (v: string) => (v.search(UNSEEN) < 0 ? v : cmdText([v]));

/** The two overrides that disguise a name ("Invoice exe.jpg"), as text. Other marks stay: Persian needs them. */
export const showOverrides = (v: string) => v.replace(/[\u202d\u202e]/g, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** A variable name as shown for a decision: quoted unless it is a plain name, so one never reads like two. */
export const envName = (k: string) => cmdText([k], /^\w+$/);

/**
 * Which of `words` are not part of the longest run of words shared with `other`, in order.
 * shortcut: two long texts that differ all over are marked whole between their equal ends, use a linear-space diff if that misleads.
 */
export function changedWords(words: string[], other: string[]): boolean[] {
  const most = Math.min(words.length, other.length);
  let head = 0, tail = 0;
  while (head < most && words[head] === other[head]) head++;
  while (tail < most - head && words[words.length - 1 - tail] === other[other.length - 1 - tail]) tail++;
  const same = (k: number) => new Array<boolean>(k).fill(false);
  const middle = changedMiddle(words.slice(head, words.length - tail), other.slice(head, other.length - tail));
  return [...same(head), ...middle, ...same(tail)];
}

function changedMiddle(words: string[], other: string[]): boolean[] {
  const n = words.length, m = other.length;
  if (n * m > 250_000) return new Array<boolean>(n).fill(true);
  const len = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) len[i][j] = words[i] === other[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out = new Array<boolean>(n).fill(true);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (words[i] === other[j]) { out[i] = false; i++; j++; }
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/** A line the job printed on stderr: lydrad writes `STDERR_MARK` after the stamp (hub/src/runner.rs). */
const STDERR_MARKED = /^(\d{8}T\d{6}Z) \[stderr\] /;
export const isStderrLine = (line: string) => STDERR_MARKED.test(line);

/** A log line's leading UTC stamp (hub/src/log.rs `utc_stamp`) in this Mac's time zone, as the Log times setting picks. */
export function logLineText(line: string, fmt: LogTimeFormat): string {
  line = line.replace(STDERR_MARKED, "$1 ");
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z /.exec(line);
  if (!m) return line;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  const hms = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const at = fmt === "time" ? hms
    : fmt === "iso" ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hms}`
    : `${d.getDate()} ${MONTHS[d.getMonth()]} ${hms}`;
  return at + line.slice(m[0].length - 1);
}

/** Day header: "Today", "Yesterday", "3 Dec". */
export function dayText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return "Today";
  if (sameDay(d, y)) return "Yesterday";
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`}`;
}

/** "up 3 d", "up 2 h", "up 5 min". */
export function uptimeText(secs: number): string {
  if (secs >= 86_400) return `up ${Math.floor(secs / 86_400)} d`;
  if (secs >= 3_600) return `up ${Math.floor(secs / 3_600)} h`;
  return `up ${Math.max(1, Math.floor(secs / 60))} min`;
}

/** A delivery that did not reach a channel it was tried on. A level skip is a choice, not a failure. Returns the failed channel names. */
export function failedChannels(n: HubNote): string[] {
  return [...Object.entries(n.delivered), ...Object.entries(n.relayed?.delivered ?? {})]
    .filter(([k, v]) => k !== "fallback" && v !== "ok" && !v.startsWith("skipped:level"))
    .map(([k]) => k);
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Every 5 min", "Every 4 h", "Every day", "Every 2 days". */
const everyText = (every: string) =>
  `Every ${every.replace(/^(\d+)([smhd])$/, (_, n: string, u: string) => (u === "d" ? (n === "1" ? "day" : `${n} days`) : `${n} ${u === "m" ? "min" : u}`))}`;

/** A launchd schedule as the backend words it ("every 4h, kept running"), with its interval worded like a job's. */
export const launchdScheduleText = (s: string) =>
  claimText(s.replace(/^every (\d+) ?(h|min|s)\b/i, (_, n: string, u: string) => everyText(n + (u === "min" ? "m" : u))));

export function scheduleText(s: HubJob["job"]["schedule"]): string {
  if (s.every) return everyText(s.every);
  const at = (s.at ?? []).join(", ");
  const wd = s.weekdays ?? [];
  if (wd.length === 0 || wd.length === 7) return `Every day at ${at}`;
  if (wd.length === 5 && [1, 2, 3, 4, 5].every((d) => wd.includes(d))) return `Weekdays at ${at}`;
  return `${wd.map((d) => WEEKDAYS[d - 1]).join(", ")} at ${at}`;
}

/** A Claude task's cron, which Claude reads in local time: one time a day in words, anything else as it is. */
export function cronText(cron: string): string {
  const [, m, h, days] = /^([0-5]?\d) ([01]?\d|2[0-3]) \* \* (\*|[0-7](?:-[0-7])?(?:,[0-7](?:-[0-7])?)*)$/.exec(cron.trim()) ?? [];
  if (!m) return cron;
  const weekdays = new Set<number>();
  for (const part of days === "*" ? [] : days.split(",")) {
    const [from, to = from] = part.split("-").map(Number);
    if (from > to) return cron;
    for (let d = from; d <= to; d++) weekdays.add(d || 7);
  }
  return scheduleText({ at: [`${h.padStart(2, "0")}:${m.padStart(2, "0")}`], weekdays: [...weekdays].sort() });
}

/** The schedule in few words: hourly runs at one minute become ranges ("Hourly 00 to 05, 08 to 13"). */
export function scheduleShort(s: HubJob["job"]["schedule"]): string {
  if (s.every) return everyText(s.every);
  const at = s.at ?? [];
  const wd = s.weekdays ?? [];
  const days = wd.length === 0 || wd.length === 7 ? "Daily" : wd.length === 5 && [1, 2, 3, 4, 5].every((d) => wd.includes(d)) ? "Weekdays" : wd.map((d) => WEEKDAYS[d - 1]).join(", ");
  const mins = new Set(at.map((t) => t.slice(3)));
  const hours = at.map((t) => Number(t.slice(0, 2))).sort((a, b) => a - b);
  if (at.length >= 3 && mins.size === 1) {
    const runs: [number, number][] = [];
    for (const h of hours) {
      const r = runs[runs.length - 1];
      if (r && h === r[1] + 1) r[1] = h;
      else runs.push([h, h]);
    }
    if (runs.some(([a, b]) => b - a >= 2)) {
      const mm = [...mins][0];
      const hh = (h: number) => String(h).padStart(2, "0");
      const parts = runs.map(([a, b]) => (a === b ? `${hh(a)}:${mm}` : `${hh(a)} to ${hh(b)}`));
      return `${days === "Daily" ? "" : `${days}, `}Hourly${mm === "00" ? "" : ` at :${mm}`} ${parts.join(", ")}`;
    }
  }
  return `${days} ${at.join(", ")}`;
}

/** When the next run is: "in 20 min", "in 3 h 20 min" within 12 h, else "tomorrow 10:07" or "27 Dec 07:55". */
export function nextRunText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const mins = Math.round((d.getTime() - now.getTime()) / 60_000);
  if (mins < 1) return "due now";
  if (mins < 60) return `in ${mins} min`;
  if (mins < 720) return `in ${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ""}`;
  const t = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (sameDay(d, now)) return `today ${t}`;
  const tm = new Date(now);
  tm.setDate(now.getDate() + 1);
  return sameDay(d, tm) ? `tomorrow ${t}` : `${d.getDate()} ${MONTHS[d.getMonth()]} ${t}`;
}

/** The last run's result in two words for the row: "ok 10:15", "failed 13:04". */
export function lastResultShort(j: HubJob, now = new Date()): { text: string; state: "ok" | "failed" | "other" } | null {
  const { lastRunAt, lastExit } = j.run;
  if (!lastRunAt || lastExit == null) return null;
  const t = timeText(lastRunAt, now);
  if (lastExit === "0") return { text: `ok\u00a0${t}`, state: "ok" };
  if (lastExit === "stopped") return { text: `stopped\u00a0${t}`, state: "other" };
  if (lastExit === "interrupted") return { text: `interrupted\u00a0${t}`, state: "other" };
  return { text: `failed\u00a0${t} (${exitText(lastExit)})`, state: "failed" };
}

/** A failed run's exit value in words: `exit 3`, `timeout`, `signal 9`, `could not start`. A notice adds the spawn error kind. */
export function exitText(exit: string, withKind = false): string {
  if (exit === "timeout") return "timeout";
  if (exit.startsWith("spawn:")) return withKind ? `could not start (${exit.slice(6)})` : "could not start";
  if (exit.startsWith("signal:")) return `signal\u00a0${exit.slice(7)}`;
  return `exit\u00a0${exit}`;
}

export type StripMark = { at: number; kind: "plan" | "unknown" | "ok" | "failed" | "other"; manual: boolean };

const runKind = (exit: string): StripMark["kind"] => (exit === "0" ? "ok" : exit === "stopped" || exit === "interrupted" ? "other" : "failed");

/** Today's strip, as fractions of the day (0 to 1): runs that happened (from `run.recent`), earlier planned runs with no record (`unknown`), and the planned runs still to come. */
export function dayStrip(j: HubJob, now = new Date()): { marks: StripMark[]; now: number; dense: boolean } {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  const t0 = start.getTime();
  const frac = (t: number) => (t - t0) / day;
  const ran = (j.run.recent ?? []).map((r) => ({ t: new Date(r.at).getTime(), r })).filter(({ t }) => t >= t0 && t <= now.getTime());
  const marks: StripMark[] = ran.map(({ t, r }) => ({ at: frac(t), kind: runKind(r.exit), manual: r.manual }));
  let dense = false;
  if (j.job.state === "enabled") {
    const s = j.job.schedule;
    const slots: number[] = [];
    if (s.every) {
      const m = /^(\d+)([mhd])$/.exec(s.every);
      const step = m ? Number(m[1]) * { m: 60_000, h: 3_600_000, d: day }[m[2] as "m" | "h" | "d"] : 0;
      if (step && day / step > 96) dense = true;
      else if (step && j.run.nextRunAt) {
        const next = new Date(j.run.nextRunAt).getTime();
        for (let t = next - step; t >= t0; t -= step) slots.unshift(t);
        for (let t = next; t < t0 + day; t += step) slots.push(t);
      }
    } else {
      const wd = s.weekdays ?? [];
      if (!wd.length || wd.includes(now.getDay() || 7))
        for (const x of s.at ?? []) slots.push(t0 + (Number(x.slice(0, 2)) * 60 + Number(x.slice(3))) * 60_000);
      slots.sort((a, b) => a - b);
    }
    // The hub does not say when a job was approved or its schedule set: today's first recorded run is the earliest sure start.
    const since = j.run.lastRunAt ? Math.min(...ran.map((r) => r.t)) : Infinity;
    slots.forEach((t, i) => {
      if (t > now.getTime()) return void marks.push({ at: frac(t), kind: "plan", manual: false });
      if (t < since) return;
      // A planned time with no recorded run before the next planned time: lydrad ran it before it kept runs, or missed it.
      const until = slots[i + 1] ?? t0 + day;
      if (!ran.some((r) => r.t >= t && r.t < until)) marks.push({ at: frac(t), kind: "unknown", manual: false });
    });
  }
  return { marks, now: frac(now.getTime()), dense };
}

/** The last run as one phrase, and whether it failed. `lastExit` values come from hub::jobs::RunState. */
export function lastRunText(j: HubJob, now = new Date()): { text: string; failed: boolean } | null {
  const { lastRunAt, lastExit } = j.run;
  if (!lastRunAt || lastExit == null) return null;
  const t = timeText(lastRunAt, now);
  if (lastExit === "0") return { text: `last ran\u00a0${t}, exit\u00a00`, failed: false };
  if (lastExit === "stopped") return { text: `stopped by you\u00a0${t}`, failed: false };
  if (lastExit === "interrupted") return { text: `interrupted\u00a0${t} when the background hub stopped`, failed: false };
  if (lastExit === "timeout") return { text: `Stopped after the ${timeoutText(j.job.timeoutSecs)} timeout\u00a0${t}`, failed: true };
  if (lastExit.startsWith("spawn:")) return { text: `Could not start\u00a0${t} (${lastExit.slice(6)})`, failed: true };
  return { text: `Last run failed\u00a0${t}, ${exitText(lastExit)}`, failed: true };
}

export type JobGroup = "pending" | "running" | "scheduled" | "off";
export function jobGroup(j: HubJob): JobGroup {
  if (j.job.state === "pending") return "pending";
  if (j.running) return "running";
  return j.job.state === "enabled" ? "scheduled" : "off";
}

/** What a machine's state is, in one line. `seen`: when it was last reachable. */
export function machineLine(m: Machine, seen?: number): { text: string; bad?: "warn" | "hot" } {
  switch (m.state) {
    case "checking":
      return { text: "Checking…" };
    case "online":
      return { text: ["Online", m.uptime != null && uptimeText(m.uptime)].filter(Boolean).join(", ") };
    case "mismatch":
      return { text: newerApi(m) ? "Runs a newer version. Update Lydra." : "Runs an older version. Update lydrad there.", bad: "warn" };
    case "pin":
      return { text: "Certificate changed", bad: "hot" };
    case "refused":
      return { text: "Token rejected", bad: "hot" };
    case "down":
      return { text: m.name === null ? "The background hub isn't running." : "lydrad isn't running." };
    case "offline":
      return { text: `Offline, ${seen ? `last reached ${timeText(new Date(seen).toISOString())}` : "not reached since Lydra started"}` };
    default:
      return { text: m.error ?? "Could not read this machine.", bad: "hot" };
  }
}

/** The API version this window speaks (hub_view.rs `API`). */
export const newerApi = (m: Machine) => (m.apiVersion ?? 0) > 1;

/** What a machine with another API version needs. It names the machine. */
export const versionText = (m: Machine) =>
  newerApi(m) ? `${hostLabel(m.name)} runs a newer version. Update Lydra.` : `${hostLabel(m.name)} runs an older version. Update lydrad there.`;

/** A machine's line with its name in front, where no heading names it. */
export const namedLine = (m: Machine) => (m.state === "mismatch" ? versionText(m) : `${hostLabel(m.name)}: ${machineLine(m).text}`);

/** "3", or "99+" past 99. */
export const badgeText = (n: number) => (n > 99 ? "99+" : String(n));

/** The fingerprint in groups of 4, as the add flow and the machine row show it. */
export const hexOf = (s: string) => s.replace(/[^0-9a-f]/gi, "").toUpperCase();
export const groupFp = (fp: string) => hexOf(fp).replace(/(.{4})(?=.)/g, "$1 ");
export const sameFp = (a: string, b: string) => hexOf(a) === hexOf(b);
