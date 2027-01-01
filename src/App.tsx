import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { ConfirmDialog, DiscardDialog, isDirty, passDirty } from "./components/Discard";
import * as api from "./api";
import { AccountList, AccountsMenu, ErrorLine, SyncLine, sectionsOf } from "./components/Accounts";
import AccountDetails, { AccountHead } from "./components/AccountDetails";
import TwoPane, { Pane, PaneBar } from "./components/TwoPane";
import NeedsDetails, { headOf, type DecisionKind, type Owned } from "./components/NeedsDetails";
import AddAccount from "./components/AddAccount";
import { BackIcon, NeedsYouIcon, PlusIcon, SidebarIcon, UpdateIcon } from "./components/icons";
import { PlaceMenu, placeLabel, PLACES, Sidebar, useLayout, type Marks, type Place } from "./components/Frame";
import { NeedsList, NeedsStates, pendingReads, readErrors, unreadNotices, type RowAct } from "./components/NeedsYou";
import { Callout, Empty, Failed, Loading } from "./components/Views";
import { foldedJobs, needsYou, type NeedsItem } from "./needsYou";
import { useTools } from "./useTools";
import ToolsGroup from "./components/ToolsGroup";
import ToolsStep from "./components/ToolsStep";
import { useDismissedJobs } from "./useDismissedJobs";
import Settings from "./components/Settings";
import { HubCallout, HostProblems, NoticeFoot, OfflineLines, machineNotices, startHub, type HostFilter } from "./components/HubViews";
import { Jobs, JobsTools, jobDecs, jobReadErrors, jobRows, jobTarget, launchdTarget, rowName, StateMark, subjectOf, VERB, type JobRow } from "./components/Jobs";
import JobDetails from "./components/JobDetails";
import LaunchdSheet from "./components/LaunchdSheet";
import { HubReadError, NotesList, NotesTools, NotesTop, deleteFail, failedNote, hubReadText, markFail, noteReadErrors, useNotes, type Note } from "./components/Notifications";
import { ARM_MS } from "./components/useSettled";
import { nudge } from "./components/motion";
import NoteDetails, { NoteHead } from "./components/NoteDetails";
import Sessions, { useStops } from "./components/Sessions";
import AddChannel from "./components/AddChannel";
import ChannelDetails from "./components/ChannelDetails";
import { MAC, shortcut, thisComputer, WINDOWS } from "./system";
import { ChanTop, ChannelList, Dotted, channelNotices, NO_OWNER, SourceList, channelRowId, channelRows, parseRow, sourceRowId, sourceRows, usable, type ChanTab } from "./components/Channels";
import SourceDetails from "./components/SourceDetails";
import { KIND_LABEL } from "./components/ChannelParts";
import AgentsPage, { CliButtonsAlone } from "./components/Agents";
import AddMachine, { type Again } from "./components/AddMachine";
import { MachineDetails, MachineList, machineRowId, type ShowPlace } from "./components/Machines";
import { isHidden, shownName } from "./format";
import { badgeText, claimText, exitText, hostKey, hostLabel, nextRunText } from "./hub";
import { about, other, unreadOf, useHub, type Failure } from "./useHub";
import { useReview } from "./useReview";
import { troubles } from "./components/reviewText";
import Review, { hasPanes, reviewHead, type ReviewTab } from "./components/Review";
import { checkForUpdate, downloadUpdate, installBeforeQuit, installUpdate, nextUpdatePhase, restartToUpdate, type UpdatePhase } from "./update";
import type { AccountKind, Machine, SettingsPatch, SettingsView, StatusPayload } from "./types";
import { useZoom } from "./zoom";

const REFRESH_MS = 30_000;
const UPDATE_EVERY_MS = 6 * 3_600_000;
const UPDATE_RETRY_MS = 5 * 60_000;

/** An owner's action on a Needs You item or a job, from the press until its item left or changed. */
interface Entry extends Owned {
  /** `acts` at the press: a move of the focus only follows if there was none since. */
  start: number;
  /** When a run stops being polled, whatever the hub says. */
  until?: number;
  /** The version it was sent for. */
  v: string;
  /** It was a Needs You item at the press: the entry leaves with the item. */
  listed: boolean;
  /** Remove: the row that takes the removed one's place. */
  next?: string;
  /** A success was announced while the machine could not be read, so its item is not known to have left. */
  told?: boolean;
}

/** hub_view.rs's words for a change that left before the owner's press. */
const CHANGE_GONE = "This change is gone.";
const SUBJECT: Partial<Record<DecisionKind, string>> = { start: "Background hub", sync: "Sync", approveSetup: "Setup", dismissSetup: "Setup" };
const SAID: Partial<Record<DecisionKind, string>> = { approve: "Job approved.", approveChange: "Change approved.", dismiss: "Change dismissed.", start: "Starting the background hub.", sync: "Sync finished.", approveSetup: "Setup approved.", dismissSetup: "Request dismissed.", dismissJob: "Failure dismissed." };
const saidOf = (d: Entry) => SAID[d.kind] ?? `${claimText(d.name)} ${({ stop: "stopped", enable: "enabled", disable: "disabled", remove: "removed", run: "started" } as Partial<Record<DecisionKind, string>>)[d.kind]}.`;
/** Decided the moment the request succeeds. The others are over only when their item left. */
const AT_ONCE: ReadonlySet<DecisionKind> = new Set<DecisionKind>(["approve", "approveChange", "dismiss", "approveSetup", "dismissSetup", "dismissJob", "stop", "enable", "disable", "remove"]);
const OF_A_JOB: ReadonlySet<string> = new Set(["approval", "change", "job", "channel", "act"]);

/** A page of its own under a place: "Agents and command line". */
type SetupPage = "cli";
const PAGE_TITLES: Record<SetupPage, string> = { cli: "Agents and command line" };

/** A page under a place. Its details replace the list, and Back returns to it. */
type Nav = { place: Place; page: SetupPage | null; row?: string; /** The Sources view of Channels. */ tab?: "sources"; /** A cross link: Back returns to the origin. */ link?: boolean };

/** Sources is a second list under the Channels place. */
type ListKey = Place | "sources";
const listKey = (n: Nav): ListKey => (n.place === "channels" && n.tab ? "sources" : n.place);

/** What a list beside details keeps. `chosen`: the user picked it, so one column shows its details. */
function useSelection() {
  const [selected, setSelected] = useState<string | null>(null);
  const [chosen, setChosen] = useState(false);
  /** The list's scroll offset, kept while its details or another place show. */
  const scroll = useRef(0);
  return { selected, setSelected, chosen, setChosen, scroll };
}

/** What a "Restart to update" or "Install and restart" could not do. */
const updateFailed = (what: "download" | "install", v: string | null) => `Could not ${what} v${v}. Try again.`;

const heading = () => document.querySelector<HTMLElement>(".bar h1 button") ?? document.querySelector<HTMLElement>(".bar h1") ?? document.querySelector<HTMLElement>("h1.page-title") ?? document.querySelector<HTMLElement>(".back");
const noFocus = () => !document.activeElement || document.activeElement === document.body;

/** Set while a row that is still loading waits for focus. */
let waiting: MutationObserver | null = null;

/** Focus an element that may still be loading. */
function focusWhenThere(selector: string) {
  waiting?.disconnect();
  waiting = null;
  const found = () => {
    const el = document.querySelector<HTMLElement>(selector);
    el?.focus();
    return !!el;
  };
  if (found()) return;
  // Waiting ends when the user has moved on. The control that started the move still counts as not moved.
  const from = document.activeElement;
  const seen = new MutationObserver(() => {
    if ((noFocus() || document.activeElement === from) && !found()) return;
    seen.disconnect();
    waiting = null;
  });
  waiting = seen;
  seen.observe(document.body, { childList: true, subtree: true });
  setTimeout(() => {
    if (waiting !== seen) return;
    seen.disconnect();
    waiting = null;
    if (noFocus()) heading()?.focus();
  }, 3000);
}
const rowSelector = (id: string) => `[data-row-id="${CSS.escape(id)}"]`;

/** An account that `ids` does not know goes last. */
const inOrder = (p: StatusPayload, ids: string[] | null): StatusPayload => {
  if (!ids) return p;
  const at = (id: string) => (ids.includes(id) ? ids.indexOf(id) : ids.length);
  return { ...p, accounts: [...p.accounts].sort((x, y) => at(x.id) - at(y.id)) };
};

export default function App() {
  const [payload, setPayload] = useState<StatusPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<{ list: Nav[]; at: number }>({ list: [{ place: "accounts", page: null }], at: 0 });
  /** The way out that waits for the discard confirm. */
  const [ask, setAsk] = useState<(() => void) | null>(null);
  const [filter, setFilter] = useState<HostFilter>(undefined);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [settingsDone, setSettingsDone] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** "Edit order" is on in Accounts. */
  const [orderOn, setOrderOn] = useState(false);
  const dragging = useRef(false);
  /** The details show the label and color form. */
  const [editing, setEditing] = useState(false);
  /** The open form's Cancel is off, so Back does nothing either. */
  const [cancelOff, setCancelOff] = useState(false);
  const [opening, setOpening] = useState<ReadonlySet<string>>(new Set());
  const [openErrors, setOpenErrors] = useState<Record<string, string>>({});
  /** The account shown beside the list. Set once from "use next"; a later poll never moves it. */
  const accounts = useSelection();
  const { selected, setSelected, setChosen } = accounts;
  /** The Needs You item beside its list, by item ID. */
  const needs = useSelection();
  /** The notification beside its list, by `hostKey/id`. */
  const notes = useSelection();
  /** The job beside its list, by row ID. */
  const jobsSel = useSelection();
  /** The channel and the source beside their lists, by row ID. */
  const chanSel = useSelection();
  const srcSel = useSelection();
  const machSel = useSelection();
  const reviewSel = useSelection();
  const [reviewTab, setReviewTab] = useState<ReviewTab>("proposals");
  /** The Add a machine form, which takes the place of the details. */
  const [addMach, setAddMach] = useState<{ n: number; again?: Again } | null>(null);
  const addMachNow = useRef(addMach);
  addMachNow.current = addMach;
  const addMachN = useRef(0);
  /** The sidebar shows only its icons. */
  useZoom();
  const [rail, setRail] = useState(() => localStorage.getItem("lydra.rail") === "1");
  useEffect(() => localStorage.setItem("lydra.rail", rail ? "1" : "0"), [rail]);
  const [chanQ, setChanQ] = useState("");
  const [srcQ, setSrcQ] = useState("");
  /** The Add channel form, which takes the place of the details. */
  const [addChan, setAddChan] = useState<{ host: string | null | undefined; n: number; /** Opened by a link: Cancel steps back. */ link: boolean } | null>(null);
  const addChanNow = useRef(addChan);
  addChanNow.current = addChan;
  const addChanN = useRef(0);
  /** The channel added here last: its details say so. */
  const [newChan, setNewChan] = useState<{ id: string; lost: boolean } | null>(null);
  /** A plain line under a list ("phone removed."). It goes at the next action; a failure stands in front of it. */
  const [plain, setPlain] = useState<string | null>(null);
  /** The view of Channels shown last. */
  const lastTab = useRef<"sources" | undefined>(undefined);
  const [sheet, setSheet] = useState(false);
  /** What the last decision about the open job did. `at`: the job's run and state then; another one ends the line. */
  const [jobSaid, setJobSaid] = useState<{ id: string; text: string; at: string; first?: string } | null>(null);
  /** The line under the list after a job was removed. */
  const [removedJob, setRemovedJob] = useState<string | null>(null);
  /** The places with a list beside details. `own`: the open item keeps the focus with its details. */
  const lists: Partial<Record<ListKey, { sel: ReturnType<typeof useSelection>; rowId: (id: string) => string; own?: boolean }>> = {
    accounts: { sel: accounts, rowId: (id) => id },
    needs: { sel: needs, rowId: (id) => `needs/${id}`, own: true },
    notifications: { sel: notes, rowId: (id) => `note/${id}`, own: true },
    jobs: { sel: jobsSel, rowId: (id) => id, own: true },
    channels: { sel: chanSel, rowId: (id) => id, own: true },
    sources: { sel: srcSel, rowId: (id) => id, own: true },
    machines: { sel: machSel, rowId: (id) => id, own: true },
    review: { sel: reviewSel, rowId: (id) => `review/${id}`, own: true },
  };
  const closeAdds = () => {
    setAdding(false);
    setAddChan(null);
    setAddMach(null);
  };
  /** The owner's actions on Needs You items, by item ID. The details and the rows read them. */
  const [decs, setDecs] = useState<Record<string, Entry>>({});
  const [restartingAll, setRestartingAll] = useState(false);
  const [askRestart, setAskRestart] = useState(false);
  /** Accounts being removed (ID to "folder to the Trash") and moved: they outlive the details that started them. */
  const [removing, setRemoving] = useState<Record<string, boolean>>({});
  const [moving, setMoving] = useState<ReadonlySet<string>>(new Set());
  /** What to focus after the next render, and what to announce. */
  const [moved, showMoved] = useState<{ focus?: string; text?: string; n: number } | null>(null);
  /** `n` renews the live text, so the same words twice are read twice. */
  const setMoved = useCallback((m: { focus?: string; text?: string } | null) => showMoved((o) => m && { ...m, n: (o?.n ?? 0) + 1 }), []);
  const [syncError, setSyncError] = useState<string | null>(null);
  const latest = useRef(0);
  const applied = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Counts clicks and key presses: an action that ends moves the focus only if there was none since it began. */
  const acts = useRef(0);

  /** An order of the accounts that is not saved yet: a status read in the meantime keeps it. */
  const newOrder = useRef<string[] | null>(null);
  // A result applies unless a newer one already did, so a slow old read never overwrites fresh data.
  // The caller gets its own read either way.
  const refresh = useCallback(async (): Promise<StatusPayload | null> => {
    const mine = ++latest.current;
    try {
      const p = inOrder(await api.getStatus(), newOrder.current);
      if (mine > applied.current) {
        applied.current = mine;
        setPayload(p);
        setError(null);
      }
      return p;
    } catch (e) {
      if (mine > applied.current) {
        applied.current = mine;
        setError(`Could not read status: ${e}`);
      }
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      clearTimeout(later.current);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  useEffect(() => {
    api.getSettings().then((v) => {
      setSettings(v);
      if (v.warning) setWarning(v.warning);
    }, (e) => setSettingsError(`Could not read settings: ${e}`)).finally(() => setSettingsDone(true));
    const un = api.onNavigate((p) => navigate.current(p));
    return () => void un.then((f) => f());
  }, []);

  // App owns the one update state. The refs mirror it so a check fired right after a phase change sees it.
  const [updatePhase, setUpdatePhaseState] = useState<UpdatePhase | null>(null);
  const [updateVersion, setUpdateVersionState] = useState<string | null>(null);
  const [updateProgress, setUpdateProgress] = useState(0);
  const phaseRef = useRef<UpdatePhase | null>(null);
  const versionRef = useRef<string | null>(null);
  const setPhase = (p: UpdatePhase | null) => {
    phaseRef.current = p;
    setUpdatePhaseState(p);
  };
  const setVersion = (v: string | null) => {
    versionRef.current = v;
    setUpdateVersionState(v);
  };
  const autoUpdateRef = useRef(false);
  autoUpdateRef.current = settings?.settings.autoUpdate ?? false;
  const osRef = useRef("");
  osRef.current = settings?.os ?? "";
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Always runs, whatever the automatic-install setting says. Resolves true when a release is known; rejects on failure.
  const runUpdateCheck = async (): Promise<boolean> => {
    if (phaseRef.current === "downloading") return true;
    const next = nextUpdatePhase({ phase: phaseRef.current, version: versionRef.current }, await checkForUpdate());
    if (next.phase !== phaseRef.current) setPhase(next.phase);
    setVersion(next.version);
    return next.phase !== null;
  };

  // Resolves true once the update is on disk.
  const download = async (): Promise<boolean> => {
    if (phaseRef.current !== "available") return phaseRef.current === "ready";
    setPhase("downloading");
    setUpdateProgress(0);
    try {
      await downloadUpdate(setUpdateProgress);
      setPhase("ready");
      untell(about("update"));
      return true;
    } catch (e) {
      void api.logMessage(`update download failed: ${e}`);
      setPhase("available");
      return false;
    }
  };

  // Windows only downloads: its installer closes the app, so install runs on Quit or on "Restart to update".
  const autoInstall = async () => {
    if (!autoUpdateRef.current || !(await download()) || osRef.current === "windows") return;
    await installUpdate().catch((e) => void api.logMessage(`update install failed: ${e}`));
  };

  const backgroundCheck = () => {
    clearTimeout(retry.current);
    runUpdateCheck().then(autoInstall, (e) => {
      void api.logMessage(`update check failed: ${e}`);
      retry.current = setTimeout(backgroundCheck, UPDATE_RETRY_MS);
    });
  };

  useEffect(() => {
    if (!settingsDone) return;
    backgroundCheck();
    const t = setInterval(backgroundCheck, UPDATE_EVERY_MS);
    return () => {
      clearInterval(t);
      clearTimeout(retry.current);
    };
  }, [settingsDone]);

  const onRestart = async () => {
    setRestarting(true);
    untell(about("update"));
    const failed = (what: "download" | "install") => tell(undefined, other("update", updateFailed(what, versionRef.current)));
    try {
      if (!(await download())) failed("download");
      // A form that is changed stays: the update is then ready, with "Restart to update".
      else await restartToUpdate(isDirty, osRef.current === "windows");
    } catch (e) {
      void api.logMessage(`restart to update failed: ${e}`);
      failed("install");
      setPhase("ready");
    } finally {
      setRestarting(false);
    }
  };

  // The tray's Quit (Windows): install a downloaded update, then quit.
  useEffect(() => {
    const un = api.onRequestQuit(() => void installBeforeQuit(api.quitApp, (m) => void api.logMessage(m)));
    return () => void un.then((f) => f());
  }, []);

  const without = (s: ReadonlySet<string>, id: string) => new Set([...s].filter((x) => x !== id));
  const nameOf = (p: StatusPayload | null | undefined, id: string) => {
    const a = p?.accounts.find((x) => x.id === id);
    return a ? shownName(a) : "Account";
  };

  const onOpen = async (id: string) => {
    if (opening.has(id) || id in removing) return;
    setOpening((s) => new Set(s).add(id));
    setOpenErrors(({ [id]: _gone, ...rest }) => rest);
    try {
      await api.openAccount(id);
    } catch (e) {
      setOpenErrors((m) => ({ ...m, [id]: String(e) }));
    } finally {
      setOpening((s) => without(s, id));
      void refresh();
    }
  };

  // An account that was closed and now runs was opened another way: its failed Open is over.
  const wasRunning = useRef<Record<string, boolean>>({});
  useEffect(() => {
    if (!payload) return;
    const opened = payload.accounts.filter((a) => a.running && wasRunning.current[a.id] === false).map((a) => a.id);
    wasRunning.current = Object.fromEntries(payload.accounts.map((a) => [a.id, a.running]));
    if (opened.length) setOpenErrors((m) => Object.fromEntries(Object.entries(m).filter(([id]) => !opened.includes(id))));
  }, [payload]);

  const onSaveFrame = async (id: string, color: string, label: string): Promise<string | null> => {
    try {
      await api.saveFrame(id, color, label);
      untell(about(`account label ${id}`));
      void refresh();
      setMoved({ text: "Label and color saved." });
      return null;
    } catch (e) {
      return String(e);
    }
  };

  /** The account the finished Add made, and which Add form is on screen. */
  const added = useRef<{ id: string; name: string } | null>(null);
  const addForm = useRef(0);
  const onAddAccount = async (name: string, defaultFolder: boolean, kind?: AccountKind): Promise<string | null> => {
    const form = addForm.current;
    try {
      if (kind === "gemini") await api.addAccount(name, false, "gemini");
      else if (kind === "antigravity") await api.addAccount(name, defaultFolder, "antigravity");
      else await api.addAccount(name, defaultFolder);
    } catch (e) {
      return String(e);
    }
    untell(about(`add account ${name}`));
    const before = new Set(payload?.accounts.map((a) => a.id));
    const id = (await refresh())?.accounts.find((a) => !before.has(a.id))?.id;
    if (!id) return null;
    if (view.current.adding && addForm.current === form) {
      added.current = { id, name };
      setSelected(id);
      setChosen(true);
    } else setMoved({ text: `${name} added.` });
    return null;
  };
  // Saved or cancelled: the new account's Open, else back to +.
  const closeAdd = () => {
    const made = added.current;
    added.current = null;
    setAdding(false);
    // In one column the way back to the list is one effect's job (below); the new account's details are not the list.
    if (layout !== "narrow" || made) nudge(-1, ".pane-details");
    setMoved(made
      ? { focus: `.pin [data-open-for="${CSS.escape(made.id)}"]`, text: `${made.name} added.` }
      : { focus: '[aria-label="Add account"].icon-btn' });
  };

  const onRemoveAccount = async (id: string, trashFolder: boolean): Promise<string | null> => {
    const order = payload ? sectionsOf(payload).order : [];
    const at = order.indexOf(id);
    const next = order[at + 1] ?? order[at - 1];
    const name = nameOf(payload, id);
    const start = acts.current;
    const mine = view.current.selected === id;
    const removed = () => {
      const text = `${name} removed.`;
      if (view.current.onAccounts) setPlain(text);
      // The owner who moved on keeps their place.
      if (!mine || acts.current !== start || !view.current.onAccounts) return setMoved({ text });
      setSelected(next ?? null);
      setChosen(false);
      setMoved({ focus: next ? rowSelector(next) : ".empty-state .title", text });
    };
    setRemoving((m) => ({ ...m, [id]: trashFolder }));
    try {
      try {
        await api.removeAccount(id, trashFolder);
        for (const act of ["label", "move", "remove"]) untell(about(`account ${act} ${id}`));
      } catch (e) {
        // The entry can be gone while the Trash step failed: its details are gone too, so the text goes to the list.
        const p = await refresh();
        if (!p || p.accounts.some((x) => x.id === id)) return String(e);
        tell(undefined, other(`account remove ${id}`, `${name}: ${e}`));
        removed();
        return null;
      }
      await refresh();
      removed();
      return null;
    } finally {
      setRemoving(({ [id]: _done, ...rest }) => rest);
    }
  };

  // The row remounts in its new section, so focus and the announcement run after the new list renders.
  const onSetGroup = async (id: string, group: string | null): Promise<string | null> => {
    const start = acts.current;
    const name = nameOf(payload, id);
    setMoving((s) => new Set(s).add(id));
    try {
      await api.setAccountGroup(id, group);
      untell(about(`account move ${id}`));
    } catch (e) {
      return String(e);
    } finally {
      setMoving((s) => without(s, id));
    }
    await refresh();
    const idle = acts.current === start && view.current.selected === id;
    setMoved({ focus: idle ? `[data-move-for="${CSS.escape(id)}"]` : undefined, text: group ? `${name} moved to ${group}.` : `${name} no longer syncs.` });
    return null;
  };

  // The rows move at once. The saves run one after the other, so the last order wins.
  const orders = useRef(Promise.resolve());
  const onReorder = (ids: string[]) => {
    newOrder.current = ids;
    setPayload((p) => p && inOrder(p, ids));
    orders.current = orders.current.then(async () => {
      try {
        await api.reorderAccounts(ids);
        untell(about("account order"));
      } catch (e) {
        tell(undefined, other("account order", `Could not save the order: ${e}`));
      }
      if (newOrder.current !== ids) return; // a newer order waits for its save
      newOrder.current = null;
      // A read that started before the save has the old order.
      applied.current = ++latest.current;
      await refresh();
    });
  };

  // The section remounts under its new name, so focus follows like after a move.
  const onRenameGroup = async (from: string, to: string): Promise<string | null> => {
    const start = acts.current;
    try {
      await api.renameGroup(from, to);
      for (const act of ["rename", "environments"]) untell(about(`group ${act} ${from}`));
    } catch (e) {
      void refresh();
      return String(e);
    }
    await refresh();
    setMoved({ focus: acts.current === start ? `[data-group-options="${CSS.escape(to)}"]` : undefined, text: `${from} renamed to ${to}.` });
    return null;
  };

  // The switch moves at once; a failed save puts it back.
  const onEnvironments = async (group: string, on: boolean): Promise<string | null> => {
    const show = (v: boolean) =>
      setPayload((p) => p && { ...p, environmentGroups: [...p.environmentGroups.filter((g) => g !== group), ...(v ? [group] : [])] });
    show(on);
    try {
      await api.setGroupEnvironments(group, on);
      untell(about(`group environments ${group}`));
      return null;
    } catch (e) {
      show(!on);
      return `Could not save: ${e}`;
    }
  };

  // The count in the question comes from a fresh read.
  const onAskRestart = () => {
    void refresh();
    setAskRestart(true);
  };
  const restartAll = async () => {
    setRestartingAll(true);
    untell(about("restart all"));
    try {
      await api.restartAllClaude();
    } catch (e) {
      tell(undefined, other("restart all", `Could not restart Claude windows: ${e}`));
    } finally {
      setRestartingAll(false);
      void refresh();
    }
  };
  const openWindows = payload?.accounts.filter((a) => a.running).length;
  const restartQuestion = () => {
    const n = openWindows;
    if (n === 0) return "No Claude window is open, so nothing restarts.";
    if (n === 1) return "This quits and reopens 1 window. Work running in it stops.";
    return `This quits and reopens ${n ?? "all open"} windows. Work running in them stops.`;
  };

  useEffect(() => {
    if (!moved?.focus) return;
    const el = document.querySelector<HTMLElement>(moved.focus);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: "nearest" });
  }, [moved]);

  // One save at a time, so two quick choices are written in the order they were made.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const onSettings = (patch: SettingsPatch) => {
    const run = saving.current.then(() => api.updateSettings(patch));
    saving.current = run.catch(() => {});
    return run.then((saved) => {
      // Only what was sent: an older answer never puts another setting back.
      const mine = Object.fromEntries(Object.keys(patch).map((k) => [k, saved[k as keyof typeof saved]]));
      setSettings((v) => (v ? { ...v, settings: { ...v.settings, ...mine } } : v));
      return saved;
    });
  };

  // Until the settings answer, or if they never do, the user agent says which OS this is.
  const mac = settings ? settings.os === "macos" : MAC;
  const { data: hub, fails, tell, untell, dismiss, refresh: refreshHub, readHost, readAdopted, forget, drop } = useHub(history.list[history.at].place === "channels");
  const onReview = history.list[history.at].place === "review" && !history.list[history.at].page;
  const review = useReview(!WINDOWS, onReview);
  /** The first-launch step stands in place of the app until it is answered. */
  const asksTools = settings?.settings.toolsAccepted === false && !WINDOWS;
  const tools = useTools(asksTools || onReview || (history.list[history.at].place === "settings" && !history.list[history.at].page), review.refresh);
  /** Lydra and its tools. The Tools group shows what each found. */
  const checkUpdates = async () => {
    if (!WINDOWS) void tools.check();
    return runUpdateCheck();
  };
  const machines = hub.view?.machines ?? [];
  const multi = machines.length > 1;
  /** Every saved machine has answered once: only then is "there is none" true. */
  const answered = machines.every((m) => m.state !== "checking");
  const say = useCallback((text: string) => setMoved({ text }), [setMoved]);
  const unread = machines.flatMap((m) => unreadOf(hub, hostKey(m.name)));
  /** By type: the counts and the menu bar keep this order. */
  const { dismissed, dismissJob, dismissRun, restore: restoreJobs } = useDismissedJobs(hub);
  const found = needsYou({ status: payload, view: hub.view, jobs: hub.jobs, channels: hub.channels, review: review.view, setup: hub.setup, dismissed });
  const marks: Marks = {
    needs: found.length,
    // A setup request is decided in Needs You only: its place shows no dot.
    dots: new Set<Place>(found.filter((i) => i.type !== "setup").map((i) => i.place)),
    unread: unread.length,
    unreadError: unread.some((n) => n.run || n.level === "error"),
    review: review.view?.data?.proposals.length ?? 0,
  };

  const here = history.list[history.at];
  const { place, page }: Nav = here;
  const layout = useLayout();
  const sidebar = layout === "wide";

  const onAccounts = place === "accounts";
  const onNeeds = place === "needs" && !page;
  /** The first full read of every machine that answers is over. */
  const readOnce = useRef(false);
  /** During a visit of Needs You the rows on screen keep their order, and later items join below them. */
  const visitOrder = useRef<string[]>([]);
  // A window that shows again starts a new visit.
  const [, newVisit] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const show = () => {
      if (document.visibilityState !== "visible") return;
      visitOrder.current = [];
      unfolded.current = false;
      newVisit();
    };
    document.addEventListener("visibilitychange", show);
    return () => document.removeEventListener("visibilitychange", show);
  }, []);
  const items = !onNeeds || !readOnce.current ? found : [
    ...visitOrder.current.flatMap((id) => found.find((i) => i.id === id) ?? []),
    ...found.filter((i) => !visitOrder.current.includes(i.id)),
  ];
  visitOrder.current = onNeeds ? items.map((i) => i.id) : [];
  /** The fold of failed jobs: open until the visit ends. A selected item is never behind it. */
  const unfolded = useRef(false);
  /** The row Lydra selected and the owner has not taken over. */
  const autoPick = useRef<string | null>(null);
  const folded = foldedJobs(items);
  // Lydra's own pick behind the closed fold gives way (the effect below picks again). The owner's opens it.
  const behind = folded.some((i) => i.id === needs.selected);
  const sunk = onNeeds && behind && !unfolded.current && autoPick.current === needs.selected;
  if (!onNeeds) unfolded.current = false;
  else if (behind && !sunk) unfolded.current = true;
  const account = payload?.accounts.find((a) => a.id === selected);
  const canOrder = !!payload && !adding && sectionsOf(payload).sections.some((s) => s.rows.length > 1);
  const ordering = orderOn && onAccounts && canOrder;
  // Another place, the add form or a list with nothing to order ends it.
  useEffect(() => { if (orderOn && !ordering) setOrderOn(false); }, [orderOn, ordering]);
  /** The rows render anew, so the focus goes to the open account's grip, and back to its row. */
  const editOrder = (on: boolean) => {
    setOrderOn(on);
    const grip = account && sectionsOf(payload!).sections.some((s) => s.rows.length > 1 && s.rows.includes(account)) ? `[data-grip="${CSS.escape(account.id)}"]` : "[data-grip]";
    setMoved({ focus: on ? grip : account && rowSelector(account.id) });
  };
  const startId = payload?.accounts.find((a) => a.useNext)?.id ?? (payload ? sectionsOf(payload).order[0] : undefined);
  // A layout effect: a click right after the first paint must not be overwritten.
  useLayoutEffect(() => {
    if (account || !startId) return;
    setSelected(startId);
    // The account the user picked is gone: one column goes back to the list, not to another account.
    setChosen(false);
  }, [account, startId]);
  const narrow = layout === "narrow";
  const onNotes = place === "notifications" && !page;
  /** The list beside details on screen, and its row selectors. */
  const tab: ChanTab = here.tab ?? "channels";
  const onChans = place === "channels" && !page;
  const shownList = page ? undefined : lists[listKey(here)];
  const list = (shownList ?? lists.accounts!).sel;
  const row = (id: string) => rowSelector((shownList ?? lists.accounts!).rowId(id));
  const onJobs = place === "jobs" && !page;
  const onMachines = place === "machines" && !page;
  const allJobs = jobRows(hub, undefined);
  // The empty state takes the whole width: every machine that can be read answered and none has a job.
  const noJobs = !!hub.view && answered && !!hub.adopted && !hub.adoptedError && allJobs.length === 0 && !editing && Object.keys(hub.jobErrors).length === 0
    && machines.every((m) => (m.state !== "online" && m.state !== "mismatch") || !!hub.jobs[hostKey(m.name)]);
  // A filter that leaves no row, once its machine was read: the list takes the whole width.
  const noneHere = filter !== undefined && !!hub.view && answered && !editing && jobRows(hub, filter).length === 0 && !hub.jobErrors[hostKey(filter)]
    && machines.every((m) => m.name !== filter || (m.state !== "online" && m.state !== "mismatch") || !!hub.jobs[hostKey(m.name)]);
  const chans = onChans ? channelRows(hub, filter, chanQ, chanSel.selected) : [];
  const srcs = onChans ? sourceRows(hub, filter, srcQ, srcSel.selected) : [];
  const allRead = !!hub.view && machines.every((m) => !usable(m) || (!!hub.channels[hostKey(m.name)] && !!hub.sources[hostKey(m.name)]) || !!hub.channelErrors[hostKey(m.name)] || !!hub.sourceErrors[hostKey(m.name)]);
  /** Channels are set through an owner token: with none online and nothing kept, one message has the whole width. */
  const noOwner = !!hub.view && answered && !addChan && !machines.some(usable) && Object.keys(hub.channels).length === 0;
  const noChans = tab === "channels" && !!hub.view && !addChan && machines.length === 1 && hub.channels[hostKey(null)]?.length === 0 && !hub.channelErrors[hostKey(null)];
  const chanPanes = onChans && !noOwner && !noChans;
  const detailsOpen = narrow && !!shownList && !(onJobs && (noJobs || noneHere)) && !(onChans && !chanPanes) && !(onReview && !hasPanes(review.view)) && (shownList.sel.chosen || (onAccounts && adding) || (onChans && !!addChan) || (onMachines && !!addMach));

  // A removed or filtered-out machine takes its selection; beside its list the first row shows.
  useLayoutEffect(() => {
    if (!hub.view) return;
    if (filter !== undefined && !hub.error && !hub.view.hostsError && !machines.some((m) => m.name === filter)) setFilter(undefined);
    for (const sel of [chanSel, srcSel]) {
      if (!sel.selected) continue;
      const { k } = parseRow(sel.selected);
      if (!machines.some((m) => hostKey(m.name) === k) || (filter !== undefined && hostKey(filter) !== k)) {
        sel.setSelected(null);
        sel.setChosen(false);
      }
    }
    if (!onChans || narrow || addChan || !allRead) return;
    const [sel, rows] = tab === "channels" ? [chanSel, chans] : [srcSel, srcs];
    if (!sel.selected && rows.length) sel.setSelected(rows[0].id);
  });
  useEffect(() => {
    if (onChans) return;
    setAddChan(null);
  }, [onChans]);
  useEffect(() => {
    if (!onMachines) setAddMach(null);
  }, [onMachines]);
  useEffect(() => {
    if (!onAccounts) setAdding(false);
  }, [onAccounts]);
  // A machine that was removed elsewhere takes its selection; beside the list this Mac shows.
  useLayoutEffect(() => {
    if (!hub.view) return;
    const id = machSel.selected;
    if (id && !machines.some((m) => machineRowId(m.name) === id)) {
      machSel.setSelected(null);
      machSel.setChosen(false);
    } else if (!id && onMachines && !narrow && !addMach && machines.length) machSel.setSelected(machineRowId(machines[0].name));
  });
  useEffect(() => {
    if (place === "channels") lastTab.current = here.tab;
  }, [place, here.tab]);
  // An error that was left behind is not shown again.
  const openRow = shownList?.sel.selected;
  useEffect(() => hub.io.settle(), [place, tab, openRow]);
  useEffect(() => setPlain(null), [place, tab]);

  /** The note whose details are on screen. */
  const openNote = onNotes && (!narrow || notes.chosen) ? notes.selected : null;
  const noteBox = useNotes({ d: hub, host: filter, selected: notes.selected, onPlace: onNotes, tell, untell, acts, onDropped: drop, refresh: () => void refreshHub(), say });
  const stops = useStops(hub, place === "sessions", () => void refreshHub(), say);
  const note = onNotes ? noteBox.all.find((x) => x.key === notes.selected) : undefined;
  const notesBefore = useRef<string[]>([]);
  // Deleted elsewhere, or gone with its machine: nothing stands in for it, as opening would mark it read.
  useLayoutEffect(() => {
    const keys = noteBox.shown.map((x) => x.key);
    const at = notes.selected ? notesBefore.current.indexOf(notes.selected) : -1;
    notesBefore.current = keys;
    if (!notes.selected || !hub.view || noteBox.all.some((x) => x.key === notes.selected)) return;
    // Its own delete here says so itself.
    if (onNotes && !noteBox.own.current.has(notes.selected) && !noteBox.clearing && !noteBox.deleting.has(notes.selected) && machines.some((m) => notes.selected!.startsWith(`${hostKey(m.name)}/`))) {
      const next = keys[Math.max(0, Math.min(at, keys.length - 1))];
      const inside = focused.current?.inDetails && !focused.current.el.isConnected;
      if (inside) focused.current = null;
      setMoved({ text: "This notification was deleted.", focus: inside ? (next ? rowSelector(`note/${next}`) : ".empty-state .title") : undefined });
      if (inside) rowLeftAt.current = performance.now();
    }
    notes.setSelected(null);
    notes.setChosen(false);
  });

  const openJob = jobsSel.selected;
  const jobRow = allJobs.find((r) => r.id === openJob);
  const jobName = openJob ? claimText(rowName(openJob)) : "";
  const shownJobs = jobRows(hub, filter);
  const jobsRead = !!hub.view && (!!hub.adopted || !!hub.adoptedError) && pendingReads(hub).length === 0;
  useLayoutEffect(() => {
    // Gone with its machine, or outside the filter.
    if (openJob && hub.view) {
      const k = openJob.startsWith("job/") ? openJob.split("/")[1] : ".";
      if ((openJob.startsWith("job/") && !machines.some((m) => hostKey(m.name) === k)) || (filter !== undefined && hostKey(filter) !== k)) {
        jobsSel.setSelected(null);
        jobsSel.setChosen(false);
      }
    } else if (!openJob && onJobs && !narrow && jobsRead && shownJobs.length) jobsSel.setSelected(shownJobs[0].id);
  });
  useEffect(() => setJobSaid((s) => (s && s.id === openJob && onJobs ? s : null)), [openJob, onJobs]);
  useEffect(() => {
    if (onJobs) return;
    setRemovedJob(null);
    setSheet(false);
  }, [onJobs]);
  const saidAt = (j: typeof jobRow) => (j?.j ? `${j.j.job.state}/${j.j.running}/${j.j.run.lastRunAt}` : "");

  const item = items.find((i) => i.id === needs.selected);
  const detailsShown = onNeeds && (!narrow || needs.chosen);
  /** The open item was solved elsewhere. */
  const gone = detailsShown && !!needs.selected && !item;
  const itemAt = useRef(0);
  /** The item that took the place of a decided one: its buttons look off until they work. */
  const armNext = useRef<string | null>(null);
  if (armNext.current !== needs.selected) armNext.current = null;
  const jobOf = (i: NeedsItem | undefined) => (i?.type === "job" ? hub.jobs[hostKey(i.host)]?.find((j) => j.job.name === i.name) : undefined);
  /** A machine whose jobs can be read now: an item that left one that cannot is not solved. */
  const readableHost = (host: string | null) => machines.some((m) => m.name === host && (m.state === "online" || m.state === "mismatch"));
  const awayText = (m: (typeof machines)[number]) => (m.state === "offline" ? `${hostLabel(m.name)} is offline now.` : `Lydra can't read ${m.name ?? thisComputer} now.`);
  const jobAt = (host: string | null, name: string) => hub.jobs[hostKey(host)]?.find((j) => j.job.name === name);
  /** What a failure belongs to: another version, another run or another state is not it. */
  const versionOf = (id: string, host: string | null, name: string) => {
    const type = id.split("/")[0];
    if (type === "launchd") return String(hub.adopted?.items.find((a) => a.label === name)?.pid);
    if (type === "setup") return hub.setup?.waiting?.hash ?? "";
    const j = jobAt(host, name);
    if (type === "approval") return j?.specHash ?? "";
    if (type === "change") return j?.change?.hash ?? "";
    if (type === "job") return j?.run.lastRunAt ?? "";
    return type === "act" && j ? `${j.job.state}/${j.running}/${j.run.lastRunAt}` : "";
  };
  const leftText = (n: number) => (n === 0 ? "Nothing needs you." : n === 1 ? "1 item needs you." : `${n} items need you.`);
  /** The item IDs of now and of machines that can't be read: after the first full read a new one is announced. */
  const seenIds = useRef(new Set<string>());
  // A layout effect, so the "no longer needs you" line never shows for the owner's own decision.
  useLayoutEffect(() => {
    const said: string[] = [];
    let focus: string | undefined;
    let left = false;
    const next: Record<string, Entry> = { ...decs };
    let changed = false;
    const drop = (id: string) => {
      delete next[id];
      changed = true;
    };
    for (const [id, d] of Object.entries(decs)) {
      if (d.state === "busy") continue;
      const it = items.find((i) => i.id === id);
      const type = id.split("/")[0];
      const readable = !OF_A_JOB.has(type) || readableHost(d.host);
      // A failure stays for a machine that comes back.
      if (!readable) {
        if (d.state !== "done" || d.told) continue;
        const m = AT_ONCE.has(d.kind) && machines.find((x) => x.name === d.host);
        if (!m) {
          drop(id);
          continue;
        }
        next[id] = { ...d, told: true };
        changed = true;
        said.push(`${saidOf(d)} ${awayText(m)}`);
        continue;
      }
      if (d.state === "failed") {
        // A change that is gone keeps its reason with the job, until another change comes.
        if (d.why === CHANGE_GONE ? !!versionOf(id, d.host, d.name) : (d.listed && !it) || d.v !== versionOf(id, d.host, d.name)) drop(id);
        continue;
      }
      // A run of a job is over when the job says so.
      const run = d.kind === "run" && type === "job" ? jobAt(d.host, d.name) : undefined;
      if (run) {
        if (run.running || run.run.lastRunAt === d.from) {
          if (!run.running && Date.now() > d.until!) drop(id);
          continue;
        }
        const exit = run.run.lastExit ?? "0";
        const who = claimText(d.name);
        // The owner's Stop says it itself.
        if (!(exit === "stopped" && jobDecs(decs, d.host, d.name).some((x) => x.kind === "stop")))
          said.push(exit === "0" ? `${who} finished.` : exit === "stopped" ? `${who} stopped.` : exit === "interrupted" ? `${who} was interrupted.`
            : `${who} failed${d.listed ? " again" : ""}, ${exitText(exit)}.`);
        drop(id);
      } else {
        if (it && !AT_ONCE.has(d.kind)) {
          if (d.kind === "sync" && payload?.sync && !payload.sync.ok && String(payload.sync.atMs) !== d.from) drop(id);
          continue;
        }
        drop(id);
        said.push(d.kind === "run" && type === "job" ? `${claimText(d.name)} finished.` : saidOf(d));
      }
      // The open job of Jobs: a removed one gives its place to a neighbor, a decided one keeps it.
      const rowId = `job/${hostKey(d.host)}/${d.name}`;
      // Also with the focus on the page: a second click on a button that left drops it there.
      const still = acts.current === d.start || noFocus();
      if (subjectOf(id) === "job" && d.kind === "remove") setRemovedJob(`${claimText(d.name)} removed.`);
      if (subjectOf(id) === "job" && jobsSel.selected === rowId) {
        const idle = still && onJobs;
        if (d.kind === "remove") {
          jobsSel.setSelected(d.next ?? null);
          jobsSel.setChosen(false);
          if (idle) focus = d.next ? rowSelector(d.next) : ".empty-state .title";
        } else if (d.kind === "approve" || d.kind === "approveChange" || d.kind === "dismiss") {
          // The first run's time is worded at render, so it does not go old.
          const first = d.kind === "approve" ? jobAt(d.host, d.name)?.run.nextRunAt ?? undefined : undefined;
          setJobSaid({ id: rowId, at: saidAt(jobRow), first, text: d.kind === "approve" ? "Approved." : d.kind === "approveChange" ? "Change approved. It applies from the next run." : "Change dismissed. The job didn't change." });
          if (idle) focus = ".pane-details .pane-scroll";
        }
      }
      if (it || !d.listed) continue;
      left = true;
      if (onNeeds && needs.selected === id) {
        const to = items[Math.min(itemAt.current, items.length - 1)];
        needs.setSelected(to?.id ?? null);
        needs.setChosen(false);
        if (to && !narrow) armNext.current = to.id;
        if (still) focus = to ? rowSelector(`needs/${to.id}`) : ".empty-state .title";
      }
    }
    if (changed) setDecs(next);
    if (left) said.push(leftText(items.length));
    const fresh = items.filter((i) => !seenIds.current.has(i.id));
    fresh.forEach((i) => seenIds.current.add(i.id));
    // An item that was solved is new when it comes back; one that left with its machine is not.
    for (const id of seenIds.current) {
      const host = id.split("/")[1];
      if (!items.some((i) => i.id === id) && readableHost(host === "." ? null : host)) seenIds.current.delete(id);
    }
    if (readOnce.current && fresh.length) said.push(fresh.length === 1 ? "1 new item needs you." : `${fresh.length} new items need you.`);
    readOnce.current ||= !!payload && !!hub.view && pendingReads(hub).length === 0;
    if (said.length) setMoved({ text: said.join(" "), focus });

    const at = items.findIndex((i) => i.id === needs.selected);
    if (sunk) needs.setSelected((autoPick.current = items[0].id));
    else if (at >= 0) itemAt.current = at;
    else if (needs.selected) {
      // Its own action still runs or is about to be announced.
      if (detailsShown || decs[needs.selected]) return;
      needs.setSelected(null);
      autoPick.current = null;
      needs.setChosen(false);
    } else if (onNeeds && !narrow && items.length) needs.setSelected((autoPick.current = items[0].id));
  });

  // The menu bar counts and lists them. Not before the first status read, which would show a count of 0.
  const menu = JSON.stringify(found.map(({ id, text }) => ({ id, text })));
  const statusRead = payload !== null || error !== null;
  useEffect(() => {
    if (!settings || !statusRead) return;
    void Promise.resolve(api.setNeedsYou(JSON.parse(menu))).catch(() => {});
  }, [menu, statusRead, !settings]);

  // A run started here: its machine is read every 3 s while the window shows, until the run ends.
  const rerunning = [...new Set(Object.values(decs).filter((d) => {
    if (d.kind !== "run" || d.state === "failed" || Date.now() > d.until!) return false;
    const j = jobAt(d.host, d.name);
    return !!j && (j.running || j.run.lastRunAt === d.from);
  }).map((d) => hostKey(d.host)))].join("\n");
  const until = Math.max(0, ...Object.values(decs).map((d) => d.until ?? 0));
  useEffect(() => {
    if (!rerunning) return;
    const read = () => rerunning.split("\n").forEach((k) => void readHost(k === "." ? null : k));
    const t = setInterval(() => {
      if (Date.now() > until) clearInterval(t);
      else if (!isHidden()) read();
    }, 3000);
    return () => {
      clearInterval(t);
      // Once more: the run's notification holds its output.
      read();
    };
  }, [rerunning, until, readHost]);

  // The open job runs: while its details are on screen it is read every 2 s, launchd (which reads all its jobs) every 5 s.
  const watched = !onJobs || !jobRow || (narrow && !jobsSel.chosen) ? null : jobRow.a ? (jobRow.a.pid != null ? "launchd" : null) : jobRow.j.running && readableHost(jobRow.m.name) ? hostKey(jobRow.m.name) : null;
  useEffect(() => {
    if (watched === null) return;
    const t = setInterval(() => {
      if (!isHidden()) void (watched === "launchd" ? readAdopted() : readHost(watched === "." ? null : watched));
    }, watched === "launchd" ? 5000 : 2000);
    return () => clearInterval(t);
  }, [watched, readHost, readAdopted]);

  /** What a finished action finds on screen. */
  const view = useRef({ selected, adding, onAccounts: false, onNotes: false, note: null as string | null, channel: null as string | null, machine: null as string | null });
  view.current = { selected, adding, onAccounts: onAccounts && !page, onNotes, note: notes.selected, channel: onChans ? chanSel.selected : null, machine: onMachines ? machSel.selected : null };

  // The tray listener keeps the first render's `go`.
  const historyRef = useRef(history);
  historyRef.current = history;
  // A discarded way out also closes the Add account form, which outlives its page.
  const leave = (then: () => void) => (isDirty() ? setAsk(() => () => { closeAdds(); then(); }) : then());
  const select = (id: string) => {
    // Also not Lydra's new pick, focused before this render knows it.
    if (id === list.selected || (onNeeds && id === autoPick.current)) return;
    const dirty = isDirty();
    // While the question is up the focus stays on the row whose details show, so "Keep editing" returns there.
    if (dirty && list.selected) document.querySelector<HTMLElement>(row(list.selected))?.focus();
    leave(() => {
      closeAdds();
      setPlain(null);
      list.setSelected(id);
      if (dirty) setMoved({ focus: row(id) });
    });
    if (onNeeds) autoPick.current = null;
  };
  /** Leaves a form or a question. A changed form asks first. */
  const pressCancel = (cancel: HTMLElement) => {
    if (cancel.dataset.cancel === "form" && isDirty(cancel)) setAsk(() => () => cancel.click());
    else passDirty(() => cancel.click());
  };
  const closeForm = () => {
    // Disabled while a save runs.
    const find = (kind: string) => Array.from(document.querySelectorAll<HTMLElement>(`.pane-details [data-cancel="${kind}"]:not(:disabled, [aria-disabled="true"])`)).find((b) => !b.closest("[hidden]"));
    // In step 2 of Add a machine the way back is to step 1.
    const cancel = find("form") ?? find("confirm");
    if (cancel) pressCancel(cancel);
  };
  const scroller = () => document.querySelector<HTMLElement>(".list-scroll");
  const listNow = useRef(shownList);
  listNow.current = shownList;
  useEffect(() => {
    const keep = (e: Event) => {
      const el = e.target as Element;
      // A hidden list has no offset of its own.
      if (listNow.current && el === scroller() && el.clientHeight) listNow.current.sel.scroll.current = el.scrollTop;
    };
    document.addEventListener("scroll", keep, true);
    return () => document.removeEventListener("scroll", keep, true);
  }, []);
  const show = (id: string, focus: boolean) => {
    if (onNeeds) autoPick.current = null;
    const to = () => {
      closeAdds();
      setPlain(null);
      list.setSelected(id);
      list.setChosen(true);
      // In one column the list hides, so focus always follows.
      if (focus || narrow) setMoved({ focus: ".pane-details .pane-scroll" });
      if (narrow && !detailsOpen) nudge(1, ".pane-details");
    };
    // The open one again drops no draft, so it asks nothing.
    if (id === list.selected && !adding && !addChan && !addMach) to();
    else leave(to);
  };
  const startAdd = () => {
    if (adding) return;
    leave(() => {
      addForm.current++;
      added.current = null;
      setAdding(true);
      nudge(1, narrow ? ".pane-details" : ".pane-form");
    });
  };
  /** Raised on Back, so a discarded draft does not wait in the hidden details. */
  const [visit, setVisit] = useState(0);
  const toList = () =>
    leave(() => {
      setVisit((v) => v + 1);
      closeAdds();
      list.setChosen(false);
      if (list.selected) setMoved({ focus: row(list.selected) });
    });
  // Details that give the screen back to their list: a Back, or an action that ended. Not a fold or another place.
  const openWas = useRef({ detailsOpen, at: `${layout}/${place}/${page}` });
  useLayoutEffect(() => {
    const was = openWas.current;
    openWas.current = { detailsOpen, at: `${layout}/${place}/${page}` };
    if (was.detailsOpen && !detailsOpen && was.at === openWas.current.at) nudge(-1, ".pane-list");
  }, [detailsOpen, layout, place, page]);
  useLayoutEffect(() => {
    const el = scroller();
    if (!detailsOpen && el && shownList) el.scrollTop = list.scroll.current;
  }, [detailsOpen, place, page]);
  // Folding can hide the focused element: the Back button or the selected row takes over.
  // The last focused element, not the active one: the fold has already hidden it and dropped its focus.
  useLayoutEffect(() => {
    const el = focused.current?.el;
    const toRow = () => list.selected && document.querySelector<HTMLElement>(row(list.selected))?.focus();
    if (detailsOpen && el?.closest(".pane-list")) document.querySelector<HTMLElement>(".back")?.focus();
    else if (narrow && !detailsOpen && el?.closest(".pane-details")) toRow();
    else if (!narrow && el?.matches(".back") && !el.isConnected) toRow();
    // The fold hid the details for a moment, until their open state was set.
    else if (detailsOpen && noFocus() && el?.isConnected && el.closest(".pane-details")) (el as HTMLElement).focus();
  }, [layout]);

  // The pressed or focused row is kept, so Back can return to it. A click does not focus a button in WebKit.
  const pressed = useRef<Element | null>(null);
  /** `then` runs once the way is clear, also when the page already shows. `from` is the row Back returns to. */
  const go = (next: Nav, then?: () => void, from?: string) => {
    const same = (cur: Nav) => cur.place === next.place && cur.page === next.page && cur.tab === next.tab;
    if (same(historyRef.current.list[historyRef.current.at])) return then?.();
    const row = from ?? (pressed.current ?? document.activeElement)?.closest<HTMLElement>("[data-row-id]")?.dataset.rowId;
    leave(() => {
      setHistory((h) => {
        const cur = h.list[h.at];
        if (same(cur)) return h;
        const list = [...h.list.slice(0, h.at), { ...cur, row }, next];
        return { list, at: list.length - 1 };
      });
      then?.();
    });
  };
  // The tray listener keeps the first render, so it calls through a ref.
  const navigate = useRef((_to: string) => {});
  navigate.current = (to: string) => {
    if (to === "settings") return go({ place: "settings", page: null });
    if (to === "restart-all") return go({ place: "accounts", page: null }, onAskRestart);
    if (to !== "needs" && !to.startsWith("needs/")) return;
    const id = to.slice("needs/".length);
    go({ place: "needs", page: null }, () => {
      if (!items.some((i) => i.id === id)) return;
      showNeed(id);
    });
  };
  const replace = (next: Nav) => setHistory((h) => ({ list: h.list.map((n, i) => (i === h.at ? next : n)), at: h.at }));
  /** What Back or Forward focuses once its page is on screen. */
  const returnTo = useRef<string | null>(null);
  const step = (by: number) => {
    const to = history.list[history.at + by];
    if (!to) return;
    // So the step the other way returns to it.
    const leaving = document.activeElement?.closest<HTMLElement>("[data-row-id]")?.dataset.rowId
      ?? (shownList?.sel.selected ? shownList.rowId(shownList.sel.selected) : undefined);
    leave(() => {
      // Clamped here: several steps can land before one render.
      setHistory((h) => ({
        list: h.list.map((n, i) => (i === h.at ? { ...n, row: leaving ?? n.row } : n)),
        at: Math.max(0, Math.min(h.list.length - 1, h.at + by)),
      }));
      // Between a place and a page under it: one level.
      if (to.place === place && !to.page !== !page) nudge(to.page ? 1 : -1, "#panel .column");
      // In one column an open item's row is hidden behind its details.
      const own = lists[listKey(to)];
      // Looked for after the render: the page that leaves has a details pane too.
      if (to.row) returnTo.current = own && !to.page && narrow && own.sel.chosen ? ".pane-details .pane-scroll" : rowSelector(to.row);
      // The item Back or Forward returns to is the owner's pick, so the fold opens for it.
      const id = to.place === "needs" && !to.page ? to.row?.slice("needs/".length) : undefined;
      if (id && found.some((i) => i.id === id)) {
        autoPick.current = null;
        needs.setSelected(id);
      }
    });
  };
  const goPlace = (p: Place) => go({ place: p, page: null, tab: p === "channels" ? lastTab.current : undefined });
  const goPage = (p: Place, sub: SetupPage) => go({ place: p, page: sub }, () => nudge(1, "#panel .column"));

  // Back goes to where a cross link came from, else to the place's list.
  const previous = history.list[history.at - 1];
  const backTo: Nav | null = page
    ? previous && (previous.place !== place || previous.page === null) ? previous : { place, page: null }
    : here.link && previous ? previous : null;
  const back = () => {
    if (!backTo) return;
    if (backTo === previous) return step(-1);
    leave(() => {
      replace(backTo);
      if (page) nudge(-1, "#panel .column");
    });
  };
  const titleOf = (n: Nav) => (n.page ? PAGE_TITLES[n.page] : placeLabel(n.place));

  // Focus never stays on the page body after a move, a resize or a row that left.
  const focused = useRef<{ el: Element; list: Element | null; at: number; inDetails: boolean } | null>(null);
  useEffect(() => {
    const keep = (e: Event) => {
      const el = e.target as Element;
      const list = el.closest("ul, [role=grid]");
      // A control inside a row ("Run again") takes the pick over too, the row itself does not.
      const inNeeds = historyRef.current.list[historyRef.current.at].place === "needs" && el.closest(".pane-details");
      if (inNeeds || el.closest('[data-row-id^="needs/"] *')) autoPick.current = null;
      focused.current = { el, list, at: list ? Array.from(list.querySelectorAll("[data-row]")).indexOf(el) : -1, inDetails: !!el.closest(".pane-details, .bar-details") };
    };
    // A click on empty space drops focus on purpose.
    const drop = (e: Event) => {
      acts.current++;
      // A press inside the focused field moves no focus: a fold still knows where it was.
      if (!focused.current?.el.contains(e.target as Node)) focused.current = null;
      pressed.current = e.target as Element;
      document.documentElement.removeAttribute("data-keys");
    };
    const key = () => {
      acts.current++;
      pressed.current = null;
      // Read by the motion (tokens.css, motion.ts): the last input counts.
      document.documentElement.setAttribute("data-keys", "");
    };
    document.addEventListener("focusin", keep);
    document.addEventListener("pointerdown", drop);
    document.addEventListener("keydown", key, true);
    // A child can remove the focused control, or turn a form's Cancel off, without App rendering.
    const rows = new MutationObserver((changes) => {
      if (changes.some((c) => c.type === "childList")) restore.current(false);
      const cancels = Array.from(document.querySelectorAll('.pane-details [data-cancel]')).filter((b) => !b.closest("[hidden]"));
      setCancelOff(cancels.length > 0 && cancels.every((b) => b.matches(':disabled, [aria-disabled="true"]')));
    });
    rows.observe(document.body, { childList: true, subtree: true, attributeFilter: ["disabled", "aria-disabled", "hidden"] });
    return () => {
      document.removeEventListener("focusin", keep);
      document.removeEventListener("pointerdown", drop);
      document.removeEventListener("keydown", key, true);
      document.documentElement.removeAttribute("data-keys");
      rows.disconnect();
    };
  }, []);
  const shownAt = `${place}/${page}`;
  const lastAt = useRef(shownAt);
  const restore = useRef((_navigated: boolean) => {});
  /** When the focus last moved to another row because its own left, by a delete here or elsewhere. */
  const rowLeftAt = useRef(-Infinity);
  restore.current = (navigated: boolean) => {
    if (navigated && document.activeElement?.closest(".side")) {
      document.querySelector<HTMLElement>(".side [aria-current]")?.focus();
      return;
    }
    const was = focused.current;
    // A list that reorders moves the focused row, which drops its focus.
    if (was?.el.isConnected && was.el.hasAttribute("data-row") && noFocus()) (was.el as HTMLElement).focus();
    const lost = !!was && !was.el.isConnected;
    if (waiting || !noFocus() || !(navigated || lost)) return;
    focused.current = null;
    let next: HTMLElement | null | undefined;
    // The open item's row left: focus stays with its details, a neighbor row would take the selection.
    const own = shownList?.own && (!narrow || shownList.sel.chosen) ? shownList : undefined;
    // A pick that sank behind the fold: the focus goes to Lydra's next one. Elsewhere it would take over.
    if (!navigated && sunk && was?.el.getAttribute("data-row-id") === `needs/${needs.selected}`) {
      next = document.querySelector<HTMLElement>(rowSelector(`needs/${autoPick.current}`));
    } else if (!navigated && own?.sel.selected && was?.el.getAttribute("data-row-id") === own.rowId(own.sel.selected)) {
      next = document.querySelector<HTMLElement>(".pane-details .pane-scroll");
    }
    if (!next && !navigated && was && was.at >= 0) {
      const rows = was.list?.isConnected ? was.list.querySelectorAll<HTMLElement>("[data-row]:not(:disabled)") : undefined;
      // A row that only moved keeps the focus: the one now at its old place would become the selection.
      const id = was.el.getAttribute("data-row-id");
      // The "Show more" row's place would select another item: the selected row takes over, else the details.
      const more = was.el.classList.contains("need-more");
      const pane = document.querySelector<HTMLElement>(".pane-details .pane-scroll");
      next = (id ? document.querySelector<HTMLElement>(rowSelector(id)) : more ? was.list?.querySelector<HTMLElement>("[data-row][aria-current]") : null)
        ?? (more ? (pane?.clientHeight ? pane : null) : rows?.[Math.min(was.at, rows.length - 1)])
        ?? document.querySelector<HTMLElement>("#panel .empty-state .title");
      rowLeftAt.current = performance.now();
    }
    if (!next && !navigated && was) {
      const pane = document.querySelector<HTMLElement>(".pane-details .pane-scroll");
      // The control left, the details it was in did not.
      if (was.inDetails && pane?.clientHeight) next = pane;
      // A dismissed message under the list.
      else if (was.el.closest(".footer")) next = document.querySelector<HTMLElement>('.list-scroll [data-row]:not([tabindex="-1"])');
    }
    (next ?? heading())?.focus();
  };
  useLayoutEffect(() => {
    const navigated = lastAt.current !== shownAt;
    lastAt.current = shownAt;
    if (returnTo.current) {
      focusWhenThere(returnTo.current);
      returnTo.current = null;
    }
    restore.current(navigated);
  });

  /** A link to one machine; no machine named: the place. */
  const openMachine = (host?: string | null, from?: string) => {
    if (host === undefined) return goPlace("machines");
    go({ place: "machines", page: null, link: true }, () => showRow(machSel, machineRowId(host)), from);
  };

  /** A link from an item to the same thing in its place. */
  const openItem = (i: NeedsItem) => {
    const from = `needs/${i.id}`;
    if (i.place === "machines") return openMachine(i.host, from);
    // A setup request names no row: its place opens as it is, Retro on Setup.
    if (i.type === "setup") return go({ place: i.place, page: null, tab: i.place === "channels" ? lastTab.current : undefined, link: true }, () => { if (i.place === "review") setReviewTab("setup"); }, from);
    if (i.place === "review") {
      // A failed run is on the page of its review; a sign-out or a brand's problem is told in Setup.
      const signedOut = !!review.view && troubles(review.view).some((t) => t.by === i.name);
      const run = review.view?.data?.runs.find((r) => r.by === i.name)?.mode;
      return go({ place: "review", page: null, link: true }, () => {
        const row = signedOut ? "status" : run;
        setReviewTab(signedOut ? "setup" : "reviews");
        reviewSel.setSelected(row ?? null);
        reviewSel.setChosen(!!row);
        if (row) setMoved({ focus: narrow ? ".pane-details .pane-scroll" : rowSelector(`review/${row}`) });
      }, from);
    }
    if (i.place === "channels") return go({ place: "channels", page: null, link: true }, () => showChannel(i.host, i.name), from);
    go({ place: i.place, page: null, link: true }, () => {
      // A link to an item outside the machine filter clears it.
      if (i.place === "jobs") {
        setFilter(undefined);
        chooseJob(`job/${hostKey(i.host)}/${i.name}`);
      }
      if (i.place !== "accounts") return;
      setChosen(i.type === "signin");
      if (i.type !== "signin") return;
      setSelected(i.name);
      // In one column the row is hidden behind the details. After the render: the page that leaves has a details pane too.
      setMoved({ focus: narrow ? ".pane-details .pane-scroll" : rowSelector(i.name) });
    }, from);
  };

  /** A link to a job opens its details. */
  const chooseJob = (id: string) => {
    jobsSel.setSelected(id);
    jobsSel.setChosen(true);
    setMoved({ focus: narrow ? ".pane-details .pane-scroll" : rowSelector(id) });
  };
  /** The launchd sheet closed: the last job it added is selected and in view, unless a draft is open. */
  const closeSheet = (added: string[]) => {
    setSheet(false);
    const last = added[added.length - 1];
    if (!last) return;
    const text = added.length === 1 ? `${claimText(last)} added to Jobs.` : `${added.length} launchd jobs added to Jobs.`;
    if (isDirty()) return setMoved({ text });
    const id = `launchd/${last}`;
    // launchd jobs are this Mac's.
    unfilter(null);
    jobsSel.setSelected(id);
    jobsSel.setChosen(false);
    setMoved({ text, focus: rowSelector(id) });
  };
  /** The machine filter of Jobs. A choice that hides the open job closes its form, which asks first. */
  const setJobHost = (h: HostFilter) => {
    if (h === undefined || !openJob || hostKey(h) === (openJob.startsWith("job/") ? openJob.split("/")[1] : ".")) setFilter(h);
    else leave(() => setFilter(h));
  };
  /** A link to an item outside the machine filter clears it. */
  const unfilter = (host: string | null) => setFilter((f) => (f === undefined || f === host ? f : undefined));
  const showNotes = (host: string | null, source: string, from: string) =>
    go({ place: "notifications", page: null, link: true }, () => {
      unfilter(host);
      noteBox.setFilter({ seg: "all", text: "", source });
      // The list it opens has nothing old beside it.
      notes.setSelected(null);
      notes.setChosen(false);
    }, from);
  const showRow = (sel: ReturnType<typeof useSelection>, id: string) => {
    sel.setSelected(id);
    sel.setChosen(true);
    // In one column the page that leaves has a details pane too: after the render. A row may still be loading.
    if (narrow) setMoved({ focus: ".pane-details .pane-scroll" });
    else focusWhenThere(rowSelector(id));
  };
  const showChannel = (host: string | null, name: string) => {
    unfilter(host);
    setChanQ("");
    showRow(chanSel, channelRowId(host, name));
  };
  const showSource = (host: string | null, source: string) => {
    unfilter(host);
    setSrcQ("");
    showRow(srcSel, sourceRowId(host, source));
  };
  const toSource = (host: string | null, source: string, from: string) => go({ place: "channels", page: null, tab: "sources", link: true }, () => showSource(host, source), from);
  const showNote = (key: string, from: string) =>
    go({ place: "notifications", page: null, link: true }, () => {
      setFilter(undefined);
      noteBox.setFilter({ seg: "all", text: "", source: null });
      showRow(notes, key);
      setMoved({ focus: narrow ? ".pane-details .pane-scroll" : rowSelector(`note/${key}`) });
    }, from);
  const openAddChan = (host: string | null | undefined, link: boolean) => {
    setNewChan(null);
    setPlain(null);
    setAddChan({ host, n: ++addChanN.current, link });
    nudge(1, narrow ? ".pane-details" : ".pane-form");
  };
  const startAddChan = () => {
    // With no machine to add to and nothing kept, the list already says why.
    if (addChan || noOwner) return;
    const on = machines.find((m) => m.name === filter && usable(m));
    leave(() => openAddChan(on?.name, false));
  };
  /** "Add a channel" elsewhere: the form opens in Channels, and Back returns. */
  const addChannelFor = (host: string | null, from?: string) => {
    if (onChans && tab === "channels") return leave(() => openAddChan(host, false));
    go({ place: "channels", page: null, link: true }, () => openAddChan(host, true), from);
  };
  const cancelAddChan = () => {
    const link = addChan?.link;
    setAddChan(null);
    if (link && previous) return step(-1);
    if (!narrow) nudge(-1, ".pane-details");
    setMoved({ focus: "[data-add-channel]" });
  };
  const addedChan = (n: number, host: string | null, name: string, lost: boolean) => {
    const text = lost ? `The machine did not answer, but ${name} is there. Send a test to check it.` : `${name} added. Send a test to check it.`;
    // The owner who moved on keeps their place.
    setPlain(null);
    if (addChanNow.current?.n !== n) {
      if (lost) setPlain(text);
      return setMoved({ text });
    }
    setAddChan(null);
    unfilter(host);
    setChanQ("");
    const id = channelRowId(host, name);
    setNewChan({ id, lost });
    chanSel.setSelected(id);
    chanSel.setChosen(true);
    setMoved({ focus: ".pin [data-send-test]", text });
  };
  const removeChan = async (host: string | null, name: string, here: { readonly current: boolean }) => {
    const id = channelRowId(host, name);
    const ids = channelRows(hub, filter, chanQ).map((r) => r.id);
    const at = ids.indexOf(id);
    const next = ids[at + 1] ?? ids[at - 1];
    const start = acts.current;
    try {
      await hub.io.remove(host, name, here);
    } catch {
      return;
    }
    const text = `${claimText(name)} removed.`;
    setPlain(text);
    if (view.current.channel !== id) return setMoved({ text });
    chanSel.setSelected(next ?? null);
    chanSel.setChosen(false);
    const still = acts.current === start || noFocus();
    setMoved({ text, focus: still ? (next ? rowSelector(next) : "[data-add-channel]") : undefined });
  };
  /** A tab of Retro, or a link to one of its rows. */
  const toReviewTab = (t: ReviewTab, row?: string, quiet?: boolean) => {
    const asks = isDirty();
    leave(() => {
      setReviewTab(t);
      reviewSel.scroll.current = 0;
      reviewSel.setSelected(row ?? null);
      // Nobody pressed anything: the list or the details stay on screen.
      if (quiet) return;
      reviewSel.setChosen(!!row);
      if (row) setMoved({ focus: narrow ? ".pane-details .pane-scroll" : rowSelector(`review/${row}`) });
      else if (asks) setMoved({ focus: ".segments [aria-pressed=true]" });
    });
  };
  const setTab = (t: ChanTab) => {
    const asks = isDirty();
    leave(() => {
      closeAdds();
      replace({ ...here, tab: t === "sources" ? "sources" : undefined });
      // The question left the focus behind.
      if (asks) setMoved({ focus: ".segments [aria-pressed=true]" });
    });
  };
  /** A choice that hides the open item closes its form, which asks first. */
  const setChanHost = (h: HostFilter) => {
    const open = shownList?.sel.selected;
    if (h === undefined || !open || parseRow(open).k === hostKey(h)) setFilter(h);
    else leave(() => setFilter(h));
  };
  /** The button that opened the form: Cancel returns to it. */
  const addFrom = useRef("[data-add-machine]");
  const startAddMach = (again?: Again, from = "[data-add-machine]") => {
    if (addMach && !again) return;
    leave(() => {
      addFrom.current = from;
      setAddMach({ n: ++addMachN.current, again });
      nudge(1, narrow ? ".pane-details" : ".pane-form");
    });
  };
  const addAgain = (m: Machine, from: string) => startAddMach({ name: m.name!, url: m.url ?? "https://", fingerprint: m.fingerprint ?? "", pin: m.state === "pin" }, from);
  const cancelAddMach = () => {
    setAddMach(null);
    if (!narrow) nudge(-1, ".pane-details");
    setMoved({ focus: addFrom.current });
  };
  const addedMach = (n: number, row: { name: string; url: string; fingerprint: string }, again: boolean) => {
    const { name } = row;
    const text = `${name} ${again ? "updated" : "added"}.`;
    // Added again, it can be another machine now: what was read from the old one goes. The row is there at once.
    forget(name, row);
    untell(about(`machine ${name}`));
    // The owner who moved on keeps their place.
    if (addMachNow.current?.n === n) {
      setAddMach(null);
      machSel.setSelected(machineRowId(name));
      machSel.setChosen(true);
      setMoved({ focus: ".pane-details .pane-scroll", text });
    } else setMoved({ text });
    void refreshHub();
  };
  const removeMach = async (name: string, here: { readonly current: boolean }): Promise<string | null> => {
    const id = machineRowId(name);
    const ids = machines.map((m) => machineRowId(m.name));
    const at = ids.indexOf(id);
    const next = ids[at + 1] ?? ids[at - 1];
    const start = acts.current;
    try {
      await api.hubRemoveHost(name);
    } catch (e) {
      tell(here, other(`machine ${name}`, `Could not remove ${name}: ${e}`));
      return String(e);
    }
    // Asked before the row goes: only the details that started this may move the focus or the selection.
    const mine = here.current && !addMachNow.current && view.current.machine === id;
    onMachineRemoved(name);
    untell(about(`machine ${name}`));
    const text = `${name} removed.`;
    if (view.current.machine !== null) setPlain(text);
    if (!mine) {
      setMoved({ text });
      return null;
    }
    machSel.setSelected(next ?? null);
    machSel.setChosen(false);
    // A focus still inside the details that leave goes too.
    const still = acts.current === start || noFocus() || !!document.activeElement?.closest(".pane-details");
    setMoved({ text, focus: still ? (next ? rowSelector(next) : "[data-add-machine]") : undefined });
    return null;
  };
  /** "Show Jobs" and the others of a machine: that place, filtered to it. */
  const showOf = (p: ShowPlace, host: string | null) =>
    go({ place: p, page: null, link: true }, () => {
      setFilter(multi ? host : undefined);
      if (p === "channels") setChanQ("");
      if (p === "notifications") {
        noteBox.setFilter({ seg: "all", text: "", source: null });
        notes.setSelected(null);
        notes.setChosen(false);
      }
    }, machineRowId(host));
  const showNeed = (id: string) => {
    autoPick.current = null;
    needs.setSelected(id);
    needs.setChosen(true);
    setMoved({ focus: narrow ? ".pane-details .pane-scroll" : rowSelector(`needs/${id}`) });
  };
  /** An approval notice leads to its item. Its message names the job (hub/src/api.rs). */
  const waitingFor = (x: Note) => items.find((i) => (i.type === "setup"
    ? x.m.name === null && x.n.source === "lydrad" && x.n.title === "Setup waiting for approval"
    : (i.type === "approval" || i.type === "change") && i.host === x.m.name && x.n.message.includes(` ${i.name}. Open Jobs`)));
  const reviewNeed = (x: Note, id: string) => go({ place: "needs", page: null, link: true }, () => showNeed(id), `note/${x.key}`);
  const showJob = (host: string | null, name: string, from: string) =>
    go({ place: "jobs", page: null, link: true }, () => {
      unfilter(host);
      chooseJob(`job/${hostKey(host)}/${name}`);
    }, from);
  const showAccount = (id: string, from: string) =>
    go({ place: "accounts", page: null, link: true }, () => {
      setSelected(id);
      setChosen(true);
      focusWhenThere(narrow ? ".pane-details .pane-scroll" : rowSelector(id));
    }, from);
  /** ⌘⌫. A held key, or a press just after the focused row left, was meant for the row before. */
  const deleteKey = (x: Note, repeat: boolean) => {
    if (!noteBox.asking && !repeat && performance.now() - rowLeftAt.current >= ARM_MS) void deleteNote(x);
  };
  /** Focus goes to the next row, else the previous one. It is not opened, which would mark it read. */
  const deleteNote = async (x: Note) => {
    const keys = noteBox.shown.map((y) => y.key);
    const at = keys.indexOf(x.key);
    const next = keys[at + 1] ?? keys[at - 1];
    const start = acts.current;
    if (!(await noteBox.remove(x))) return;
    const wasOpen = view.current.note === x.key;
    if (wasOpen) {
      notes.setSelected(null);
      notes.setChosen(false);
    }
    // A second ⌘⌫ during a slow delete counts as an act, yet the focus still sits on the row that goes.
    const onIt = document.activeElement?.getAttribute("data-row-id") === `note/${x.key}`;
    const stayed = (acts.current === start || onIt) && view.current.onNotes;
    if (stayed) rowLeftAt.current = performance.now();
    setMoved({ text: "Notification deleted.", focus: stayed ? (next ? rowSelector(`note/${next}`) : ".empty-state .title") : undefined });
  };

  /** An owner's action on an item or a job. Its entry keeps what runs and why it failed, whatever is selected meanwhile. */
  const decide = async (i: { id: string; type: string; host: string | null; name: string }, kind: DecisionKind, run: () => Promise<unknown>) => {
    if (autoPick.current === i.id) autoPick.current = null;
    const j = subjectOf(i.id) === "job" ? jobAt(i.host, i.name) : undefined;
    const rows = jobRows(hub, filter);
    const at = rows.findIndex((r) => r.id === `job/${hostKey(i.host)}/${i.name}`);
    // The next row of the group, else the nearest one.
    const near = [rows[at + 1], rows[at - 1]].filter(Boolean);
    const entry: Entry = {
      kind, state: "busy", host: i.host, name: i.name, start: acts.current, v: versionOf(i.id, i.host, i.name),
      from: kind === "sync" ? String(payload?.sync?.atMs) : j?.run.lastRunAt,
      until: kind === "run" ? Date.now() + ((j?.job.timeoutSecs ?? 0) + 60) * 1000 : undefined,
      listed: items.some((x) => x.id === i.id),
      next: kind === "remove" && at >= 0 ? (near.find((r) => r.group === rows[at].group) ?? near[0])?.id : undefined,
    };
    const put = (more: Partial<Entry>) => setDecs((m) => ({ ...m, [i.id]: { ...entry, ...more } }));
    // A new action ends the older errors about the same thing.
    setJobSaid(null);
    setRemovedJob(null);
    setDecs((m) => ({ ...Object.fromEntries(Object.entries(m).filter(([id, d]) => !(d.state === "failed" && subjectOf(id) === subjectOf(i.id) && d.host === i.host && d.name === i.name))), [i.id]: entry }));
    let failed: Partial<Entry> | undefined;
    try {
      await run();
      // A hub job's run is told here; launchd's is told when its entry ends.
      if (kind === "run" && i.type === "job") setMoved({ text: `${claimText(i.name)} started.` });
    } catch (e) {
      failed ={ state: "failed", why: String(e), error: `${SUBJECT[kind] ?? claimText(i.name)}: could not ${VERB[kind]}. ${e}` };
      // A change that is gone takes its item along: the reason is told once, after the read.
      if (failed.why !== CHANGE_GONE) put(failed);
    }
    if (kind === "sync") await refresh();
    else if (kind === "start") await refreshHub();
    else if (i.type === "launchd") await readAdopted();
    // An approval changes settings, groups and channels under the window.
    else if (i.type === "setup") await Promise.all([refreshHub(), review.refresh(), refresh(), api.getSettings().then(setSettings, () => {})]);
    else await readHost(i.host);
    // A failure was shown at once, and the owner may have pressed again since.
    if (!failed) put({ state: "done" });
    else if (failed.why === CHANGE_GONE) put(failed);
  };
  const stopJob = (r: JobRow) => {
    if (r.a) void decide(launchdTarget(r.a.label), "stop", () => api.hubAdoptedAct(r.a.label, "stop"));
    else void decide(jobTarget("stop", r.m.name, r.j.job.name), "stop", () => api.hubJobAct(r.m.name, r.j.job.name, "stop"));
  };
  const actOf = (i: NeedsItem): RowAct | null => {
    const d = decs[i.id];
    const busy = d?.state === "busy";
    if (i.type === "hub") {
      const daemon = hub.view?.daemon;
      if (daemon === "turnedOff" && MAC) return { label: "Open Login Items", pin: "Open Login Items", run: () => void api.openLoginItems() };
      if (daemon !== "notRegistered" && daemon !== "notFound" && daemon !== "turnedOff") return null;
      const start = () => void decide(i, "start", () => startHub().then((e) => { if (e) throw e; }));
      const verb = daemon === "turnedOff" ? "Turn on" : "Start";
      return { label: busy ? "Starting…" : verb, pin: busy ? "Starting…" : `${verb} background hub`, busy, run: start };
    }
    if (i.type === "job") {
      const j = jobOf(i);
      if (!j || hub.view?.machines.find((m) => m.name === i.host)?.state === "mismatch") return null;
      const starting = !j.running && !!d && d.state !== "failed" && j.run.lastRunAt === d.from;
      const label = j.running ? "Running" : starting ? "Starting…" : "Run again";
      const run = () => void decide(i, "run", () => api.hubJobAct(i.host, i.name, "run"));
      return { label, pin: label, busy: j.running || starting, run, about: i.name };
    }
    if (i.type === "sync") {
      const syncing = busy || !!payload?.syncing;
      const label = syncing ? "Syncing…" : "Sync now";
      const run = () => void decide(i, "sync", async () => {
        setSyncError(null);
        await api.syncNow();
        clearTimeout(later.current);
        later.current = setTimeout(() => void refresh(), 1500);
      });
      return { label, pin: label, busy: syncing, run };
    }
    return null;
  };

  const onKey = (e: KeyboardEvent) => {
    // The webview's reload would drop a draft, whether or not the key does something here.
    if ((mac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === "r" && !e.defaultPrevented) {
      e.preventDefault();
    } else if (e.defaultPrevented) return;
    if (ask || asksTools) return;
    // Ctrl Command S, as in the other apps of the system. An open layer owns it too.
    if (mac && e.metaKey && e.ctrlKey && e.key.toLowerCase() === "s") {
      if (document.querySelector("dialog, [role=dialog], [role=menu]")) return;
      e.preventDefault();
      if (sidebar) setRail((v) => !v);
      return;
    }
    const panel = document.getElementById("panel");
    const open = (root: Element, kind: string) =>
      Array.from(root.querySelectorAll<HTMLElement>(`[data-cancel="${kind}"]`)).find((b) => !b.closest("[inert], [hidden]"));
    const command = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey;
    if (command && !e.altKey && !e.shiftKey) {
      // An open dialog, popover or menu owns the keyboard, wherever the focus is.
      if (document.querySelector("dialog, [role=dialog], [role=menu]")) return;
      const n = PLACES[Number(e.key) - 1];
      // The Accounts shortcuts, never while a field has the focus.
      const typing = !!document.activeElement?.closest("input, textarea, select");
      const k = onAccounts && !typing ? e.key.toLowerCase() : "";
      const asking = !!panel && !!open(panel, "confirm");
      // The main button of the open form, when it stands in the pinned bar.
      const main = e.key === "Enter" && panel ? (open(panel, "form") ?? open(panel, "confirm"))?.closest(".pin")?.querySelector<HTMLElement>(".btn.primary") : null;
      if (main) main.click();
      // The place already shown: in one column its open details go back to the list.
      else if (n && n[0] === place && !page && detailsOpen) toList();
      else if (n) goPlace(n[0]);
      else if (e.key === "f" && (onNotes || chanPanes)) document.querySelector<HTMLElement>(".note-filter")?.focus();
      else if (e.key === ",") goPlace("settings");
      // The open note, from its details. A row handles its own.
      else if (e.key === "Backspace" && note && document.activeElement?.closest(".pane-details, .bar-details") && !document.activeElement.closest("input, textarea, select")) deleteKey(note, e.repeat);
      else if (e.key === "[") step(-1);
      else if (e.key === "]") step(1);
      else if (e.key.toLowerCase() === "r" && !typing) refreshAll();
      else if (k === "n" && !asking && payload && !payload.error) startAdd();
      else if (e.key.toLowerCase() === "n" && onChans && tab === "channels" && !asking) startAddChan();
      else if (e.key.toLowerCase() === "n" && onMachines && !asking) startAddMach();
      else if (k === "o" && !asking && !adding && account) void onOpen(account.id);
      else return;
      e.preventDefault();
      return;
    }
    if (e.key !== "Escape") return;
    // In order: cancel a confirm, close a form, go back. A filter and a menu handle Escape themselves.
    const within = (root: Element) => open(root, "confirm") ?? open(root, "form");
    // The nearest one around the focus, else the first on the page.
    let cancel: HTMLElement | undefined;
    for (let el = document.activeElement; el && panel?.contains(el) && !cancel; el = el.parentElement) cancel = within(el);
    cancel ??= panel ? within(panel) : undefined;
    // A save that runs cannot be cancelled.
    if (cancel?.matches(':disabled, [aria-disabled="true"]')) return;
    if (cancel) pressCancel(cancel);
    else if (ordering) {
      if (!dragging.current) editOrder(false); // else it only ends the drag
    }
    else if (detailsOpen && !backTo) toList();
    else if (backTo) back();
    else if (shownList && list.selected && document.activeElement?.closest(".pane-details, .bar-details")) document.querySelector<HTMLElement>(row(list.selected))?.focus();
    else return;
    e.preventDefault();
  };
  // Held keys and second clicks act on what has just taken the first one's place.
  useEffect(() => {
    const field = (el: Element) => el.matches('textarea, [contenteditable], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [role="switch"])');
    const held = (e: KeyboardEvent) => {
      if (!e.repeat || (e.key !== "Enter" && e.key !== " ")) return;
      const el = e.target as Element;
      // A new line in a text area, and spaces in a field, still repeat.
      if (e.key === " " ? field(el) : el.matches("textarea") && !e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    // The second click of a double click that lands elsewhere was not aimed there: the first one moved the page.
    let first: Element | null = null;
    const again = (e: MouseEvent) => {
      const el = e.target as Element;
      const at = el.closest("button, a, label, input, select, textarea, summary") ?? el;
      if (e.detail <= 1) {
        if (e.type === "mousedown") first = at;
      } else if (first && at !== first) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", held, true);
    window.addEventListener("mousedown", again, true);
    window.addEventListener("click", again, true);
    return () => {
      window.removeEventListener("keydown", held, true);
      window.removeEventListener("mousedown", again, true);
      window.removeEventListener("click", again, true);
    };
  }, []);
  const keys = useRef(onKey);
  keys.current = onKey;
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // A removed machine leaves the filter and its cached rows.
  const onMachineRemoved = (key: string) => {
    forget(key);
    if (filter !== undefined && hostKey(filter) === key) setFilter(undefined);
    void refreshHub();
  };

  const onSyncNow = async () => {
    setSyncError(null);
    try {
      await api.syncNow();
    } catch (e) {
      setSyncError(`Sync failed: ${e}`);
      return;
    }
    void refresh();
    clearTimeout(later.current);
    later.current = setTimeout(() => void refresh(), 1500);
  };


  // A good sync after a failed "Sync now" ends its message.
  useEffect(() => {
    if (payload?.sync?.ok) setSyncError(null);
  }, [payload?.sync?.atMs, payload?.sync?.ok]);

  const restartNow = () => {
    if (restarting) return;
    const asks = isDirty();
    leave(() => {
      // Discarded drafts go now: the restart stops at any draft it finds.
      if (asks) {
        setVisit((v) => v + 1);
        closeAdds();
      }
      void onRestart();
    });
  };
  const restart = updatePhase === "ready" || restarting ? restartNow : null;
  // An icon cannot say "Restarting…", so it fades (no data-busy).
  const restartButton = (className: string, iconOnly = false) =>
    restart && (
      <button type="button" className={className} title={iconOnly && restarting ? "Restarting…" : `${iconOnly ? "Restart to update. " : ""}Version ${updateVersion} is ready`} aria-disabled={restarting || undefined} data-busy={(!iconOnly && restarting) || undefined} onClick={restart}>
        {iconOnly && <UpdateIcon />}
        <span className={iconOnly ? "sr-only" : undefined}>{restarting ? "Restarting…" : "Restart to update"}</span>
      </button>
    );
  const fileError = payload?.error && payload.accounts.length === 0;

  const refreshAll = () => {
    if (payload?.accounts.some((a) => a.kind === "antigravity")) {
      void api.refreshAntigravityUsage().then(() => refresh(), () => {});
    }
    void refresh();
    void refreshHub();
  };
  // Two panes unless one message has the whole width: empty, file error or a failed first read.
  const accountsPanes = onAccounts && !page && (payload ? adding || (!fileError && payload.accounts.length > 0) : !error);
  // The open item left with its machine, which is not solved.
  const [goneType, goneHost] = gone ? needs.selected!.split("/") : [];
  const lost = OF_A_JOB.has(goneType ?? "") ? machines.find((m) => hostKey(m.name) === goneHost && !readableHost(m.name)) : undefined;
  const goneDec = gone ? decs[needs.selected!] : undefined;
  const goneText = !lost ? "This no longer needs you."
    : goneDec?.state === "busy" ? `Waiting for the answer. ${awayText(lost)}`
    : goneDec?.told ? `${SAID[goneDec.kind]} ${awayText(lost)}`
    : lost.state === "offline" ? `${hostLabel(lost.name)} is offline. This item comes back when Lydra can read it again.`
    : `${awayText(lost)} This item comes back when it can.`;
  /** The open item's own action has not been announced yet. */
  const settling = gone && !lost && !!decs[needs.selected!] && decs[needs.selected!].state !== "failed";
  // Nothing left and nothing to wait for: the empty state takes the whole width.
  const needsPanes = onNeeds && (items.length > 0 || !!lost);
  // The empty state takes the whole width: every machine answered and none has a notification.
  const noNotes = !!hub.view && answered && noteBox.all.length === 0 && Object.keys(hub.noteErrors).length === 0
    && machines.every((m) => (m.state !== "online" && m.state !== "mismatch") || !!hub.notes[hostKey(m.name)]);
  const notesPanes = onNotes && !noNotes;
  const jobsPanes = onJobs && !noJobs && !noneHere;
  const reviewPanes = onReview && hasPanes(review.view);
  /** Never enabled: one screen with its button pinned under it. */
  const reviewFirst = onReview && (review.view?.state === "new" || (review.view?.state === "missing" && !review.view.older)) && !!(tools.view || tools.error) && !tools.view?.retro?.wanted;
  const reviewTitle = reviewPanes ? reviewHead(review.view, reviewTab, reviewSel.selected) : null;
  const panes = accountsPanes || needsPanes || notesPanes || jobsPanes || chanPanes || onMachines || reviewPanes;
  const backName = detailsOpen && editing && onJobs ? jobName : detailsOpen && editing && account ? shownName(account) : backTo ? (backTo.tab ? "Sources" : titleOf(backTo)) : onChans && tab === "sources" ? "Sources" : placeLabel(shownList ? place : "accounts");
  const openChan = chanSel.selected ? parseRow(chanSel.selected) : null;
  const openSrc = srcSel.selected ? parseRow(srcSel.selected) : null;
  const openChanKind = openChan && hub.channels[openChan.k]?.find((c) => c.name === openChan.name)?.kind;
  // In one column the toolbar's Back does this.
  const formBack = (adding || editing || addChan || addMach) && !narrow && (
    <button type="button" className="icon-btn form-back" aria-label="Back" title="Back" aria-disabled={cancelOff || undefined} onClick={closeForm}>
      <BackIcon />
    </button>
  );
  const openMach = machines.find((m) => machineRowId(m.name) === machSel.selected);
  // In one column the toolbar has no h1 over open details: their title is it.
  const Title = detailsOpen ? "h1" : "h2";
  const head = onReview
    ? reviewTitle && <Title id="pane-title" className="need-head">{reviewTitle}</Title>
    : onMachines
    ? (addMach ? <>{formBack}<Title id="pane-title" className="need-head">{addMach.again ? `Add ${addMach.again.name} again` : "Add machine"}</Title></>
      : openMach && <Title id="pane-title" className="need-head">{hostLabel(openMach.name)}</Title>)
    : onChans && tab === "sources" ? openSrc && <Title id="pane-title" className="need-head mono"><Dotted id={openSrc.name} /></Title>
    : onChans ? (addChan ? <>{formBack}<Title id="pane-title">Add channel</Title></> : openChan && (
      <>
        <Title id="pane-title" className="need-head">{claimText(openChan.name)}</Title>
        {openChanKind && <span className="tag host">{KIND_LABEL[openChanKind]}</span>}
      </>
    ))
    : onNotes ? note && <NoteHead x={note} box={noteBox} as={Title} onDelete={(x) => void deleteNote(x)} />
    : onNeeds ? item && <Title id="pane-title" className="need-head">{headOf(item)}</Title>
    : onJobs ? openJob && (
      <>
        {formBack}
        <Title id="pane-title" className="need-head">{editing ? `Edit ${jobName}` : jobName}</Title>
        {!editing && jobRow?.j?.change && <StateMark look="asks">Change waiting</StateMark>}
      </>
    )
    : adding ? <>{formBack}<Title id="pane-title">Add account</Title></> : account && <>{formBack}<AccountHead a={account} as={Title} /></>;
  const warnings = warning && <p className="error">{warning}</p>;
  const accountNotes = (
    <>
      {settingsError && <p className="error">{settingsError}</p>}
      {/* A later failed read goes to the sync line, where it moves no row. */}
      {!payload && error && <Failed retry={() => void refresh()}>{error}</Failed>}
      {(!fileError || adding) && payload?.error && <p className="error" role="alert">{payload.error}</p>}
    </>
  );
  // What stands with its own thing on screen is not said twice.
  const inUpdates = place === "settings" && !page;
  const lines = fails.filter((f) => !(inUpdates && about("update")(f)) && !(openNote && failedNote(f) === openNote));
  const top = lines[0];
  /** A failure is read out once, where it first shows: each number keeps that visit of a page. */
  const visitKey = `${place}/${page}/${detailsOpen}`;
  const visits = useRef({ key: visitKey, n: 0 });
  if (visits.current.key !== visitKey) visits.current = { key: visitKey, n: visits.current.n + 1 };
  const shownIn = useRef(new Map<number, number>());
  const quietOf = (f: Failure) => {
    if (!shownIn.current.has(f.n!)) shownIn.current.set(f.n!, visits.current.n);
    return shownIn.current.get(f.n!) !== visits.current.n;
  };
  const failedOf = (channel: string) => {
    const f = fails.find(about(channel));
    return f && { text: f.text, quiet: quietOf(f) };
  };
  const dismissLine = () => {
    // Pressed by key, the last one returns to the row it was about.
    const key = lines.length === 1 && failedNote(top);
    if (key && document.activeElement?.closest(".footer")) document.querySelector<HTMLElement>(rowSelector(`note/${key}`))?.focus();
    // One that was covered was read out before.
    for (const n of shownIn.current.keys()) shownIn.current.set(n, -1);
    dismiss(top.n!);
  };
  const stray = top && { id: top.n!, text: lines.length > 1 ? `${top.text} (and ${lines.length - 1} more)` : top.text, quiet: quietOf(top) };
  /** The window's footer for what failed where nothing shows it any more. */
  const failLine = stray && <ErrorLine {...stray} onDismiss={dismissLine} />;
  /** A later failed read of the machines: in the footer, so the rows stay where they are. */
  const rowsShown = jobsPanes ? shownJobs.length > 0 : notesPanes ? noteBox.shown.length > 0 : chanPanes && (tab === "channels" ? chans : srcs).length > 0;
  const machFail = hub.view && (hub.error ?? hub.view.hostsError);
  const readText = onMachines ? machFail && `Could not read the machines: ${machFail}` : rowsShown ? hubReadText(hub) : null;
  const readLine = readText && (
    <div className="footer">
      <span className="line bad full" role="alert">{readText}</span>
      <button type="button" className="quiet nowrap" onClick={() => void refreshHub()}>Try again</button>
    </div>
  );
  const footLine = failLine || readLine;
  const readNotice = (text: string) => ({ key: text, text, hot: true, retry: () => void refreshHub() });
  /** What other machines have to say under a list with rows. */
  const notices = !rowsShown ? null : (
    <NoticeFoot onOpen={openMachine} onAll={() => goPlace("machines")} list={
      jobsPanes ? [...machineNotices(hub, filter), ...jobReadErrors(hub, filter).map(readNotice)]
        : notesPanes ? [...machineNotices(hub, filter), ...noteReadErrors(hub, noteBox.hosts).map(readNotice)]
          : channelNotices(hub, filter, tab, (host) => void hub.io.readSources(host))
    } />
  );
  const syncLine = onAccounts && (payload || stray) && (
    <SyncLine p={payload} stray={stray} onDismiss={dismissLine} error={syncError} readError={payload ? error : null} plain={plain} onSync={() => void onSyncNow()} onRetry={() => void refresh()} />
  );

  const accountPanes = () => {
    const groups = payload ? sectionsOf(payload).groups : [];
    return (
      <TwoPane
        open={detailsOpen}
        label={adding || !account ? undefined : `${shownName(account)} details`}
        list={
          <>
            {warnings}
            {accountNotes}
            {payload ? (
              <AccountList p={payload} selected={adding ? null : selected} opening={opening} removing={removing} openErrors={openErrors} onSelect={select} onShow={show} onOpen={onOpen} ordering={ordering} dragging={dragging} onReorder={onReorder}
                onEnvironments={onEnvironments} onRename={onRenameGroup} onStray={(group, act, text) => tell(undefined, other(`group ${act} ${group}`, text))} />
            ) : (
              <>
                {/* The group header's height, so the first row lands where its skeleton was. */}
                <div className="skeleton-head" />
                <Loading label="Reading accounts" rowHeight={73} />
              </>
            )}
            {ordering && <div className="order-done"><button type="button" className="btn primary" onClick={() => editOrder(false)}>Done</button></div>}
          </>
        }
        foot={syncLine || <div className="footer" />}
        details={
          <>
            {/* In one column the footer is hidden with the list. */}
            {detailsOpen && failLine}
            {layout !== "wide" && head && <div className="pane-head">{head}</div>}
            {adding ? (
              <AddAccount
                names={payload?.accounts.map((a) => a.name) ?? []}
                defaultFree={!!payload && !payload.accounts.some((a) => (a.kind ?? "claude") === "claude" && a.isDefault)}
                defaultAntigravityFree={!!payload && !payload.accounts.some((a) => a.kind === "antigravity" && a.isDefault)}
                onAdd={onAddAccount}
                onDone={closeAdd}
                onStray={(name, text) => tell(undefined, other(`add account ${name}`, text))}
              />
            ) : (
              payload && account && (
                <AccountDetails
                  key={`${account.id}/${visit}`}
                  a={account}
                  nowMs={payload.nowMs}
                  opening={opening.has(account.id)}
                  openError={openErrors[account.id]}
                  alone={detailsOpen}
                  removing={removing[account.id]}
                  moving={moving.has(account.id)}
                  onStray={(act, text) => tell(undefined, other(`account ${act} ${account.id}`, text))}
                  onEngaged={() => setChosen(true)}
                  onEditing={setEditing}
                  sessions={Array.isArray(hub.sessions) ? hub.sessions.filter((s) => s.account === account.id).length : 0}
                  onSessions={() => goPlace("sessions")}
                  onOpen={onOpen}
                  onSaveFrame={onSaveFrame}
                  onRemove={onRemoveAccount}
                  groups={groups}
                  canMove={(account.kind ?? "claude") === "claude" && ((payload.syncEnabled && payload.accounts.filter((a) => (a.kind ?? "claude") === "claude").length > 1) || account.group != null)}
                  onSetGroup={onSetGroup}
                />
              )
            )}
          </>
        }
      />
    );
  };

  // What was no item here (a Stop, a Run of a healthy job) keeps its error with the job.
  const failures = Object.entries(decs).flatMap(([id, d]) => (d.error && d.listed ?[{ id, text: d.error, short: `Could not ${VERB[d.kind]}`, said: detailsShown && needs.selected === id }] : []));
  const needsStates = () => <NeedsStates items={items} d={hub} status={payload} statusError={error} failures={failures} onRetry={() => void refreshAll()} />;
  const needsView = () => (
    <TwoPane
      open={detailsOpen}
      label={item ? `${item.text} details` : undefined}
      foot={<>{items.length > 0 && <NoticeFoot onOpen={openMachine} onAll={() => goPlace("machines")} list={[
        ...readErrors(hub, error).map((text) => ({ key: text, text, hot: true, retry: () => void refreshAll() })),
        ...(pendingReads(hub).length === 0 ? unreadNotices(items, hub) : []),
      ]} />}{failLine}</>}
      list={
        <>
          <NeedsList items={items} folded={unfolded.current ? [] : folded} d={hub} failures={failures} selected={needs.selected} actOf={actOf} onSelect={select} onShow={show}
            onUnfold={() => {
              unfolded.current = true;
              // Before the focus moves, which then finds it selected: not the owner's pick.
              needs.setSelected((autoPick.current = folded[0].id));
              newVisit();
              setMoved({ focus: rowSelector(`needs/${folded[0].id}`) });
            }} />
          {needsStates()}
          {warnings}
        </>
      }
      details={
        <>
          {detailsOpen && failLine}
          {layout !== "wide" && head && <div className="pane-head">{head}</div>}
          {gone ? (
            !settling && <Pane arm={needs.selected!} note={decs[needs.selected!]?.error && <p className="hot-text" role="alert">{decs[needs.selected!].error}</p>} action={items.length > 0 && (
              <button type="button" className="btn primary" onClick={() => {
                const next = items[Math.min(itemAt.current, items.length - 1)];
                needs.setSelected(next.id);
                setMoved({ focus: ".pane-details .pane-scroll" });
              }}>Show next</button>
            )}>
              <div className="details">{detailsOpen ? <div role="status"><h1 id="pane-title" className="gone-title">{goneText}</h1></div> : <p role="status">{goneText}</p>}</div>
            </Pane>
          ) : (
            // In one column the details mount when opened, so what is reviewed is what was opened.
            item && detailsShown && (
              <NeedsDetails key={`${item.id}/${visit}`} item={item} d={hub} status={payload} fmt={settings?.settings.logTimeFormat ?? "day"}
                act={actOf(item)} dec={decs[item.id]} arming={armNext.current === item.id} opening={opening} openErrors={openErrors}
                onOpen={onOpen}
                onShow={() => openItem(item)} onMachines={() => openItem({ ...item, place: "machines", type: "machine" })}
                onDismissJob={(j) => void decide(item, "dismissJob", async () => dismissJob(item.id, j))}
                onDismissRun={(r) => void decide(item, "dismissJob", async () => dismissRun(r))}
                onDecide={(kind, run) => void decide(item, kind, run)} />
            )
          )}
        </>
      }
    />
  );

  const notesView = () => (
    <TwoPane
      open={detailsOpen}
      label={note ? "Notification details" : undefined}
      top={<NotesTop box={noteBox} host={filter} onHost={setFilter} />}
      list={
        <>
          {warnings}
          <HubCallout d={hub} onChanged={() => void refreshHub()} onOpen={() => openMachine(null)} />
          <NotesList box={noteBox} d={hub} host={filter} selected={notes.selected} onSelect={select} onShow={show} onDelete={deleteKey}
            onHost={setFilter} onRetry={() => void refreshHub()} onOpenMachines={openMachine} />
        </>
      }
      foot={<>{notices}{footLine}</>}
      details={
        <>
          {/* In one column the list's footer is hidden with the list. */}
          {detailsOpen && footLine}
          {layout !== "wide" && head && <div className="pane-head">{head}</div>}
          {note && (!narrow || notes.chosen) ? (
            <NoteDetails key={note.key} x={note} d={hub} onJob={(host, name) => showJob(host, name, `note/${note.key}`)}
              onReview={waitingFor(note) ? () => reviewNeed(note, waitingFor(note)!.id) : null}
              onChangeWhere={(source, host) => toSource(host, source, `note/${note.key}`)}
              fails={[deleteFail(note.key), markFail(note.key)].flatMap((c) => failedOf(c) ?? [])} />
          ) : noteBox.shown.length > 0 && (
            <div className="empty-state"><p className="dim">Select a notification</p></div>
          )}
        </>
      }
    />
  );

  const jobsList = () => (
    <>
      <HubCallout d={hub} onChanged={() => void refreshHub()} onOpen={() => openMachine(null)} />
      {shownJobs.length === 0 && <HubReadError d={hub} onRetry={() => void refreshHub()} />}
      <Jobs d={hub} filter={filter} selected={openJob} decs={decs} shown={!narrow || jobsSel.chosen ? openJob : null} onSelect={select} onShow={show}
        onStop={stopJob} onHost={(h) => { setJobHost(h); document.querySelector<HTMLElement>("[data-jobs-menu]")?.focus(); }} onRetry={() => void refreshHub()} onOpenMachines={openMachine} />
    </>
  );

  const jobsView = () => (
    <TwoPane
      open={detailsOpen}
      label={openJob ? `${jobName} details` : undefined}
      list={
        <>
          {warnings}
          {jobsList()}
        </>
      }
      foot={<>{notices}{footLine || <div className="footer">{removedJob && <span className="line fade-in">{removedJob}</span>}</div>}</>}
      details={
        // In one column the details mount when opened, so what is reviewed is what was opened.
        openJob && (!narrow || jobsSel.chosen) && (
          <>
            {detailsOpen && footLine}
            {layout !== "wide" && head && <div className="pane-head">{head}</div>}
            <JobDetails key={`${openJob}/${visit}`} id={openJob} d={hub} fmt={settings?.settings.logTimeFormat ?? "day"} multi={multi} decs={decs}
              said={jobSaid?.id === openJob && jobSaid.at === saidAt(jobRow) ? `${jobSaid.text}${jobSaid.first ? ` First run ${nextRunText(jobSaid.first)}.` : ""}` : undefined} onDecide={(t, kind, run) => void decide(t, kind, run)}
              dismissed={openJob in dismissed} onRestore={() => { restoreJobs([openJob]); setMoved({ text: "It shows in Needs You again.", focus: ".pane-details .pane-scroll" }); }}
              onEditing={setEditing} onEngaged={() => jobsSel.setChosen(true)} leave={leave}
              onSaved={(text) => {
                // Spoken with the name: the owner may be on another job by now.
                setMoved({ text: `${jobName}: ${text}` });
                setJobSaid({ id: openJob, text, at: saidAt(jobRow) });
                void refreshHub();
                return readHost(jobRow?.m?.name ?? null);
              }}
              onChoose={() => setSheet(true)}
              onOpenMachines={() => openMachine(openJob.startsWith("job/") ? (openJob.split("/")[1] === "." ? null : openJob.split("/")[1]) : null, openJob)} onNotifications={(host, name) => showNotes(host, `job.${name}`, openJob)}
              onAddChannel={(host) => addChannelFor(host, openJob)} onReview={() => go({ place: "review", page: null, link: true }, () => {}, openJob)} onReviewChanged={review.refresh} />
          </>
        )
      }
    />
  );

  const chanTop = () => <ChanTop d={hub} filter={filter} tab={tab} onTab={setTab} q={tab === "channels" ? chanQ : srcQ} onQ={tab === "channels" ? setChanQ : setSrcQ} onHost={setChanHost} />;

  const chanFoot = footLine || <div className="footer">{plain && <span className="line fade-in">{plain}</span>}</div>;

  const machinesView = () => (
    <TwoPane
      open={detailsOpen}
      label={addMach || !openMach ? undefined : `${hostLabel(openMach.name)} details`}
      list={
        <>
          {warnings}
          <MachineList d={hub} selected={addMach ? null : machSel.selected} onSelect={select} onShow={show} onRetry={() => void refreshHub()} />
        </>
      }
      foot={chanFoot}
      details={
        <>
          {detailsOpen && footLine}
          {layout !== "wide" && head && <div className="pane-head">{head}</div>}
          {addMach ? (
            <AddMachine key={addMach.n} names={machines.flatMap((m) => (m.name ? [m.name] : []))} again={addMach.again} tell={tell}
              onCancel={() => passDirty(cancelAddMach)} onDone={(row) => addedMach(addMach.n, row, !!addMach.again)} />
          ) : openMach && (!narrow || machSel.chosen) && (
            <MachineDetails key={`${machSel.selected}/${visit}`} d={hub} host={openMach.name} onRemove={removeMach} onAgain={addAgain}
              onShow={(p) => showOf(p, openMach.name)} onRefresh={() => void refreshHub()} />
          )}
        </>
      }
    />
  );

  const reviewView = () => (
    <Review dismissed={dismissed} onRestore={(ids) => { restoreJobs(ids); setMoved({ text: "It shows in Needs You again.", focus: ".pane-details .pane-scroll" }); }}
      tools={tools} view={review.view} error={review.error} refresh={review.refresh} say={say} tab={reviewTab} onTab={toReviewTab} selected={reviewSel.selected}
      setSelected={(id) => { reviewSel.setSelected(id); reviewSel.setChosen(false); }} detailsOn={!narrow || reviewSel.chosen} picked={reviewSel.chosen} onEngaged={() => reviewSel.setChosen(true)} narrow={narrow} open={detailsOpen} onSelect={select} onShow={show}
      head={<>{detailsOpen && failLine}{layout !== "wide" && head && <div className="pane-head">{head}</div>}</>} foot={failLine}
      hubCallout={<HubCallout d={hub} onChanged={() => { void refreshHub(); void review.refresh(); }} onOpen={() => openMachine(null)} />}
      onMachine={() => openMachine(null)} onNotifications={(job, mode) => showNotes(null, `job.${job}`, `review/${mode}`)}
      onAgents={() => goPage("settings", "cli")} />
  );

  const channelsView = () => {
    const list = {
      d: hub, filter, onSelect: select, onShow: show, onRetry: (host: string | null) => void hub.io.readSources(host), onOpenMachine: (host: string | null) => openMachine(host, `open/${hostKey(host)}`),
    };
    const open = tab === "channels" ? openChan : openSrc;
    const shown = !narrow || shownList?.sel.chosen;
    return (
      <TwoPane
        open={detailsOpen}
        label={addChan || !open ? undefined : `${claimText(open.name)} details`}
        top={chanTop()}
        foot={<>{notices}{chanFoot}</>}
        list={
          <>
            {warnings}
            <HubCallout d={hub} onChanged={() => void refreshHub()} onOpen={() => openMachine(null)} />
            {(tab === "channels" ? chans : srcs).length === 0 && <HubReadError d={hub} onRetry={() => void refreshHub()} />}
            {tab === "channels"
              ? <ChannelList {...list} q={chanQ} onQ={setChanQ} selected={addChan ? null : chanSel.selected} onAdd={startAddChan} />
              : <SourceList {...list} q={srcQ} onQ={setSrcQ} selected={srcSel.selected} />}
          </>
        }
        details={
          <>
            {/* In one column the list's line is hidden with the list. */}
            {detailsOpen && (footLine || plain) && chanFoot}
            {layout !== "wide" && head && <div className="pane-head">{head}</div>}
            {addChan ? (
              <AddChannel key={addChan.n} d={hub} start={addChan.host} onOpenMachines={() => go({ place: "machines", page: null, link: true })} onCancel={() => passDirty(cancelAddChan)} onDone={(host, name, lost) => addedChan(addChan.n, host, name, lost)} />
            ) : open && shown && (tab === "channels" ? (
              <ChannelDetails key={`${chanSel.selected}/${visit}`} d={hub} host={open.host} name={open.name} added={newChan?.id === chanSel.selected ? (newChan!.lost ? "lost" : "added") : null} leave={leave} say={say}
                onEngaged={() => { setPlain(null); chanSel.setChosen(true); }} onRemove={(host, name, here) => void removeChan(host, name, here)}
                onSource={(host, source) => toSource(host, source, chanSel.selected!)} onNote={(key) => showNote(key, chanSel.selected!)} />
            ) : (
              <SourceDetails key={`${srcSel.selected}/${visit}`} d={hub} host={open.host} source={open.name} say={say}
                onEngaged={() => { setPlain(null); srcSel.setChosen(true); }} onGone={() => {
                  const ids = srcs.map((r) => r.id).filter((x) => x !== srcSel.selected);
                  srcSel.setSelected((!narrow && ids[0]) || null);
                  srcSel.setChosen(false);
                  setMoved({ focus: !narrow && ids[0] ? rowSelector(ids[0]) : ".segments [aria-pressed=true]" });
                }} onAdd={(host) => addChannelFor(host, srcSel.selected!)}
                onJob={(host, name) => showJob(host, name, srcSel.selected!)} onNotes={(host, source) => showNotes(host, source, srcSel.selected!)} />
            ))}
          </>
        }
      />
    );
  };

  const content = () => {
    if (page === "cli") return (
      <>
        <HubCallout d={hub} onChanged={() => void refreshHub()} onOpen={() => openMachine(null)} />
        <AgentsPage key={visit} leave={leave} tell={tell} untell={untell} />
      </>
    );
    switch (place) {
      case "review":
        return reviewView();
      case "needs":
        return needsStates();
      case "notifications":
        return (
          <>
            <HubCallout d={hub} onChanged={() => void refreshHub()} onOpen={() => openMachine(null)} />
            <HubReadError d={hub} onRetry={() => void refreshHub()} />
            <HostProblems d={hub} filter={undefined} onOpenMachines={openMachine} />
            <Empty title="Nothing yet">
              <p className="dim">Scripts and agents send notifications here.</p>
              <CliButtonsAlone tell={tell} untell={untell} />
            </Empty>
            <OfflineLines d={hub} filter={undefined} />
          </>
        );
      case "jobs":
        if (noneHere && !noJobs) return jobsList();
        return (
          <>
            <HubCallout d={hub} onChanged={() => void refreshHub()} onOpen={() => openMachine(null)} />
            <HubReadError d={hub} onRetry={() => void refreshHub()} />
            <HostProblems d={hub} filter={undefined} onOpenMachines={openMachine} />
            <Empty title="No jobs yet">
              <p className="dim">Agents add jobs. You approve them here.</p>
              <CliButtonsAlone setupOnly tell={tell} untell={untell} />
            </Empty>
            <OfflineLines d={hub} filter={undefined} />
          </>
        );
      case "sessions":
        return <Sessions d={hub} box={stops} accounts={payload?.accounts ?? []} onAccount={showAccount} onRetry={() => void refreshHub()} />;
      case "channels":
        return (
          <>
            <HubCallout d={hub} onChanged={() => void refreshHub()} onOpen={() => openMachine(null)} />
            {noOwner ? (
              <Callout acts={<button type="button" className="btn" onClick={() => goPlace("machines")}>Open Machines</button>}>
                {NO_OWNER}
              </Callout>
            ) : (
              <>
                {chanTop()}
                <div className="empty-state">
                  <p className="title" tabIndex={-1}>No channels. Notifications are kept in history only.</p>
                  <button type="button" className="btn primary" data-add-channel onClick={startAddChan}>Add channel</button>
                </div>
              </>
            )}
          </>
        );
      case "settings":
        return (
          <>
            {settingsError && <p className="error">{settingsError}</p>}
            {!settings && !settingsError && <Loading label="Loading settings" />}
            {settings && (
              <>
                <Settings
                  settings={settings.settings}
                  os={settings.os}
                  loginAvailable={settings.loginAvailable}
                  syncEnabled={payload?.syncEnabled ?? true}
                  syncActive={payload?.syncActive ?? false}
                  onChange={onSettings}
                  tools={<ToolsGroup tools={tools} review={review.view} onRetro={() => go({ place: "review", page: null, link: true })} />}
                  onAccounts={() => go({ place: "accounts", page: null, link: true })}
                  onAgents={() => goPage("settings", "cli")}
                  tell={tell}
                  untell={untell}
                  updater={{ phase: updatePhase, version: updateVersion, progress: updateProgress, restarting, check: checkUpdates, installNow: restartNow, failed: failedOf("update") }}
                />
              </>
            )}
          </>
        );
      default:
        return (
          <>
            {accountNotes}
            {fileError && (
              <Failed retry={() => void refresh()}>
                {payload.error}
                <span className="path">{payload.accountsPath}</span>
                Fix the file, then try again.
              </Failed>
            )}
            {payload && payload.accounts.length === 0 && !fileError && (
              <Empty title="No accounts yet">
                <p className="dim">Add a Claude account to run it in its own window.</p>
                <button type="button" className="btn primary" onClick={startAdd}>Add account</button>
                <p className="dim path">Accounts are read from {payload.accountsPath}.</p>
              </Empty>
            )}
          </>
        );
    }
  };

  return (
    <div className={`frame${mac ? " mac" : ""}${sidebar && !asksTools ? " with-side" : ""}`}>
      <div className="sr-only" role="status" aria-live="polite">{moved?.text && <p key={moved.n}>{moved.text}</p>}</div>
      {asksTools ? (
        <ToolsStep tools={tools} review={review.view} onDone={async () => { await tools.refresh(); setSettings(await api.getSettings()); setMoved({ focus: "main h1" }); }} />
      ) : <>
      {sidebar && <Sidebar place={place} marks={marks} onPlace={goPlace} foot={restartButton("btn side-restart", rail)} rail={rail} />}
      <main className="main">
        <PaneBar details={panes && layout === "wide" ? head ?? null : undefined}>
          {sidebar && (
            <button type="button" className="icon-btn side-toggle" aria-label={rail ? "Expand sidebar" : "Collapse sidebar"} title={`${rail ? "Expand" : "Collapse"} sidebar${mac ? " (⌃⌘S)" : ""}`} onClick={() => setRail(!rail)}>
              <SidebarIcon />
            </button>
          )}
          {(backTo || detailsOpen) && (
            <button type="button" className="quiet back" aria-label={`Back to ${backName}`} aria-disabled={(detailsOpen && (editing || addChan || addMach) && cancelOff) || undefined} onClick={detailsOpen && (editing || addChan || addMach) ? closeForm : backTo ? back : toList}>
              <BackIcon />
              <span className="ellipsis">{backName}</span>
            </button>
          )}
          {detailsOpen || (page && layout === "narrow") ? null : !backTo && !sidebar ? (
            <h1 tabIndex={-1}><PlaceMenu key={place} place={place} marks={marks} onPlace={goPlace} restart={restart} restarting={restarting} /></h1>
          ) : (
            <h1 className="ellipsis" tabIndex={-1} title={titleOf({ place, page })}>{titleOf({ place, page })}</h1>
          )}
          <span className="sp-grow" />
          {!sidebar && place !== "needs" && (
            // The label stays when the words give way to the icon.
            <button type="button" className="btn needs-btn" aria-label={marks.needs > 0 ? `Needs You, ${badgeText(marks.needs)}` : "Needs You"} onClick={() => goPlace("needs")}>
              <NeedsYouIcon />
              <span className="ellipsis">Needs You</span>
              {marks.needs > 0 && <><span className="sr-only">, </span><span className="count">{badgeText(marks.needs)}</span></>}
            </button>
          )}
          {onAccounts && !fileError && !detailsOpen && (
            <button type="button" className="icon-btn" aria-label="Add account" title={`Add account (${mac ? "⌘N" : "Ctrl+N"})`} disabled={!payload} onClick={startAdd}>
              <PlusIcon />
            </button>
          )}
          {notesPanes && !detailsOpen && <NotesTools box={noteBox} wide={sidebar} machines={machines} host={filter} onHost={setFilter} />}
          {onJobs && !detailsOpen && (mac || multi) && <JobsTools machines={machines} host={filter} onHost={setJobHost} onChoose={mac ? () => setSheet(true) : undefined} />}
          {onChans && !detailsOpen && tab === "channels" && !noOwner && (
            <button type="button" className="icon-btn" data-add-channel aria-label="Add channel" title={`Add channel (${shortcut("N")})`} onClick={startAddChan}>
              <PlusIcon />
            </button>
          )}
          {onMachines && !detailsOpen && (
            <button type="button" className="icon-btn" data-add-machine aria-label="Add machine" title={`Add machine (${shortcut("N")})`} onClick={() => startAddMach()}>
              <PlusIcon />
            </button>
          )}
          {chanPanes && !detailsOpen && machines.length > 1 && <JobsTools machines={machines} host={filter} onHost={setChanHost} />}
          {onAccounts && !detailsOpen && <AccountsMenu ordering={ordering} onOrder={canOrder ? () => editOrder(!ordering) : undefined} onRefresh={refreshAll} onRestartAll={mac ? onAskRestart : undefined} restarting={restartingAll} />}
        </PaneBar>
        <div className={`content${panes || reviewFirst ? " flush" : ""}`} id="panel" key={shownAt}>
          {reviewFirst ? reviewView() : panes ? (
            onReview ? reviewView() : onMachines ? machinesView() : chanPanes ? channelsView() : jobsPanes ? jobsView() : notesPanes ? notesView() : needsPanes ? needsView() : accountPanes()
          ) : (
            <div className="column">
              {page && layout === "narrow" && <h1 className="page-title" tabIndex={-1}>{titleOf({ place, page })}</h1>}
              {warnings}
              {content()}
            </div>
          )}
        </div>
        {/* The window's footer, under what scrolls. Accounts says its failures in the sync line. */}
        {!panes && (syncLine || failLine)}
      </main>
      </>}
      {ask && (
        <DiscardDialog
          onKeep={() => setAsk(null)}
          onDiscard={() => {
            setAsk(null);
            passDirty(ask);
          }}
        />
      )}
      {mac && <LaunchdSheet open={sheet && onJobs} d={hub} onRead={readAdopted} onClose={closeSheet} />}
      {askRestart && (
        <ConfirmDialog
          title="Restart all Claude windows?"
          body={restartQuestion()}
          keep={openWindows === 0 ? "Close" : "Cancel"}
          act={openWindows === 0 ? undefined : "Restart all"}
          onKeep={() => setAskRestart(false)}
          onAct={(dialog) => {
            dialog?.close?.();
            setAskRestart(false);
            void restartAll();
          }}
        />
      )}
    </div>
  );
}
