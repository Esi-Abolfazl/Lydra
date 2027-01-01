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

export type AccountKind = "claude" | "gemini" | "antigravity";

export interface AccountStatus {
  id: string;
  name: string;
  /** Which tool owns this account. Omitted means Claude. */
  kind?: AccountKind;
  /** Sync group; null: not synced. */
  group: string | null;
  label: string;
  color: string;
  solid: string;
  side: "off" | "left" | "right";
  /** False while Claude's config.json has no account uuid or Gemini has no active Google account. */
  resolved: boolean;
  /** The name of another account with the same login; null when the login is its own. */
  sameLogin: string | null;
  plan: string | null;
  newCount: number;
  /** When the reading (or latest Gemini session) was taken, ms since the epoch. */
  at: number | null;
  state: "ok" | "no_data" | "unreadable";
  source: "usage-band" | "history" | "antigravity-cli" | "none";
  /** On Claude's own folder, the one a start without Lydra uses. */
  isDefault: boolean;
  /** A folder Lydra created: Remove may offer to move it to the Trash. */
  canTrashFolder: boolean;
  limits: LimitRow[];
  split: Split | null;
  /** The one account with the most room left: the one to use next. */
  useNext: boolean;
  /** A Claude window runs on this account (true when detection failed). */
  running: boolean;
  /** Another Claude window is open, listed here or not. */
  otherRunning: boolean;
  tasks: Task[];
  /** Isolated folder path for Gemini CLI profiles (`GEMINI_CLI_HOME`). */
  dataDir?: string;
  /** Active Google email for Gemini CLI profiles. */
  email?: string;
  /** Saved Gemini CLI chat sessions count in this profile. */
  sessionCount?: number;
}

export interface LastSync {
  atMs: number;
  ok: boolean;
  dry: boolean;
  /** It paused because two accounts have the same login. */
  sharedLogin?: boolean;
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
  /** False until the first-launch step for the built-in tools is answered. */
  toolsAccepted?: boolean;
}

/** settings.rs `LOG_TIME_FORMATS`. */
export type LogTimeFormat = "day" | "iso" | "time";

/** tray_icon.rs `STYLES`. */
export type TrayIcon = "dragons" | "tile" | "border";
/** Each style in its states. A `template` picture has no color of its own. */
export type TrayPictures = Record<TrayIcon, { svg: string; template: boolean }[]>;

export type SettingsPatch = Partial<Omit<Settings, "schemaVersion" | "toolsAccepted">>;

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

export type DaemonState = "enabled" | "turnedOff" | "notRegistered" | "notFound" | "starting" | "unsupported" | "translocated" | "noSystemd";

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
  schedule: { every?: string; at?: string[]; weekdays?: number[]; monthDays?: number[] };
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
  run: { lastRunAt: string | null; lastExit: string | null; lastOkAt?: string | null; nextRunAt: string | null; interrupted: boolean; recent?: RunRecord[] };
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

// ---- Setup through an agent ----
export type SetupValue = boolean | number | string | string[];
export interface SetupField {
  key: string;
  group: string;
  label: string;
  kind: "bool" | "number" | "choice" | "time" | "list" | "text";
  min?: number;
  max?: number;
  options?: { id: string; name: string }[];
  /** What an empty `text` is called. */
  none?: string;
  /** The account a sync group field is about, as the window names it. */
  who?: string;
  value: SetupValue;
  help?: string | null;
  locked: string | null;
}
/** The one request that waits. `why` is the agent's own text. */
export interface SetupAsk {
  changes: Record<string, SetupValue>;
  why: string | null;
  hash: string;
  created: string;
  addedBy: Origin;
}
export interface SetupView {
  at: string | null;
  fields: SetupField[];
  steps: string[];
  waiting: SetupAsk | null;
  last: { result: "approved" | "dismissed"; at: string; changes: Record<string, SetupValue> } | null;
}

// ---- Retro (the `review` command, from `retro.py --view`) ----
/** `upkeep` is the project checkup. */
export type ReviewMode = "daily" | "weekly" | "monthly" | "upkeep";
export type ReviewLevel = "high" | "medium" | "low";
export type Reviewer = "claude" | "chatgpt" | "gemini";
export type ReviewEffort = "low" | "medium" | "high";
/** `model` is an alias or a slug; ChatGPT's `sol` means the newest Sol. */
export interface ReviewPick { model: string; effort: ReviewEffort }
/** One brand: whether its sessions are reviewed, and by which model. */
export interface ReviewBrand extends ReviewPick { on: boolean }
export interface ReviewModelList {
  found: boolean;
  signedIn: boolean | null;
  models: { id: string; name: string; efforts: ReviewEffort[] }[];
}
export interface ReviewModels {
  claude: ReviewModelList;
  chatgpt: ReviewModelList & { sol: string | null };
  gemini: ReviewModelList;
}

export interface ReviewBox {
  id: string;
  /** The brand of the sessions it came from. */
  by: Reviewer;
  level: ReviewLevel;
  mode: ReviewMode | "notes" | "";
  /** "YYYY-MM-DD"; a saved one "YYYY-MM". */
  date: string;
  summary: string | null;
  change: { kind: "text" | "old" | "new" | "quote"; text: string }[];
  where: string[];
  why: string[];
  edits: string[];
  files: string[];
  cannotApply: string | null;
  apply: { state: "applying" | "failed"; error: string | null; at: string } | null;
}

export interface ReviewAnswered extends ReviewBox {
  outcome: "applied" | "dropped" | "undone";
  /** "YYYY-MM-DD". */
  at: string;
  words: string;
  diff: string | null;
  /** Null only when Undo works now. */
  cannotUndo: string | null;
}

export interface ReviewRun {
  id: string;
  mode: ReviewMode;
  startedAt: string;
  endedAt: string;
  result: "done" | "proposals" | "calls" | "failed" | "skipped" | "stopped";
  error: string | null;
  calls: number;
  maxCalls: number;
  proposals: number;
  maxProposals: number;
  saved: number;
  sessionsRead: number;
  sessionsWaiting: number;
  log: string[];
  by: Reviewer;
  model: string | null;
  /** The project a checkup looked at. */
  project?: string | null;
}

/** One review and its hub job. */
export interface ReviewJob {
  mode: ReviewMode;
  /** While Retro is disabled: whether it comes on with it. */
  on: boolean;
  /** "HH:MM". */
  time: string | null;
  /** 1 is Monday, or the day of the month. */
  day: number | null;
  nextRunAt: string | null;
  /** It reads sessions, or waits until another review ends. */
  running: boolean;
}

export interface ReviewLimits {
  dailyCalls: number;
  dailyProposals: number;
  weeklyProposals: number;
  notesProposals: number;
  rulesProposals: number;
  /** Absent before Retro 1.3. */
  upkeepProposals?: number;
}
export interface ReviewFolders {
  workRoots: string[];
  skillRoots: string[];
  ruleFiles: string[];
  excludeRoots: string[];
}
export interface ReviewConfig {
  limits: ReviewLimits;
  /** The lowest and highest of each limit, as the script takes them. */
  ranges: Record<Exclude<keyof ReviewLimits, "upkeepProposals">, [number, number]> & { upkeepProposals?: [number, number] };
  folders: ReviewFolders;
  /** Which reviews are on. Absent before Retro 1.3. */
  reviews?: Record<ReviewMode, boolean>;
  notices: boolean;
  claude: ReviewBrand;
  chatgpt: ReviewBrand;
  gemini: ReviewBrand;
}
export interface ReviewPatch {
  claude?: Partial<ReviewBrand>;
  chatgpt?: Partial<ReviewBrand>;
  gemini?: Partial<ReviewBrand>;
  limits?: Partial<ReviewLimits>;
  folders?: Partial<ReviewFolders>;
  notices?: boolean;
  reviews?: Partial<Record<ReviewMode, boolean>>;
}

/** `--view`: what one brand holds. */
export interface ReviewBrandData {
  /** Its files cannot be read: the lists are empty, which does not mean that nothing waits. */
  unreadable?: boolean;
  proposals: ReviewBox[];
  saved: ReviewBox[];
  answered: ReviewAnswered[];
  runs: ReviewRun[];
  reviewed: number;
}
export interface ReviewScript {
  claude: ReviewBrandData;
  chatgpt: ReviewBrandData;
  gemini?: ReviewBrandData;
  running: { mode: ReviewMode; startedAt: string; by: Reviewer } | null;
  /** Null while the settings file cannot be read; `problem` says why. */
  config: ReviewConfig | null;
  problem?: string | null;
}

/** An item of the merged lists. An id is unique within its brand only. */
export type Keyed<T> = T & { key: string };

/** Both brands in one list each (useReview.ts). */
export interface ReviewData {
  /** One brand's lists are missing here. */
  unreadable?: boolean;
  /** The settings file is broken: `config` holds the defaults, and no review runs. */
  noSettings?: boolean;
  proposals: Keyed<ReviewBox>[];
  saved: Keyed<ReviewBox>[];
  answered: Keyed<ReviewAnswered>[];
  runs: Keyed<ReviewRun>[];
  running: ReviewScript["running"];
  config: ReviewConfig;
}

export interface ReviewPreview {
  sessions: { title: string; project: string; date: string; parts: number }[];
  skipped: { title: string; reason: string }[];
  calls: number;
  maxCalls: number;
  waitingAfter: number;
  ruleFiles: number;
  saved: number;
  /** What the daily review also runs: one that failed or was missed. */
  modesDue: ReviewMode[];
}
/** Null for a brand that is off. */
export type ReviewPreviews = Record<Reviewer, ReviewPreview | { error: string } | null>;

export interface ReviewView {
  state: "unsupported" | "missing" | "needsHub" | "needsClaude" | "new" | "older" | "on" | "disabled";
  problem: string | null;
  version: string | null;
  /** "HH:MM". */
  time: string | null;
  nextRunAt: string | null;
  /** Null while the package still runs every review in one job. */
  reviews: ReviewJob[] | null;
  /** `problem`: why a brand that is on cannot review. Null when nothing was looked up. */
  brands: Record<Reviewer, { signedIn: boolean | null; problem: string | null }> | null;
  older: { folder: string; proposals: number; saved: number; answers: number; reviewed: number; chatgpt: boolean; gemini?: boolean } | null;
  data: ReviewData | null;
}
/** The view as the backend sends it, before the merge. */
export type ReviewSent = Omit<ReviewView, "data"> & { data: ReviewScript | null };

export type ReviewOp =
  | { op: "view" | "preview" | "models" | "stop" | "disable" | "takeOver" | "download" }
  | { op: "set"; patch: ReviewPatch }
  | { op: "note"; id: string; by: Reviewer; words: string }
  | { op: "drop" | "undo" | "apply"; id: string; by: Reviewer }
  | { op: "run"; mode: ReviewMode }
  | { op: "review"; mode: ReviewMode; on?: boolean; day?: number; time?: string }
  | { op: "enable"; patch?: ReviewPatch; time?: string };

// ---- Built-in tools (tools/delivery.rs). ----
export interface ToolState {
  version: string | null;
  /** A higher version Lydra can install. */
  newer: string | null;
  /** Null when Claude did not say. Always null for Retro: `ReviewView` says it. */
  on: boolean | null;
  /** Asked for, and not installed yet. */
  wanted: boolean;
  /** An install or update runs. */
  working: boolean;
  problem: string | null;
}
export interface ToolsView {
  /** False on Windows: then the rest says nothing. */
  supported: boolean;
  accepted: boolean;
  /** The `claude` command is here. */
  claude: boolean;
  band: ToolState | null;
  retro: ToolState | null;
}
export type ToolName = "lydra-band" | "retro";
export type ToolsOp =
  | { op: "view" | "check" }
  | { op: "accept"; band: boolean; retro: boolean }
  | { op: "set"; tool: ToolName; on: boolean }
  | { op: "update"; tool: ToolName };
