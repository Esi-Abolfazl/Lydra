// One channel: what is wrong and its fix, what was delivered, what it sends, its setup and Remove.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { claimText, hostKey, hostLabel, timeText, versionText } from "../hub";
import { latest } from "../needsYou";
import type { ChannelKind, ChannelLevel, ChannelReach, ChannelState, HubNote, HubSource, Machine } from "../types";
import { channelsOf, opKey, sourcesOf, type HubData } from "../useHub";
import { LEVEL_TEXT, MoreCue, REACH_TEXT, errorText, failOf, outcomeText, skipReason, useScrollCue, validSource } from "./ChannelParts";
import { isDirty, useDirty } from "./Discard";
import { Dotted } from "./Channels";
import { PlaceLink } from "./Facts";
import { ChevronRightIcon, CircleXIcon } from "./icons";
import { Pane } from "./TwoPane";
import { useStill } from "./useSettled";
import { holdsFocus, Loading, useMounted, useShown } from "./Views";

/** What each kind needs. The add form and the setup block both read this. */
export interface KindInfo {
  blurb: string;
  /** Why this kind cannot be added on a machine that does not list it. */
  needs?: string;
  field?: { key: "chatId" | "url"; label: string; edit: string; placeholder?: string };
  secret?: { label: string; required: boolean };
}
export const KIND_INFO: Record<ChannelKind, KindInfo> = {
  desktop: { blurb: "Banners on this Mac", needs: "Needs macOS" },
  telegram: { blurb: "Bot token and chat ID", field: { key: "chatId", label: "Chat ID", edit: "Edit chat ID" }, secret: { label: "Bot token", required: true } },
  webhook: { blurb: "Posts JSON to an address", field: { key: "url", label: "Address", edit: "Edit address", placeholder: "https://" }, secret: { label: "Bearer token", required: false } },
};

/** The message when a field fails its check, or null. The server checks again. */
export function fieldError(kind: ChannelKind, value: string): string | null {
  if (kind === "telegram" && !value.trim()) return "Enter the chat ID.";
  if (kind === "webhook" && !/^https?:\/\/\S+$/.test(value.trim())) return "Use an http:// or https:// address.";
  return null;
}

export function Seg<T extends string>({ label, value, options, disabled, onChange }: {
  label: string;
  value: T;
  options: Record<T, string>;
  disabled?: boolean;
  onChange: (v: T, from: HTMLInputElement) => void;
}) {
  return (
    <fieldset className="field radios">
      <legend>{label}</legend>
      {(Object.keys(options) as T[]).map((k) => (
        <label key={k} className="ck">
          <input type="radio" name={label} checked={value === k} disabled={disabled} onChange={(e) => onChange(k, e.target)} /> {options[k]}
        </label>
      ))}
    </fieldset>
  );
}

/** A button in the list: a press meant for the row that stood here before is ignored. */
function RowButton({ label, about, off, busy, onPress }: { label: string; about: string; off?: boolean; busy?: boolean; onPress: () => void }) {
  const [ref, settled] = useStill();
  return (
    <button ref={ref} type="button" className="btn fact-btn" aria-label={`${label}, ${about}`} disabled={off} aria-disabled={busy || undefined}
      onClick={(e) => {
        if (busy || !settled(e)) return;
        // The row leaves with the press: a key press keeps its place, on the next row or what follows the list.
        if (e.detail === 0) {
          const section = e.currentTarget.closest("section");
          const all = Array.from(section?.querySelectorAll<HTMLElement>(".box .btn") ?? []);
          const at = all.indexOf(e.currentTarget);
          (all[at + 1] ?? all[at - 1] ?? section?.querySelector<HTMLElement>("[data-opener]"))?.focus();
        }
        onPress();
      }}>{label}</button>
  );
}

/** Why nothing on this machine can be changed now, or null. */
export function blockText(m: Machine): string | null {
  const host = hostLabel(m.name);
  return m.state === "checking" ? `Checking ${host}…`
    : m.state === "offline" ? `${host} is offline. Reconnect it to change its channels.`
    : m.state === "mismatch" ? `${versionText(m)} Its channels are read only.`
    : m.state !== "online" ? `${host} can't be reached, so its channels are read only.`
    : !m.owner ? `Changing channels on ${host} needs its owner token. Add the machine again with it.` : null;
}

export interface ChannelProps {
  d: HubData;
  host: string | null;
  name: string;
  /** This channel was just added here; "lost" when the machine did not answer the add. */
  added: "added" | "lost" | null;
  /** Something here is open that a fold must not hide. */
  onEngaged: () => void;
  /** `here`: whether these details still show, for where a failure goes. */
  onRemove: (host: string | null, name: string, here: { readonly current: boolean }) => void;
  onSource: (host: string | null, source: string) => void;
  /** Opens a notification by its list key. */
  onNote: (key: string) => void;
  /** Runs `then` now, or after the discard question when a form here is changed. */
  leave: (then: () => void) => void;
  say: (text: string) => void;
}

/** It takes the focus that the channel's form held. */
function Gone() {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (!at || at === document.body || at.closest(".pane-details, dialog")) ref.current?.focus();
  }, []);
  return <p ref={ref} className="dim" role="status" tabIndex={-1}>This channel no longer exists.</p>;
}

/** A token or field form, or the source picker with the state it sets each pick to. `busy`: which button saves. */
type FormKind = { what: "secret" | "field"; filled: boolean; changed: boolean; busy?: "save" | "test"; error?: string } | { what: "picker"; mode: "on" | "off" };
/** The one open form. A save closes only the number it was started from. */
type Form = (FormKind & { n: number }) | null;

const RECENT = 5;
const RECENT_MAX = 10;

export default function ChannelDetails(p: ChannelProps) {
  const { d, host, name } = p;
  const k = hostKey(host);
  const m: Machine | undefined = d.view?.machines.find((x) => x.name === host);
  const c = channelsOf(d, k)?.find((x) => x.name === name);
  const removing = d.ops[opKey("remove", host, name)];
  if (!m) return null;
  if (!c) {
    // Its own removal is about to move on.
    if (removing && !removing.error) return null;
    return (
      <Pane arm="">
        {d.channels[k] ? <Gone /> : <Loading label="Loading channels" />}
      </Pane>
    );
  }
  return <Channel {...p} m={m} c={c} />;
}

function Channel({ d, host, name, added, onEngaged, onRemove, onSource, onNote, leave, say, m, c }: ChannelProps & { m: Machine; c: ChannelState }) {
  const k = hostKey(host);
  const info = KIND_INFO[c.kind];
  const mounted = useMounted();
  const onScreen = useShown();
  const root = useRef<HTMLDivElement>(null);
  /** The one open form. What is typed stays in its input: no state or attribute holds a token or an address. */
  const [form, setForm] = useState<Form>(null);
  const input = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState<"remove" | "drop" | null>(null);
  const [all, setAll] = useState(false);
  const submitting = useRef(false);
  const formN = useRef(0);
  const typed = form && form.what !== "picker" ? form : null;

  const op = (what: "from" | "level" | "test" | "drop" | "remove") => d.ops[opKey(what, host, name)];
  const testing = !!op("test")?.busy;
  const removing = !!op("remove")?.busy;
  const dropping = !!op("drop")?.busy;
  const r = latest(c);
  const bad = !!r && !r.ok;
  const tested = !!r && r.at === c.lastTest?.at;
  const block = blockText(m);
  const off = !!block;

  /**
   * The address or chat ID, read for this page only, and again when its form opens.
   * `saved`: what this page wrote, shown until a read answers.
   */
  const [own, setOwn] = useState<{ value?: string; loading?: boolean; failed?: boolean; saved?: boolean } | null>(null);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (!info.field || off) return;
    let here = true;
    // A retry keeps "could not be read" until it answers, so a field being typed into stays usable.
    setOwn((o) => (o?.saved || o?.failed ? o : { value: o?.value, loading: true }));
    d.io.setup(host, name).then(
      (v) => { if (here) setOwn({ value: v[info.field!.key] ?? "" }); },
      () => { if (here) setOwn((o) => (o?.saved ? { ...o, failed: true } : { failed: true })); },
    );
    return () => { here = false; };
  }, [rev, off]);
  // A failed read is tried again after the next good read of the channels.
  useEffect(() => {
    if (own?.failed) setRev((n) => n + 1);
  }, [d.channels[k]]);
  const unread = !!own?.failed && !own.saved;
  const reading = !own || !!own.loading;
  // The field opens with what is saved, also when that is read after it opened.
  useLayoutEffect(() => {
    const el = input.current;
    if (typed?.what !== "field" || typed.changed || !el || reading) return;
    el.value = own?.value ?? "";
    setForm((f) => f && f.what === "field" ? { ...f, filled: !!el.value.trim() } : f);
  }, [typed?.what, own?.value, reading]);

  const [done, setDone] = useState("");
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(""), 3000);
    return () => clearTimeout(t);
  }, [done]);

  const result = op("test")?.test;
  useEffect(() => {
    if (result?.ok) say(`Test delivered at ${timeText(result.at)}`);
  }, [result?.at]);

  // What closed a form or a question gets the focus back; after "Save and send test" the test button does.
  const opener = useRef<HTMLElement | null>(null);
  const focusNext = useRef<"opener" | "test" | null>(null);
  useLayoutEffect(() => {
    const to = focusNext.current;
    focusNext.current = null;
    const at = document.activeElement;
    if (!to || !(holdsFocus(root.current) || at?.closest(".pane-details"))) return;
    const was = opener.current;
    const el = to === "test" ? root.current?.querySelector<HTMLElement>("[data-send-test]")
      : was?.isConnected ? was : root.current?.querySelector<HTMLElement>(`[data-opener="${was?.dataset.opener}"]`);
    (el ?? root.current?.querySelector<HTMLElement>(".pane-scroll"))?.focus();
  });
  const close = () => {
    focusNext.current = "opener";
    setForm(null);
    setConfirm(null);
  };
  const sources = sourcesOf(d, k);
  const mode = c.default === "all" ? "off" : "on";
  const formNow = form?.n;
  const picker = usePicker({
    d, host, channel: name, mode: form?.what === "picker" ? form.mode : null, now: mode, sources: sources ?? [], off,
    onDone: () => {
      focusNext.current = "opener";
      setForm((f) => (f?.n === formNow ? null : f));
    },
    onCancel: close,
  });
  // While something saves, nothing else opens: its end would close what opened meanwhile.
  const saving = !!typed?.busy || picker.busy || dropping || removing;
  const changed = form?.what === "picker" ? picker.changed : !!form?.changed;
  const dirty = useDirty<HTMLDivElement>(changed && !saving);
  /** Opens a form or a question in place of what is open, which asks first when it is changed. */
  const open = (el: HTMLElement, next: FormKind | null, ask: "remove" | "drop" | null = null) => {
    if (saving) return;
    leave(() => {
      opener.current = el;
      onEngaged();
      setConfirm(ask);
      setForm(next && { ...next, n: ++formN.current });
      // Read again: it may have been changed elsewhere since the page opened.
      if (next?.what === "field") {
        setOwn((o) => (o?.saved ? o : { value: o?.value, loading: true }));
        setRev((n) => n + 1);
      }
    });
  };
  const openForm = (what: "secret" | "field", el: HTMLElement) => {
    if (form?.what === what) return input.current?.focus();
    open(el, { what, filled: false, changed: false });
  };

  const send = () => {
    if (!testing && !off) void d.io.test(host, name, false, onScreen);
  };
  const save = async (test: boolean) => {
    const el = input.current;
    if (!typed || typed.busy || !el || submitting.current || off || (typed.what === "field" && reading)) return;
    const value = el.value.trim();
    const wrong = typed.what === "field" ? fieldError(c.kind, value) : value ? null : `Enter the ${info.secret!.label.toLowerCase()}.`;
    if (wrong) return setForm({ ...typed, error: wrong });
    const n = typed.n;
    const done = () => {
      focusNext.current = test ? "test" : "opener";
      setForm((f) => (f?.n === n ? null : f));
    };
    // Nothing to write: what was read may be newer than what another window holds.
    if (typed.what === "field" && own?.value === value) {
      done();
      if (test) await d.io.test(host, name, false, onScreen);
      return;
    }
    submitting.current = true;
    setForm({ ...typed, busy: test ? "test" : "save", error: undefined });
    try {
      await d.io.put(host, name, { kind: c.kind, [typed.what === "secret" ? "secret" : info.field!.key]: value }, "save", onScreen);
    } catch (e) {
      // Away from here, the line under the list says it.
      if (mounted.current) setForm((f) => f && f.n === n && f.what !== "picker" ? { ...f, busy: undefined, error: String(e) } : f);
      return;
    } finally {
      submitting.current = false;
    }
    if (mounted.current) {
      done();
      // With a test to follow, its result is the one line.
      if (!test) setDone(typed.what === "secret" ? "Token saved." : "Saved.");
      if (typed.what === "field") {
        setOwn({ value, saved: true });
        setRev((r) => r + 1);
      }
    }
    if (test) await d.io.test(host, name, typed.what === "secret", onScreen);
  };

  const failed = bad ? failOf(r.error, c.kind) : null;
  const fix = failed?.fix === "secret" && info.secret ? { what: "secret" as const, label: `${c.secret ? "Replace" : "Add"} ${info.secret.label.toLowerCase()}` }
    : failed?.fix === "field" && info.field ? { what: "field" as const, label: info.field.edit } : null;
  const btn = (key: string, label: string, cls: string, onClick: (el: HTMLElement) => void, more?: Record<string, unknown>) => (
    <button key={key} type="button" className={`btn ${cls}`} disabled={off} onClick={(e) => { if (e.detail <= 1) onClick(e.currentTarget); }} {...more}>{label}</button>
  );
  const testButton = (cls: string) => (
    <button key="test" type="button" className={`btn ${cls}`} data-send-test disabled={off} aria-disabled={testing || undefined} data-busy={testing || undefined} onClick={send}>{testing ? "Sending…" : "Send test"}</button>
  );
  const fixButton = (cls: string) => fix && btn(`fix-${fix.what}`, fix.label, cls, (el) => openForm(fix.what, el), { "data-opener": fix.what, "aria-disabled": saving || undefined });
  const formId = `setup-${k}-${name}`;
  const word = info.field?.key === "url" ? "address" : "chat ID";
  const empty = !typed?.filled;
  const waits = !!typed?.busy || empty || (typed?.what === "field" && reading);
  const actions: ReactNode = confirm ? (
    <>
      <button key="cancel" type="button" className="btn aside" data-cancel="confirm" autoFocus aria-disabled={removing || dropping || undefined} onClick={(e) => { if (e.detail <= 1 && !removing && !dropping) close(); }}>Cancel</button>
      {confirm === "remove"
        ? btn("remove", removing ? "Removing…" : "Remove channel", "danger", () => { if (!removing) onRemove(host, name, onScreen); }, { "aria-disabled": removing || undefined, "data-busy": removing || undefined })
        : btn("drop", dropping ? "Removing…" : "Remove token", "danger", () => {
            if (dropping) return;
            void d.io.put(host, name, { kind: c.kind, secret: "" }, "drop", onScreen).then(() => {
              if (!mounted.current) return;
              close();
              setDone("Token removed.");
            }, () => {});
          }, { "aria-disabled": dropping || undefined, "data-busy": dropping || undefined })}
    </>
  ) : picker.action ? picker.action : typed ? (
    <>
      <button key="cancel" type="button" className="btn aside" data-cancel="form" aria-disabled={!!typed.busy || undefined} onClick={(e) => { if (e.detail <= 1 && !typed.busy) close(); }}>Cancel</button>
      {/* aria-disabled: a disabled button would drop the focus. */}
      <button key="save-test" type="submit" form={formId} className="btn primary" disabled={off} aria-disabled={waits || undefined} data-busy={typed.busy === "test" || undefined}>{typed.busy === "test" ? "Saving…" : "Save and send test"}</button>
    </>
  ) : failed?.hint ? (
    <>
      {testButton("primary")}
      {fixButton("aside")}
    </>
  ) : fix ? (
    <>
      {fixButton("primary")}
      {testButton("aside")}
    </>
  ) : testButton("primary");

  const afterToken = op("test")?.afterToken;
  const failedAfter = afterToken && (result && !result.ok ? errorText(result.error, c.kind) : op("test")?.error);
  const note = [
    confirm === "remove" && (
      <div key="ask" role="group" aria-label="Remove channel">
        <p>Remove {claimText(name)}? Notifications stop going there.{c.storedFor.length > 0 && ` ${c.storedFor.length} source${c.storedFor.length === 1 ? " has" : "s have"} settings for it and lose${c.storedFor.length === 1 ? "s" : ""} them:`}</p>
        {c.storedFor.length > 0 && (
          <p className="refs mono">
            {c.storedFor.slice(0, 5).map((x, i) => <span key={x}>{i > 0 && ", "}<Dotted id={x} /></span>)}
            {c.storedFor.length > 5 && <span className="dim"> and {c.storedFor.length - 5} more</span>}
          </p>
        )}
      </div>
    ),
    confirm === "drop" && <p key="drop">Remove the token? Requests go out without it.</p>,
    ...picker.note,
    op("remove")?.error && <p key="re" className="hot-text" role="alert">Could not remove {claimText(name)}: {op("remove")!.error}</p>,
    op("drop")?.error && <p key="de" className="hot-text" role="alert">Could not remove the token of {claimText(name)}: {op("drop")!.error}</p>,
    !afterToken && op("test")?.error && <p key="te" className="hot-text" role="alert">Could not send the test to {claimText(name)}: {op("test")!.error}</p>,
    failedAfter && <p key="tf" className="hot-text" role="alert">Token saved. The test failed: {failedAfter}</p>,
    added && !r && !testing && <p key="added" className="result ok">{added === "lost" ? `The machine did not answer, but ${claimText(name)} is there.` : `${claimText(name)} added.`} Send a test to check it.</p>,
  ].filter(Boolean);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(true);
  };
  const typing = (e: { target: HTMLInputElement }) => {
    const value = e.target.value;
    const start = typed?.what === "field" ? own?.value ?? "" : "";
    setForm((f) => f && f.what !== "picker" ? { ...f, filled: !!value.trim(), changed: value !== start, error: undefined } : f);
  };

  const notes = [...(d.notes[k] ?? []), ...(host === null ? d.copies : [])].filter((n) => n.delivered[name] !== undefined).sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, RECENT_MAX);
  const listed = sources?.filter((s) => s.exceptions[name] === mode) ?? [];

  return (
    <div ref={(el) => { root.current = el; dirty.current = el; }} className="pane-form">
      <Pane arm={`${k}/${name}/${confirm}/${form?.what}/${testing}/${fix?.label}/${off}`} note={note.length ? <>{note}</> : undefined} action={actions}>
        <div className="details">
          <div className="chan-status">
            {block && <p className="warn-text">{block}</p>}
            {bad ? (
              <div role={result && !result.ok ? "alert" : undefined} className={testing ? "old" : undefined}>
                <p className="chan-bad hot-text"><CircleXIcon /><b>{failed!.text}</b></p>
                <p className="dim">{tested ? "Test" : "Delivery"} failed {timeText(r.at)}</p>
              </div>
            ) : (
              <p className={testing ? "old" : undefined}>{!r ? "No delivery yet. Send a test to check it." : tested ? `Test delivered at ${timeText(r.at)}` : `Delivered ${timeText(r.at)}`}</p>
            )}
            {failed?.hint && <p>{failed.hint}</p>}
            {testing && <p className="dim" role="status">Sending…</p>}
            {!bad && tested && c.kind === "desktop" && <p className="dim">No banner? Allow Lydra in System Settings, Notifications.</p>}
          </div>

          {typed && (
            <form id={formId} className="form" onSubmit={submit} noValidate>
              {/* Uncontrolled: a controlled input would copy what is typed into the DOM's value attribute. */}
              {typed.what === "secret" ? (
                <label key="secret" className="field">New {info.secret!.label.toLowerCase()}
                  <input ref={input} type="password" className="mono" autoComplete="off" autoFocus readOnly={!!typed.busy} aria-invalid={!!typed.error} aria-describedby={typed.error ? "setup-err" : "setup-hint"} onChange={typing} />
                </label>
              ) : (
                <label key="field" className="field">{info.field!.label}
                  <input ref={input} className="mono" autoComplete="off" autoFocus readOnly={!!typed.busy || reading} aria-busy={reading || undefined} placeholder={reading ? "Loading…" : info.field!.placeholder} aria-invalid={!!typed.error} aria-describedby={typed.error ? "setup-err" : unread ? "setup-hint" : undefined} onChange={typing} />
                </label>
              )}
              {typed.what === "secret" && <p id="setup-hint" className="dim hint">The machine keeps the token. Lydra never shows it again.</p>}
              {typed.what === "field" && unread && <p id="setup-hint" className="dim hint">The saved {word} could not be read. What you enter replaces it.</p>}
              {typed.error && <p id="setup-err" className="result bad" role="alert">{typed.error}</p>}
              <button type="button" className="btn" disabled={off} aria-disabled={waits || undefined} data-busy={typed.busy === "save" || undefined} onClick={(e) => { if (e.detail <= 1 && !waits) void save(false); }}>{typed.busy === "save" ? "Saving…" : "Save without a test"}</button>
            </form>
          )}

          <Recent notes={notes} d={d} k={k} name={name} kind={c.kind} all={all} onAll={() => setAll(!all)} onNote={onNote} />

          <section aria-label="What it sends">
            <h3>What it sends</h3>
            <Seg<ChannelReach> label="Sources"value={c.default} options={REACH_TEXT} disabled={off}
              // It changes what an open picker would do, so that form closes first.
              onChange={(v, el) => {
                if (saving) return;
                // After the discard question the focus goes back to the radio.
                const asked = isDirty();
                leave(() => {
                  if (asked) { opener.current = el; focusNext.current = "opener"; }
                  setForm(null);
                  void d.io.put(host, name, { kind: c.kind, default: v }, "from", onScreen, v).catch(() => {});
                });
              }} />
            <label className="field level">Which messages
              <select value={c.level} disabled={off} onChange={(e) => { const v = e.target.value as ChannelLevel; void d.io.put(host, name, { kind: c.kind, level: v }, "level", onScreen, v).catch(() => {}); }}>
                {(Object.keys(LEVEL_TEXT) as ChannelLevel[]).map((v) => <option key={v} value={v}>{LEVEL_TEXT[v]}</option>)}
              </select>
            </label>
            <Saving ops={[op("from"), op("level")]} />
          </section>

          {sources ? (
            <Exceptions d={d} host={host} channel={name} mode={mode} listed={listed} off={off} reported={form?.what === "picker" ? picker.failed : undefined} here={onScreen} onSource={onSource}>
              {form?.what === "picker" ? picker.body : (
                <button type="button" className="btn" data-opener="picker" disabled={off} aria-disabled={saving || undefined} onClick={(e) => { if (saving) return; picker.reset(); open(e.currentTarget, { what: "picker", mode }); }}>{mode === "off" ? "Turn off for sources…" : "Add sources…"}</button>
              )}
            </Exceptions>
          ) : d.sourceErrors[k] ? (
            <section><p className="error">Could not read sources: {d.sourceErrors[k]}</p><button type="button" className="btn" onClick={() => void d.io.readSources(host)}>Try again</button></section>
          ) : <p className="empty">Loading…</p>}

          {(info.field || info.secret) && (
            <section aria-label="Setup">
              <h3>Setup</h3>
              <div className="box facts">
                {info.field && (
                  <div className="fact">
                    <span className="fact-name">{info.field.label}</span>
                    <span className="fact-value"><span className="mono">{claimText(own?.value ?? "")}</span>
                      <button type="button" className="btn fact-btn" data-opener="field" aria-label={info.field.edit} disabled={off} aria-disabled={saving || undefined} onClick={(e) => openForm("field", e.currentTarget)}>Edit</button>
                    </span>
                  </div>
                )}
                {info.secret && (
                  <div className="fact">
                    <span className="fact-name">{info.secret.label}</span>
                    <span className="fact-value"><span className={!c.secret && info.secret.required ? "hot-text" : ""}>{c.secret ? "Saved, never shown" : "Not saved"}</span>
                      <button type="button" className="btn fact-btn" data-opener="secret" aria-label={`${c.secret ? "Replace" : "Add"} ${info.secret.label.toLowerCase()}`} disabled={off} aria-disabled={saving || undefined} onClick={(e) => openForm("secret", e.currentTarget)}>{c.secret ? "Replace" : "Add"}</button>
                    </span>
                  </div>
                )}
              </div>
              {unread && (
                <>
                  <p className="result bad" role="alert">Could not read the {word}.</p>
                  <button type="button" className="btn" disabled={off} onClick={() => {
                    // This button leaves: Edit takes the focus.
                    root.current?.querySelector<HTMLElement>('[data-opener="field"]')?.focus();
                    setOwn({ loading: true });
                    setRev((n) => n + 1);
                  }}>Try again</button>
                </>
              )}
              {/* The note under it already says so when the test after a save fails. */}
              <p className="result ok setup-said" role="status">{failedAfter ? "" : done}</p>
              {info.secret && !info.secret.required && c.secret && <button type="button" className="btn" data-opener="drop" disabled={off} aria-disabled={saving || undefined} onClick={(e) => open(e.currentTarget, null, "drop")}>Remove token…</button>}
            </section>
          )}

          <section className="apart" aria-label="Remove">
            <button type="button" className="btn danger" data-opener="remove" disabled={off} aria-disabled={saving || undefined} onClick={(e) => open(e.currentTarget, null, "remove")}>Remove channel…</button>
          </section>
        </div>
      </Pane>
    </div>
  );
}

function Saving({ ops }: { ops: (HubData["ops"][string] | undefined)[] }) {
  const error = ops.find((o) => o?.error)?.error;
  if (ops.some((o) => o?.busy)) return <p className="dim hint" role="status">Saving…</p>;
  if (error) return <p className="result bad" role="alert">Could not save: {error}</p>;
  return ops.some((o) => o) ? <p className="result ok fade-in" role="status">Saved</p> : null;
}

function Recent({ notes, d, k, name, kind, all, onAll, onNote }: { notes: HubNote[]; d: HubData; k: string; name: string; kind: ChannelKind; all: boolean; onAll: () => void; onNote: (key: string) => void }) {
  return (
    <section aria-label="Recent deliveries">
      <h3>Recent deliveries</h3>
      {notes.length === 0 ? <p className="empty">Nothing sent here yet.</p> : (
        <div className="box recent">
          {(all ? notes : notes.slice(0, RECENT)).map((n) => {
            const v = n.delivered[name];
            // A copy this Mac sent for another machine is listed under that machine.
            const [host, id] = n.via ? [n.via.host, n.via.id] : [k, n.id];
            const there = d.notes[host]?.some((x) => x.id === id);
            const text = (
              <>
                <span className="lrow-main">
                  <span className="job-top"><b className="mono"><Dotted id={n.rule ?? n.source} /></b><span className="job-next">{timeText(n.ts)}</span></span>
                  <span className={`lrow-sub${v.startsWith("error:") ? " hot-text" : ""}`}>{outcomeText(v, kind)}{v.startsWith("skipped:level") && ` · ${skipReason(v)}`}</span>
                </span>
                {there && <ChevronRightIcon />}
              </>
            );
            return there
              ? <button key={n.id} type="button" className="lrow" onClick={() => onNote(`${host}/${id}`)}>{text}</button>
              : <div key={n.id} className="lrow">{text}</div>;
          })}
        </div>
      )}
      {notes.length > RECENT && <button type="button" className="show-in" aria-expanded={all} onClick={onAll}>{all ? "Show less" : `Show all ${notes.length}`}</button>}
    </section>
  );
}

const EXC_PREVIEW = 5;
const EXC_FILTER_ABOVE = 8;

/** The sources that differ from the channel's default: "off" ones when it is every source, "on" ones when it is only the picked. */
function Exceptions({ d, host, channel, mode, listed, off, reported, here, onSource, children }: {
  d: HubData;
  host: string | null;
  channel: string;
  mode: "on" | "off";
  listed: HubSource[];
  off: boolean;
  /** Sources whose failure the open picker already says. */
  reported?: ReadonlySet<string>;
  here: { readonly current: boolean };
  onSource: (host: string | null, source: string) => void;
  children: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const hit = listed.filter((s) => s.source.includes(needle));
  const vis = all || needle ? hit : hit.slice(0, EXC_PREVIEW);
  // A switch that failed keeps its row (the value returned); one that just left says why under the list.
  const errors = Object.entries(d.ops).filter(([id, o]) => o.error && id.startsWith(`src/${hostKey(host)}/`) && id.endsWith(`/${channel}`));
  const title = `${mode === "off" ? "Off for" : "On for"}${listed.length ? ` ${listed.length} source${listed.length === 1 ? "" : "s"}` : " sources"}`;
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      {listed.length > EXC_FILTER_ABOVE && (
        <label className="field"><input type="search" placeholder="Filter sources" aria-label="Filter these sources" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape" && q) { e.preventDefault(); setQ(""); } }} /></label>
      )}
      {vis.length > 0 && (
        <div className="box facts">
          {vis.map((s) => (
            <div key={s.source} className="fact">
              <PlaceLink className="mono" onClick={() => onSource(host, s.source)}><span><Dotted id={s.source} /></span></PlaceLink>
              <RowButton label={mode === "off" ? "Turn back on" : "Turn off"} about={claimText(s.source)} off={off}
                onPress={() => void d.io.setSource(host, s.source, channel, mode === "off" ? "on" : "off", here).catch(() => {})} />
            </div>
          ))}
        </div>
      )}
      {listed.length === 0 && <p className="empty">{mode === "off" ? "Every source sends here." : "No source sends here yet."}</p>}
      {listed.length > 0 && hit.length === 0 && <p className="empty">No source matches “{q.trim()}”.</p>}
      {errors.filter(([id]) => !reported?.has(id.split("/")[2])).map(([id, o]) => <p key={id} className="result bad" role="alert">Could not change {claimText(id.split("/")[2])}: {o.error}</p>)}
      {!needle && listed.length > EXC_PREVIEW && <button type="button" className="show-in" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : `Show all ${listed.length}`}</button>}
      {children}
    </section>
  );
}

/**
 * Checkboxes for known sources, plus one input for a source that has not sent yet. `mode` is what each pick is set to,
 * fixed when the picker opened; `now` is what the channel's default asks for today. Its buttons stand in the pinned bar.
 */
function usePicker({ d, host, channel, mode, now, sources, off, onDone, onCancel }: {
  d: HubData;
  host: string | null;
  channel: string;
  /** Null while the picker is closed. */
  mode: "on" | "off" | null;
  now: "on" | "off";
  sources: HubSource[];
  off: boolean;
  /** A save worked. */
  onDone: () => void;
  onCancel: () => void;
}) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mounted = useMounted();
  const onScreen = useShown();
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(new Set());
  const root = useRef<HTMLDivElement>(null);
  const offered = mode ? sources.filter((s) => s.exceptions[channel] !== mode) : [];
  // The list stays as it was at the press: a saved pick does not leave under the pointer.
  const frozen = useRef(offered);
  if (!busy) frozen.current = offered;
  const x = extra.trim().toLowerCase();
  const extraBad = x !== "" && !validSource(x);
  const all = new Set([...picked, ...(x && !extraBad ? [x] : [])]);
  const shown = frozen.current.filter((s) => s.source.includes(q.trim().toLowerCase()));
  const { ref: listRef, more, measure } = useScrollCue<HTMLDivElement>([mode, q, sources.length]);
  // It opens at the top of the pane, so the list is in sight above the bar.
  useEffect(() => {
    if (mode) root.current?.scrollIntoView?.({ block: "start" });
  }, [mode]);
  const stale = !!mode && mode !== now;
  const reset = () => {
    setQ("");
    setPicked(new Set());
    setExtra("");
    setBusy(false);
    setErr(null);
    setFailedIds(new Set());
  };
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const none = off || stale || all.size === 0 || extraBad;
  const apply = async () => {
    if (!mode || busy || none) return;
    setBusy(true);
    setErr(null);
    const failed: [string, string][] = [];
    for (const s of all) {
      try {
        await d.io.setSource(host, s, channel, mode, onScreen);
      } catch (e) {
        failed.push([s, String(e)]);
      }
    }
    if (!mounted.current) return;
    setBusy(false);
    if (failed.length === 0) return onDone();
    // Keep only the failed picks, so a retry sends only those.
    const bad = new Set(failed.map(([s]) => s));
    setFailedIds(bad);
    setPicked(new Set([...picked].filter((s) => bad.has(s))));
    if (!bad.has(x)) setExtra("");
    setErr(["Not saved:", ...failed.map(([s, m]) => `${s}: ${m}`), ...(failed.length < all.size ? ["The other changes are saved."] : [])].join("\n"));
  };

  const body = mode && (
    <div ref={root} className="pick">
      <label className="field"><input type="search" autoFocus placeholder="Filter sources" aria-label="Filter sources" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape" && q) { e.preventDefault(); setQ(""); } }} /></label>
      <div className="pick-list" data-more={more > 0 || undefined} ref={listRef} onScroll={measure}>
        {shown.map((s) => (
          <label key={s.source} className="ck"><input type="checkbox" checked={picked.has(s.source)} disabled={busy} onChange={() => toggle(s.source)} /> <span className="mono"><Dotted id={s.source} /></span></label>
        ))}
        {shown.length === 0 && <p className="empty">{frozen.current.length === 0 ? "No other sources have sent yet." : `No source matches “${q.trim()}”.`}</p>}
      </div>
      <MoreCue n={more} />
      <label className="field">Source not listed?
        <input type="text" className="mono" aria-invalid={extraBad} aria-describedby={extraBad ? "extra-err" : undefined} placeholder="agent.name" value={extra} readOnly={busy} onChange={(e) => setExtra(e.target.value)} />
      </label>
      {extraBad && <p id="extra-err" className="result bad" role="alert">Use a to z, 0 to 9, dot, dash or underscore.</p>}
    </div>
  );
  const action = mode && (
    <>
      <button key="cancel" type="button" className="btn aside" data-cancel="form" aria-disabled={busy || undefined} onClick={(e) => { if (e.detail <= 1 && !busy) onCancel(); }}>Cancel</button>
      <button key="apply" type="button" className="btn primary" aria-disabled={busy || none || undefined} data-busy={busy || undefined} onClick={() => void apply()}>
        {busy ? "Saving…" : all.size === 0 ? "Pick sources" : `Turn ${mode} for ${all.size}`}
      </button>
    </>
  );
  const note = mode ? [
    stale && <p key="stale" className="warn-text" role="alert">{now === "off" ? "This channel now takes every source." : "This channel now takes only the sources you turn on."} Cancel and pick again.</p>,
    err && <p key="pick" className="result bad lines" role="alert">{err}</p>,
  ] : [];
  return { body, action, note, reset, busy: !!mode && busy, changed: !!mode && (picked.size > 0 || extra.trim() !== ""), failed: failedIds };
}
