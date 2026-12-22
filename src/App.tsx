import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import AccountCard from "./components/AccountCard";
import AddAccount from "./components/AddAccount";
import AttentionBlock from "./components/AttentionBlock";
import { BackIcon, GearIcon, PlusIcon, SyncIcon } from "./components/icons";
import Settings from "./components/Settings";
import { Jobs, HubCallout, Notifications, Sessions, type HostFilter } from "./components/HubViews";
import { AddChannel, ChannelDetail, Channels, NO_SEL, SourcesPage, type ChanSel } from "./components/Channels";
import { AddMachine, CliButtonsAlone, CommandLine, HubMenu, Launchd, Machines, PAGE_TITLES, type SetupPage } from "./components/HubSetup";
import { groupKey, shownName } from "./format";
import { badgeText, hostKey, hostLabel, jobGroup } from "./hub";
import { unreadOf, useHub } from "./useHub";
import { checkForUpdate, downloadUpdate, installBeforeQuit, installUpdate, nextUpdatePhase, restartToUpdate, type UpdatePhase } from "./update";
import type { AccountStatus, SettingsPatch, SettingsView, StatusPayload } from "./types";
import GroupHeader from "./components/GroupHeader";
import type { GroupInfo } from "./components/MoveTo";

const REFRESH_MS = 30_000;
const UPDATE_EVERY_MS = 6 * 3_600_000;
const UPDATE_RETRY_MS = 5 * 60_000;

type Tab = "accounts" | "notifications" | "jobs" | "sessions";

/** Where Back goes from a setup page. */
const BACK: Record<SetupPage, SetupPage | null> = {
  machines: null,
  "add-machine": "machines",
  channels: null,
  channel: "channels",
  "add-channel": "channels",
  sources: "channels",
  cli: null,
  launchd: null,
};

export default function App() {
  const [payload, setPayload] = useState<StatusPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"accounts" | "settings">("accounts");
  const [tab, setTab] = useState<Tab>("accounts");
  const [page, setPage] = useState<SetupPage | null>(null);
  const [chan, setChan] = useState<ChanSel>(NO_SEL);
  // Sources opened from a notification: Back returns to the notifications tab, not the channel list.
  const [srcFromNote, setSrcFromNote] = useState(false);
  const [filter, setFilter] = useState<HostFilter>(undefined);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [settingsDone, setSettingsDone] = useState(false);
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
    }, (e) => setError(`Could not read settings: ${e}`)).finally(() => setSettingsDone(true));
    const un = api.onNavigate((p) => {
      if (p !== "settings") return;
      setPage(null);
      setView("settings");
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
    if (!(await download())) return;
    try {
      await restartToUpdate();
    } catch (e) {
      void api.logMessage(`restart to update failed: ${e}`);
      setPhase("ready");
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
  const hubOn = settings?.os === "macos";
  const { data: hub, refresh: refreshHub, forget, drop } = useHub(hubOn);
  const machines = hub.view?.machines ?? [];
  const multi = machines.length > 1;
  const unread = machines.reduce((n, m) => n + unreadOf(hub, hostKey(m.name)).length, 0);
  const pending = machines.reduce((n, m) => {
    const j = hub.jobs[hostKey(m.name)];
    return n + (Array.isArray(j) ? j.filter((x) => jobGroup(x) === "pending").length : 0);
  }, 0);
  const tabs: [Tab, string, number, string][] = hubOn
    ? [["accounts", "Accounts", 0, ""], ["notifications", "Notifications", unread, ""], ["jobs", "Jobs", pending, " warn"], ["sessions", "Sessions", 0, ""]]
    : [];
  const showTab = hubOn ? tab : "accounts";
  // Arrow keys move between tabs (WAI-ARIA tabs pattern); the selected tab is the only one in the tab order.
  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    const to = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : -1;
    if (to < 0) return;
    e.preventDefault();
    const next = tabs[to][0];
    setTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };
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

  return (
    <div className="app">
      <div className="sr-only" role="status" aria-live="polite">{moved?.text}</div>
      <header className="topbar">
        {view === "accounts" ? (
          <>
            <span className="brand">Lydra</span>
            {multi && (showTab === "notifications" || showTab === "jobs") && (
              <select className="host-pick" aria-label="Machine" value={filter === undefined ? "*" : hostKey(filter)}
                onChange={(e) => setFilter(e.target.value === "*" ? undefined : e.target.value === "." ? null : e.target.value)}>
                <option value="*">All machines</option>
                {machines.map((m) => <option key={hostKey(m.name)} value={hostKey(m.name)}>{hostLabel(m.name)}</option>)}
              </select>
            )}
            {updatePhase === "ready" && (
              <button type="button" className="btn" title={`Version ${updateVersion} is ready`} onClick={() => void onRestart()}>
                Restart to update
              </button>
            )}
            {showTab === "accounts" && (
              <button type="button" className="icon-btn" aria-label="Add account" title="Add account" onClick={() => setAdding(true)}>
                <PlusIcon />
              </button>
            )}
            <button type="button" className="icon-btn" aria-label="Settings" title="Settings" onClick={() => setView("settings")}>
              <GearIcon />
            </button>
          </>
        ) : (
          <>
            <button type="button" className="icon-btn" aria-label="Back" title="Back"
              onClick={() => (page === "sources" && srcFromNote ? (setSrcFromNote(false), setPage(null), setView("accounts")) : page ? setPage(BACK[page]) : setView("accounts"))}>
              <BackIcon />
            </button>
            <h1>{page === "channel" && chan.name ? chan.name : page ? PAGE_TITLES[page] : "Settings"}</h1>
          </>
        )}
      </header>
      {view === "accounts" && tabs.length > 0 && (
        <nav className="tabs" role="tablist" aria-label="Views">
          {tabs.map(([t, label, n, cls], i) => (
            <button key={t} id={`tab-${t}`} type="button" role="tab" className="tab" aria-selected={showTab === t} aria-controls="panel"
              tabIndex={showTab === t ? 0 : -1} onClick={() => setTab(t)} onKeyDown={(e) => onTabKey(e, i)}>
              {label}
              {n > 0 && <span className={`badge${cls}`} aria-label={`${n} ${t === "jobs" ? "waiting for approval" : "unread"}`}>{badgeText(n)}</span>}
            </button>
          ))}
        </nav>
      )}
      <main className="content" id="panel" role={tabs.length ? "tabpanel" : undefined} aria-labelledby={tabs.length && view === "accounts" ? `tab-${showTab}` : undefined}>
        {warning && <p className="error">{warning}</p>}
        {view === "settings" && page === "machines" ? (
          <Machines d={hub} onAdd={() => setPage("add-machine")} onRemoved={onMachineRemoved} />
        ) : view === "settings" && page === "add-machine" ? (
          <AddMachine names={machines.flatMap((m) => (m.name ? [m.name] : []))} onDone={() => { setPage("machines"); void refreshHub(); }} />
        ) : view === "settings" && page === "channels" ? (
          <Channels d={hub} sel={chan} onSel={setChan}
            onOpen={(name) => { setChan({ ...chan, name, test: false }); setPage("channel"); }}
            onSources={() => { setChan({ ...chan, filter: "" }); setSrcFromNote(false); setPage("sources"); }}
            onAdd={() => setPage("add-channel")} />
        ) : view === "settings" && page === "channel" && chan.name ? (
          <ChannelDetail d={hub} sel={chan} onBack={() => setPage("channels")} />
        ) : view === "settings" && page === "add-channel" ? (
          <AddChannel d={hub} sel={chan} onCancel={() => setPage("channels")} onCreated={(name) => { setChan({ ...chan, name, test: true }); setPage("channel"); }} />
        ) : view === "settings" && page === "sources" ? (
          <SourcesPage d={hub} sel={chan} onAdd={() => setPage("add-channel")} />
        ) : view === "settings" && page === "cli" ? (
          <CommandLine />
        ) : view === "settings" && page === "launchd" ? (
          <Launchd d={hub} onChanged={() => void refreshHub()} />
        ) : view === "settings" ? (
          settings && (
            <>
            {hubOn && <HubMenu onOpen={setPage} />}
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
          )
        ) : showTab === "notifications" ? (
          <>
            <HubCallout d={hub} onChanged={() => void refreshHub()} />
            <Notifications d={hub} filter={filter} multi={multi} onRefresh={() => void refreshHub()} onDropped={drop} onEmptyCli={<CliButtonsAlone />} onChangeWhere={(source, host) => { setChan({ ...NO_SEL, host, filter: source }); setSrcFromNote(true); setPage("sources"); setView("settings"); }} onOpenMachines={() => { setPage("machines"); setView("settings"); }} />
          </>
        ) : showTab === "jobs" ? (
          <>
            <HubCallout d={hub} onChanged={() => void refreshHub()} />
            <Jobs d={hub} filter={filter} multi={multi} fmt={settings?.settings.logTimeFormat ?? "day"} onRefresh={() => void refreshHub()} onOpenMachines={() => { setPage("machines"); setView("settings"); }} onAddChannel={(host) => { setChan({ ...NO_SEL, host }); setSrcFromNote(false); setPage("add-channel"); setView("settings"); }} />
          </>
        ) : showTab === "sessions" ? (
          <Sessions d={hub} onRefresh={() => void refreshHub()} />
        ) : (
          <>
            {error && <p className="error">{error}</p>}
            {payload?.error && <p className="error">{payload.error}</p>}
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
            {payload && payload.accounts.length === 0 && !adding && (
              <div className="empty-state">
                <p className="title">No accounts yet</p>
                <p className="dim">Add a Claude account to run it in its own window.</p>
                <button type="button" className="btn primary" onClick={() => setAdding(true)}>Add account</button>
                <p className="dim path">Accounts are read from {payload.accountsPath}.</p>
              </div>
            )}
            {!payload && !error && <p className="empty">Loading…</p>}
          </>
        )}
      </main>
      {view === "accounts" && payload && (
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
  );
}
