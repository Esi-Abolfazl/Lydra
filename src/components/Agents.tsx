// "Agents and command line": the lydra command, and each agent app's token and setup. A token is never shown.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import * as api from "../api";
import { claimText, dateText } from "../hub";
import type { AgentApp } from "../types";
import { about, other, type Failure } from "../useHub";
import { useDirty } from "./Discard";
import { useRowSlides } from "./motion";
import { Failed, holdsFocus, useShown } from "./Views";

/** Agent apps Lydra offers by name. Any other name works too. */
const PRESETS: { slug: string; name: string }[] = [
  { slug: "claude-app", name: "Claude app" },
  { slug: "claude-cli", name: "Claude CLI" },
  { slug: "codex", name: "Codex" },
  { slug: "antigravity", name: "Antigravity" },
  { slug: "gemini-cli", name: "Gemini CLI" },
  { slug: "cursor", name: "Cursor" },
  { slug: "opencode", name: "OpenCode" },
];

/** A failure that ends after its view is gone goes to the window's line. */
type Tell = (here: { readonly current: boolean }, f: Failure) => void;
type Untell = (gone: (f: Failure) => boolean) => void;

/** The agent apps with a token on this Mac. One owner: every view of the list takes it from here. */
function useAgentApps() {
  const [apps, setApps] = useState<AgentApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = () => api.hubAgents(null).then((a) => { setApps(a); setError(null); }, (e) => setError(String(e)));
  useEffect(() => void reload(), []);
  return { apps, setApps, error, reload };
}

function useInstall(tell: Tell, untell: Untell) {
  const here = useShown();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const install = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setResult(null);
    try {
      setResult({ ok: true, text: `Installed at ${await api.installCli()}.` });
      untell(about("install"));
    } catch (e) {
      setResult({ ok: false, text: String(e) });
      tell(here, other("install", `Could not install the command line tool. ${e}`));
    }
    running.current = false;
    setBusy(false);
  };
  return { busy, result, install, clear: () => setResult(null) };
}

/** Copy setup: it creates a missing token, then puts the setup text on the clipboard and on the page. */
function useCopySetup(reload: () => void, tell: Tell, untell: Untell) {
  const here = useShown();
  const running = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [setup, setSetup] = useState<string | null>(null);
  /** The row whose press the result belongs to. */
  const [at, setAt] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const clear = () => {
    setSetup(null);
    setResult(null);
  };
  const copy = async (a: { slug: string; name: string }) => {
    if (running.current) return false;
    running.current = true;
    setBusy(a.slug);
    clear();
    setAt(a.slug);
    let t: string;
    try {
      t = await api.agentSetup(a.slug, a.name);
    } catch (e) {
      setResult({ ok: false, text: String(e) });
      tell(here, other(`setup ${a.slug}`, `Could not copy the setup for ${claimText(a.name)}. ${e}`));
      return false;
    } finally {
      running.current = false;
      setBusy(null);
    }
    setSetup(t);
    untell(about(`setup ${a.slug}`));
    reload();
    try {
      await navigator.clipboard.writeText(t);
      setResult({ ok: true, text: `Setup for ${a.name} copied. Paste it into ${a.name}'s MCP settings.` });
    } catch {
      setResult({ ok: false, text: "Could not copy. Select the command below and copy it." });
    }
    return true;
  };
  // Under the pressed row, which may stand at the window's edge: scrolled to once per result.
  const box = useRef<HTMLDivElement>(null);
  // Braces: Chrome's scrollIntoView returns a promise, which React would take for a cleanup.
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: "nearest" });
  }, [result, setup]);
  const shown = (result || setup) && (
    <div ref={box} className="setup-shown">
      {result && <p className={`result ${result.ok ? "ok" : "bad"}`} role="status">{result.text}</p>}
      {setup && <pre className="log mono" tabIndex={0} role="region" aria-label="Agent setup">{setup}</pre>}
    </div>
  );
  return { busy, copy, clear, shown, at };
}

/** The buttons of the empty Notifications and Jobs views, with their own list of apps. */
export function CliButtonsAlone({ setupOnly, tell, untell }: { setupOnly?: boolean; tell: Tell; untell: Untell }) {
  const { apps, error, reload } = useAgentApps();
  const { busy, result, install } = useInstall(tell, untell);
  const setup = useCopySetup(() => void reload(), tell, untell);
  const [picking, setPicking] = useState(false);
  const toggle = () => {
    setup.clear();
    setPicking(!picking);
    if (!picking) void reload();
  };
  // The legacy token is not offered: a new setup always carries --app.
  const yours = apps?.filter((a) => !a.legacy) ?? [];
  const fresh = apps ? PRESETS.filter((p) => !apps.some((a) => a.slug === p.slug)) : [];
  const group = (label: string, list: { slug: string; name: string }[]) => list.length > 0 && (
    <div role="group" aria-label={label}>
      <p className="note">{label}</p>
      <div className="acts">
        {list.map((a) => (
          <button key={a.slug} type="button" className="btn" aria-disabled={!!setup.busy || undefined} data-busy={setup.busy === a.slug || undefined} onClick={() => void setup.copy(a).then((ok) => { if (ok) setPicking(false); })}>
            {setup.busy === a.slug ? `Setting up ${a.name}…` : a.name}
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <div className="cli">
      <div className="acts">
        {!setupOnly && <button type="button" className="btn" aria-disabled={busy || undefined} data-busy={busy || undefined} onClick={() => void install()}>{busy ? "Installing…" : "Install command line tool"}</button>}
        <button type="button" className="btn" aria-expanded={picking} aria-disabled={!!setup.busy || undefined} onClick={toggle}>Copy agent setup</button>
      </div>
      {picking && (
        <div className="picker" role="group" aria-label="Which app is this for?">
          <p className="note">Which app is this for?</p>
          {error && <p className="result bad" role="alert">{error}</p>}
          {group("Your apps", yours)}
          {group("Add and set up", fresh)}
        </div>
      )}
      {result && <p className={`result ${result.ok ? "ok" : "bad"}`} role="status">{result.text}</p>}
      {setup.shown}
    </div>
  );
}

export default function AgentsPage({ leave, tell, untell }: {
  /** Runs `then` now, or after the discard question when a form here is changed. */
  leave: (then: () => void) => void;
  tell: Tell;
  untell: Untell;
}) {
  const { apps, setApps, error, reload } = useAgentApps();
  const load = () => void reload();
  const here = useShown();
  const install = useInstall(tell, untell);
  const setup = useCopySetup(load, tell, untell);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const running = useRef(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  /** The question on screen now, for an action that ends later. */
  const asked = useRef(confirm);
  asked.current = confirm;
  /** One agent action at a time: no other starts while one runs. */
  const acting = !!busy || !!setup.busy;
  /** `row`: where a revoked app stood. */
  const [result, setResult] = useState<{ ok: boolean; text: string; row?: number } | null>(null);
  /** Why the revoke in the open question failed. */
  const [refused, setRefused] = useState<string | null>(null);
  /** Which opening of the add form is on screen: a late answer closes no other. */
  const opening = useRef(0);
  const typed = useRef("");
  typed.current = name;
  const root = useRef<HTMLDivElement>(null);
  const form = useDirty<HTMLDivElement>(adding && name.trim() !== "");
  // Whether other machines can reach this hub; null while unknown, which keeps the warning.
  const [remote, setRemote] = useState<boolean | null>(null);
  useEffect(() => {
    api.hubConfig(null).then((c) => setRemote(c.remote.enabled), () => setRemote(null));
  }, []);
  /** What takes the focus of a form or a question that left. */
  const focus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const to = focus.current;
    if (!to) return;
    focus.current = null;
    if (holdsFocus(root.current)) root.current?.querySelector<HTMLElement>(to)?.focus();
  });
  // A success line goes by itself; a failure stays until the next action.
  useEffect(() => {
    if (!result?.ok) return;
    const t = setTimeout(() => setResult(null), 3000);
    return () => clearTimeout(t);
  }, [result]);
  const closeAdd = () => {
    opening.current++;
    setAdding(false);
    setName("");
  };
  /** A new action ends the results of the ones before it. */
  const fresh = () => {
    setResult(null);
    setRefused(null);
    setup.clear();
    install.clear();
  };

  const add = async (label: string, slug: string | null) => {
    if (running.current || setup.busy) return;
    running.current = true;
    setBusy(slug ?? "other");
    fresh();
    const form = opening.current;
    try {
      await api.hubAddAgent(null, label, slug);
      setResult({ ok: true, text: `${label} added. Copy its setup next.` });
      untell(about(`add ${label}`));
      if (opening.current === form) {
        // A preset press leaves a typed name, and the form with it: the pressed preset goes off, the name takes over.
        if (slug !== null && typed.current.trim()) focus.current = '[aria-label="Other app name"]';
        else {
          focus.current = "[data-add-app]";
          closeAdd();
        }
      }
    } catch (e) {
      setResult({ ok: false, text: String(e) });
      tell(here, other(`add ${label}`, `Could not add ${claimText(label)}. ${e}`));
    }
    running.current = false;
    setBusy(null);
    load();
  };
  const revoke = async (a: AgentApp) => {
    if (running.current || setup.busy) return;
    running.current = true;
    setBusy(a.slug);
    fresh();
    // Its neighbor takes the row's place and the focus.
    const at = rows.findIndex((x) => x.slug === a.slug);
    const next = rows[at + 1] ?? rows[at - 1];
    try {
      await api.hubRevokeAgent(null, a.slug);
      setResult({ ok: true, text: `${a.name} revoked. It can't reach this hub anymore.`, row: at });
      untell(about(`revoke ${a.slug}`));
      if (asked.current === a.slug) {
        focus.current = next ? `[data-revoke="${next.slug}"]` : "[data-add-app]";
        setConfirm(null);
      }
      // Gone even when the read that follows fails.
      setApps((l) => l && l.filter((x) => x.slug !== a.slug));
    } catch (e) {
      const text = `Could not revoke ${claimText(a.name)}: ${e}`;
      setRefused(text);
      tell(here, other(`revoke ${a.slug}`, text));
    }
    running.current = false;
    setBusy(null);
    load();
  };

  const named = apps?.filter((a) => !a.legacy) ?? [];
  const legacy = apps?.find((a) => a.legacy);
  const rows = [...named, ...(legacy ? [legacy] : [])];
  const list = useRef<HTMLUListElement>(null);
  useRowSlides(list, rows.map((a) => a.slug).join("\n"), !!apps);
  return (
    <div ref={root} className="settings">
      <p className="dim hint">The lydra command lets scripts send notifications and add jobs. To connect an agent, copy its setup below and paste it into the agent's settings.</p>
      <section className="settings-group" aria-label="Command line">
        <div className="box">
          <div className="row">
            <span>lydra command</span>
            <button type="button" className="btn" aria-disabled={install.busy || undefined} data-busy={install.busy || undefined} onClick={() => { if (install.busy) return; fresh(); void install.install(); }}>{install.busy ? "Installing…" : "Install command line tool"}</button>
          </div>
        </div>
        {install.result && <p className={`result ${install.result.ok ? "ok" : "bad"}`} role="status">{install.result.text}</p>}
      </section>
      <section className="settings-group" aria-labelledby="agent-apps-h">
        <h2 id="agent-apps-h" className="group-h">Agent apps</h2>
        <p className="dim hint">Each app gets its own token. Revoke one to cut off only that app.</p>
        {error && <Failed retry={load}>Could not read agent apps: {error}</Failed>}
        {!apps ? (
          !error && <p className="empty">Loading agent apps…</p>
        ) : (
          <>
            {rows.length === 0 && result?.row !== undefined && <p className="result ok fade-in" role="status">{result.text}</p>}
            {named.length === 0 && (
              <p className="dim hint">
                {legacy ? "Add an app per agent, then revoke the legacy token." : "No agent apps yet. Add one so its jobs and notifications show which app sent them."}
              </p>
            )}
            {rows.length > 0 && (
              <ul ref={list} className="box app-list" role="list" aria-labelledby="agent-apps-h">
                {rows.map((a, i) => (
                  <Fragment key={a.slug}>
                  {result?.row === i && <li><p className="result ok fade-in" role="status">{result.text}</p></li>}
                  <li data-slide={a.slug}>
                    <div className="row">
                      <div className="text">
                        <b>{claimText(a.name)}</b>
                        <span className="hint">{a.legacy ? "Shared by every agent set up before 0.3.0" : a.created ? `Added ${dateText(new Date(a.created))}` : ""}</span>
                      </div>
                      {confirm !== a.slug && (
                        <span className="acts">
                          {!a.legacy && (
                            <button type="button" className="btn" aria-label={`Copy setup for ${a.name}`} aria-disabled={acting || undefined} data-busy={setup.busy === a.slug || undefined} onClick={() => { if (acting) return; fresh(); void setup.copy(a); }}>
                              {setup.busy === a.slug ? `Setting up ${a.name}…` : "Copy setup"}
                            </button>
                          )}
                          <button type="button" className="btn danger" data-revoke={a.slug} aria-label={`Revoke ${a.name}`} aria-disabled={acting || undefined}
                            onClick={(e) => { if (e.detail > 1 || acting) return; leave(() => { closeAdd(); fresh(); setConfirm(a.slug); }); }}>Revoke…</button>
                        </span>
                      )}
                    </div>
                    {confirm === a.slug && (
                      <div className="confirm fade-in">
                        <p id="revoke-ask">
                          {a.legacy
                            ? remote === false
                              ? <>Revoke the legacy token? Scripts and terminal agents that run <span className="code nowrap">lydra</span> without <span className="code nowrap">--app</span> stop reaching this hub. Give them an app token first.</>
                              : <>Revoke the legacy token? Other machines you connected with it stop reaching this hub. So do scripts and terminal agents that run <span className="code nowrap">lydra</span> without <span className="code nowrap">--app</span>. Give them an app token first.</>
                            : `Revoke ${claimText(a.name)}? ${claimText(a.name)} stops reaching this hub at once. Jobs it added keep running.`}
                        </p>
                        {refused && <p className="result bad" role="alert">{refused}</p>}
                        <div className="acts end">
                          <button type="button" className="btn" data-cancel="confirm" aria-describedby="revoke-ask" autoFocus aria-disabled={!!busy || undefined} onClick={() => { if (busy) return; focus.current = `[data-revoke="${a.slug}"]`; setConfirm(null); fresh(); }}>Cancel</button>
                          <button type="button" className="btn danger" aria-disabled={acting || undefined} data-busy={busy === a.slug || undefined} onClick={(e) => { if (e.detail <= 1) void revoke(a); }}>
                            {busy === a.slug ? "Revoking…" : a.legacy ? "Revoke legacy token" : `Revoke ${a.name}`}
                          </button>
                        </div>
                      </div>
                    )}
                    {setup.at === a.slug && setup.shown}
                  </li>
                  </Fragment>
                ))}
                {result?.row !== undefined && result.row >= rows.length && <li><p className="result ok fade-in" role="status">{result.text}</p></li>}
              </ul>
            )}
            {adding ? (
              <div ref={form} className="picker">
                <p className="note">Pick an app or type its name.</p>
                <div className="acts">
                  {PRESETS.map((p) => {
                    const have = apps.some((a) => a.slug === p.slug);
                    return (
                      <button key={p.slug} type="button" className="btn" disabled={have} aria-disabled={acting || undefined} data-busy={busy === p.slug || undefined} onClick={() => void add(p.name, p.slug)}>
                        {busy === p.slug ? "Adding…" : have ? `${p.name} · Added` : p.name}
                      </button>
                    );
                  })}
                </div>
                <form className="field inline" onSubmit={(e: FormEvent) => { e.preventDefault(); if (name.trim()) void add(name.trim(), null); }}>
                  <input type="text" aria-label="Other app name" placeholder="Other app name" maxLength={40} autoFocus readOnly={busy === "other"} value={name} onChange={(e) => setName(e.target.value)} />
                  <button type="submit" className="btn" disabled={!name.trim()} aria-disabled={acting || undefined} data-busy={busy === "other" || undefined}>{busy === "other" ? "Adding…" : "Add"}</button>
                </form>
                <p className="dim hint">Shown on jobs and notifications this app adds.</p>
                <div className="acts">
                  <button type="button" className="btn" data-cancel="form" onClick={() => { focus.current = "[data-add-app]"; closeAdd(); fresh(); }}>Cancel</button>
                </div>
              </div>
            ) : (
              <div className="acts"><button type="button" className="btn" data-add-app aria-disabled={acting || undefined} onClick={() => { if (acting) return; opening.current++; setAdding(true); setConfirm(null); fresh(); }}>Add app…</button></div>
            )}
          </>
        )}
        {result && result.row === undefined && <p className={`result ${result.ok ? "ok" : "bad"}`} role="status">{result.text}</p>}
      </section>
    </div>
  );
}
