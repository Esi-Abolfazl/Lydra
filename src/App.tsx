import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ConfirmDialog, DiscardDialog, isDirty, passDirty } from "./components/Discard";
import * as api from "./api";
import { AccountList, AccountsMenu, ErrorLine, SyncLine, othersRunning, sectionsOf } from "./components/Accounts";
import AccountDetails, { AccountHead } from "./components/AccountDetails";
import TwoPane, { PaneBar } from "./components/TwoPane";
import AddAccount from "./components/AddAccount";
import AttentionBlock from "./components/AttentionBlock";
import { BackIcon, GearIcon, PlusIcon } from "./components/icons";
import { PlaceMenu, placeLabel, PLACES, Sidebar, useLayout, type Marks, type Place } from "./components/Frame";
import NeedsYou from "./components/NeedsYou";
import { Callout, Empty, Failed, Loading } from "./components/Views";
import { needsYou, type NeedsItem } from "./needsYou";
import Settings from "./components/Settings";
import { Jobs, HubCallout, Notifications, Sessions, type HostFilter } from "./components/HubViews";
import { AddChannel, ChannelDetail, Channels, NO_SEL, ownerHosts, SourcesPage, type ChanSel } from "./components/Channels";
import { AddMachine, CliButtonsAlone, CommandLine, HubMenu, Launchd, Machines, PAGE_TITLES, type SetupPage } from "./components/HubSetup";
import { shownName } from "./format";
import { badgeText, hostKey, hostLabel } from "./hub";
import { unreadOf, useHub } from "./useHub";
import { checkForUpdate, downloadUpdate, installBeforeQuit, installUpdate, nextUpdatePhase, restartToUpdate, type UpdatePhase } from "./update";
import type { SettingsPatch, SettingsView, StatusPayload } from "./types";

const REFRESH_MS = 30_000;
const UPDATE_EVERY_MS = 6 * 3_600_000;
const UPDATE_RETRY_MS = 5 * 60_000;

/** A page under a place. Its details replace the list, and Back returns to it. */
type Nav = { place: Place; page: SetupPage | null; row?: string; chan?: ChanSel };

const RESTART_FAILED = "Could not restart to update.";

const heading = () => document.querySelector<HTMLElement>(".bar h1 button") ?? document.querySelector<HTMLElement>(".bar h1") ?? document.querySelector<HTMLElement>(".back");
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

export default function App() {
  const [payload, setPayload] = useState<StatusPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<{ list: Nav[]; at: number }>({ list: [{ place: "accounts", page: null }], at: 0 });
  /** The way out that waits for the discard confirm. */
  const [ask, setAsk] = useState<(() => void) | null>(null);
  const [restartFailed, setRestartFailed] = useState(false);
  const [filter, setFilter] = useState<HostFilter>(undefined);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [settingsDone, setSettingsDone] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** The details show the label and color form. */
  const [editing, setEditing] = useState(false);
  const [opening, setOpening] = useState<ReadonlySet<string>>(new Set());
  const [openErrors, setOpenErrors] = useState<Record<string, string>>({});
  /** The account shown beside the list. Set once from "use next"; a later poll never moves it. */
  const [selected, setSelected] = useState<string | null>(null);
  /** The user picked it, so one column shows its details. */
  const [chosen, setChosen] = useState(false);
  const [restartingAll, setRestartingAll] = useState(false);
  const [askRestart, setAskRestart] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  /** Accounts being removed (ID to "folder to the Trash") and moved: they outlive the details that started them. */
  const [removing, setRemoving] = useState<Record<string, boolean>>({});
  const [moving, setMoving] = useState<ReadonlySet<string>>(new Set());
  /** What to focus after the next render, and what to announce. */
  const [moved, setMoved] = useState<{ focus?: string; text?: string } | null>(null);
  /** Action errors for the list's footer, newest first; each stays until dismissed. */
  const [notices, setNotices] = useState<{ id: number; text: string }[]>([]);
  const noticeId = useRef(0);
  const addNotice = useCallback((text: string) => {
    // A new ID each time, so a repeated error is announced again.
    const id = ++noticeId.current;
    setNotices((n) => [{ id, text }, ...n.filter((x) => x.text !== text)]);
  }, []);
  const dropNotice = (text: string | null) => setNotices((n) => n.filter((x) => x.text !== text));
  const [syncError, setSyncError] = useState<string | null>(null);
  const latest = useRef(0);
  const applied = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Counts clicks and key presses: an action that ends moves the focus only if there was none since it began. */
  const acts = useRef(0);

  // A result applies unless a newer one already did, so a slow old read never overwrites fresh data.
  // The caller gets its own read either way.
  const refresh = useCallback(async (): Promise<StatusPayload | null> => {
    const mine = ++latest.current;
    try {
      const p = await api.getStatus();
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
    const un = api.onNavigate((p) => {
      if (p === "settings") go({ place: "settings", page: null });
    });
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
    setRestartFailed(false);
    try {
      if (await download()) await restartToUpdate();
      else setRestartFailed(true);
    } catch (e) {
      void api.logMessage(`restart to update failed: ${e}`);
      setRestartFailed(true);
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
      // The draft is saved, so a question about dropping it is over.
      if (view.current.onAccounts) setAsk(null);
      void refresh();
      return null;
    } catch (e) {
      return String(e);
    }
  };

  /** The account the finished Add made, and which Add form is on screen. */
  const added = useRef<{ id: string; name: string } | null>(null);
  const addForm = useRef(0);
  const onAddAccount = async (name: string): Promise<string | null> => {
    const form = addForm.current;
    try {
      await api.addAccount(name);
    } catch (e) {
      return String(e);
    }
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
    setAsk(null);
    setAdding(false);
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
      } catch (e) {
        // The entry can be gone while the Trash step failed: its details are gone too, so the text goes to the list.
        const p = await refresh();
        if (!p || p.accounts.some((x) => x.id === id)) return String(e);
        addNotice(`${name}: ${e}`);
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

  // The section remounts under its new name, so focus follows like after a move.
  const onRenameGroup = async (from: string, to: string): Promise<string | null> => {
    const start = acts.current;
    try {
      await api.renameGroup(from, to);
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
    dropNotice(restartError);
    setRestartError(null);
    try {
      await api.restartAllClaude();
    } catch (e) {
      const text = `Could not restart Claude windows: ${e}`;
      setRestartError(text);
      addNotice(text);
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

  const onSettings = async (patch: SettingsPatch) => {
    const saved = await api.updateSettings(patch);
    setSettings((v) => (v ? { ...v, settings: saved } : v));
    return saved;
  };

  // The hub shows on macOS only: lydrad and its login agent exist there (Windows and Linux builds hide it).
  // Until the settings answer, or if they never do, the user agent says which OS this is.
  const hubOn = settings ? settings.os === "macos" : /Mac/.test(navigator.userAgent);
  const { data: hub, refresh: refreshHub, forget, drop } = useHub(hubOn);
  const machines = hub.view?.machines ?? [];
  const multi = machines.length > 1;
  const unread = machines.flatMap((m) => unreadOf(hub, hostKey(m.name)));
  const items = hubOn ? needsYou({ status: payload, view: hub.view, jobs: hub.jobs, channels: hub.channels }) : [];
  const marks: Marks = {
    needs: items.length,
    dots: new Set<Place>(items.map((i) => i.place)),
    unread: unread.length,
    unreadError: unread.some((n) => n.run || n.level === "error"),
  };

  const here = history.list[history.at];
  const { place, page }: Nav = hubOn || here.place === "settings" ? here : { place: "accounts", page: null };
  const layout = useLayout();
  const sidebar = hubOn && layout === "wide";

  const onAccounts = place === "accounts";
  const account = payload?.accounts.find((a) => a.id === selected);
  const startId = payload?.accounts.find((a) => a.useNext)?.id ?? (payload ? sectionsOf(payload).order[0] : undefined);
  // A layout effect: a click right after the first paint must not be overwritten.
  useLayoutEffect(() => {
    if (account || !startId) return;
    setSelected(startId);
    // The account the user picked is gone: one column goes back to the list, not to another account.
    setChosen(false);
  }, [account, startId]);
  const narrow = layout === "narrow";
  const detailsOpen = onAccounts && narrow && (chosen || adding);
  /** What a finished action finds on screen. */
  const view = useRef({ selected, adding, onAccounts: false });
  view.current = { selected, adding, onAccounts: onAccounts && !page };

  const chan = here.chan ?? NO_SEL;
  // The tray listener keeps the first render's `go`.
  const historyRef = useRef(history);
  historyRef.current = history;
  // A discarded way out also closes the Add account form, which outlives its page.
  const leave = (then: () => void) => (isDirty() ? setAsk(() => () => { setAdding(false); then(); }) : then());
  const stillHere = () => historyRef.current.list[historyRef.current.at] === here;

  const select = (id: string) => {
    if (id === selected) return;
    const dirty = isDirty();
    // While the question is up the focus stays on the row whose details show, so "Keep editing" returns there.
    if (dirty && selected) document.querySelector<HTMLElement>(rowSelector(selected))?.focus();
    leave(() => {
      setAdding(false);
      setSelected(id);
      if (dirty) setMoved({ focus: rowSelector(id) });
    });
  };
  /** Leaves a form or a question. A changed form asks first. */
  const pressCancel = (cancel: HTMLElement) => {
    if (cancel.dataset.cancel === "form" && isDirty(cancel)) setAsk(() => () => cancel.click());
    else passDirty(() => cancel.click());
  };
  const closeForm = () => {
    // Disabled while a save runs.
    const cancel = document.querySelector<HTMLElement>('.pane-details [data-cancel="form"]:not(:disabled)');
    if (cancel) pressCancel(cancel);
  };
  const listScroll = useRef(0);
  const scroller = () => document.querySelector<HTMLElement>(".list-scroll");
  const saveScroll = () => {
    if (narrow && !detailsOpen) listScroll.current = scroller()?.scrollTop ?? 0;
  };
  const show = (id: string, focus: boolean) => {
    const to = () => {
      saveScroll();
      setAdding(false);
      setSelected(id);
      setChosen(true);
      // In one column the list hides, so focus always follows.
      if (focus || narrow) setMoved({ focus: ".pane-details .pane-scroll" });
    };
    // The open account again drops no draft, so it asks nothing.
    if (id === selected && !adding) to();
    else leave(to);
  };
  const startAdd = () => {
    if (adding) return;
    leave(() => {
      saveScroll();
      addForm.current++;
      added.current = null;
      setAdding(true);
    });
  };
  /** Raised on Back, so a discarded draft does not wait in the hidden details. */
  const [visit, setVisit] = useState(0);
  const toList = () =>
    leave(() => {
      setVisit((v) => v + 1);
      setAdding(false);
      setChosen(false);
      if (selected) setMoved({ focus: rowSelector(selected) });
    });
  useLayoutEffect(() => {
    const el = scroller();
    if (!detailsOpen && el && listScroll.current) el.scrollTop = listScroll.current;
  }, [detailsOpen]);
  // Folding can hide the focused element: the Back button or the selected row takes over.
  // The last focused element, not the active one: the fold has already hidden it and dropped its focus.
  useLayoutEffect(() => {
    const el = focused.current?.el;
    const row = () => selected && document.querySelector<HTMLElement>(rowSelector(selected))?.focus();
    if (detailsOpen && el?.closest(".pane-list")) document.querySelector<HTMLElement>(".back")?.focus();
    else if (narrow && !detailsOpen && el?.closest(".pane-details")) row();
    else if (!narrow && el?.matches(".back") && !el.isConnected) row();
    // The fold hid the details for a moment, until their open state was set.
    else if (detailsOpen && noFocus() && el?.isConnected && el.closest(".pane-details")) (el as HTMLElement).focus();
  }, [layout]);

  // The pressed or focused row is kept, so Back can return to it. A click does not focus a button in WebKit.
  const pressed = useRef<Element | null>(null);
  const go = (next: Nav) => {
    const same = (cur: Nav) => cur.place === next.place && cur.page === next.page && (!next.chan || next.chan === cur.chan);
    if (same(historyRef.current.list[historyRef.current.at])) return;
    const row = (pressed.current ?? document.activeElement)?.closest<HTMLElement>("[data-row-id]")?.dataset.rowId;
    leave(() =>
      setHistory((h) => {
        const cur = h.list[h.at];
        if (same(cur)) return h;
        const list = [...h.list.slice(0, h.at), { ...cur, row }, { ...next, chan: next.chan ?? cur.chan }];
        return { list, at: list.length - 1 };
      }),
    );
  };
  const replace = (next: Nav) => setHistory((h) => ({ list: h.list.map((n, i) => (i === h.at ? next : n)), at: h.at }));
  const step = (by: number) => {
    const to = history.list[history.at + by];
    if (!to) return;
    leave(() => {
      // Clamped here: several steps can land before one render.
      setHistory((h) => ({ ...h, at: Math.max(0, Math.min(h.list.length - 1, h.at + by)) }));
      if (to.row) focusWhenThere(rowSelector(to.row));
    });
  };
  const goPlace = (p: Place) => go({ place: p, page: null });
  const goPage = (p: Place, sub: SetupPage, sel?: ChanSel) => go({ place: p, page: sub, chan: sel });

  // Back goes to where a cross link came from, else to the place's list.
  const previous = history.list[history.at - 1];
  const backTo: Nav | null = page
    ? previous && (previous.place !== place || previous.page === null) ? previous : { place, page: null }
    : !hubOn && place === "settings" ? { place: "accounts", page: null } : null;
  const back = () => {
    if (!backTo) return;
    if (backTo === previous) return step(-1);
    leave(() => replace({ ...backTo, chan: backTo.chan ?? here.chan }));
  };
  const titleOf = (n: Nav) => (n.page === "channel" && n.chan?.name ? n.chan.name : n.page ? PAGE_TITLES[n.page] : placeLabel(n.place));

  // Focus never stays on the page body after a move, a resize or a row that left.
  const focused = useRef<{ el: Element; list: Element | null; at: number } | null>(null);
  useEffect(() => {
    const keep = (e: Event) => {
      const el = e.target as Element;
      const list = el.closest("ul, [role=grid]");
      focused.current = { el, list, at: list ? Array.from(list.querySelectorAll("[data-row]")).indexOf(el) : -1 };
    };
    // A click on empty space drops focus on purpose.
    const drop = (e: Event) => {
      acts.current++;
      focused.current = null;
      pressed.current = e.target as Element;
    };
    const key = () => {
      acts.current++;
      pressed.current = null;
    };
    document.addEventListener("focusin", keep);
    document.addEventListener("pointerdown", drop);
    document.addEventListener("keydown", key, true);
    // A child can remove the focused control without App rendering.
    const rows = new MutationObserver(() => restore.current(false));
    rows.observe(document.body, { childList: true, subtree: true });
    return () => {
      document.removeEventListener("focusin", keep);
      document.removeEventListener("pointerdown", drop);
      document.removeEventListener("keydown", key, true);
      rows.disconnect();
    };
  }, []);
  const shownAt = `${place}/${page}`;
  const lastAt = useRef(shownAt);
  const restore = useRef((_navigated: boolean) => {});
  restore.current = (navigated: boolean) => {
    if (navigated && document.activeElement?.closest(".side")) {
      document.querySelector<HTMLElement>(".side [aria-current]")?.focus();
      return;
    }
    const was = focused.current;
    const gone = !!was && !was.el.isConnected;
    if (waiting || !noFocus() || !(navigated || gone)) return;
    focused.current = null;
    let next: HTMLElement | null | undefined;
    if (!navigated && was && was.at >= 0) {
      const rows = was.list?.isConnected ? was.list.querySelectorAll<HTMLElement>("[data-row]:not(:disabled)") : undefined;
      // A row that only moved keeps the focus: the one now at its old place would become the selection.
      const id = was.el.getAttribute("data-row-id");
      next = (id ? document.querySelector<HTMLElement>(rowSelector(id)) : null)
        ?? rows?.[Math.min(was.at, rows.length - 1)] ?? document.querySelector<HTMLElement>("#panel .empty-state .title");
    }
    (next ?? heading())?.focus();
  };
  useLayoutEffect(() => {
    const navigated = lastAt.current !== shownAt;
    lastAt.current = shownAt;
    restore.current(navigated);
  });

  const openItem = (i: NeedsItem) => {
    if (i.place === "channels") return goPage("channels", "channel", { ...NO_SEL, host: i.host, name: i.name });
    goPlace(i.place);
    // A link to an item outside the machine filter clears it.
    if (i.place === "jobs") setFilter(undefined);
    if (i.place === "jobs") focusWhenThere(rowSelector(`job/${hostKey(i.host)}/${i.name}`));
    if (i.place === "machines") focusWhenThere(rowSelector(`machine/${hostKey(i.host)}`));
    if (i.type === "signin") {
      setAdding(false);
      setSelected(i.name);
      setChosen(true);
      // In one column the row is hidden behind the details.
      focusWhenThere(narrow ? ".pane-details .pane-scroll" : rowSelector(i.name));
    }
  };

  const onKey = (e: KeyboardEvent) => {
    // The webview's reload would drop a draft, whether or not the key does something here.
    if ((hubOn ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === "r" && !e.defaultPrevented) {
      e.preventDefault();
    } else if (e.defaultPrevented) return;
    if (ask) return;
    const panel = document.getElementById("panel");
    const open = (root: Element, kind: string) =>
      Array.from(root.querySelectorAll<HTMLElement>(`[data-cancel="${kind}"]`)).find((b) => !b.closest("[inert], [hidden]"));
    const command = hubOn ? e.metaKey && !e.ctrlKey : e.ctrlKey;
    if (command && !e.altKey && !e.shiftKey) {
      // An open dialog, popover or menu owns the keyboard, wherever the focus is.
      if (document.querySelector("dialog, [role=dialog], [role=menu]")) return;
      const n = hubOn ? PLACES[Number(e.key) - 1] : undefined;
      // The Accounts shortcuts, never while a field has the focus.
      const k = onAccounts && !document.activeElement?.closest("input, textarea, select") ? e.key.toLowerCase() : "";
      const asking = !!panel && !!open(panel, "confirm");
      if (n) goPlace(n[0]);
      else if (e.key === ",") goPlace("settings");
      else if (e.key === "[") step(-1);
      else if (e.key === "]") step(1);
      else if (k === "r") refreshAll();
      else if (k === "n" && !asking && payload && !payload.error) startAdd();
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
    if (cancel?.matches(":disabled")) return;
    if (cancel) pressCancel(cancel);
    else if (detailsOpen) toList();
    else if (backTo) back();
    else if (onAccounts && selected && document.activeElement?.closest(".pane-details")) document.querySelector<HTMLElement>(rowSelector(selected))?.focus();
    else return;
    e.preventDefault();
  };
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


  const machineFilter = multi && (place === "notifications" || place === "jobs") && (
    <select className="host-pick" aria-label="Machine" title={filter === undefined ? undefined : hostLabel(filter)} value={filter === undefined ? "*" : hostKey(filter)}
      onChange={(e) => setFilter(e.target.value === "*" ? undefined : e.target.value === "." ? null : e.target.value)}>
      <option value="*">All machines</option>
      {machines.map((m) => <option key={hostKey(m.name)} value={hostKey(m.name)}>{hostLabel(m.name)}</option>)}
    </select>
  );
  // Below 900 px the filter has its own row, which keeps its height while the machines load.
  const filterRow = !sidebar && <div className="list-bar">{machineFilter}</div>;
  const restartNow = () => {
    if (!restarting) leave(() => void onRestart());
  };
  const restart = updatePhase === "ready" || restarting ? restartNow : null;
  const restartButton = (className: string) =>
    restart && (
      <button type="button" className={className} title={`Version ${updateVersion} is ready`} aria-disabled={restarting || undefined} onClick={restart}>
        {restarting ? "Restarting…" : "Restart to update"}
      </button>
    );
  const fileError = payload?.error && payload.accounts.length === 0;

  const refreshAll = () => {
    void refresh();
    void refreshHub();
  };
  // Two panes unless one message has the whole width: empty, file error or a failed first read.
  const panes = onAccounts && !page && (payload ? adding || (!fileError && payload.accounts.length > 0) : !error);
  const backName = detailsOpen && editing && account ? shownName(account) : backTo ? titleOf(backTo) : "Accounts";
  const syncFailed = syncError ?? (payload?.syncActive && payload.sync && !payload.sync.ok ? payload.syncLine : null);
  // In one column the toolbar's Back does this.
  const formBack = (adding || editing) && !narrow && (
    <button type="button" className="icon-btn form-back" aria-label="Back" title="Back" onClick={closeForm}>
      <BackIcon />
    </button>
  );
  const head = adding ? <>{formBack}<h2>Add account</h2></> : account && <>{formBack}<AccountHead a={account} /></>;
  const notes = (
    <>
      {/* Beside the details it goes to the footer, where it moves no row. The restart button stays for a retry. */}
      {restartFailed && !panes && <Failed retry={restartNow}>{RESTART_FAILED}</Failed>}
      {warning && <p className="error">{warning}</p>}
    </>
  );
  const accountNotes = (
    <>
      {settingsError && <p className="error">{settingsError}</p>}
      {/* A later failed read goes to the sync line, where it moves no row. */}
      {!payload && error && <Failed retry={() => void refresh()}>{error}</Failed>}
      {(!fileError || adding) && payload?.error && <p className="error" role="alert">{payload.error}</p>}
      {/* Windows and Linux have no Needs You: warnings and the sync reason stay above the list. */}
      {!hubOn && payload && <AttentionBlock warnings={payload.taskWarnings} />}
      {!hubOn && syncFailed && <Callout hot>{syncFailed}</Callout>}
    </>
  );
  const dismissNotice = () => {
    if (!notices[0]) return setRestartFailed(false);
    dropNotice(notices[0].text);
    if (notices[0].text === restartError) setRestartError(null);
  };
  const stray = notices[0] ?? (panes && restartFailed ? { id: 0, text: RESTART_FAILED } : undefined);
  const syncLine = onAccounts && (payload || stray) && (
    <SyncLine p={payload} stray={stray} onDismiss={dismissNotice} error={syncError} readError={payload ? error : null} reasonAbove={!hubOn} onSync={() => void onSyncNow()} onRetry={() => void refresh()} />
  );

  const accountPanes = () => {
    const groups = payload ? sectionsOf(payload).groups : [];
    return (
      <TwoPane
        open={detailsOpen}
        label={adding || !account ? undefined : `${shownName(account)} details`}
        list={
          <>
            {notes}
            {accountNotes}
            {payload ? (
              <AccountList p={payload} selected={adding ? null : selected} opening={opening} removing={removing} openErrors={openErrors} onSelect={select} onShow={show} onOpen={onOpen}
                onEnvironments={onEnvironments} onRename={onRenameGroup} onStray={addNotice} />
            ) : (
              <>
                {/* The group header's height, so the first row lands where its skeleton was. */}
                <div className="skeleton-head" />
                <Loading label="Reading accounts" rowHeight={73} />
              </>
            )}
            {hubOn && payload && <AttentionBlock warnings={payload.taskWarnings} />}
          </>
        }
        foot={syncLine || <div className="footer" />}
        details={
          <>
            {/* In one column the footer is hidden with the list. */}
            {detailsOpen && stray && <ErrorLine {...stray} onDismiss={dismissNotice} />}
            {layout !== "wide" && head && <div className="pane-head">{head}</div>}
            {adding ? (
              <AddAccount names={payload?.accounts.map((a) => a.name) ?? []} onAdd={onAddAccount} onDone={closeAdd} onStray={addNotice} />
            ) : (
              payload && account && (
                <AccountDetails
                  key={`${account.id}/${visit}`}
                  a={account}
                  nowMs={payload.nowMs}
                  opening={opening.has(account.id)}
                  openError={openErrors[account.id]}
                  alone={detailsOpen}
                  otherRunning={othersRunning(payload.accounts, account.id)}
                  removing={removing[account.id]}
                  moving={moving.has(account.id)}
                  onStray={addNotice}
                  onEngaged={() => setChosen(true)}
                  onEditing={setEditing}
                  sessions={Array.isArray(hub.sessions) ? hub.sessions.filter((s) => s.account === account.id).length : 0}
                  onSessions={() => goPlace("sessions")}
                  onOpen={onOpen}
                  onSaveFrame={onSaveFrame}
                  onRemove={onRemoveAccount}
                  groups={groups}
                  canMove={payload.accounts.length > 1 || account.group != null}
                  onSetGroup={onSetGroup}
                />
              )
            )}
          </>
        }
      />
    );
  };

  const content = () => {
    // A save or a remove can end after the user has gone elsewhere: it moves only a page still shown.
    if (page === "add-machine") return <AddMachine names={machines.flatMap((m) => (m.name ? [m.name] : []))} onDone={() => { if (stillHere()) back(); void refreshHub(); }} />;
    if (page === "channel" && chan.name) return <ChannelDetail d={hub} sel={chan} onBack={() => { if (stillHere()) passDirty(back); }} />;
    if (page === "add-channel") return <AddChannel d={hub} sel={chan} onCancel={() => passDirty(back)} onCreated={(name) => { if (stillHere()) replace({ place: "channels", page: "channel", chan: { ...chan, name, test: true } }); }} />;
    if (page === "sources") return <SourcesPage d={hub} sel={chan} onAdd={() => goPage("channels", "add-channel")} />;
    if (page === "cli") return <CommandLine />;
    if (page === "launchd") return <Launchd d={hub} onChanged={() => void refreshHub()} />;
    switch (place) {
      case "needs":
        return (
          <>
            <HubCallout d={hub} onChanged={() => void refreshHub()} />
            <NeedsYou items={items} d={hub} status={payload} statusError={error} onOpen={openItem} onRetry={() => { void refresh(); void refreshHub(); }} />
          </>
        );
      case "notifications":
        return (
          <>
            {filterRow}
            <HubCallout d={hub} onChanged={() => void refreshHub()} />
            <Notifications d={hub} filter={filter} multi={multi} onRefresh={() => void refreshHub()} onDropped={drop} onEmptyCli={<CliButtonsAlone />} onChangeWhere={(source, host) => goPage("channels", "sources", { ...NO_SEL, host, filter: source })} onOpenMachines={() => goPlace("machines")} />
          </>
        );
      case "jobs":
        return (
          <>
            {filterRow}
            <HubCallout d={hub} onChanged={() => void refreshHub()} />
            <Jobs d={hub} filter={filter} multi={multi} fmt={settings?.settings.logTimeFormat ?? "day"} onRefresh={() => void refreshHub()} onOpenMachines={() => goPlace("machines")} onAddChannel={(host) => goPage("channels", "add-channel", { ...NO_SEL, host })} />
          </>
        );
      case "sessions":
        return <Sessions d={hub} onRefresh={() => void refreshHub()} />;
      case "channels": {
        // The kept machine may have gone offline or been removed since.
        const sel = ownerHosts(hub).some((m) => m.name === chan.host) ? chan : { ...chan, host: undefined };
        return (
          <Channels d={hub} sel={sel} onSel={(next) => replace({ ...here, chan: next })}
            onOpen={(name) => goPage("channels", "channel", { ...sel, name, test: false })}
            onSources={() => goPage("channels", "sources", { ...sel, filter: "" })}
            onAdd={() => goPage("channels", "add-channel", sel)} />
        );
      }
      case "machines":
        return (
          <>
            <HubCallout d={hub} onChanged={() => void refreshHub()} />
            <Machines d={hub} onAdd={() => goPage("machines", "add-machine")} onRemoved={onMachineRemoved} />
          </>
        );
      case "settings":
        return (
          <>
            {settingsError && <p className="error">{settingsError}</p>}
            {!settings && !settingsError && <Loading label="Loading settings" />}
            {settings && (
              <>
                {hubOn && <HubMenu onOpen={(p) => goPage("settings", p)} />}
                <Settings
                  settings={settings.settings}
                  os={settings.os}
                  loginAvailable={settings.loginAvailable}
                  syncEnabled={payload?.syncEnabled ?? true}
                  syncActive={payload?.syncActive ?? false}
                  onChange={onSettings}
                  onRestartAll={onAskRestart}
                  restarting={restartingAll}
                  restartError={restartError}
                  updater={{ phase: updatePhase, version: updateVersion, progress: updateProgress, check: runUpdateCheck, installNow: () => void onRestart() }}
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
    <div className={`frame${hubOn ? " mac" : ""}${sidebar ? " with-side" : ""}`}>
      <div className="sr-only" role="status" aria-live="polite">{moved?.text}</div>
      {sidebar && <Sidebar place={place} marks={marks} onPlace={goPlace} foot={restartButton("btn side-restart")} />}
      <div className="main">
        <PaneBar details={panes && layout === "wide" ? head ?? null : undefined}>
          {(backTo || detailsOpen) && (
            <button type="button" className="quiet back" aria-label={`Back to ${backName}`} onClick={detailsOpen ? (editing ? closeForm : toList) : back}>
              <BackIcon />
              <span className="ellipsis">{backName}</span>
            </button>
          )}
          {detailsOpen ? null : !backTo && hubOn && !sidebar ? (
            <h1 tabIndex={-1}><PlaceMenu key={place} place={place} marks={marks} onPlace={goPlace} restart={restart} restarting={restarting} /></h1>
          ) : (
            <h1 className="ellipsis" tabIndex={-1} title={titleOf({ place, page, chan })}>{titleOf({ place, page, chan })}</h1>
          )}
          <span className="sp-grow" />
          {sidebar && !page && machineFilter}
          {hubOn && !sidebar && place !== "needs" && (
            <button type="button" className="btn needs-btn" onClick={() => goPlace("needs")}>
              Needs You
              {marks.needs > 0 && <><span className="sr-only">, </span><span className="count">{badgeText(marks.needs)}</span></>}
            </button>
          )}
          {!hubOn && restartButton("btn")}
          {onAccounts && !fileError && !detailsOpen && (
            <button type="button" className="icon-btn" aria-label="Add account" title="Add account" disabled={!payload} onClick={startAdd}>
              <PlusIcon />
            </button>
          )}
          {onAccounts && !detailsOpen && <AccountsMenu onRefresh={refreshAll} onRestartAll={hubOn ? onAskRestart : undefined} restarting={restartingAll} />}
          {!hubOn && onAccounts && !detailsOpen && (
            <button type="button" className="icon-btn" aria-label="Settings" title="Settings" onClick={() => goPlace("settings")}>
              <GearIcon />
            </button>
          )}
        </PaneBar>
        <main className={`content${panes ? " flush" : ""}`} id="panel" key={page === "channel" ? `${shownAt}/${chan.name}` : shownAt}>
          {panes ? (
            accountPanes()
          ) : (
            <div className="column">
              {page && layout === "narrow" && <p className="page-title" aria-hidden="true">{titleOf({ place, page, chan })}</p>}
              {notes}
              {content()}
            </div>
          )}
        </main>
        {!panes && syncLine}
      </div>
      {ask && (
        <DiscardDialog
          onKeep={() => setAsk(null)}
          onDiscard={() => {
            setAsk(null);
            passDirty(ask);
          }}
        />
      )}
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
