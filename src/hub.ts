// Pure helpers for the hub views: names, times and the one-line job summary. No calls here.
import type { HubJob, HubNote, LogTimeFormat, Machine } from "./types";

/** The settings key of a host, as hub_view.rs stores `lastRead`. */
export const hostKey = (host: string | null) => host ?? ".";
export const hostLabel = (host: string | null) => host ?? "This Mac";

const pad = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "14:02" today, "3 Dec 14:02" on another day. */
export function timeText(iso: string | null, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return sameDay(d, now) ? hm : `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}

/** A log line's leading UTC stamp (hub/src/log.rs `utc_stamp`) in this Mac's time zone, as the Log times setting picks. */
export function logLineText(line: string, fmt: LogTimeFormat): string {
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

/** "up 3 days", "up 2 h", "up 5 min". */
export function uptimeText(secs: number): string {
  if (secs >= 86_400) return `up ${Math.floor(secs / 86_400)} day${secs >= 172_800 ? "s" : ""}`;
  if (secs >= 3_600) return `up ${Math.floor(secs / 3_600)} h`;
  return `up ${Math.max(1, Math.floor(secs / 60))} min`;
}

/** A delivery that did not reach any channel it was routed to. Returns the failed channel names. */
export function failedChannels(n: HubNote): string[] {
  return Object.entries(n.delivered)
    .filter(([k, v]) => k !== "fallback" && v !== "ok")
    .map(([k]) => k);
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function scheduleText(s: HubJob["job"]["schedule"]): string {
  if (s.every) return `Every ${s.every}`;
  const at = (s.at ?? []).join(", ");
  const wd = s.weekdays ?? [];
  if (wd.length === 0 || wd.length === 7) return `Every day at ${at}`;
  if (wd.length === 5 && [1, 2, 3, 4, 5].every((d) => wd.includes(d))) return `Weekdays at ${at}`;
  return `${wd.map((d) => WEEKDAYS[d - 1]).join(", ")} at ${at}`;
}

/** The last run as one phrase, and whether it failed. `lastExit` values come from hub::jobs::RunState. */
export function lastRunText(j: HubJob, now = new Date()): { text: string; failed: boolean } | null {
  const { lastRunAt, lastExit } = j.run;
  if (!lastRunAt || lastExit == null) return null;
  const t = timeText(lastRunAt, now);
  if (lastExit === "0") return { text: `last ran ${t}, exit 0`, failed: false };
  if (lastExit === "stopped") return { text: `stopped by you ${t}`, failed: false };
  if (lastExit === "interrupted") return { text: `interrupted ${t} when lydrad stopped`, failed: false };
  if (lastExit === "timeout") return { text: `Stopped after the ${Math.round(j.job.timeoutSecs / 60)} min timeout ${t}`, failed: true };
  if (lastExit.startsWith("spawn:")) return { text: `Could not start ${t} (${lastExit.slice(6)})`, failed: true };
  if (lastExit.startsWith("signal:")) return { text: `Last run failed ${t}, signal ${lastExit.slice(7)}`, failed: true };
  return { text: `Last run failed ${t}, exit ${lastExit}`, failed: true };
}

export type JobGroup = "pending" | "running" | "scheduled" | "off";
export function jobGroup(j: HubJob): JobGroup {
  if (j.job.state === "pending") return "pending";
  if (j.running) return "running";
  return j.job.state === "enabled" ? "scheduled" : "off";
}

/** What a machine row says under its name, and its dot. */
export function machineLine(m: Machine): { text: string; dot: "on" | "off" | "warn" | "hot"; bad?: "warn" | "hot" } {
  switch (m.state) {
    case "online":
      return { text: ["Online", m.version && `lydrad ${m.version}`, m.uptime != null && uptimeText(m.uptime)].filter(Boolean).join(" · "), dot: "on" };
    case "mismatch":
      return { text: `lydrad ${m.version ?? "?"} speaks API ${m.apiVersion ?? "?"}. This app needs API 1. Update it. Showing its data read only.`, dot: "warn", bad: "warn" };
    case "pin":
      return { text: "Certificate changed. Lydra stopped talking to it.", dot: "hot", bad: "hot" };
    case "refused":
      return { text: "The token was refused. Remove the machine and add it again.", dot: "hot", bad: "hot" };
    case "down":
      return { text: "lydrad is not running.", dot: "off" };
    case "offline":
      return { text: m.error ?? "Offline", dot: "off" };
    default:
      return { text: m.error ?? "Could not read this machine.", dot: "hot", bad: "hot" };
  }
}

/** "3", or "99+" past 99. */
export const badgeText = (n: number) => (n > 99 ? "99+" : String(n));

/** The fingerprint in groups of 4, as the add flow and the machine row show it. */
export const groupFp = (fp: string) => fp.replace(/[^0-9a-f]/gi, "").toUpperCase().replace(/(.{4})(?=.)/g, "$1 ");
export const sameFp = (a: string, b: string) => a.replace(/[^0-9a-f]/gi, "").toUpperCase() === b.replace(/[^0-9a-f]/gi, "").toUpperCase();
