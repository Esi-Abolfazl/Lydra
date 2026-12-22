import type { AccountStatus, StatusPayload } from "../types";

export const NOW = 1_792_152_000_000;

/** A usage-band account with a per-model split, a warning row and two new sessions. */
export const WORK: AccountStatus = {
  id: "work",
  name: "Work",
  group: null,
  label: "WORK",
  color: "#9333ea",
  solid: "#7629bb",
  side: "right",
  resolved: true,
  plan: "Max",
  newCount: 2,
  at: NOW - 240_000,
  state: "ok",
  source: "usage-band",
  removable: true,
  canTrashFolder: true,
  limits: [
    { kind: "five_hour", label: "5-hour", pct: 22, resetsAt: "2026-11-29T12:00:00Z", leftMs: 5_340_000, mark: 70.33, fullInMs: null, alert: null, ofWeekly: null },
    { kind: "seven_day_fable", label: "Fable 7-day", pct: 7, resetsAt: "2026-12-03T12:00:00Z", leftMs: 300_000_000, mark: 10, fullInMs: null, alert: null, ofWeekly: 7 },
    { kind: "seven_day", label: "7-day", pct: 41, resetsAt: "2026-12-03T12:00:00Z", leftMs: 300_000_000, mark: 50, fullInMs: 7_200_000, alert: "warn", ofWeekly: null },
  ],
  split: { shares: [{ label: "Fable", pct: 7 }], restPct: 34 },
  useNext: false,
  running: false,
  tasks: [],
};

export const HOME: AccountStatus = {
  id: "home",
  name: "Home",
  group: null,
  label: "",
  color: "#2563eb",
  solid: "#1e4fbc",
  side: "off",
  resolved: true,
  plan: null,
  newCount: 0,
  at: null,
  state: "no_data",
  source: "none",
  removable: true,
  canTrashFolder: true,
  limits: [],
  split: null,
  useNext: false,
  running: false,
  tasks: [],
};

export function payload(accounts: AccountStatus[], extra: Partial<StatusPayload> = {}): StatusPayload {
  return {
    accounts,
    groups: [],
    environmentGroups: [],
    syncActive: true,
    taskWarnings: [],
    sync: null,
    syncing: false,
    nowMs: NOW,
    syncEnabled: true,
    error: null,
    syncLine: "Not synced yet",
    accountsPath: "/cfg/lydra/accounts.json",
    ...extra,
  };
}
