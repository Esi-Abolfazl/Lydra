// The Machines place: every machine with its state, and one machine's problem, facts and Remove.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { claimText, groupFp, hostKey, hostLabel, machineLine, timeText, uptimeText, versionText } from "../hub";
import type { Machine } from "../types";
import type { HubData } from "../useHub";
import { Fact, PlaceLink } from "./Facts";
import { useHubFix } from "./HubViews";
import { useRowSlides } from "./motion";
import { ChevronRightIcon, CircleXIcon, WarnIcon } from "./icons";
import { Pane } from "./TwoPane";
import { useRoving } from "./useRoving";
import { Failed, holdsFocus, Loading, useMounted, useShown } from "./Views";

export const machineRowId = (host: string | null) => `machine/${hostKey(host)}`;

export function MachineList({ d, selected, onSelect, onShow, onRetry }: {
  d: HubData;
  selected: string | null;
  onSelect: (id: string) => void;
  onShow: (id: string, focus: boolean) => void;
  onRetry: () => void;
}) {
  const roving = useRoving<HTMLDivElement>();
  const ids = d.view?.machines.map((m) => machineRowId(m.name)) ?? [];
  useRowSlides(roving.ref, ids.join("\n"), !!d.view);
  // Only a first read: with rows on screen the footer says it.
  if (!d.view) return d.error ? <Failed retry={onRetry}>Could not read the machines: {d.error}</Failed> : <Loading label="Loading machines" />;
  return (
    <div ref={roving.ref} className="chan-list" onFocus={roving.onFocus} onKeyDown={roving.onKeyDown}>
      <ul className="note-list" role="list" aria-label="Machines">
        {d.view.machines.map((m) => {
          const id = machineRowId(m.name);
          const starting = m.name === null && m.state === "down" && d.view!.daemon === "starting";
          const line = starting ? { text: "Starting…", bad: undefined } : machineLine(m, d.seen[hostKey(m.name)]);
          // This Mac's stopped hub is the one "not running" that needs the owner.
          const bad = m.name === null && m.state === "down" && !starting ? "hot" : line.bad;
          return (
            <li key={id} className="chan-li" data-slide={id}>
              <button type="button" className="lrow chan" data-row data-row-id={id} tabIndex={-1} aria-current={selected === id || undefined}
                onFocus={() => onSelect(id)} onClick={(e) => onShow(id, e.detail === 0)}>
                <span className="lrow-main">
                  <b>{hostLabel(m.name)}</b>
                  {bad
                    ? <span className={`lrow-sub chan-bad ${bad}-text`}>{bad === "hot" ? <CircleXIcon /> : <WarnIcon />}<span>{claimText(line.text)}</span></span>
                    : <span className="lrow-sub">{line.text}</span>}
                  {m.state === "offline" && m.error && m.error !== "Could not reach the machine." && <span className="lrow-sub">{claimText(m.error)}</span>}
                </span>
                <span className="need-go" aria-hidden="true"><ChevronRightIcon /></span>
              </button>
            </li>
          );
        })}
      </ul>
      {!d.error && !d.view.hostsError && d.view.machines.length === 1 && <p className="empty">Add a home server that runs lydrad in Docker.</p>}
    </div>
  );
}

export type ShowPlace = "jobs" | "notifications" | "channels";

export function MachineDetails({ d, host, onRemove, onAgain, onShow, onRefresh }: {
  d: HubData;
  host: string | null;
  /** Resolves to why it failed, or null. `here`: whether these details still show, for where a failure goes. */
  onRemove: (name: string, here: { readonly current: boolean }) => Promise<string | null>;
  onAgain: (m: Machine, from: string) => void;
  onShow: (place: ShowPlace) => void;
  onRefresh: () => void;
}) {
  const mounted = useMounted();
  const onScreen = useShown();
  const root = useRef<HTMLDivElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const removing = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<{ ok: boolean; n: number } | null>(null);
  useEffect(() => {
    if (!copied?.ok) return;
    const t = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(t);
  }, [copied]);
  const fix = useHubFix(d, onRefresh);
  const opener = useRef(false);
  useLayoutEffect(() => {
    if (!opener.current || confirm) return;
    opener.current = false;
    if (holdsFocus(root.current)) root.current?.querySelector<HTMLElement>("[data-remove]")?.focus();
  });
  const m = d.view?.machines.find((x) => x.name === host);
  if (!m) return null;
  const name = hostLabel(host);
  const seen = d.seen[hostKey(host)];
  const read = m.state === "online" || m.state === "mismatch";

  const remove = async () => {
    if (removing.current || !m.name) return;
    removing.current = true;
    setBusy(true);
    setError(null);
    const why = await onRemove(m.name, onScreen);
    removing.current = false;
    if (why !== null && mounted.current) {
      setBusy(false);
      setError(why);
    }
  };
  const copy = () => {
    const done = (ok: boolean) => setCopied((c) => ({ ok, n: (c?.n ?? 0) + 1 }));
    navigator.clipboard.writeText(groupFp(m.fingerprint!)).then(() => done(true), () => done(false));
  };
  const again = (cls: string) => (
    <button type="button" className={`btn ${cls}`} data-again="fix" onClick={(e) => { if (e.detail <= 1) onAgain(m, '[data-again="fix"]'); }}>Add again…</button>
  );

  /** This Mac answers, and not as it should. It has no entry to add again. */
  const broken = m.name === null && (m.state === "refused" || m.state === "error" || m.state === "pin");

  const action = confirm ? (
    <>
      <button key="cancel" type="button" className="btn aside" data-cancel="confirm" autoFocus aria-disabled={busy || undefined} onClick={() => { if (!busy) { opener.current = true; setConfirm(false); setError(null); } }}>Cancel</button>
      <button key="remove" type="button" className="btn danger" aria-disabled={busy || undefined} data-busy={busy || undefined} onClick={(e) => { if (e.detail <= 1) void remove(); }}>{busy ? "Removing…" : "Remove machine"}</button>
    </>
  ) : broken ? <button type="button" className="btn" onClick={onRefresh}>Try again</button>
  : m.name === null ? (
    fix?.run && <button type="button" className={`btn${fix.hot ? "" : " primary"}`} aria-disabled={fix.busy || undefined} data-busy={fix.busy || undefined} onClick={fix.run}>{fix.label}</button>
  ) : m.state === "refused" ? again("primary")
    // Never the primary: the safe answer to a changed certificate is often to do nothing.
    : m.state === "pin" ? again("")
    : m.state === "error" ? <button type="button" className="btn" onClick={onRefresh}>Try again</button>
    : null;

  const note = [
    confirm && (
      <div key="ask" role="group" aria-label="Remove machine">
        <p>Remove {name} from Lydra? lydrad keeps running there.</p>
        <p>Lydra forgets its address, its token and which of its notifications you read. Its jobs, notifications and channels stay on {name}.</p>
      </div>
    ),
    confirm && error && <p key="error" className="hot-text" role="alert">Could not remove {name}: {error}</p>,
  ].filter(Boolean);

  const bad = (title: string, text: string, role?: "status") => (
    <div role={role}>
      <p className="chan-bad hot-text"><CircleXIcon /><b>{title}</b></p>
      <p>{text}</p>
    </div>
  );
  const status = m.name === null && fix ? (fix.starting ? <p className="warn-text" role="status">{fix.text}</p> : bad("The background hub isn't running", fix.text.replace("The background hub isn't running. ", "")))
    : broken ? <p className="chan-bad hot-text"><CircleXIcon /><span>Could not read this Mac: {claimText(m.error ?? "no reason was given")}</span></p>
    : m.state === "pin" ? bad("Certificate changed", `Lydra stopped talking to ${name}. If you did not reinstall it, do not trust it.`)
    : m.state === "refused" ? bad("Token rejected", `${name} no longer accepts it. Add it again with a new token.`)
    : m.state === "mismatch" ? <p className="chan-bad warn-text"><WarnIcon /><span>{versionText(m)} Its jobs are read only.</span></p>
    : m.state === "error" || m.state === "down" ? <p className="hot-text">Could not read this machine: {claimText(m.error ?? "no reason was given")}</p>
    : m.state === "offline" ? (
      <div>
        <p>{machineLine(m, seen).text}</p>
        {m.error && <p className="dim">{claimText(m.error)}</p>}
        <p className="dim">Check that {name} is on and lydrad runs there. Lydra tries again every 30 seconds.</p>
      </div>
    ) : m.state === "checking" ? <p className="dim" role="status">Checking…</p>
    : null;

  return (
    <div ref={root} className="pane-form">
      <Pane arm={`${hostKey(host)}/${m.state}/${confirm}/${fix?.label}`} note={note.length ? <>{note}</> : undefined} action={action || undefined}>
        <div className="details">
          {status && <div className="chan-status">{status}</div>}
          <div className="nb-acts">
            <span className="dim">Show</span>
            {([["jobs", "Jobs"], ["notifications", "Notifications"], ["channels", "Channels"]] as const).map(([p, label]) => (
              <PlaceLink key={p} onClick={() => onShow(p)}>{label}</PlaceLink>
            ))}
          </div>
          <div className="box facts">
            <Fact name="Address" mono={!!m.url}>{m.url ? claimText(m.url) : "Local socket"}</Fact>
            {m.fingerprint && (
              <div className="fact tall">
                <span className="fact-name">Fingerprint</span>
                <span className="fact-value"><span className="mono">{groupFp(m.fingerprint)}</span>
                  <button type="button" className="btn fact-btn" aria-label="Copy fingerprint" onClick={copy}>Copy</button>
                </span>
              </div>
            )}
            {read && (
              <div className="fact">
                <span className="fact-name">Token</span>
                <span className="fact-value stack">
                  <span>{m.owner ? "Owner: you can approve jobs and change channels." : "Agent: you can read and send notifications. You can't approve jobs or change channels."}</span>
                  {!m.owner && m.name !== null && <button type="button" className="btn fact-btn" data-again="owner" onClick={(e) => { if (e.detail <= 1) onAgain(m, '[data-again="owner"]'); }}>Use owner token…</button>}
                </span>
              </div>
            )}
            {read && m.version && <Fact name="lydrad">{claimText(m.version)}{m.uptime != null && `, ${uptimeText(m.uptime)}`}</Fact>}
            {read && m.apiVersion !== undefined && <Fact name="API version">{m.apiVersion}</Fact>}
            {!read && seen && <Fact name="Last reached">{timeText(new Date(seen).toISOString())}</Fact>}
          </div>
          {copied && <p key={copied.n} className={`result ${copied.ok ? "ok" : "bad"}`} role="status">{copied.ok ? "Fingerprint copied." : "Could not copy. Select the fingerprint and copy it."}</p>}
          {m.name !== null && (
            <section className="apart" aria-label="Remove">
              <button type="button" className="btn danger" data-remove aria-disabled={confirm || undefined} onClick={(e) => { if (e.detail <= 1) setConfirm(true); }}>Remove machine…</button>
            </section>
          )}
        </div>
      </Pane>
    </div>
  );
}
