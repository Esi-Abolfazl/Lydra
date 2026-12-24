// Add a machine, or add one again, in two steps in the details. Step 1 reads the certificate without sending the
// token. Step 2 compares the fingerprint pasted from the machine itself, so nobody compares hex strings by eye.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import * as api from "../api";
import { claimText, groupFp, hexOf, sameFp } from "../hub";
import type { Failure } from "../useHub";
import { useDirty } from "./Discard";
import { Pane } from "./TwoPane";
import { nudge } from "./motion";
import { useMounted, useShown } from "./Views";

const hostName = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

/** The machine that is added again: its name stays, and its saved entry until the new token works. */
export interface Again {
  name: string;
  url: string;
  fingerprint: string;
  /** Its certificate changed. */
  pin: boolean;
}

function Command({ run }: { run: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="copy-line">
      <span className="code">{run}</span>
      <button type="button" className="btn" aria-label={`Copy ${run}`} onClick={() => void navigator.clipboard.writeText(run).then(() => setCopied(true), () => setCopied(false))}>Copy</button>
      {copied !== null && <span className={`result ${copied ? "ok" : "bad"}`} role="status">{copied ? "Copied." : "Could not copy. Select the command."}</span>}
    </div>
  );
}

type Fail = { id: "name" | "url" | "token" | "form"; text: string };

export default function AddMachine({ names, again, tell, onCancel, onDone }: {
  names: string[];
  again?: Again;
  /** A failure that ends after the form is gone goes to the line under the list. */
  tell: (here: { readonly current: boolean }, f: Failure) => void;
  onCancel: () => void;
  onDone: (row: { name: string; url: string; fingerprint: string }) => void;
}) {
  const [name, setName] = useState(again?.name ?? "");
  const [url, setUrl] = useState(again?.url ?? "https://");
  /** The token stays in its input: no state or attribute holds it. */
  const token = useRef<HTMLInputElement>(null);
  const [hasToken, setHasToken] = useState(false);
  /** What step 1 read: the token only ever goes to this address, pinned to this certificate. */
  const [seen, setSeen] = useState<{ name: string; url: string; fp: string } | null>(null);
  const [pasted, setPasted] = useState("");
  const [left, setLeft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fails, setFails] = useState<Fail[]>([]);
  const submitting = useRef(false);
  const byPaste = useRef(false);
  const mounted = useMounted();
  const onScreen = useShown();
  const dirty = name !== (again?.name ?? "") || url !== (again?.url ?? "https://") || hasToken || !!seen;
  // Not while it is added: leaving then loses nothing. While Connect runs, the form and its token are still a draft.
  const root = useDirty<HTMLDivElement>(dirty && !(busy && !!seen));

  const full = !!seen && hexOf(pasted).length >= hexOf(seen.fp).length;
  const match = !!seen && sameFp(pasted, seen.fp);
  const fail = fails.find((f) => f.id === "form");

  // A failed check: the first bad field takes the focus. Typing, which clears a field's error, moves nothing.
  const [checks, setChecks] = useState(0);
  useLayoutEffect(() => {
    root.current?.querySelector<HTMLElement>('form:not([hidden]) [aria-invalid="true"]')?.focus();
  }, [checks]);
  const step = seen ? 2 : 1;
  useEffect(() => {
    // Added again, the name is locked: the token is the first thing to fill.
    root.current?.querySelector<HTMLElement>(step === 2 ? "textarea" : again ? 'input[type="password"]' : "input")?.focus();
  }, [step]);
  useEffect(() => {
    if (match && byPaste.current) root.current?.querySelector<HTMLElement>("[data-add]")?.focus();
    byPaste.current = false;
  }, [match]);

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    const n = name.trim().toLowerCase();
    const u = url.trim();
    const found: Fail[] = [];
    if (!again && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(n)) found.push({ id: "name", text: "Name: use a to z, 0 to 9 and -, at most 40 characters." });
    else if (!again && names.includes(n)) found.push({ id: "name", text: `A machine named ${n} already exists.` });
    if (!/^https:\/\/[^\s/]\S*$/.test(u)) found.push({ id: "url", text: "Use an https:// address." });
    if (!token.current!.value.trim()) found.push({ id: "token", text: "Paste the machine's token." });
    setFails(found);
    if (found.length) return setChecks((c) => c + 1);
    submitting.current = true;
    setBusy(true);
    try {
      const { fingerprint } = await api.hubProbeHost(u);
      if (mounted.current) {
        setSeen({ name: n, url: u, fp: fingerprint });
        nudge(1, ".pane-details");
        setPasted("");
        setLeft(false);
      }
    } catch (x) {
      if (mounted.current) setFails([{ id: "form", text: String(x) }]);
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const value = token.current!.value;
    if (!seen || !match || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFails([]);
    try {
      // Saved only after the machine took the token: a failure leaves an old entry as it was.
      await api.hubAddHost(seen.name, seen.url, value, seen.fp, !!again);
      onDone({ name: seen.name, url: seen.url, fingerprint: seen.fp });
    } catch (x) {
      const text = `${x} ${again ? `${seen.name} stays as it was.` : "Nothing was saved."}`;
      // The machine's name is not the failure's host: removing that machine must not drop this line.
      tell(onScreen, { what: "other", host: null, channel: `machine ${seen.name}`, text: `${seen.name}: could not add the machine. ${text}` });
      if (mounted.current) setFails([{ id: "form", text }]);
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const bad = (id: Fail["id"]) => ({ "aria-invalid": fails.some((f) => f.id === id), "aria-describedby": fails.some((f) => f.id === id) ? `machine-err-${id}` : undefined });
  const msg = (id: Fail["id"]) => fails.filter((f) => f.id === id).map((f) => <p key={id} id={`machine-err-${id}`} className="result bad" role="alert">{f.text}</p>);
  const unfail = (id: Fail["id"]) => setFails((f) => f.filter((x) => x.id !== id && x.id !== "form"));
  const mismatch = full && !match;
  const partial = !full && left && !!pasted.trim();
  /** The certificate read now is not the one saved for this name. */
  const changed = !!seen && !!again?.fingerprint && !sameFp(seen.fp, again.fingerprint);
  const warn = again && <p className="warn-text">The certificate of {again.name} changed. Only continue if you reinstalled it.</p>;
  const on = seen?.name ?? (name.trim().toLowerCase() || "the machine");

  const action = seen ? (
    <>
      <button key="back" type="button" className="btn aside" data-cancel="confirm" aria-disabled={busy || undefined} onClick={() => { if (!busy) { setSeen(null); setFails([]); nudge(-1, ".pane-details"); } }}>Back</button>
      <button key="add" type="submit" form="machine-step-2" className="btn primary" data-add disabled={!match} aria-disabled={busy || undefined} data-busy={busy || undefined}>{busy ? "Adding…" : "Add machine"}</button>
    </>
  ) : (
    <>
      <button key="cancel" type="button" className="btn aside" data-cancel="form" aria-disabled={busy || undefined} onClick={() => { if (!busy) onCancel(); }}>Cancel</button>
      <button key="connect" type="submit" form="machine-step-1" className="btn primary" aria-disabled={busy || undefined} data-busy={busy || undefined}>{busy ? "Connecting…" : "Connect"}</button>
    </>
  );

  return (
    <div ref={root} className="pane-form" data-name={again?.name}>
      <Pane arm={`add/${step}`} note={fail ? <p className="hot-text" role="alert">{fail.text}</p> : undefined} action={action}>
        {/* Hidden, not gone, in step 2: the token stays in its input. */}
        <form id="machine-step-1" className="form add-form" hidden={!!seen} onSubmit={(e) => void connect(e)} noValidate>
          <p className="dim step">Step 1 of 2</p>
          {again?.pin && warn}
          <label className="field">Name<input {...bad("name")} readOnly={!!again || busy} autoComplete="off" placeholder="nas" value={name} onChange={(e) => { setName(e.target.value); unfail("name"); }} /></label>
          {msg("name")}
          <label className="field">Address<input {...bad("url")} className="mono" readOnly={busy} autoComplete="off" placeholder="https://nas.local:7878" value={url} onChange={(e) => { setUrl(e.target.value); unfail("url"); }} /></label>
          {msg("url")}
          {/* Uncontrolled: a controlled input would copy what is typed into the DOM's value attribute. */}
          <label className="field">Token<input {...bad("token")} ref={token} className="mono" type="password" readOnly={busy} autoComplete="off" onChange={(e) => { setHasToken(!!e.target.value); unfail("token"); }} /></label>
          {msg("token")}
          <p className="dim hint">To approve its jobs and set its channels from here, run this on {on} and paste the owner token.</p>
          <Command run="docker exec lydrad cat /data/owner.token" />
          <p className="dim hint">To read and notify only, paste the agent token.</p>
          <Command run="docker exec lydrad lydra token show" />
          <p className="dim hint">Connect reads the machine's certificate. Nothing is sent or saved yet.</p>
        </form>
        {seen && (
          <form id="machine-step-2" className="form add-form" onSubmit={(e) => void add(e)} noValidate>
            <p className="dim step">Step 2 of 2 · {seen.name} · <span className="mono">{claimText(seen.url)}</span></p>
            {changed && warn}
            <p id="machine-fp-how">On {seen.name}, run this and paste what it prints.</p>
            <Command run="docker exec lydrad lydra token show --fingerprint" />
            {changed && <p>Trusted before: <span className="mono">{groupFp(again.fingerprint)}</span></p>}
            <label className="field">Fingerprint
              <textarea rows={3} className="mono" readOnly={busy} spellCheck={false} value={pasted} aria-invalid={mismatch || partial}
                aria-describedby={mismatch || partial ? "machine-fp-how machine-fp-err" : "machine-fp-how"}
                onPaste={() => { byPaste.current = true; }} onBlur={() => setLeft(true)}
                onChange={(e) => { setPasted(e.target.value); setLeft(false); setFails([]); }} />
            </label>
            {match && <p className="result ok" role="status">Fingerprints match.</p>}
            {mismatch && <p id="machine-fp-err" className="result bad" role="alert">This fingerprint does not match the machine at {claimText(hostName(seen.url))}. Nothing was saved.</p>}
            {partial && <p id="machine-fp-err" className="result bad" role="alert">This is not the whole fingerprint.</p>}
          </form>
        )}
      </Pane>
    </div>
  );
}
