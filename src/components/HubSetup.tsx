// Settings pages of the hub: Machines (and Add a machine), Channels, Command line, launchd jobs.
import { useEffect, useState } from "react";
import * as api from "../api";
import { groupFp, hostKey, hostLabel, machineLine, sameFp, timeText } from "../hub";
import type { HubData } from "../useHub";
import type { HubConfig, Machine } from "../types";
import { Callout } from "./HubViews";

export type SetupPage = "machines" | "add-machine" | "channels" | "cli" | "launchd";

export const PAGE_TITLES: Record<SetupPage, string> = {
  machines: "Machines",
  "add-machine": "Add a machine",
  channels: "Channels",
  cli: "Command line and agents",
  launchd: "launchd jobs",
};

/** The hub part of Settings: one row per page. */
export function HubMenu({ onOpen }: { onOpen: (p: SetupPage) => void }) {
  const rows: [SetupPage, string][] = [
    ["machines", "This Mac and the machines Lydra talks to"],
    ["channels", "Where notifications go: desktop, Telegram, webhook"],
    ["cli", "Install the lydra command and connect agents"],
    ["launchd", "Existing launchd jobs to show under Jobs"],
  ];
  return (
    <section className="settings-group" aria-label="Background hub">
      <p className="group-h">Background hub</p>
      <ul className="a-list">
        {rows.map(([p, hint]) => (
          <li key={p} className="a-item">
            <button type="button" className="row-toggle nav-row" onClick={() => onOpen(p)}>
              <span className="h-main"><b>{PAGE_TITLES[p]}</b><span className="a-sub">{hint}</span></span>
              <span aria-hidden="true" className="chev">›</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- Machines

export function Machines({ d, onAdd, onRemoved }: { d: HubData; onAdd: () => void; onRemoved: (key: string) => void }) {
  if (!d.view) return <p className="empty">{d.error ?? "Loading machines…"}</p>;
  return (
    <>
      <ul className="a-list">
        {d.view.machines.map((m) => <MachineRow key={hostKey(m.name)} m={m} onRemoved={onRemoved} />)}
      </ul>
      <div><button type="button" className="btn" onClick={onAdd}>Add a machine</button></div>
    </>
  );
}

function MachineRow({ m, onRemoved }: { m: Machine; onRemoved: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const line = machineLine(m);
  const remove = async () => {
    try {
      await api.hubRemoveHost(m.name!);
      onRemoved(hostKey(m.name));
    } catch (e) {
      setErr(String(e));
    }
  };
  return (
    <li className="a-item" data-open={open || undefined}>
      <div className="h-row lead">
        <span className={`dot ${line.dot}`} aria-hidden="true" />
        <button type="button" className="row-toggle" aria-expanded={open} onClick={() => { setOpen(!open); setConfirm(false); }}>
          <span className="h-main">
            <span className="h-title"><b>{hostLabel(m.name)}</b></span>
            <span className="a-sub"><span className={line.bad ?? ""}>{line.text}</span></span>
          </span>
          <span className="chev" aria-hidden="true">›</span>
        </button>
        {(m.state === "pin" || m.state === "refused") && m.name && !confirm ? <button type="button" className="btn danger" onClick={() => setConfirm(true)}>Remove</button> : <span />}
      </div>
      {open && (
        <div className="detail">
          <dl className="kv">
            <dt>Address</dt>
            <dd className="mono">{m.url ?? "Local socket"}</dd>
            {m.fingerprint && <><dt>Fingerprint</dt><dd className="mono">{groupFp(m.fingerprint)}</dd></>}
            {m.state === "online" && <><dt>Token</dt><dd>{m.owner ? "Owner: approve, edit and configure" : "Agent: read, notify, add pending jobs"}</dd></>}
          </dl>
          {m.name && !confirm && (
            <div className="detail-actions"><span /><div className="remove"><button type="button" className="btn danger" onClick={() => setConfirm(true)}>Remove machine</button></div></div>
          )}
        </div>
      )}
      {confirm && (
        <div className="detail">
          <div className="remove">
            <p className="note">Remove {hostLabel(m.name)} from Lydra? lydrad keeps running there.</p>
            <div className="actions">
              <button type="button" className="btn" onClick={() => setConfirm(false)}>Cancel</button>
              <button type="button" className="btn danger" onClick={() => void remove()}>Remove machine</button>
            </div>
          </div>
        </div>
      )}
      {err && <p className="error row-err">{err}</p>}
    </li>
  );
}

/** Two steps. Step 1 reads the certificate without sending the token. Step 2 compares the fingerprint the user
 * pastes from the machine itself; the user never compares two hex strings by eye. */
export function AddMachine({ names, onDone }: { names: string[]; onDone: () => void }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("https://");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [check, setCheck] = useState<"match" | "mismatch" | null>(null);
  const slug = name.trim().toLowerCase();

  const connect = async () => {
    setErr(null);
    setNameErr(null);
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) return setNameErr("Name: use a to z, 0 to 9 and -, at most 40 characters.");
    if (names.includes(slug)) return setNameErr(`A machine named ${slug} already exists.`);
    if (!url.startsWith("https://") || url.length < 9) return setErr("Use an https:// address.");
    if (!token.trim()) return setErr("Paste the machine's token.");
    setBusy(true);
    try {
      setSeen((await api.hubProbeHost(url.trim())).fingerprint);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.hubAddHost(slug, url.trim(), token, seen!);
      onDone();
    } catch (e) {
      setErr(String(e));
      setBusy(false);
    }
  };
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return url;
    }
  })();

  if (seen === null)
    return (
      <form className="tile form" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
        <p className="dim step">Step 1 of 2</p>
        <label className="field">Name<input className={nameErr ? "bad" : ""} aria-invalid={!!nameErr} value={name} onChange={(e) => setName(e.target.value)} placeholder="nas" autoFocus /></label>
        {nameErr && <p className="result bad" role="alert">{nameErr}</p>}
        <label className="field">Address<input className="mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://nas.local:7878" /></label>
        <label className="field">Token<input className="mono" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" /></label>
        <p className="dim hint">
          On that machine, run <span className="code">docker exec lydrad lydra token show</span>. To approve its jobs from here, paste its owner
          token instead: <span className="code">docker exec lydrad cat /data/owner.token</span>.
        </p>
        <p className="dim hint">Connect reads the machine's certificate. Nothing is sent or saved yet.</p>
        {err && <p className="result bad" role="alert">{err}</p>}
        <div className="acts end">
          <button type="button" className="btn" onClick={onDone}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? "Connecting…" : "Connect"}</button>
        </div>
      </form>
    );
  return (
    <form className="tile form" onSubmit={(e) => {
      e.preventDefault();
      if (check === "match") void add();
      else setCheck(sameFp(pasted, seen) ? "match" : "mismatch");
    }}>
      <p className="dim step">Step 2 of 2 · {slug} · {url}</p>
      <p>On {slug}, run <span className="code">docker exec lydrad lydra token show --fingerprint</span> and paste what it prints.</p>
      <label className="field">Fingerprint
        <textarea rows={2} className={`mono${check === "mismatch" ? " bad" : ""}`} value={pasted} autoFocus
          onChange={(e) => { setPasted(e.target.value); setCheck(null); }} aria-invalid={check === "mismatch"} />
      </label>
      {check === "match" && <p className="result ok">Fingerprints match.</p>}
      {check === "mismatch" && <p className="result bad" role="alert">This fingerprint does not match the machine at {host}. Nothing was saved.</p>}
      {err && <p className="result bad" role="alert">{err}</p>}
      <div className="acts end">
        <button type="button" className="btn" onClick={() => { setSeen(null); setCheck(null); setPasted(""); }}>Back</button>
        {check === "match" ? (
          <button type="submit" className="btn primary" disabled={busy}>{busy ? "Adding…" : "Add machine"}</button>
        ) : (
          <button type="submit" className="btn primary" disabled={!pasted.trim()}>{check === "mismatch" ? "Check again" : "Check"}</button>
        )}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- Channels

const KIND: Record<string, string> = { desktop: "Desktop", telegram: "Telegram", webhook: "Webhook" };

export function Channels({ d }: { d: HubData }) {
  const hosts = (d.view?.machines ?? []).filter((m) => m.state === "online" && m.owner);
  const [host, setHost] = useState<string | null | undefined>(undefined);
  const cur = host === undefined ? hosts[0]?.name : host;
  const [cfg, setCfg] = useState<HubConfig | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);

  useEffect(() => {
    if (cur === undefined) return;
    setCfg(null);
    api.hubConfig(cur).then(setCfg, (e) => setErr(String(e)));
  }, [cur]);

  if (hosts.length === 0)
    return <Callout>No machine with an owner token is online. Channels are set on each machine through its owner token.</Callout>;
  const save = async (next: HubConfig) => {
    setErr(null);
    try {
      setCfg(await api.hubSetConfig(cur!, next));
      return true;
    } catch (e) {
      setErr(String(e));
      return false;
    }
  };
  const remove = async (name: string) => {
    if (!cfg) return;
    const { [name]: _gone, ...channels } = cfg.channels;
    const drop = (l: string[]) => l.filter((c) => c !== name);
    if (await save({ ...cfg, channels, defaultRoute: drop(cfg.defaultRoute), routes: cfg.routes.map((r) => ({ ...r, channels: drop(r.channels) })) })) {
      await api.hubSetSecret(cur!, `channel.${name}`, "").catch(() => {});
      setConfirm(null);
    }
  };
  const lastDelivery = (name: string) => {
    const notes = d.notes[hostKey(cur ?? null)] ?? [];
    for (let i = notes.length - 1; i >= 0; i--) {
      const r = notes[i].delivered[name];
      if (r) return r === "ok" ? `Last delivery ok ${timeText(notes[i].ts)}` : `Last delivery failed ${timeText(notes[i].ts)} (${r.replace(/^error:/, "")})`;
    }
    return "No delivery yet";
  };
  const names = cfg ? Object.keys(cfg.channels) : [];
  return (
    <>
      {hosts.length > 1 && (
        <label className="field inline">Machine
          <select className="host-pick" value={hostKey(cur ?? null)} onChange={(e) => setHost(e.target.value === "." ? null : e.target.value)}>
            {hosts.map((m) => <option key={hostKey(m.name)} value={hostKey(m.name)}>{hostLabel(m.name)}</option>)}
          </select>
        </label>
      )}
      {err && <p className="error">{err}</p>}
      {!cfg ? <p className="empty">Loading channels…</p> : (
        <>
          {names.length === 0 ? (
            <p className="empty">No channels. Notifications are kept in history only.</p>
          ) : (
            <ul className="a-list">
              {names.map((n) => {
                const c = cfg.channels[n];
                return (
                  <li key={n} className="a-item">
                    <div className="h-row">
                      <div className="h-main">
                        <div className="h-title"><b>{n}</b><span className="tag host">{KIND[c.kind]}</span></div>
                        <div className="a-sub">
                          {c.url && <span className="mono">{c.url}</span>}
                          {c.chatId && <span>chat {c.chatId}</span>}
                          <span className={lastDelivery(n).startsWith("Last delivery failed") ? "hot" : ""}>{lastDelivery(n)}</span>
                        </div>
                      </div>
                      {confirm === n ? <span /> : <button type="button" className="btn danger" onClick={() => setConfirm(n)}>Remove</button>}
                      {confirm === n && (
                        <div className="confirm">
                          <p>Remove {n}? Notifications stop going there.</p>
                          <div className="acts">
                            <button type="button" className="btn" onClick={() => setConfirm(null)}>Cancel</button>
                            <button type="button" className="btn danger" onClick={() => void remove(n)}>Remove channel</button>
                          </div>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="dim hint">
            Every notification goes to: {cfg.defaultRoute.length ? cfg.defaultRoute.join(", ") : "history only"}
            {cfg.routes.length > 0 && `. ${cfg.routes.length} route${cfg.routes.length > 1 ? "s" : ""} send some sources elsewhere first`}.
          </p>
          {adding ? (
            <AddChannel names={names} onCancel={() => setAdding(false)} onSave={async (name, ch, secret) => {
              if (secret) {
                try {
                  await api.hubSetSecret(cur!, `channel.${name}`, secret);
                } catch (e) {
                  return String(e);
                }
              }
              const ok = await save({ ...cfg, channels: { ...cfg.channels, [name]: ch }, defaultRoute: [...cfg.defaultRoute, name] });
              if (ok) setAdding(false);
              return ok ? null : "Could not save the channel.";
            }} />
          ) : (
            <div><button type="button" className="btn" onClick={() => setAdding(true)}>Add a channel</button></div>
          )}
        </>
      )}
    </>
  );
}

function AddChannel({ names, onCancel, onSave }: {
  names: string[];
  onCancel: () => void;
  onSave: (name: string, ch: HubConfig["channels"][string], secret: string) => Promise<string | null>;
}) {
  const [kind, setKind] = useState<"telegram" | "webhook">("telegram");
  const [name, setName] = useState("phone");
  const [secret, setSecret] = useState("");
  const [field, setField] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const n = name.trim().toLowerCase();
    if (!/^[a-z0-9._-]{1,40}$/.test(n)) return setErr("Name: use a to z, 0 to 9, dot, dash or underscore.");
    if (names.includes(n)) return setErr(`A channel named ${n} already exists.`);
    if (kind === "telegram" && (!secret.trim() || !field.trim())) return setErr("Give the bot token and the chat ID.");
    if (kind === "webhook" && !/^https?:\/\//.test(field.trim())) return setErr("Use an http:// or https:// address.");
    setBusy(true);
    const ch = kind === "telegram" ? { kind, chatId: field.trim() } : { kind, url: field.trim() };
    setErr(await onSave(n, ch, secret.trim()));
    setBusy(false);
  };
  return (
    <form className="tile form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="field">Kind
        <select value={kind} onChange={(e) => { setKind(e.target.value as "telegram" | "webhook"); setField(""); }}>
          <option value="telegram">Telegram</option>
          <option value="webhook">Webhook</option>
        </select>
      </label>
      <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
      {kind === "telegram" ? (
        <>
          <label className="field">Bot token<input className="mono" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></label>
          <label className="field">Chat ID<input className="mono" value={field} onChange={(e) => setField(e.target.value)} /></label>
        </>
      ) : (
        <>
          <label className="field">Address<input className="mono" value={field} onChange={(e) => setField(e.target.value)} placeholder="https://" /></label>
          <label className="field">Bearer token (optional)<input className="mono" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></label>
        </>
      )}
      <p className="dim hint">The token is stored on the machine in secrets.json and never shown again.</p>
      {err && <p className="result bad" role="alert">{err}</p>}
      <div className="acts end">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy}>{busy ? "Saving…" : "Add channel"}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- Command line and launchd

/** The two buttons the empty Notifications view and the Command line page share. */
export function CliButtons() {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [setup, setSetup] = useState<string | null>(null);
  const install = () =>
    api.installCli().then((p) => setResult({ ok: true, text: `Installed at ${p}.` }), (e) => setResult({ ok: false, text: String(e) }));
  const copy = async () => {
    try {
      const t = await api.agentSetup();
      setSetup(t);
      await navigator.clipboard.writeText(t);
      setResult({ ok: true, text: "Agent setup copied." });
    } catch {
      setResult({ ok: false, text: "Could not copy. Select the command below and copy it." });
    }
  };
  return (
    <div className="cli">
      <div className="acts">
        <button type="button" className="btn" onClick={() => void install()}>Install command line tool</button>
        <button type="button" className="btn" onClick={() => void copy()}>Copy agent setup</button>
      </div>
      {result && <p className={`result ${result.ok ? "ok" : "bad"}`} role="status">{result.text}</p>}
      {setup && <pre className="log mono">{setup}</pre>}
    </div>
  );
}

export function Launchd({ d, onChanged }: { d: HubData; onChanged: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  if (!d.adopted) return <p className="empty">Loading launchd jobs…</p>;
  const picked = new Set(d.adopted.items.map((a) => a.label));
  const toggle = async (label: string, on: boolean) => {
    const next = on ? [...picked, label] : [...picked].filter((l) => l !== label);
    try {
      await api.hubSetAdopted(next.sort());
      onChanged();
    } catch (e) {
      setErr(String(e));
    }
  };
  return (
    <>
      <p className="dim hint">Picked jobs show under Jobs, read only. Lydra can start and stop them; it never edits, loads or removes them.</p>
      {err && <p className="error">{err}</p>}
      {d.adopted.candidates.length === 0 ? (
        <p className="empty">No launchd jobs in ~/Library/LaunchAgents.</p>
      ) : (
        <ul className="a-list">
          {d.adopted.candidates.map((l) => (
            <li key={l} className="a-item">
              <label className="check-row">
                <input type="checkbox" checked={picked.has(l)} onChange={(e) => void toggle(l, e.target.checked)} />
                <span className="mono">{l}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
