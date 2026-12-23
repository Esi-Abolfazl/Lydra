import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DiscardDialog, isDirty, passDirty } from "./components/Discard";
import * as api from "./api";
import AccountCard from "./components/AccountCard";
import AddAccount from "./components/AddAccount";
import AttentionBlock from "./components/AttentionBlock";
import { BackIcon, GearIcon, PlusIcon, SyncIcon } from "./components/icons";
import { PlaceMenu, placeLabel, PLACES, Sidebar, useLayout, type Marks, type Place } from "./components/Frame";
import NeedsYou from "./components/NeedsYou";
import { Empty, Failed, Loading } from "./components/Views";
import { needsYou, type NeedsItem } from "./needsYou";
import Settings from "./components/Settings";
import { Jobs, HubCallout, Notifications, Sessions, type HostFilter } from "./components/HubViews";
import { AddChannel, ChannelDetail, Channels, NO_SEL, ownerHosts, SourcesPage, type ChanSel } from "./components/Channels";
import { AddMachine, CliButtonsAlone, CommandLine, HubMenu, Launchd, Machines, PAGE_TITLES, type SetupPage } from "./components/HubSetup";
import { groupKey, shownName } from "./format";
import { badgeText, hostKey, hostLabel } from "./hub";
import { unreadOf, useHub } from "./useHub";
import { checkForUpdate, downloadUpdate, installBeforeQuit, installUpdate, nextUpdatePhase, restartToUpdate, type UpdatePhase } from "./update";
import type { AccountStatus, SettingsPatch, SettingsView, StatusPayload } from "./types";
import GroupHeader from "./components/GroupHeader";
import type { GroupInfo } from "./components/MoveTo";

const REFRESH_MS = 30_000;
const UPDATE_EVERY_MS = 6 * 3_600_000;
const UPDATE_RETRY_MS = 5 * 60_000;

/** A page under a place. Its details replace the list, and Back returns to it. */
type Nav = { place: Place; page: SetupPage | null; row?: string; chan?: ChanSel };

const heading = () => document.querySelector<HTMLElement>(".bar h1 button") ?? document.querySelector<HTMLElement>(".bar h1");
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
  const [opening, setOpening] = useState<ReadonlySet<string>>(new Set());
  const [openErrors, setOpenErrors] = useState<Record<string, string>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [moved, setMoved] = useState<{ focus: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const latest = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);

  // A result applies only if no newer refresh started after it, so a slow old read never overwrites fresh data.
  const refresh = useCallback(async (): Promise<StatusPayload | null> => {
    const mine = ++latest.current;
    try {
      const p = await api.getStatus();
      if (mine !== latest.current) return null;
      setPayload(p);
      setError(null);
      return p;
    } catch (e) {
      if (mine !== latest.current) return null;
      setError(`Could not read status: ${e}`);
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

  const onOpen = async (id: string) => {
    setOpening((s) => new Set(s).add(id));
    setOpenErrors(({ [id]: _gone, ...rest }) => rest);
    try {
      await api.openAccount(id);
    } catch (e) {
      setOpenErrors((m) => ({ ...m, [id]: String(e) }));
    } finally {
      setOpening((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
      void refresh();
    }
  };

  const onSaveFrame = async (id: string, color: string, label: string): Promise<string | null> => {
    try {
      await api.saveFrame(id, color, label);
      void refresh();
      return null;
    } catch (e) {
      return String(e);
    }
  };

  const onAddAccount = async (name: string): Promise<string | null> => {
    try {
      await api.addAccount(name);
      void refresh();
      return null;
    } catch (e) {
      return String(e);
    }
  };

  const onRemoveAccount = async (id: string, trashFolder: boolean): Promise<string | null> => {
    setNotice(null);
    try {
      await api.removeAccount(id, trashFolder);
      void refresh();
      return null;
    } catch (e) {
      // The entry can be gone while the Trash step failed: its card is gone too, so the text goes to the list.
      const p = await refresh();
      if (p && !p.accounts.some((x) => x.id === id)) setNotice(String(e));
      return String(e);
    }
  };

  // The card remounts in its new section, so focus, scroll and the announcement run after the new list renders.
  const onSetGroup = async (id: string, group: string | null): Promise<string | null> => {
    try {
      await api.setAccountGroup(id, group);
    } catch (e) {
      return String(e);
    }
    const p = await refresh();
    const acct = p?.accounts.find((x) => x.id === id);
    const name = acct ? shownName(acct) : "Account";
    setMoved({ focus: `[data-move-for="${CSS.escape(id)}"]`, text: group ? `${name} moved to ${group}.` : `${name} no longer syncs.` });
    return null;
  };

  // The section remounts under its new name, so focus follows like after a move.
  const onRenameGroup = async (from: string, to: string): Promise<string | null> => {
    try {
      await api.renameGroup(from, to);
    } catch (e) {
      void refresh();
      return String(e);
    }
    await refresh();
    setMoved({ focus: `[data-group-options="${CSS.escape(to)}"]`, text: `${from} renamed to ${to}.` });
    return null;
  };

  // The switch moves at once; a failed save puts it back.
  const onEnvironments = async (group: string, on: boolean) => {
    const show = (v: boolean) =>
      setPayload((p) => p && { ...p, environmentGroups: [...p.environmentGroups.filter((g) => g !== group), ...(v ? [group] : [])] });
    show(on);
    try {
      await api.setGroupEnvironments(group, on);
      setNotice(null);
    } catch (e) {
      show(!on);
      setNotice(`Could not save: ${e}`);
    }
  };

  useEffect(() => {
    if (!moved) return;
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

  const chan = here.chan ?? NO_SEL;
  // The tray listener keeps the first render's `go`.
  const historyRef = useRef(history);
  historyRef.current = history;
  // A discarded way out also closes the Add account form, which outlives its page.
  const leave = (then: () => void) => (isDirty() ? setAsk(() => () => { setAdding(false); then(); }) : then());
  const stillHere = () => historyRef.current.list[historyRef.current.at] === here;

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
      const list = el.closest("ul");
      focused.current = { el, list, at: list ? Array.from(list.querySelectorAll("[data-row]")).indexOf(el) : -1 };
    };
    // A click on empty space drops focus on purpose.
    const drop = (e: Event) => {
      focused.current = null;
      pressed.current = e.target as Element;
    };
    const key = () => (pressed.current = null);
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
      next = rows?.[Math.min(was.at, rows.length - 1)] ?? document.querySelector<HTMLElement>("#panel .empty-state .title");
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
    if (i.type === "signin") focusWhenThere(rowSelector(i.name));
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || ask) return;
    const command = hubOn ? e.metaKey && !e.ctrlKey : e.ctrlKey;
    if (command && !e.altKey && !e.shiftKey) {
      const n = hubOn ? PLACES[Number(e.key) - 1] : undefined;
      if (n) goPlace(n[0]);
      else if (e.key === ",") goPlace("settings");
      else if (e.key === "[") step(-1);
      else if (e.key === "]") step(1);
      else return;
      e.preventDefault();
      return;
    }
    if (e.key !== "Escape") return;
    // In order: cancel a confirm, close a form, go back. A filter and a menu handle Escape themselves.
    const panel = document.getElementById("panel");
    const open = (root: Element, kind: string) =>
      Array.from(root.querySelectorAll<HTMLElement>(`[data-cancel="${kind}"]`)).find((b) => !b.closest("[inert], [hidden]"));
    const within = (root: Element) => open(root, "confirm") ?? open(root, "form");
    // The nearest one around the focus, else the first on the page.
    let cancel: HTMLElement | undefined;
    for (let el = document.activeElement; el && panel?.contains(el) && !cancel; el = el.parentElement) cancel = within(el);
    cancel ??= panel ? within(panel) : undefined;
    if (cancel?.dataset.cancel === "form" && isDirty(cancel)) setAsk(() => () => cancel.click());
    else if (cancel) passDirty(() => cancel.click());
    else if (backTo) back();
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


  const accountList = (p: StatusPayload, rows: AccountStatus[], groups: GroupInfo[]) => (
    <ul className="a-list">
      {rows.map((a) => (
        <AccountCard
          key={a.id}
          a={a}
          open={openId === a.id}
          onToggle={(id) => setOpenId((cur) => (cur === id ? null : id))}
          nowMs={p.nowMs}
          opening={opening.has(a.id)}
          openError={openErrors[a.id]}
          otherRunning={p.accounts.some((o) => o.id !== a.id && o.running)}
          onOpen={onOpen}
          onSaveFrame={onSaveFrame}
          onRemove={onRemoveAccount}
          groups={groups}
          canMove={p.accounts.length > 1 || a.group != null}
          onSetGroup={onSetGroup}
        />
      ))}
    </ul>
  );

  // One section per sync group in payload order, then the accounts that sync with none.
  const accountSections = (p: StatusPayload) => {
    const infos: GroupInfo[] = p.groups.map((g) => ({ name: g, environments: p.environmentGroups.includes(g), members: p.accounts.filter((a) => a.group != null && groupKey(a.group) === groupKey(g)).map((a) => ({ id: a.id, name: shownName(a) })) }));
    const sections: { id: string; group?: GroupInfo; rows: AccountStatus[] }[] = infos.map((g, i) => ({
      id: `grp-${i}`,
      group: g,
      rows: p.accounts.filter((a) => a.group != null && groupKey(a.group) === groupKey(g.name)),
    }));
    const loose = p.accounts.filter((a) => a.group == null);
    if (loose.length > 0) sections.push({ id: "grp-none", rows: loose });
    if (p.accounts.length === 1 || infos.length === 0) {
      return (
        <>
          {p.accounts.length > 1 && <p className="dim">Accounts don't share sessions. To sync two, open an account and choose Move to.</p>}
          {accountList(p, p.accounts, infos)}
        </>
      );
    }
    return sections.map((sec) => (
      <section key={sec.group ? `g:${sec.group.name}` : sec.id} aria-labelledby={sec.id}>
        {sec.group ? (
          <GroupHeader id={sec.id} group={sec.group} names={p.groups} syncEnabled={p.syncEnabled}
            onEnvironments={(on) => void onEnvironments(sec.group!.name, on)} onRename={(to) => onRenameGroup(sec.group!.name, to)} />
        ) : (
          <h2 className="group-h" id={sec.id}>Not synced</h2>
        )}
        {accountList(p, sec.rows, infos)}
      </section>
    ));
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
  const restartNow = () => leave(() => void onRestart());
  const restart = updatePhase === "ready" || restarting ? restartNow : null;
  const restartButton = (className: string) =>
    restart && (
      <button type="button" className={className} title={`Version ${updateVersion} is ready`} disabled={restarting} onClick={restart}>
        {restarting ? "Restarting…" : "Restart to update"}
      </button>
    );
  const fileError = payload?.error && payload.accounts.length === 0;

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
                  onRestartAll={api.restartAllClaude}
                  updater={{ phase: updatePhase, version: updateVersion, progress: updateProgress, check: runUpdateCheck, installNow: () => void onRestart() }}
                />
              </>
            )}
          </>
        );
      default:
        return (
          <>
            {settingsError && <p className="error">{settingsError}</p>}
            {error && <p className="error">{error}</p>}
            {payload?.error && <p className="error">{payload.error}</p>}
            {fileError && <p className="empty path">{payload.accountsPath}</p>}
            {adding && (
              <AddAccount
                names={payload?.accounts.map((a) => a.name) ?? []}
                onAdd={onAddAccount}
                onDone={() => setAdding(false)}
              />
            )}
            {payload && <AttentionBlock warnings={payload.taskWarnings} />}
            {notice && (
              <p className="error">
                {notice} <button type="button" className="quiet" onClick={() => setNotice(null)}>Dismiss</button>
              </p>
            )}
            {payload && payload.accounts.length > 0 && accountSections(payload)}
            {payload && payload.accounts.length === 0 && !fileError && !adding && (
              <Empty title="No accounts yet">
                <p className="dim">Add a Claude account to run it in its own window.</p>
                <button type="button" className="btn primary" onClick={() => setAdding(true)}>Add account</button>
                <p className="dim path">Accounts are read from {payload.accountsPath}.</p>
              </Empty>
            )}
            {!payload && !error && <Loading label="Reading accounts" />}
          </>
        );
    }
  };

  const onAccounts = place === "accounts";
  return (
    <div className={`frame${hubOn ? " mac" : ""}${sidebar ? " with-side" : ""}`}>
      <div className="sr-only" role="status" aria-live="polite">{moved?.text}</div>
      {sidebar && <Sidebar place={place} marks={marks} onPlace={goPlace} foot={restartButton("btn side-restart")} />}
      <div className="main">
        <header className="bar" data-tauri-drag-region="deep">
          {backTo && (
            <button type="button" className="quiet back" aria-label={`Back to ${titleOf(backTo)}`} onClick={back}>
              <BackIcon />
              <span className="ellipsis">{titleOf(backTo)}</span>
            </button>
          )}
          {!backTo && hubOn && !sidebar ? (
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
          {onAccounts && !fileError && (
            <button type="button" className="icon-btn" aria-label="Add account" title="Add account" onClick={() => setAdding(true)}>
              <PlusIcon />
            </button>
          )}
          {!hubOn && onAccounts && (
            <button type="button" className="icon-btn" aria-label="Settings" title="Settings" onClick={() => goPlace("settings")}>
              <GearIcon />
            </button>
          )}
        </header>
        <main className="content" id="panel" key={page === "channel" ? `${shownAt}/${chan.name}` : shownAt}>
          <div className="column">
            {page && layout === "narrow" && <p className="page-title" aria-hidden="true">{titleOf({ place, page, chan })}</p>}
            {restartFailed && <Failed retry={restartNow}>Could not restart to update.</Failed>}
            {warning && <p className="error">{warning}</p>}
            {content()}
          </div>
        </main>
        {onAccounts && payload && (
          <footer className="footer">
            <span className={`line ${syncError || (payload.sync && !payload.sync.ok) ? "bad" : ""}`}>{syncError ?? payload.syncLine}</span>
            {payload.syncActive && (
              <button type="button" className="quiet nowrap" disabled={payload.syncing} onClick={() => void onSyncNow()}>
                <SyncIcon />
                Sync now
              </button>
            )}
          </footer>
        )}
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
    </div>
  );
}
