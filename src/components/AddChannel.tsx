// Add a channel: it takes the place of the details. The bot or bearer token lives in this form only.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { hostKey, hostLabel } from "../hub";
import type { ChannelKind, ChannelLevel, ChannelReach } from "../types";
import type { HubData } from "../useHub";
import { KIND_LABEL, LEVEL_TEXT, REACH_TEXT } from "./ChannelParts";
import { KIND_INFO, Seg, fieldError } from "./ChannelDetails";
import { NO_OWNER, usable } from "./Channels";
import { useDirty } from "./Discard";
import { Pane } from "./TwoPane";
import { Callout, Loading, useMounted, useShown } from "./Views";

/** The kinds in the order the form lists them. */
const KIND_ORDER: ChannelKind[] = ["telegram", "webhook", "desktop"];
const DEFAULT_NAME: Record<ChannelKind, string> = { telegram: "phone", webhook: "webhook", desktop: "desktop" };

type Fail = { id: "name" | "field" | "secret" | "form"; text: string };

export default function AddChannel({ d, start, onCancel, onDone, onOpenMachines }: {
  d: HubData;
  /** The machine it was opened for; undefined is the first one that can take a channel. */
  start: string | null | undefined;
  onCancel: () => void;
  /** `lost`: the machine did not answer, but the channel is there. */
  onDone: (host: string | null, name: string, lost: boolean) => void;
  onOpenMachines: () => void;
}) {
  const owners = (d.view?.machines ?? []).filter(usable);
  const [first] = useState(() => (start === undefined ? owners[0]?.name ?? null : start));
  const [host, setHost] = useState(first);
  const [kind, setKind] = useState<ChannelKind | null>(null);
  const [name, setName] = useState<string | null>(null);
  /** Each kind keeps its own inputs, hidden while another kind is picked. What is typed stays in them alone. */
  const inputs = useRef<Partial<Record<`${ChannelKind}-${"field" | "secret"}`, HTMLInputElement | null>>>({});
  const [typed, setTyped] = useState(false);
  const [reach, setReach] = useState<ChannelReach>("all");
  const [level, setLevel] = useState<ChannelLevel>("all");
  const [busy, setBusy] = useState(false);
  const [fails, setFails] = useState<Fail[]>([]);
  const submitting = useRef(false);
  /** The name sent last: with its answer lost, only the machine can tell whose channel has it. */
  const sent = useRef("");
  const mounted = useMounted();
  const onScreen = useShown();
  // Not while it is sent: leaving then loses nothing.
  const root = useDirty<HTMLDivElement>(!busy && (kind !== null || name !== null || typed || reach !== "all" || level !== "all" || host !== first));
  const none = owners.length === 0;
  const [noOwner] = useState(none);
  const k = hostKey(host);
  const m = d.view?.machines.find((x) => x.name === host);
  const offline = !m || !usable(m);
  const channels = d.channels[k];
  const kinds = d.kinds[k];
  useEffect(() => {
    if (!channels && !offline) void d.io.readSources(host);
  }, [host, offline]);
  // A failed check: the first bad field takes the focus. Typing, which clears a field's error, moves nothing.
  const [checks, setChecks] = useState(0);
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [checks]);
  // The first field, once the form has one.
  const ready = !!channels && !!kinds;
  useEffect(() => {
    if (ready) root.current?.querySelector<HTMLElement>("select, input:checked, input")?.focus();
  }, [ready]);

  const names = channels?.map((c) => c.name) ?? [];
  const why = (x: ChannelKind) =>
    !kinds?.includes(x) ? KIND_INFO[x].needs ?? "Not available on this machine" : x === "desktop" && channels?.some((c) => c.kind === "desktop") ? "Already added" : null;
  // A picked kind stays picked while the machine is offline or its channels are read.
  const picked: ChannelKind | null = kind ?? (ready ? KIND_ORDER.find((x) => !why(x)) ?? null : null);
  const info = picked ? KIND_INFO[picked] : null;
  // Until the owner types a name, it follows the kind and stays unique among the channels.
  const base = picked ? DEFAULT_NAME[picked] : "channel";
  const free = [base, ...Array.from({ length: 99 }, (_, i) => `${base}-${i + 2}`)].find((x) => !names.includes(x)) ?? base;
  const nameText = name ?? free;
  const unfail = (id: Fail["id"]) => setFails((f) => (f.some((x) => x.id === id) ? f.filter((x) => x.id !== id) : f));
  const typing = (id: "field" | "secret") => () => {
    // The kind stays, so a machine that is still being read keeps the form.
    setKind(picked);
    setTyped(Object.values(inputs.current).some((el) => !!el?.value));
    unfail(id);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = nameText.trim().toLowerCase();
    if (!picked || !info || offline || !ready || submitting.current) return;
    const field = inputs.current[`${picked}-field`]?.value.trim() ?? "";
    const secret = inputs.current[`${picked}-secret`]?.value.trim() ?? "";
    // Every bad field at once, in the order the form shows them.
    const found: Fail[] = [];
    if (!/^[a-z0-9._-]{1,40}$/.test(n) || n === "." || n === "..") found.push({ id: "name", text: "Use a to z, 0 to 9, dot, dash or underscore, up to 40 characters." });
    else if (names.includes(n) && n !== sent.current) found.push({ id: "name", text: `A channel named ${n} already exists.` });
    const wrong = info.field ? fieldError(picked, field) : null;
    if (wrong) found.push({ id: "field", text: wrong });
    if (info.secret?.required && !secret) found.push({ id: "secret", text: `Enter the ${info.secret.label.toLowerCase()}.` });
    setFails(found);
    if (found.length) return setChecks((c) => c + 1);
    submitting.current = true;
    setBusy(true);
    // The name is the one that was sent: it must not move on when the channel shows up in the list.
    setName(n);
    sent.current = n;
    try {
      const lost = await d.io.put(host, n, {
        kind: picked, default: reach, level,
        ...(info.field ? { [info.field.key]: field } : {}),
        ...(secret ? { secret } : {}),
      }, "add", onScreen);
      onDone(host, n, lost === "lost");
    } catch (x) {
      // Away from the form, the line under the list says it.
      if (mounted.current) {
        setFails([{ id: "form", text: String(x) }]);
        setBusy(false);
      }
    } finally {
      submitting.current = false;
    }
  };

  const invalid = (id: Fail["id"]) => ({ "aria-invalid": fails.some((f) => f.id === id), "aria-describedby": fails.some((f) => f.id === id) ? `add-err-${id}` : undefined });
  const msg = (id: Fail["id"]) => fails.filter((f) => f.id === id).map((f) => <p key={id} id={`add-err-${id}`} className="result bad" role="alert">{f.text}</p>);
  // The machine list holds the one picked, even when it can no longer take a channel.
  const choices = m && !owners.some((x) => x.name === m.name) ? [...owners, m] : owners;
  const formId = "add-channel-form";

  if (noOwner) {
    return (
      <Pane arm="add" action={<button type="button" className="btn aside" data-cancel="form" onClick={onCancel}>Cancel</button>}>
        <Callout acts={<button type="button" className="btn" onClick={onOpenMachines}>Open Machines</button>}>{NO_OWNER}</Callout>
      </Pane>
    );
  }

  return (
    <div ref={root} className="pane-form">
      <Pane arm="add" note={msg("form").length ? <>{msg("form")}</> : undefined} action={(
        <>
          <button type="button" className="btn aside" data-cancel="form" aria-disabled={busy || undefined} onClick={() => { if (!busy) onCancel(); }}>Cancel</button>
          <button type="submit" form={formId} className="btn primary" disabled={offline || !picked} aria-disabled={busy || undefined} data-busy={busy || undefined}>{busy ? "Adding…" : "Add channel"}</button>
        </>
      )}>
        <form id={formId} className="form add-form" onSubmit={(e) => void submit(e)} noValidate>
          {offline && <p className="warn-text" role="status">{hostLabel(host)} {m?.state === "online" ? "has no owner token." : "is offline."} Your entries are kept.</p>}
          {choices.length > 1 && (
            <label className="field">Machine
              <select value={k} disabled={busy} onChange={(e) => { setHost(e.target.value === "." ? null : e.target.value); setFails([]); }}>
                {choices.map((x) => <option key={hostKey(x.name)} value={hostKey(x.name)}>{hostLabel(x.name)}</option>)}
              </select>
            </label>
          )}
          {!ready && !picked ? (offline ? null : d.channelErrors[k]
            ? <><p className="error" role="alert">Could not read channels: {d.channelErrors[k]}</p><button type="button" className="btn" onClick={() => void d.io.readSources(host)}>Try again</button></>
            : <Loading label="Loading channels" />) : (
            <>
              <fieldset className="field radios">
                <legend>Kind</legend>
                {KIND_ORDER.map((x) => {
                  const not = ready ? why(x) : null;
                  return (
                    <label key={x} className={`opt${not ? " dis" : ""}`}>
                      <input type="radio" name="kind" checked={picked === x} disabled={!!not || busy} onChange={() => { setKind(x); setFails([]); }} />
                      <span className="h-main"><b>{KIND_LABEL[x]}</b><span className="dim">{not ?? (x === "desktop" && host !== null ? `Banners on ${host}` : KIND_INFO[x].blurb)}</span></span>
                    </label>
                  );
                })}
              </fieldset>
              {!picked || !info ? <p className="empty">This machine can't send any new kind of channel.</p> : (
                <>
                  <label className="field">Name<input {...invalid("name")} readOnly={busy} autoComplete="off" value={nameText} onChange={(e) => { setName(e.target.value); unfail("name"); }} /></label>
                  {msg("name")}
                  {KIND_ORDER.map((x) => {
                    const each = KIND_INFO[x];
                    const bad = (id: Fail["id"]) => (x === picked ? invalid(id) : {});
                    return each.field && (
                      <div key={x} className="form" hidden={x !== picked}>
                        <label className="field">{each.field.label}<input className="mono" ref={(el) => { inputs.current[`${x}-field`] = el; }} {...bad("field")} readOnly={busy} autoComplete="off" placeholder={each.field.placeholder} onChange={typing("field")} /></label>
                        {x === picked && msg("field")}
                        {/* Uncontrolled: a controlled input would copy what is typed into the DOM's value attribute. */}
                        {each.secret && <label className="field">{each.secret.label}{!each.secret.required && " (optional)"}<input className="mono" type="password" ref={(el) => { inputs.current[`${x}-secret`] = el; }} {...bad("secret")} readOnly={busy} autoComplete="off" onChange={typing("secret")} /></label>}
                        {x === picked && msg("secret")}
                      </div>
                    );
                  })}
                  <Seg label="Sources" value={reach} options={REACH_TEXT} disabled={busy} onChange={setReach} />
                  <label className="field level">Which messages
                    <select value={level} disabled={busy} onChange={(e) => setLevel(e.target.value as ChannelLevel)}>
                      {(Object.keys(LEVEL_TEXT) as ChannelLevel[]).map((v) => <option key={v} value={v}>{LEVEL_TEXT[v]}</option>)}
                    </select>
                  </label>
                  {info.secret && <p className="dim hint">The machine keeps the token. Lydra never shows it again.</p>}
                </>
              )}
            </>
          )}
        </form>
      </Pane>
    </div>
  );
}
