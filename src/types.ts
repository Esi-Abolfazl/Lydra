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

export interface Task {
  id: string;
  name: string;
  enabled: boolean;
  kind: "code" | "cowork";
  /** ISO text as Claude wrote it. */
  lastRunAt: string | null;
  /** One-off fire time, ms since the epoch. */
  fireAt: number | null;
  cron: string | null;
  /** The file sits in an old account folder: Claude never runs it. */
  stale: boolean;
}

export interface AccountStatus {
  id: string;
  name: string;
  /** Sync group; null: not synced. */
  group: string | null;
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
  /** A folder Lydra created: Remove may offer to move it to the Trash. */
  canTrashFolder: boolean;
  limits: LimitRow[];
  split: Split | null;
  /** The one account with the most room left: the one to use next. */
  useNext: boolean;
  /** A Claude window runs on this account (true when detection failed). */
  running: boolean;
  tasks: Task[];
}

export interface LastSync {
  atMs: number;
  ok: boolean;
  dry: boolean;
}

export interface StatusPayload {
  accounts: AccountStatus[];
  /** Every sync group name in use, sorted. */
  groups: string[];
  /** The `groups` whose accounts share their saved environments too. */
  environmentGroups: string[];
  /** At least one group has 2 or more accounts. */
  syncActive: boolean;
  /** Scheduled-task problems, one line each. */
  taskWarnings: string[];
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
  logTimeFormat: LogTimeFormat;
  trayIcon: TrayIcon;
}

/** settings.rs `LOG_TIME_FORMATS`. */
export type LogTimeFormat = "day" | "iso" | "time";

/** tray_icon.rs `STYLES`. */
export type TrayIcon = "dragons" | "tile" | "border";
/** Each style in its states. A `template` picture has no color of its own. */
export type TrayPictures = Record<TrayIcon, { svg: string; template: boolean }[]>;

export type SettingsPatch = Partial<Omit<Settings, "schemaVersion">>;

export interface SettingsView {
  settings: Settings;
  os: string;
  /** False in a development build: the login item is never registered there. */
  loginAvailable: boolean;
  warning: string | null;
}

// ---- Background hub (hub_view.rs). `host` null is this Mac. ----

/** "checking": saved, and its first status has not answered yet. */
export type MachineState = "checking" | "online" | "down" | "offline" | "pin" | "refused" | "mismatch" | "error";

export interface Machine {
  /** null is this Mac. */
  name: string | null;
  url: string | null;
  fingerprint: string | null;
  state: MachineState;
  version?: string;
  apiVersion?: number;
  uptime?: number;
  /** The token can approve, enable and configure. */
  owner?: boolean;
  error?: string;
}

export type DaemonState = "enabled" | "turnedOff" | "notRegistered" | "notFound" | "starting" | "unsupported" | "translocated";

export interface MachinesView {
  machines: Machine[];
  /** Settings key (`.` is this Mac) to the newest ID marked read. */
  lastRead: Record<string, string>;
  /** Settings key to IDs after its watermark that the owner marked read one by one. */
  readIds: Record<string, string[]>;
  daemon: DaemonState;
  /** Why the saved machines could not be read: `machines` then holds this Mac and what the window knew. */
  hostsError?: string | null;
}

export type NoteLevel = "error" | "success" | "warning" | "info";

export interface JobRun {
  /** The job's name; empty in notices from before 0.4.3. */
  job: string;
  command: string;
  /** The job's exit value: `3`, `timeout`, `signal:9`, `spawn:NotFound`. */
  exit: string;
  ranSecs: number;
  output: { text: string; err: boolean }[];
}

export interface HubNote {
  id: string;
  ts: string;
  host: string;
  source: string;
  title: string;
  message: string;
  /** Longer text the sender adds for the opened notification. */
  details?: string;
  /** Unset is info. */
  level?: NoteLevel;
  /** The failed job run, for a failure notice from lydrad. */
  run?: JobRun;
  open_path: string | null;
  /** Channel to `ok`, `error:<kind>` or `skipped:level:<warn|error>` (older entries: `skipped:level`); `fallback` to `desktop:ok` or `desktop:error:<kind>`. */
  delivered: Record<string, string>;
  /** Channel to why it was picked: `default` or `on`. Missing on entries from before channel defaults. */
  routed?: Record<string, string>;
  /** The key the channel exceptions matched. Missing on entries from before channel defaults. */
  rule?: string;
  addedBy?: Origin;
  /** A copy this Mac relayed from another machine; `useHub` moves it onto the original as `relayed`. */
  via?: { host: string; id: string };
  /** What this Mac's channels did with another machine's notification. */
  relayed?: Pick<HubNote, "delivered" | "routed" | "rule">;
}

/** Added by: `app` and `appName` come from the token; the rest are the caller's claims. */
export interface Origin {
  app: string;
  appName: string;
  session?: string;
  entrypoint?: string;
  cwd?: string;
  model?: string;
  client?: string;
}

export interface JobSpec {
  name: string;
  schedule: { every?: string; at?: string[]; weekdays?: number[] };
  cmd: string[];
  cwd: string | null;
  env: Record<string, string>;
  timeoutSecs: number;
  state: "pending" | "enabled" | "disabled";
  createdBy: string;
  /** Missing on jobs from before 0.3.0. */
  addedBy?: Origin;
  changedBy?: Origin;
}

/** One run from the last 24 hours (hub/src/jobs.rs `RunRecord`). `exit` takes `lastExit` values. */
export interface RunRecord {
  at: string;
  exit: string;
  manual: boolean;
}

export interface HubJob {
  job: JobSpec;
  /** SHA-256 of `job.json`: approve sends it back. */
  specHash: string | null;
  /** A pending change: an agent's edit waiting for approval. */
  change: { job: JobSpec; addedBy: Origin | null; created: string; hash: string } | null;
  run: { lastRunAt: string | null; lastExit: string | null; nextRunAt: string | null; interrupted: boolean; recent?: RunRecord[] };
  running: boolean;
}

export interface AgentApp {
  slug: string;
  name: string;
  created?: string;
  legacy?: boolean;
}

export interface AdoptedJob {
  label: string;
  program: string[];
  schedule: string | null;
  stdoutPath: string | null;
  stderrPath: string | null;
  loaded: boolean;
  state: string | null;
  pid: number | null;
  lastExit: number | null;
  runs: number | null;
  error: string | null;
}

export interface LiveSession {
  pid: number;
  start: number;
  account: string | null;
  dataDir: string;
  sessionId: string | null;
  title: string | null;
  cwd: string | null;
}

export type ChannelKind = "desktop" | "telegram" | "webhook";
export type ChannelReach = "all" | "none";
export type ChannelLevel = "all" | "warn" | "error";
export type Toggle = "on" | "off";

/** The outcome of one delivery or test: `error` is a short kind such as `timeout` or `status:401`. */
export interface ChannelResult {
  at: string;
  ok: boolean;
  error: string | null;
}

export interface HubChannel {
  name: string;
  kind: ChannelKind;
  default: ChannelReach;
  level: ChannelLevel;
  chatId?: string;
  url?: string;
  /** A secret is saved for it. Its value never comes back. */
  secret: boolean;
  lastTest: ChannelResult | null;
  lastDelivery: ChannelResult | null;
  /** Every source with a stored exception for it, inactive ones too. */
  storedFor: string[];
}

/** A channel as shared state holds it: the open channel's Setup reads the address and chat ID for itself. */
export type ChannelState = Omit<HubChannel, "chatId" | "url">;

/** What the window keeps in shared state: no address or chat ID, which can carry a token. */
export type ChannelSummary = Pick<HubChannel, "name" | "kind" | "default" | "level" | "lastTest" | "lastDelivery">;

export interface ChannelsView {
  channels: HubChannel[];
  /** The kinds this machine can send. */
  kinds: ChannelKind[];
}

/** What `PUT /v1/channels/{name}` takes. Absent fields keep their value; an empty string clears. */
export interface ChannelBody {
  kind: ChannelKind;
  default?: ChannelReach;
  level?: ChannelLevel;
  chatId?: string;
  url?: string;
  secret?: string;
  /** `new` never overwrites a channel, `there` never makes one that is gone. */
  expect?: "new" | "there";
}

/** One rule key (`job.<name>` or a declared source) and what it does now. */
export interface HubSource {
  source: string;
  /** The job's name when this key is a job's; null otherwise. */
  job: string | null;
  pending: boolean;
  /** A `job.` key with no job that still has stored settings (removable). */
  orphan: boolean;
  /** Active exceptions only: the ones that differ from the channel's current default. */
  exceptions: Record<string, Toggle>;
  channels: { name: string; sends: boolean; reason: "default" | "on" | "off"; level: ChannelLevel; default: ChannelReach }[];
}

export interface HubConfig {
  remote: { enabled: boolean; port: number };
  tz: string | null;
}
