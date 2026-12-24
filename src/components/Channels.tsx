// Settings pages for notification channels (ADR 0004): the list, one channel, Add a channel and Sources.
import { useEffect, useId, useRef, useState } from "react";
import * as api from "../api";
import { hostKey, hostLabel, timeText } from "../hub";
import type { HubData } from "../useHub";
import type { ChannelKind, ChannelLevel, ChannelReach, ChannelResult, HubSource } from "../types";
import { KIND_LABEL, LEVEL_TEXT, MoreCue, NotifyBlock, REACH_TEXT, errorText, outcomeText, resultText, skipReason, summaryOf, useChannelData, useScrollCue, validSource } from "./ChannelParts";
import { Callout, Failed, Loading } from "./Views";
import { useDirty } from "./Discard";
import { Sub } from "./JobChange";
import { ChevronRightIcon } from "./icons";

/** Which machine and channel the pages show. `name` is the open channel; `filter` presets Sources; `test` focuses Send test. */
export interface ChanSel {
  host: string | null | undefined;
  name: string | null;
  filter: string;
  test: boolean;
}
export const NO_SEL: ChanSel = { host: undefined, name: null, filter: "", test: false };

/** A dotted id that wraps only after a dot. */
const Dotted = ({ id }: { id: string }) => (
  <>{id.split(".").map((p, i, a) => <span key={i}>{p}{i < a.length - 1 && <>.<wbr /></>}</span>)}</>
);

/** The machine the pages talk to: the picked one, else the first online machine with an owner token. */
export const ownerHosts = (d: HubData) => (d.view?.machines ?? []).filter((m) => m.state === "online" && m.owner);
const hostOf = (d: HubData, sel: ChanSel) => (sel.host === undefined ? ownerHosts(d)[0]?.name ?? null : sel.host);

const NoOwner = () => <Callout>No machine with an owner token is online. Channels are set on each machine through its owner token.</Callout>;

// ---------------------------------------------------------------- Channels list (B1)

export function Channels({ d, sel, onSel, onOpen, onSources, onAdd }: {
  d: HubData;
  sel: ChanSel;
  onSel: (s: ChanSel) => void;
  onOpen: (name: string) => void;
  onSources: () => void;
  onAdd: () => void;
}) {
  const hosts = ownerHosts(d);
  const host = hostOf(d, sel);
  const { view, sources, error, reload } = useChannelData(host, hosts.length > 0);
  if (hosts.length === 0) return <NoOwner />;
  const changed = sources?.filter((s) => Object.keys(s.exceptions).length > 0).length ?? 0;
  return (
    <>
      {hosts.length > 1 && (
        <label className="field inline">Machine
          <select className="host-pick" value={hostKey(host)} onChange={(e) => onSel({ ...NO_SEL, host: e.target.value === "." ? null : e.target.value })}>
            {hosts.map((m) => <option key={hostKey(m.name)} value={hostKey(m.name)}>{hostLabel(m.name)}</option>)}
          </select>
        </label>
      )}
      {error ? <Failed retry={() => void reload()}>Could not load channels: {error}</Failed> : !view || !sources ? <Loading label="Loading channels" /> : (
        <>
          {view.channels.length === 0 ? (
            <p className="empty">No channels. Notifications are kept in history only.</p>
          ) : (
            <ul className="a-list">
              {view.channels.map((c) => {
                const last = c.lastDelivery;
                return (
                  <li key={c.name} className="a-item">
                    <div className="h-row">
                      <button type="button" className="row-toggle" data-row-id={`channel/${c.name}`} onClick={() => onOpen(c.name)}>
                        <span className="h-main">
                          <span className="h-title">
                            <span className={`dot ${last ? (last.ok ? "on" : "hot") : "off"}`} role="img" aria-label={last ? (last.ok ? "Last delivery ok" : "Last delivery failed") : "No delivery yet"} />
                            <b>{c.name}</b>
                            <span className="tag host">{KIND_LABEL[c.kind]}</span>
                          </span>
                          <Sub parts={[
                            REACH_TEXT[c.default],
                            LEVEL_TEXT[c.level],
                            last ? (last.ok ? `Last ok ${timeText(last.at)}` : <span className="hot">Failed {timeText(last.at)} · {errorText(last.error)}</span>) : "No delivery yet",
                          ]} />
                        </span>
                        <span className="chev" aria-hidden="true"><ChevronRightIcon /></span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <ul className="a-list">
            <li className="a-item">
              <div className="h-row">
                <button type="button" className="row-toggle" data-row-id="sources" onClick={onSources}>
                  <span className="h-main">
                    <span className="h-title"><b>Sources</b></span>
                    <Sub parts={[`${sources.length} source${sources.length === 1 ? "" : "s"}`, changed > 0 && `${changed} with their own settings`]} />
                  </span>
                  <span className="chev" aria-hidden="true"><ChevronRightIcon /></span>
                </button>
              </div>
            </li>
          </ul>
          <div><button type="button" className="btn" data-row-id="add-channel" onClick={onAdd}>Add a channel</button></div>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- One channel (B2)

/** What each kind needs. The add page and the settings block both read this. */
interface KindInfo {
  blurb: string;
  /** Why this kind cannot be added on a machine that does not list it. */
  needs?: string;
  field?: { key: "chatId" | "url"; label: string; edit: string; placeholder?: string };
  secret?: { label: string; required: boolean };
}
const KIND_INFO: Record<ChannelKind, KindInfo> = {
  desktop: { blurb: "Banners on this Mac", needs: "Needs macOS" },
  telegram: { blurb: "Bot token and chat ID", field: { key: "chatId", label: "Chat ID", edit: "Edit chat ID" }, secret: { label: "Bot token", required: true } },
  webhook: { blurb: "Posts JSON to an address", field: { key: "url", label: "Address", edit: "Edit address", placeholder: "https://" }, secret: { label: "Bearer token (optional)", required: false } },
};

/** The message when a field fails its check, or null. The server checks again. */
function fieldError(kind: ChannelKind, value: string): string | null {
  if (kind === "telegram" && !value.trim()) return "Enter the chat ID.";
  if (kind === "webhook" && !/^https?:\/\/\S+$/.test(value.trim())) return "Use an http:// or https:// address.";
  return null;
}

function Seg<T extends string>({ label, value, options, disabled, onChange }: {
  label: string;
  value: T;
  options: Record<T, string>;
  disabled?: boolean;
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <span id={id}>{label}</span>
      <div className="seg" role="radiogroup" aria-labelledby={id}>
        {(Object.keys(options) as T[]).map((k) => (
          <label key={k}>
            <input type="radio" name={id} checked={value === k} disabled={disabled} onChange={() => onChange(k)} /> {options[k]}
          </label>
        ))}
      </div>
    </div>
  );
}

export function ChannelDetail({ d, sel, onBack }: { d: HubData; sel: ChanSel; onBack: () => void }) {
  const host = hostOf(d, sel);
  const name = sel.name!;
  const machine = (d.view?.machines ?? []).find((m) => m.name === host);
  const offline = machine?.state !== "online";
  const { view, sources, error, reload } = useChannelData(host);
  const ch = view?.channels.find((c) => c.name === name);
  const testBtn = useRef<HTMLButtonElement>(null);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<ChannelResult | null>(null);
  const [save, setSave] = useState<{ state: "saving" | "saved" | "error"; text?: string } | null>(null);
  const [pend, setPend] = useState<{ default?: ChannelReach; level?: ChannelLevel }>({});
  const [editing, setEditing] = useState<"secret" | "field" | "drop" | null>(null);
  const [picking, setPicking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dropErr, setDropErr] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);

  useEffect(() => {
    if (sel.test && ch) testBtn.current?.focus();
  }, [sel.test, !!ch]);
  // "Saved" is a confirmation, not a state: it clears after 3 s.
  useEffect(() => {
    if (save?.state !== "saved") return;
    const t = setTimeout(() => setSave(null), 3000);
    return () => clearTimeout(t);
  }, [save]);

  if (error) return <Failed retry={() => void reload()}>Could not load channels: {error}</Failed>;
  if (!view || !sources) return <Loading label="Loading channels" />;
  if (!ch) return <p className="empty">That channel no longer exists.</p>;

  const info = KIND_INFO[ch.kind];
  const saving = save?.state === "saving";
  const edit = (e: typeof editing) => { setSave(null); setDropErr(null); setEditing(e); };
  const shown = { default: pend.default ?? ch.default, level: pend.level ?? ch.level };
  const put = async (body: Omit<Parameters<typeof api.hubPutChannel>[2], "kind">) => {
    await api.hubPutChannel(host, name, { kind: ch.kind, ...body });
    await reload();
  };
  const saveSends = async (p: { default?: ChannelReach; level?: ChannelLevel }) => {
    setPend(p);
    setSave({ state: "saving" });
    try {
      await put(p);
      setSave({ state: "saved" });
    } catch (e) {
      setSave({ state: "error", text: String(e) });
    } finally {
      setPend({});
    }
  };
  const sendTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.hubTestChannel(host, name));
      await reload();
    } catch (e) {
      setTest({ at: new Date().toISOString(), ok: false, error: String(e) });
      await reload();
    } finally {
      setTesting(false);
    }
  };
  const remove = async () => {
    try {
      await api.hubDeleteChannel(host, name);
      onBack();
    } catch (e) {
      setErr(String(e));
    }
  };

  // The exceptions against the default: "off" ones when it is every source, "on" ones when it is only the listed.
  const mode = shown.default === "all" ? "off" : "on";
  const listed = sources.filter((s) => s.exceptions[name] === mode);
  const stored = ch.storedFor;
  const deliveries = [...(d.notes[hostKey(host)] ?? []), ...(host === null ? d.copies : [])].filter((n) => n.delivered[name] !== undefined).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(-10).reverse();
  const noBanner = ch.kind === "desktop" && test?.ok;

  return (
    <>
      <div className="h-title">
        <span className="tag host">{KIND_LABEL[ch.kind]}</span><span className="dim">on {host ?? "this Mac"}</span>
      </div>
      {offline && <p className="dim hint">This machine is offline. Reconnect it to change its channels.</p>}

      <section className="sec" aria-labelledby="ch-test">
        <h2 id="ch-test" className="group-h">Test</h2>
        <div className="sp">
          <button ref={testBtn} type="button" className="btn" disabled={testing || offline || saving} onClick={() => void sendTest()}>{testing ? "Sending…" : "Send test"}</button>
          {ch.lastTest && !test && <span className="dim">Last test: <span className={ch.lastTest.ok ? "ok-text" : "hot-text"}>{resultText(ch.lastTest)}</span></span>}
        </div>
        {test && (test.ok
          ? <p className="result ok" role="status">Delivered at {timeText(test.at)}</p>
          : <p className="result bad" role="alert">Failed: {errorText(test.error)}</p>)}
        {noBanner && <p className="dim hint">No banner? Allow Lydra in System Settings, Notifications.</p>}
      </section>

      <section className="sec" aria-labelledby="ch-sends">
        <h2 id="ch-sends" className="group-h">Sends</h2>
        <div className="tile form">
          <Seg label="From" value={shown.default} options={REACH_TEXT} disabled={offline || saving} onChange={(v) => void saveSends({ default: v })} />
          <Seg label="Level" value={shown.level} options={LEVEL_TEXT} disabled={offline || saving} onChange={(v) => void saveSends({ level: v })} />
          {save?.state === "saving" && <p className="dim hint" role="status">Saving…</p>}
          {save?.state === "saved" && <p className="result ok fade-in" role="status">Saved</p>}
          {save?.state === "error" && <p className="result bad" role="alert">{save.text}</p>}
        </div>
      </section>

      <section className="sec" aria-labelledby="ch-exc">
        <h2 id="ch-exc" className="group-h">{mode === "off" ? "Off for" : "On for"} ({listed.length})</h2>
        {listed.length > 0 && <ExceptionList listed={listed} channel={name} mode={mode} host={host} disabled={offline || saving} reload={reload} />}
        {listed.length === 0 && <p className="empty">{mode === "off" ? "Every source sends here." : "No source sends here yet."}</p>}
        {picking ? (
          <SourcePicker sources={sources.filter((s) => s.exceptions[name] !== mode)} channel={name} mode={mode} host={host}
            reload={reload} onDone={() => { setPicking(false); void reload(); }} />
        ) : (
          <div><button type="button" className="btn" disabled={offline || saving} onClick={() => setPicking(true)}>{mode === "off" ? "Turn off for sources…" : "Add sources…"}</button></div>
        )}
      </section>

      {(info.field || info.secret) && (
        <section className="sec" aria-labelledby="ch-set">
          <h2 id="ch-set" className="group-h">Settings</h2>
          <div className="tile form">
            <dl className="kv">
              {info.field && <><dt>{info.field.label}</dt><dd className="mono">{ch[info.field.key] ?? ""}</dd></>}
              {info.secret && (
                <>
                  <dt>{info.secret.label.replace(" (optional)", "")}</dt>
                  <dd className={!ch.secret && info.secret.required ? "hot-text" : ""}>{ch.secret ? "Saved · never shown" : "Not saved"}</dd>
                </>
              )}
            </dl>
            {editing === "secret" && <SecretForm kind={ch.kind} onCancel={() => setEditing(null)} onSave={async (v) => { await put({ secret: v }); setEditing(null); }} />}
            {editing === "field" && <FieldForm kind={ch.kind} value={ch[info.field!.key] ?? ""} onCancel={() => setEditing(null)} onSave={async (v) => { await put({ [info.field!.key]: v }); setEditing(null); }} />}
            {editing === "drop" && (
              <div className="remove asking">
                <p className="note">Remove the token? Requests go out without it.</p>
                <div className="actions">
                  <button type="button" className="btn" data-cancel="confirm" disabled={dropping} onClick={() => edit(null)}>Cancel</button>
                  <button type="button" className="btn danger" disabled={dropping} onClick={() => {
                    setDropping(true);
                    setDropErr(null);
                    void put({ secret: "" }).then(() => setEditing(null), (e) => setDropErr(String(e))).finally(() => setDropping(false));
                  }}>{dropping ? "Removing…" : "Remove token"}</button>
                </div>
                {dropErr && <p className="result bad" role="alert">{dropErr}</p>}
              </div>
            )}
            {editing === null && (
              <div className="acts">
                {info.secret && <button type="button" className="btn" disabled={offline} onClick={() => edit("secret")}>{ch.secret ? "Replace" : "Add"} {info.secret.label.replace(" (optional)", "").toLowerCase()}</button>}
                {info.field && <button type="button" className="btn" disabled={offline} onClick={() => edit("field")}>{info.field.edit}</button>}
                {info.secret && !info.secret.required && ch.secret && <button type="button" className="btn" disabled={offline} onClick={() => edit("drop")}>Remove token</button>}
              </div>
            )}
          </div>
        </section>
      )}

      <section className="sec" aria-labelledby="ch-recent">
        <h2 id="ch-recent" className="group-h">Recent deliveries</h2>
        {deliveries.length === 0 ? <p className="empty">Nothing sent here yet.</p> : (
          <ul className="a-list">
            {deliveries.map((n) => {
              const v = n.delivered[name];
              return (
                <li key={n.id} className="a-item">
                  <div className="h-row">
                    <div className="h-main">
                      <div className="h-title"><b className="mono">{n.rule ?? n.source}</b><span className="t">{timeText(n.ts)}</span></div>
                      <Sub parts={[<span className={v === "ok" ? "ok" : v.startsWith("error:") ? "hot" : ""}>{outcomeText(v)}</span>, v.startsWith("skipped:level") && skipReason(v), (n.level ?? "info").replace(/^./, (c) => c.toUpperCase())]} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div>
        {confirm ? (
          <div className="remove asking">
            <p className="note">
              Remove {name}? Notifications stop going there.
              {stored.length > 0 && ` ${stored.length} source${stored.length === 1 ? " has" : "s have"} settings for it and lose them:`}
            </p>
            {stored.length > 0 && (
              <p className="refs mono">
                {stored.slice(0, 5).map((x, i) => <span key={x}>{i > 0 && ", "}<Dotted id={x} /></span>)}
                {stored.length > 5 && <span className="dim"> and {stored.length - 5} more</span>}
              </p>
            )}
            <div className="actions">
              <button type="button" className="btn" data-cancel="confirm" onClick={() => setConfirm(false)}>Cancel</button>
              <button type="button" className="btn danger" onClick={() => void remove()}>Remove channel</button>
            </div>
          </div>
        ) : (
          <button type="button" className="btn danger" disabled={offline || saving} onClick={() => setConfirm(true)}>Remove</button>
        )}
        {err && <p className="result bad" role="alert">{err}</p>}
      </div>
    </>
  );
}

const EXC_PREVIEW = 5;
const EXC_FILTER_ABOVE = 8;

/** Escape clears a filter before it goes back. */
function clearOnEscape(e: React.KeyboardEvent, value: string, set: (v: string) => void) {
  if (e.key !== "Escape" || !value) return;
  e.preventDefault();
  set("");
}

/** The exception rows: the first few, then all of them on request. A filter shows from 9 rows up. */
function ExceptionList({ listed, channel, mode, host, disabled, reload }: {
  listed: HubSource[];
  channel: string;
  mode: "on" | "off";
  host: string | null;
  disabled: boolean;
  reload: () => Promise<void>;
}) {
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const hit = listed.filter((s) => s.source.includes(needle));
  const vis = all || needle ? hit : hit.slice(0, EXC_PREVIEW);
  return (
    <>
      {listed.length > EXC_FILTER_ABOVE && (
        <label className="field"><input type="text" placeholder="Filter sources" aria-label="Filter sources" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => clearOnEscape(e, q, setQ)} /></label>
      )}
      <ul className="a-list">
        {vis.map((s) => <ExceptionRow key={s.source} s={s} channel={channel} mode={mode} host={host} disabled={disabled} reload={reload} />)}
      </ul>
      {hit.length === 0 && <p className="empty">No source matches {q.trim()}.</p>}
      {!needle && listed.length > EXC_PREVIEW && (
        <div><button type="button" className="lnk" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${listed.length}`}</button></div>
      )}
    </>
  );
}

function ExceptionRow({ s, channel, mode, host, disabled, reload }: {
  s: HubSource;
  channel: string;
  mode: "on" | "off";
  host: string | null;
  disabled: boolean;
  reload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const undo = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.hubSetSource(host, s.source, channel, "default");
      await reload();
    } catch (e) {
      setErr(String(e));
      setBusy(false);
    }
  };
  return (
    <li className="a-item">
      <div className="sw-row">
        <div className="h-main"><b className="mono">{s.source}</b></div>
        <button type="button" className="btn" disabled={busy || disabled} onClick={() => void undo()}>{mode === "off" ? "Turn back on" : "Turn off"}</button>
      </div>
      {err && <p className="result bad row-err" role="alert">{err}</p>}
    </li>
  );
}

/** Checkboxes for known sources, plus one input for a source that has not sent yet. Applies the page's mode to each pick. */
function SourcePicker({ sources, channel, mode, host, reload, onDone }: {
  sources: HubSource[];
  channel: string;
  mode: "on" | "off";
  host: string | null;
  reload: () => Promise<void>;
  onDone: () => void;
}) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const root = useDirty<HTMLDivElement>(picked.size > 0 || extra.trim() !== "");
  const x = extra.trim().toLowerCase();
  const extraBad = x !== "" && !validSource(x);
  const all = new Set([...picked, ...(x && !extraBad ? [x] : [])]);
  const shown = sources.filter((s) => s.source.includes(q.trim().toLowerCase()));
  const { ref: listRef, more, measure } = useScrollCue<HTMLDivElement>([q, sources.length]);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const apply = async () => {
    setBusy(true);
    setErr(null);
    const failed: [string, string][] = [];
    for (const s of all) {
      try {
        await api.hubSetSource(host, s, channel, mode);
      } catch (e) {
        failed.push([s, String(e)]);
      }
    }
    if (failed.length === 0) return onDone();
    // Keep only the failed picks, so a retry sends only those.
    await reload();
    const bad = new Set(failed.map(([s]) => s));
    setPicked(new Set([...picked].filter((s) => bad.has(s))));
    if (!bad.has(x)) setExtra("");
    setErr(["Not saved:", ...failed.map(([s, m]) => `${s}: ${m}`), ...(failed.length < all.size ? ["The other changes are saved."] : [])].join("\n"));
    setBusy(false);
  };
  return (
    <div ref={root} className="tile pick">
      <label className="field"><input type="text" placeholder="Filter sources" aria-label="Filter sources" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => clearOnEscape(e, q, setQ)} /></label>
      <div className="pick-list" data-more={more > 0 || undefined} ref={listRef} onScroll={measure}>
        {shown.map((s) => (
          <label key={s.source} className="ck"><input type="checkbox" checked={picked.has(s.source)} disabled={busy} onChange={() => toggle(s.source)} /> <span className="mono">{s.source}</span></label>
        ))}
        {shown.length === 0 && <p className="empty">{sources.length === 0 ? "No other sources have sent yet." : "No source matches."}</p>}
      </div>
      <MoreCue n={more} />
      <label className="field">Source not listed?
        <input type="text" className="mono" aria-invalid={extraBad} aria-describedby={extraBad ? "extra-err" : undefined} placeholder="agent.name" value={extra} onChange={(e) => setExtra(e.target.value)} />
      </label>
      {extraBad && <p id="extra-err" className="result bad" role="alert">Use a to z, 0 to 9, dot, dash or underscore.</p>}
      {err && <p className="result bad lines" role="alert">{err}</p>}
      <div className="acts end">
        <button type="button" className="btn" data-cancel="form" disabled={busy} onClick={onDone}>Cancel</button>
        <button type="button" className="btn primary" disabled={busy || all.size === 0} onClick={() => void apply()}>
          {busy ? "Saving…" : all.size === 0 ? "Pick sources" : `Turn ${mode} for ${all.size}`}
        </button>
      </div>
    </div>
  );
}

function SecretForm({ kind, onCancel, onSave }: { kind: ChannelKind; onCancel: () => void; onSave: (v: string) => Promise<void> }) {
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDirty(v !== "");
  const label = KIND_INFO[kind].secret!.label.replace(" (optional)", "");
  return (
    <form ref={form} className="form"onSubmit={(e) => {
      e.preventDefault();
      setBusy(true);
      setErr(null);
      onSave(v.trim()).catch((x) => { setErr(String(x)); setBusy(false); });
    }}>
      <label className="field">New {label.toLowerCase()}<input className="mono" type="password" autoComplete="off" autoFocus aria-invalid={!!err} aria-describedby={err ? "secret-err" : undefined} value={v} onChange={(e) => setV(e.target.value)} /></label>
      <p className="dim hint">The machine stores it in secrets.json and never shows it again.</p>
      {err && <p id="secret-err" className="result bad" role="alert">{err}</p>}
      <div className="acts end">
        <button type="button" className="btn" data-cancel="form" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy || !v.trim()}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

function FieldForm({ kind, value, onCancel, onSave }: { kind: ChannelKind; value: string; onCancel: () => void; onSave: (v: string) => Promise<void> }) {
  const [v, setV] = useState(value);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDirty(v !== value);
  const f = KIND_INFO[kind].field!;
  return (
    <form ref={form} className="form"onSubmit={(e) => {
      e.preventDefault();
      const bad = fieldError(kind, v);
      if (bad) return setErr(bad);
      setBusy(true);
      setErr(null);
      onSave(v.trim()).catch((x) => { setErr(String(x)); setBusy(false); });
    }}>
      <label className="field">{f.label}<input className="mono" autoFocus aria-invalid={!!err} aria-describedby={err ? "field-err" : undefined} value={v} placeholder={f.placeholder} onChange={(e) => setV(e.target.value)} /></label>
      {err && <p id="field-err" className="result bad" role="alert">{err}</p>}
      <div className="acts end">
        <button type="button" className="btn" data-cancel="form" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- Add a channel (B6)

/** The kinds in the order the page lists them. A kind this machine cannot send, or a second desktop, is shown disabled. */
const KIND_ORDER: ChannelKind[] = ["telegram", "webhook", "desktop"];
const DEFAULT_NAME: Record<ChannelKind, string> = { telegram: "phone", webhook: "webhook", desktop: "desktop" };

export function AddChannel({ d, sel, onCancel, onCreated }: { d: HubData; sel: ChanSel; onCancel: () => void; onCreated: (name: string) => void }) {
  const host = hostOf(d, sel);
  const { view, error, reload } = useChannelData(host);
  const [kind, setKind] = useState<ChannelKind | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [field, setField] = useState("");
  const [reach, setReach] = useState<ChannelReach>("all");
  const [level, setLevel] = useState<ChannelLevel>("all");
  const [busy, setBusy] = useState(false);
  type Fail = { id: "name" | "secret" | "field" | "form"; text: string };
  const [fails, setFails] = useState<Fail[]>([]);
  const form = useDirty(kind !== null || name !== null || secret !== "" || field !== "" || reach !== "all" || level !== "all");
  if (error) return <Failed retry={() => void reload()}>Could not load channels: {error}</Failed>;
  if (!view) return <Loading label="Loading channels" />;
  const bad = (id: "name" | "secret" | "field") => ({ "aria-invalid": fails.some((f) => f.id === id), "aria-describedby": fails.some((f) => f.id === id) ? `add-err-${id}` : undefined });
  const msg = (id: "name" | "secret" | "field" | "form") => fails.filter((f) => f.id === id).map((f) => <p key={id} id={`add-err-${id}`} className="result bad" role="alert">{f.text}</p>);

  const names = view.channels.map((c) => c.name);
  const why = (k: ChannelKind) =>
    !view.kinds.includes(k) ? KIND_INFO[k].needs ?? "Not available on this machine" : k === "desktop" && view.channels.some((c) => c.kind === "desktop") ? "Already added" : null;
  const k: ChannelKind | null = kind ?? KIND_ORDER.find((x) => !why(x)) ?? null;
  const info = k ? KIND_INFO[k] : null;
  // Until the owner types a name, it follows the kind and stays unique among the channels.
  const base = k ? DEFAULT_NAME[k] : "channel";
  const free = [base, ...Array.from({ length: 99 }, (_, i) => `${base}-${i + 2}`)].find((x) => !names.includes(x)) ?? base;
  const nameText = name ?? free;
  const submit = async () => {
    const n = nameText.trim().toLowerCase();
    if (!k || !info) return;
    // Every bad field at once, in the order the form shows them: name, field, secret.
    const found: Fail[] = [];
    if (!/^[a-z0-9._-]{1,40}$/.test(n)) found.push({ id: "name", text: "Use a to z, 0 to 9, dot, dash or underscore, up to 40 characters." });
    else if (names.includes(n)) found.push({ id: "name", text: `A channel named ${n} already exists.` });
    const fe = info.field ? fieldError(k, field) : null;
    if (fe) found.push({ id: "field", text: fe });
    if (info.secret?.required && !secret.trim()) found.push({ id: "secret", text: `Enter the ${info.secret.label.toLowerCase()}.` });
    if (found.length) return setFails(found);
    setBusy(true);
    setFails([]);
    try {
      await api.hubPutChannel(host, n, {
        kind: k, default: reach, level,
        ...(info.field ? { [info.field.key]: field.trim() } : {}),
        ...(secret.trim() ? { secret: secret.trim() } : {}),
      });
      onCreated(n);
    } catch (e) {
      setFails([{ id: "form", text: String(e) }]);
      setBusy(false);
    }
  };
  return (
    <form ref={form} className="tile form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div className="field" role="radiogroup" aria-labelledby="kind-l">
        <span id="kind-l">Kind</span>
        {KIND_ORDER.map((x) => {
          const off = why(x);
          return (
            <label key={x} className={`opt${off ? " dis" : ""}`}>
              <input type="radio" name="kind" checked={k === x} disabled={!!off} onChange={() => { setKind(x); setSecret(""); setField(""); setFails([]); }} />
              <span className="h-main"><b>{KIND_LABEL[x]}</b><span className="dim">{off ?? KIND_INFO[x].blurb}</span></span>
            </label>
          );
        })}
      </div>
      {!k || !info ? <p className="empty">This machine cannot send any new kind of channel.</p> : (
        <>
          <label className="field">Name<input {...bad("name")} value={nameText} onChange={(e) => setName(e.target.value)} /></label>
          {msg("name")}
          {info.field && <label className="field">{info.field.label}<input className="mono" {...bad("field")} value={field} placeholder={info.field.placeholder} onChange={(e) => setField(e.target.value)} /></label>}
          {info.field && msg("field")}
          {info.secret && <label className="field">{info.secret.label}<input className="mono" type="password" {...bad("secret")} value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></label>}
          {info.secret && msg("secret")}
          <Seg label="From" value={reach} options={REACH_TEXT} onChange={setReach} />
          <Seg label="Level" value={level} options={LEVEL_TEXT} onChange={setLevel} />
          {info.secret && <p className="dim hint">The token is stored on the machine in secrets.json and never shown again.</p>}
        </>
      )}
      {msg("form")}
      <div className="acts end">
        <button type="button" className="btn" data-cancel="form" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy || !k}>{busy ? "Saving…" : "Add channel"}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- Sources (B3)

export function SourcesPage({ d, sel, onAdd }: { d: HubData; sel: ChanSel; onAdd: () => void }) {
  const host = hostOf(d, sel);
  const online = (d.view?.machines ?? []).find((m) => m.name === host)?.state === "online";
  const { view, sources, error, reload } = useChannelData(host);
  const [q, setQ] = useState(sel.filter);
  // Arriving from a notification opens that source's switches.
  const [open, setOpen] = useState<string | null>(sel.filter || null);
  const pinned = useRef<{ source: string; changed: boolean } | null>(null);
  if (error) return <Failed retry={() => void reload()}>Could not load channels: {error}</Failed>;
  if (!view || !sources) return <Loading label="Loading channels" />;
  const needle = q.trim().toLowerCase();
  const hit = sources.filter((s) => s.source.includes(needle));
  // The open source stays in the group it was in when opened, so a save that changes its exceptions
  // does not move it to the other list: a move remounts the row and loses its open picker and error.
  const hasEx = (s: HubSource) => Object.keys(s.exceptions).length > 0;
  const openSrc = sources.find((s) => s.source === open);
  if (!openSrc) pinned.current = null;
  else if (pinned.current?.source !== open) pinned.current = { source: open!, changed: hasEx(openSrc) };
  const inChanged = (s: HubSource) => (pinned.current?.source === s.source ? pinned.current.changed : hasEx(s));
  const changed = hit.filter(inChanged);
  const rest = hit.filter((s) => !inChanged(s));
  const rows = (list: HubSource[]) => (
    <ul className="a-list">
      {list.map((s) => <SourceRow key={s.source} s={s} host={host} open={open === s.source} online={online} onAdd={onAdd} onToggle={() => setOpen(open === s.source ? null : s.source)} reload={reload} />)}
    </ul>
  );
  return (
    <>
      <label className="field"><input type="text" placeholder="Filter sources" aria-label="Filter sources" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => clearOnEscape(e, q, setQ)} /></label>
      {hit.length === 0 && <p className="empty">{needle ? `No source matches ${q.trim()}.` : "No sources yet. A source shows here after its first notification."}</p>}
      {changed.length > 0 && <section aria-labelledby="src-changed"><h2 id="src-changed" className="group-h">Changed ({changed.length})</h2>{rows(changed)}</section>}
      {rest.length > 0 && <section aria-labelledby="src-all"><h2 id="src-all" className="group-h">All sources ({rest.length})</h2>{rows(rest)}</section>}
    </>
  );
}

function SourceRow({ s, host, open, online, onAdd, onToggle, reload }: { s: HubSource; host: string | null; open: boolean; online: boolean; onAdd: () => void; onToggle: () => void; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const sends = s.channels.filter((c) => c.sends).map((c) => c.name);
  const changed = Object.keys(s.exceptions).length > 0;
  const historyOnly = s.channels.length > 0 && sends.length === 0;
  const noJob = s.source.startsWith("job.") && !s.source.includes("@") && !s.job;
  const clear = async () => {
    setBusy(true);
    setErr(null);
    try {
      // Stored exceptions can be inactive (a default changed), so reset every channel, not only the active ones.
      for (const c of s.channels.map((x) => x.name)) await api.hubSetSource(host, s.source, c, "default");
      await reload();
    } catch (e) {
      setErr(String(e));
      setBusy(false);
    }
  };
  if (noJob)
    return (
      <li className="a-item">
        <div className="h-row">
          <div className="h-main">
            <div className="h-title"><b className="mono">{s.source}</b><span className="tag off">No job</span></div>
            <Sub parts={["No job with this name"]} />
          </div>
          {s.orphan && !asking && <button type="button" className="btn danger" disabled={busy} onClick={() => setAsking(true)}>Remove settings</button>}
        </div>
        {s.orphan && asking && (
          <div className="remove asking">
            <p className="note">Remove the channel settings for <Dotted id={s.source} />? The job is gone, so nothing uses them.</p>
            <div className="actions">
              <button type="button" className="btn" data-cancel="confirm" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
              <button type="button" className="btn danger" disabled={busy} onClick={() => void clear()}>{busy ? "Removing…" : "Remove settings"}</button>
            </div>
          </div>
        )}
        {err && <p className="result bad row-err" role="alert">{err}</p>}
      </li>
    );
  return (
    <li className="a-item" data-open={open || undefined}>
      <div className="h-row">
        <button type="button" className="row-toggle" aria-expanded={open} onClick={onToggle}>
          <span className="h-main">
            <span className="h-title">
              <b className="mono">{s.source}</b>
              {changed && <span className="tag host">Changed</span>}
              {historyOnly && <span className="tag warn">History only</span>}
            </span>
            {!open && !historyOnly && <Sub parts={[s.channels.length > 0 ? summaryOf(s.channels).text : "No channels yet"]} />}
          </span>
          <span className="chev" aria-hidden="true"><ChevronRightIcon /></span>
        </button>
      </div>
      {open && <div className="detail"><NotifyBlock s={s} host={host} scope="source" readOnly={!online} reload={reload} onAdd={onAdd} /></div>}
    </li>
  );
}
