import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import { attention, taskItems } from "./attention";
import AccountCard from "./components/AccountCard";
import AddAccount from "./components/AddAccount";
import AttentionBlock from "./components/AttentionBlock";
import Settings from "./components/Settings";
import { autoUpdateOnce, installBeforeQuit, restartToUpdate } from "./update";
import type { SettingsPatch, SettingsView, StatusPayload } from "./types";

const REFRESH_MS = 30_000;
const UPDATE_EVERY_MS = 6 * 3_600_000;

export default function App() {
  const [payload, setPayload] = useState<StatusPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"accounts" | "settings">("accounts");
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [opening, setOpening] = useState<ReadonlySet<string>>(new Set());
  const [openErrors, setOpenErrors] = useState<Record<string, string>>({});
  const latest = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);

  // A result applies only if no newer refresh started after it, so a slow old read never overwrites fresh data.
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const p = await api.getStatus();
      if (mine !== latest.current) return;
      setPayload(p);
      setError(null);
    } catch (e) {
      if (mine !== latest.current) return;
      setError(`Could not read status: ${e}`);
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
    }, (e) => setError(`Could not read settings: ${e}`));
    const un = api.onNavigate((page) => page === "settings" && setView("settings"));
    return () => void un.then((f) => f());
  }, []);

  const [updateReady, setUpdateReady] = useState<string | null>(null);
  const autoUpdate = settings?.settings.autoUpdate ?? false;
  const os = settings?.os ?? "";
  useEffect(() => {
    if (!autoUpdate) return;
    const hooks = { onReady: setUpdateReady, log: (m: string) => void api.logMessage(m) };
    void autoUpdateOnce(os, hooks);
    const t = setInterval(() => void autoUpdateOnce(os, hooks), UPDATE_EVERY_MS);
    return () => clearInterval(t);
  }, [autoUpdate, os]);

  // The tray's Quit (Windows): install a downloaded update, then quit.
  useEffect(() => {
    const un = api.onRequestQuit(() => void installBeforeQuit(api.quitApp, (m) => void api.logMessage(m)));
    return () => void un.then((f) => f());
  }, []);

  const onRestart = () => {
    restartToUpdate().catch((e) => void api.logMessage(`restart to update failed: ${e}`));
  };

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

  const onRemoveAccount = async (id: string): Promise<string | null> => {
    try {
      await api.removeAccount(id);
      void refresh();
      return null;
    } catch (e) {
      return String(e);
    }
  };

  const onSettings = async (patch: SettingsPatch) => {
    const saved = await api.updateSettings(patch);
    setSettings((v) => (v ? { ...v, settings: saved } : v));
    return saved;
  };

  const onSyncNow = async () => {
    await api.syncNow();
    void refresh();
    clearTimeout(later.current);
    later.current = setTimeout(() => void refresh(), 1500);
  };


  return (
    <div className="app">
      <header className="topbar">
        {view === "accounts" ? (
          <>
            <span className="actions">
              {updateReady && (
                <button type="button" className="quiet" title={`Version ${updateReady} is ready`} onClick={onRestart}>
                  Restart to update
                </button>
              )}
              <button type="button" className="quiet" onClick={() => setAdding(true)}>Add account</button>
              <button type="button" className="quiet" onClick={() => setView("settings")}>Settings</button>
            </span>
          </>
        ) : (
          <>
            <button type="button" className="quiet" onClick={() => setView("accounts")}>Back</button>
            <h1>Settings</h1>
            <span />
          </>
        )}
      </header>
      <main className="content">
        {warning && <p className="error">{warning}</p>}
        {view === "settings" ? (
          settings && (
            <Settings
              settings={settings.settings}
              os={settings.os}
              loginAvailable={settings.loginAvailable}
              syncEnabled={payload?.syncEnabled ?? true}
              onChange={onSettings}
              onRestartAll={api.restartAllClaude}
            />
          )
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
            {payload && <AttentionBlock items={[...attention(payload.accounts), ...taskItems(payload.taskWarnings)]} />}
            {payload?.accounts.map((a) => (
              <AccountCard
                key={a.id}
                a={a}
                nowMs={payload.nowMs}
                opening={opening.has(a.id)}
                openError={openErrors[a.id]}
                otherRunning={payload.accounts.some((o) => o.id !== a.id && o.running)}
                onOpen={onOpen}
                onSaveFrame={onSaveFrame}
                onRemove={onRemoveAccount}
              />
            ))}
            {payload && payload.accounts.length === 0 && (
              <>
                <p className="empty">No accounts yet.</p>
                <p className="empty">Accounts are read from {payload.accountsPath}.</p>
              </>
            )}
            {!payload && !error && <p className="empty">Loading…</p>}
          </>
        )}
      </main>
      {view === "accounts" && payload && (
        <footer className="footer">
          <span className={`line ${payload.sync && !payload.sync.ok ? "bad" : ""}`}>{payload.syncLine}</span>
          <button type="button" className="quiet nowrap" disabled={payload?.syncing} onClick={() => void onSyncNow()}>
            Sync now
          </button>
        </footer>
      )}
    </div>
  );
}
