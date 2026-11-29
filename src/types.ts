export type Alert = "warn" | "hot";

export interface LimitRow {
  kind: string;
  label: string;
  pct: number;
  resetsAt: string | null;
  leftMs: number | null;
  mark: number | null;
  fullInMs: number | null;
  alert: Alert | null;
  ofWeekly: number | null;
}

export interface Share {
  label: string;
  pct: number;
}

/** The 7-day bar split: every per-model share, then the rest. */
export interface Split {
  shares: Share[];
  restPct: number;
}

export interface AccountStatus {
  id: string;
  name: string;
  label: string;
  color: string;
  solid: string;
  side: "off" | "left" | "right";
  /** False while Claude's config.json has no account uuid. */
  resolved: boolean;
  plan: string | null;
  newCount: number;
  /** When the reading was taken, ms since the epoch. */
  at: number | null;
  state: "ok" | "no_data" | "unreadable";
  source: "usage-band" | "history" | "none";
  /** False for the default account: it cannot be removed. */
  removable: boolean;
  limits: LimitRow[];
  split: Split | null;
}

export interface LastSync {
  atMs: number;
  ok: boolean;
  dry: boolean;
}

export interface StatusPayload {
  accounts: AccountStatus[];
  sync: LastSync | null;
  syncing: boolean;
  nowMs: number;
  syncEnabled: boolean;
  error: string | null;
  /** The sync line as the tray shows it. */
  syncLine: string;
  /** Full path of accounts.json. */
  accountsPath: string;
}

export interface Settings {
  schemaVersion: number;
  showInDock: boolean;
  openAtLogin: boolean;
  autoUpdate: boolean;
  syncIntervalSecs: number;
}

export type SettingsPatch = Partial<Omit<Settings, "schemaVersion">>;

export interface SettingsView {
  settings: Settings;
  os: string;
  /** False in a development build: the login item is never registered there. */
  loginAvailable: boolean;
  warning: string | null;
}
